import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { getBoardTask } from "../src/core/board.mjs";
import { registerDeliverables, resolveArtifactDir } from "../src/core/deliverables.mjs";
import { startBridge } from "../src/relay/bridge-client.mjs";
import { normalizeBasePath } from "../src/relay/protocol.mjs";
import { createRelayServer, startRelayServer } from "../src/relay/relay-server.mjs";
import { createUiServer, startUiServer } from "../src/ui/server.mjs";

const accessToken = randomBytes(32).toString("base64url");
const bridgeToken = randomBytes(32).toString("base64url");
const access = { Authorization: `Bearer ${accessToken}` };
const bridgeAuth = { Authorization: `Bearer ${bridgeToken}` };
const prefix = "/duoship";

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "duoship-relay-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 沙箱禁止绑定端口时，仅替换 socket。HTTP 请求、解析、流和生产处理器仍由 Node 执行。
function socketPair(server) {
  function endpoint() {
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        if (!socket.peer.destroyed) {
          socket.peer.push(chunk);
          done();
        } else {
          done(Object.assign(new Error("Peer closed"), { code: "EPIPE" }));
        }
      },
      final(done) {
        if (!socket.peer.destroyed) socket.peer.push(null);
        done();
      },
      destroy(error, done) {
        done(error);
        if (!socket.peer.destroyed) socket.peer.destroy();
      },
    });
    for (const method of ["setTimeout", "setNoDelay", "setKeepAlive", "ref", "unref"]) socket[method] = () => socket;
    socket.remoteAddress = "127.0.0.1";
    return socket;
  }
  const client = endpoint();
  const peer = endpoint();
  client.peer = peer;
  peer.peer = client;
  server.emit("connection", peer);
  return client;
}

function testNetwork(t) {
  const servers = new Map();
  const sockets = new Set();
  const agent = new http.Agent({ keepAlive: true });
  let fallback = false;
  return {
    async listen(start, make, config) {
      if (!fallback) {
        try {
          const service = await start({ ...config, port: 0 });
          return { ...service, url: `http://127.0.0.1:${service.port}` };
        } catch (error) {
          if (!["EPERM", "EACCES"].includes(error.code)) throw error;
          t.diagnostic(`回环端口受限（${error.code}），完整链路使用 Node HTTP 与内存双工 socket。`);
          fallback = true;
          const createConnection = http.Agent.prototype.createConnection;
          t.mock.method(http.Agent.prototype, "createConnection", function (options, callback) {
            const server = servers.get(Number(options.port));
            if (!server) return createConnection.call(this, options, callback);
            const socket = socketPair(server);
            sockets.add(socket);
            socket.once("close", () => sockets.delete(socket));
            return socket;
          });
        }
      }
      const service = make(config);
      const port = 61000 + servers.size;
      servers.set(port, service.server);
      return { ...service, port, url: `http://127.0.0.1:${port}` };
    },
    open(url, { method = "GET", headers = {}, body, chunked = false } = {}) {
      const req = http.request(url, { method, headers, agent });
      const incoming = new Promise((resolve, reject) => {
        req.once("response", resolve);
        req.once("error", reject);
      });
      if (chunked) req.write(body);
      req.end(chunked ? undefined : body);
      return { req, incoming };
    },
    async request(url, options) {
      const response = await this.open(url, options).incoming;
      const data = [];
      for await (const chunk of response) data.push(chunk);
      const body = Buffer.concat(data);
      return {
        status: response.statusCode, headers: response.headers, body,
        text: () => body.toString(), json: () => JSON.parse(body),
      };
    },
    close() {
      agent.destroy();
      for (const socket of sockets) socket.destroy();
    },
  };
}

async function until(check, timeout = 5000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() >= end) throw new Error("等待中继测试条件超时");
    await delay(20);
  }
}

function postJson(payload, headers = {}) {
  return { method: "POST", body: JSON.stringify(payload), headers: { "Content-Type": "application/json", ...headers } };
}

test("中继拒绝缺失、过短、相同的令牌与非法挂载路径", () => {
  for (const config of [
    {}, { accessToken }, { bridgeToken }, { accessToken: "short", bridgeToken },
    { accessToken, bridgeToken: "short" }, { accessToken, bridgeToken: accessToken },
    { accessToken: accessToken + " ", bridgeToken },
  ]) {
    assert.throws(() => createRelayServer(config), /token/i);
  }
  for (const input of ["/a/../b", "/a/./b", "/a/%2e%2e", "//host", "/a//b", "/a\\b", "/a?b", "/a b", "/a//"]) {
    assert.throws(() => normalizeBasePath(input), /base path/);
  }
  assert.equal(normalizeBasePath("/"), "");
  assert.equal(normalizeBasePath("tools/duoship/"), "/tools/duoship");
  assert.throws(() => startBridge({ relay: "http://example.invalid", bridgeToken }), /HTTPS/);
  assert.throws(() => startBridge({ relay: "https://example.invalid/../duoship", bridgeToken }), /Invalid relay URL/);
  assert.throws(() => startBridge({
    relay: "https://example.invalid", bridgeToken, target: "http://example.invalid",
  }), /loopback/);
});

test("relay init 生成独立私密令牌，默认保护已有配置并支持主动轮换", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "relay-server.json");
  const cli = (...args) => spawnSync(process.execPath, ["bin/duoship.mjs", "relay", ...args], {
    encoding: "utf8",
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DUOSHIP_"))), DUOSHIP_HOME: dir },
  });
  const first = cli("init");
  assert.equal(first.status, 0, first.stderr);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(saved.accessToken.length >= 32);
  assert.ok(saved.bridgeToken.length >= 32);
  assert.notEqual(saved.accessToken, saved.bridgeToken);
  assert.ok(!first.stdout.includes(saved.accessToken) && !first.stdout.includes(saved.bridgeToken));
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(cli("init").status, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), saved);
  fs.writeFileSync(file, JSON.stringify({ ...saved, basePath: prefix }));
  assert.equal(cli("init", "--force").status, 0);
  const rotated = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.notEqual(rotated.accessToken, saved.accessToken);
  assert.notEqual(rotated.bridgeToken, saved.bridgeToken);
  assert.equal(rotated.basePath, prefix);
  assert.match(cli("start", "--access-token", "short").stderr, /Access token/);
});

test("子路径登录、Cookie、按 IP 限速、令牌隔离与同源校验", { timeout: 15_000 }, async (t) => {
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, {
    accessToken, bridgeToken, basePath: "/duoship/", trustProxy: true,
  });
  t.after(async () => { net.close(); await relay.stop(); });
  const headers = { "X-Forwarded-Host": "workbench.example.invalid", "X-Forwarded-Proto": "https" };
  const req = (url, options = {}) => net.request(relay.url + prefix + url, {
    ...options, headers: { ...headers, ...options.headers },
  });
  assert.deepEqual((await req("/healthz")).json(), { ok: true, bridgeConnected: false });
  assert.equal((await req("/")).headers.location, prefix + "/login");
  assert.equal((await req("/api/state")).status, 401);
  assert.equal((await req("/app.js")).status, 401);
  assert.equal((await net.request(relay.url + "/duoship-other/healthz")).status, 404);
  assert.equal((await net.request(relay.url + "/duoship/%2e%2e/healthz")).status, 404);

  const page = await req("/login");
  assert.equal(page.status, 200);
  assert.match(page.text(), /登录工作台/);
  assert.ok(page.text().includes('action="/duoship/auth/login"'));
  assert.equal((await req("/_bridge/connect", { headers: access })).status, 401);
  assert.equal((await req("/api/state", { headers: bridgeAuth })).status, 401);
  assert.equal((await req("/api/state?token=" + accessToken)).status, 401);
  assert.equal((await req("/auth/login", postJson({ accessToken: bridgeToken }, { "X-Forwarded-For": "203.0.113.41" }))).status, 401);

  const wrongIp = "203.0.113.42";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await req("/auth/login", postJson({ accessToken: "wrong" }, { "X-Forwarded-For": wrongIp }))).status, 401);
  }
  const limited = await req("/auth/login", postJson({ accessToken }, { "X-Forwarded-For": wrongIp }));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  assert.equal((await req("/auth/login", postJson({ accessToken }, {
    Origin: "https://other.example.invalid", "X-Forwarded-For": "203.0.113.43",
  }))).status, 403);

  const login = await req("/auth/login", {
    method: "POST",
    headers: { Origin: "https://workbench.example.invalid", "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": "203.0.113.43" },
    body: new URLSearchParams({ accessToken }).toString(),
  });
  assert.equal(login.status, 303);
  assert.equal(login.headers.location, prefix + "/");
  const [cookieHeader] = login.headers["set-cookie"];
  for (const attr of ["HttpOnly", "SameSite=Lax", "Path=/duoship", "Secure"]) assert.ok(cookieHeader.includes(attr), attr);
  const cookie = cookieHeader.split(";")[0];
  const options = { headers: { Cookie: cookie } };
  const tampered = cookie.slice(0, -7) + "invalid";
  assert.equal((await req("/api/state", { headers: { Cookie: tampered } })).status, 401);
  assert.equal((await req("/_bridge/connect", options)).status, 401);
  assert.equal((await req("/api/state", options)).status, 503);
  for (const metadata of [
    { "Sec-Fetch-Site": "cross-site" },
    { Origin: "https://other.example.invalid" },
    { Origin: "http://workbench.example.invalid" },
  ]) {
    assert.equal((await req("/api/tasks", postJson({ title: "Blocked" }, { Cookie: cookie, ...metadata }))).status, 403);
  }
  assert.equal((await req("/auth/logout", { method: "POST", headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site" } })).status, 403);
  const logout = await req("/auth/logout", { method: "POST", ...options });
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.location, prefix + "/login");
  assert.match(logout.headers["set-cookie"][0], /duoship_session=; Max-Age=0; Path=\/duoship/);
  assert.equal((await req("/api/state", options)).status, 401);
});

test("根路径中继忽略未受信的转发信息", async (t) => {
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, { accessToken, bridgeToken });
  t.after(async () => { net.close(); await relay.stop(); });
  const spoofed = { "X-Forwarded-Host": "other.example.invalid", "X-Forwarded-Proto": "https" };
  assert.equal((await net.request(relay.url + "/")).headers.location, "/login");
  const denied = await net.request(relay.url + "/auth/login", postJson({ accessToken }, {
    ...spoofed, Origin: "https://other.example.invalid",
  }));
  assert.equal(denied.status, 403);
  const login = await net.request(relay.url + "/auth/login", postJson({ accessToken }, { ...spoofed, Origin: relay.url }));
  assert.equal(login.status, 200);
  const [cookie] = login.headers["set-cookie"];
  assert.match(cookie, /Path=\/;/);
  assert.doesNotMatch(cookie, /; Secure/);
});

test("工作台经真实 HTTP 处理链完成子路径看板、Range、SSE 取消及桥接切换", { timeout: 25_000 }, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "duoship-relay-live-")));
  const previousHome = process.env.DUOSHIP_HOME;
  process.env.DUOSHIP_HOME = path.join(root, "home");
  const projectRoot = path.join(root, "workspace");
  fs.mkdirSync(projectRoot);
  const net = testNetwork(t);
  let relay, ui, bridge, replacement, sse, openDuringDisconnect;
  t.after(async () => {
    sse?.req.destroy();
    openDuringDisconnect?.req.destroy();
    await replacement?.stop();
    await bridge?.stop();
    net.close();
    await relay?.stop();
    await ui?.stop();
    if (previousHome === undefined) delete process.env.DUOSHIP_HOME;
    else process.env.DUOSHIP_HOME = previousHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  relay = await net.listen(startRelayServer, createRelayServer, { accessToken, bridgeToken, basePath: prefix, trustProxy: true });
  ui = await net.listen(startUiServer, createUiServer, { projectRoot, jobsDir: path.join(root, "jobs") });
  const url = relay.url + prefix;
  const connect = () => startBridge({ relay: url + "/", bridgeToken, target: ui.url });
  const get = (pathname, headers = access) => net.request(url + pathname, { headers });
  const connected = async () => (await get("/healthz")).json().bridgeConnected;
  const controls = [];
  let heartbeats = 0;
  relay.server.prependListener("request", (req, res) => {
    if (req.url === prefix + "/_bridge/connect" && req.headers.authorization === bridgeAuth.Authorization) controls.push(res);
    if (req.method === "POST" && req.url.startsWith(prefix + "/_bridge/") && req.url.endsWith("/ping")) {
      res.once("finish", () => { if (res.statusCode === 204) heartbeats += 1; });
    }
  });
  let capturedHeaders, localSseCount = 0, sseClosed = 0;
  ui.server.prependListener("request", (req, res) => {
    if (req.method === "POST" && req.url === "/api/tasks") capturedHeaders = req.headers;
    if (req.url === "/api/events") {
      localSseCount += 1;
      res.once("close", () => { sseClosed += 1; });
    }
  });

  const redirect = await get("");
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.location, "/duoship/");
  assert.deepEqual((await get("/api/state")).json(), { error: "Workbench host offline", bridgeConnected: false });
  assert.match((await get("/")).text(), /Workbench Host Offline.*本机工作台离线/);
  bridge = connect();
  await until(connected);
  const login = await net.request(url + "/auth/login", postJson({ accessToken }));
  const headers = { Cookie: login.headers["set-cookie"][0].split(";")[0] };
  const spa = await get("/", headers);
  assert.equal(spa.status, 200);
  assert.equal(spa.headers["x-duoship-relay"], "1");
  assert.match(spa.text(), /src="\.\/app\.js"/);
  assert.match(spa.text(), /action="\.\/auth\/logout"/);
  assert.match((await get("/app.js", headers)).headers["content-type"], /javascript/);
  assert.match((await get("/styles.css", headers)).headers["content-type"], /css/);
  assert.equal((await net.request(ui.url + "/")).headers["x-duoship-relay"], undefined);

  const events = [];
  sse = net.open(url + "/api/events", { headers });
  const eventStream = await sse.incoming;
  eventStream.setEncoding("utf8").on("data", (chunk) => events.push(chunk));
  eventStream.on("error", () => {});
  assert.equal(eventStream.statusCode, 200);
  assert.equal(eventStream.headers["x-accel-buffering"], "no");
  assert.equal(eventStream.headers["cache-control"], "no-cache");
  await until(() => events.join("").includes('"type":"connected"'));

  const created = await net.request(url + "/api/tasks", postJson({
    id: "relay-artifact", title: "Relay integration", taskKind: "artifact",
  }, {
    ...headers, ...access, Origin: "https://workbench.example.invalid",
    "X-Forwarded-Host": "workbench.example.invalid", "X-Forwarded-Proto": "https",
    Connection: "x-duoship-project", "X-DuoShip-Project": "wrong-project",
  }));
  assert.equal(created.status, 201, created.text());
  const task = getBoardTask(projectRoot, "relay-artifact");
  assert.equal(task.title, "Relay integration");
  assert.equal(capturedHeaders.host, `127.0.0.1:${ui.port}`);
  for (const header of ["cookie", "authorization", "origin", "x-forwarded-host", "x-forwarded-proto", "x-duoship-project"]) {
    assert.equal(capturedHeaders[header], undefined, header);
  }
  const state = await get("/api/state?summary=1", headers);
  assert.equal(state.status, 200);
  assert.equal(state.json().tasks[0].id, task.id);
  await until(() => events.join("").includes("event: board_changed"));
  const patch = await net.request(url + "/api/tasks/" + task.id, {
    ...postJson({ title: "Patched through relay" }, headers), method: "PATCH",
  });
  assert.equal(patch.status, 200);
  assert.equal(getBoardTask(projectRoot, task.id).title, "Patched through relay");
  const put = await net.request(url + "/api/settings/models", {
    ...postJson({ role: "executor", adapter: "codex", model: "" }, headers), method: "PUT",
  });
  assert.equal(put.status, 200);
  const deleted = await net.request(url + "/api/tasks/relay-missing", { method: "DELETE", headers });
  assert.equal(deleted.status, 404);
  assert.deepEqual(deleted.json(), { deleted: false });

  const directory = resolveArtifactDir(projectRoot, task);
  const bytes = randomBytes(2048);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "sample.mp4"), bytes);
  fs.writeFileSync(path.join(directory, "sample.gif"), bytes);
  registerDeliverables(directory, task.id, [
    { id: "video", kind: "video", path: "sample.mp4" }, { id: "animation", kind: "image", path: "sample.gif" },
  ]);
  const file = (name) => "/api/tasks/" + task.id + "/deliverables/file/" + name;
  for (const name of ["sample.mp4", "sample.gif"]) {
    const range = await get(file(name), { ...headers, Range: "bytes=0-63" });
    assert.equal(range.status, 206);
    assert.equal(range.headers["content-range"], "bytes 0-63/2048");
    assert.equal(range.headers["accept-ranges"], "bytes");
    assert.equal(range.headers["content-length"], "64");
    assert.deepEqual(range.body, bytes.subarray(0, 64));
    assert.match(range.headers["content-security-policy"], /^sandbox/);
  }
  const head = await net.request(url + file("sample.mp4"), { method: "HEAD", headers: { ...headers, Range: "bytes=0-63" } });
  assert.equal(head.status, 206);
  assert.equal(head.headers["content-length"], "64");
  assert.equal(head.body.length, 0);

  const largeBody = Buffer.alloc(2 * 1024 * 1024 + 1);
  for (const chunked of [false, true]) {
    const rejected = await net.request(url + "/api/tasks", {
      method: "POST", headers, body: largeBody, chunked,
    });
    assert.equal(rejected.status, 413);
  }

  await until(() => heartbeats > 0 && events.join("").includes(": keepalive"), 20_000);
  sse.req.destroy();
  await until(() => sseClosed === 1);
  assert.equal(await connected(), true);
  openDuringDisconnect = net.open(url + "/api/events", { headers });
  const second = await openDuringDisconnect.incoming;
  second.on("error", () => {}).resume();
  assert.equal(second.statusCode, 200);

  controls.at(-1).destroy();
  await until(async () => !await connected());
  assert.equal((await get("/api/state")).status, 503);
  assert.match((await get("/")).text(), /本机工作台离线/);
  await until(() => sseClosed === 2);
  await until(connected);
  assert.equal(controls.length, 2);
  assert.equal((await get("/api/state")).status, 200);

  replacement = connect();
  await until(() => controls.length >= 3);
  const newControl = controls[2];
  await until(() => controls.length >= 4);
  assert.equal(newControl.destroyed, false);
  assert.equal((await get("/api/state")).status, 200);

  await bridge.stop();
  await replacement.stop();
  await until(async () => !await connected());
  assert.equal(localSseCount, sseClosed);
});
