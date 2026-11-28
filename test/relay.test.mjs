import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto, { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { Duplex, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { createBoardTask, getBoardTask } from "../src/core/board.mjs";
import { writeJson, writeJsonAtomic } from "../src/core/config.mjs";
import { computeManifestDigest, loadDeliverables, MAX_CAPTURE_FILE_BYTES, registerDeliverables, resolveArtifactDir, verifyDeliverablesIntegrity } from "../src/core/deliverables.mjs";
import { MAX_REMOTE_ARTIFACT_BYTES } from "../src/mesh/file-transfer.mjs";
import { createMeshClient } from "../src/mesh/mesh-client.mjs";
import { createPeerNodeServer, startPeerNodeServer } from "../src/mesh/node-server.mjs";
import { startBridge, startPeerBridge } from "../src/relay/bridge-client.mjs";
import { relayOptions, relayPeerOptions } from "../src/relay/config.mjs";
import { normalizeBasePath, REQUEST_LIMIT } from "../src/relay/protocol.mjs";
import { createRelayServer, startRelayServer } from "../src/relay/relay-server.mjs";
import { createUiServer, startUiServer } from "../src/ui/server.mjs";

const username = "workbench.user";
const password = randomBytes(24).toString("base64url");
const account = { username, password };
const bridgeToken = randomBytes(32).toString("base64url");
const passwordAuth = { Authorization: `Bearer ${password}` };
const bridgeAuth = { Authorization: `Bearer ${bridgeToken}` };
const prefix = "/duoship";

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DUOSHIP_")));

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
    for (const method of ["setNoDelay", "setKeepAlive", "ref", "unref"]) socket[method] = () => socket;
    socket.setTimeout = (timeout) => { socket.timeout = timeout; return socket; };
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
    open(url, { method = "GET", headers = {}, body, chunked = false, earlyResponse = false } = {}) {
      const req = http.request(url, { method, headers, agent });
      const incoming = new Promise((resolve, reject) => {
        let writeError;
        req.once("response", resolve);
        req.on("error", (error) => {
          if (earlyResponse && (error.code === "EPIPE" || error.code === "ECONNRESET")) {
            // 若连接关闭前没有收到 HTTP 响应，仍将写入错误报告给测试。
            writeError ??= error;
            return;
          }
          reject(error);
        });
        req.once("close", () => { if (writeError) reject(writeError); });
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

function postForm(payload, headers = {}) {
  return { method: "POST", body: new URLSearchParams(payload).toString(), headers: {
    "Content-Type": "application/x-www-form-urlencoded", ...headers,
  } };
}

function sessionHeaders(response, status = 200) {
  assert.equal(response.status, status);
  const [cookie] = response.headers["set-cookie"];
  assert.match(cookie, /^duoship_session=[\w-]{43}\.[\w-]{43};/);
  return { Cookie: cookie.split(";", 1)[0] };
}

function assertPasswordHash(value, password) {
  assert.equal(typeof value, "string");
  assert.ok(/^scrypt\$[\w-]{22}\$[\w-]{43}$/.test(value));
  const [, salt, key] = value.split("$");
  assert.equal(Buffer.from(salt, "base64url").length, 16);
  assert.ok(scryptSync(password, Buffer.from(salt, "base64url"), 32).toString("base64url") === key);
}

test("中继拒绝不符合规则的账号、密码、哈希及桥接令牌", () => {
  const config = { ...account, bridgeToken };
  for (const invalid of [undefined, null, 123, "a", "a".repeat(65), "a b", "user\n", "用户"]) {
    assert.throws(() => createRelayServer({ ...config, username: invalid }), /Username/);
  }
  for (const invalid of [undefined, null, 123, "a".repeat(11), "a".repeat(1025), "            ",
    "  " + "a".repeat(11) + "  ", password + "\n", password + "\t", password + "你",
    username.toUpperCase(), bridgeToken]) {
    assert.throws(() => createRelayServer({ ...config, password: invalid }), /password/i);
  }
  for (const invalid of [undefined, "short", bridgeToken + " "]) {
    assert.throws(() => createRelayServer({ ...config, bridgeToken: invalid }), /Bridge token/);
  }
  const salt = Buffer.alloc(16).toString("base64url");
  const key = Buffer.alloc(32).toString("base64url");
  const hash = `scrypt$${salt}$${key}`;
  for (const invalid of [null, false, "", `other$${salt}$${key}`, `scrypt$${salt.slice(1)}$${key}`,
    `scrypt$${salt}$${key.slice(1)}`, `scrypt$${salt}=$${key}`, `scrypt$${salt}$${key.slice(0, -1)}B`, hash + "\n"]) {
    assert.throws(() => createRelayServer({ ...config, password: undefined, passwordHash: invalid }), /Password hash/);
  }
  assert.doesNotThrow(() => createRelayServer({ ...config, password: undefined, passwordHash: hash }));
  assert.throws(() => createRelayServer({ ...config, passwordHash: hash }), /either a password or a password hash/);
});

test("中继和桥接拒绝非法挂载路径及地址", () => {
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

function relayConfigFixture(t) {
  const dir = tempDir(t);
  const file = path.join(dir, "relay-server.json");
  return {
    dir,
    read: () => JSON.parse(fs.readFileSync(file, "utf8")),
    write: (config) => fs.writeFileSync(file, JSON.stringify(config), { mode: 0o600 }),
    assertPrivate() {
      if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    },
    cli(action, args = [], { input, env } = {}) {
      return spawnSync(process.execPath, ["bin/duoship.mjs", "relay", action, ...args], {
        encoding: "utf8", input, env: { ...cleanEnv, DUOSHIP_HOME: dir, ...env },
      });
    },
  };
}

function assertSecretFree(result, ...secrets) {
  for (const secret of secrets) assert.ok(!(result.stdout + result.stderr).includes(secret));
}

function connectionCli(t) {
  const dir = tempDir(t);
  const home = path.join(dir, "home");
  const env = { ...cleanEnv, DUOSHIP_HOME: home };
  const args = (argv, setup = "") => [
    ...(setup ? ["--import", `data:text/javascript;base64,${Buffer.from(setup).toString("base64")}`] : []),
    "bin/duoship.mjs", ...argv, "--project-root", dir,
  ];
  return {
    dir, home, env, args,
    run(argv, setup) {
      return spawnSync(process.execPath, args(argv, setup), { encoding: "utf8", env, timeout: 5000 });
    },
  };
}

// 模拟监听地址，保留真实的 CLI 启动流程。子进程可以用内存 socket 完成中继握手。
function mockCliListen(host, port, { stopAfterListen = false } = {}) {
  return `
    import assert from "node:assert/strict";
    import net from "node:net";
    net.Server.prototype.listen = function (port, host, ready) {
      assert.deepEqual([host, port], ${JSON.stringify([host, port])});
      this.address = () => ({ port: port || 61099 });
      process.nextTick(ready);
      ${stopAfterListen ? 'setImmediate(() => process.emit("SIGTERM"));' : ""}
      return this;
    };
  `;
}

test("ui --demo 在保存的中继模式下保留正在运行的工作台桥接", async (t) => {
  const { home, run } = connectionCli(t);
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, { ...account, bridgeToken });
  let connections = 0;
  relay.server.prependListener("request", (req) => {
    if (req.url === "/_bridge/connect") connections += 1;
  });
  const states = [];
  const bridge = startBridge({ relay: relay.url, bridgeToken, onStatus: (status) => states.push(status) });
  t.after(async () => {
    await bridge.stop();
    net.close();
    await relay.stop();
  });
  await until(() => states.includes("connected"));
  writeJson(path.join(home, "mesh.json"), { mode: "relay" });
  writeJsonAtomic(path.join(home, "relay-client.json"), { relay: relay.url, bridgeToken });

  const result = run(["ui", "--demo", "--port", "0"], mockCliListen("127.0.0.1", 0) + `
    import http from "node:http";
    http.request = () => { console.error("Unexpected relay request from demo"); process.exit(2); };
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DEMO mode/);
  assert.equal(result.stderr, "");
  assert.equal(connections, 1);
  assert.deepEqual(states, ["connected"]);
  assert.equal((await net.request(relay.url + "/healthz")).json().bridgeConnected, true);
});

test("ui 拒绝中继选项冲突并显示无效私密配置的原因", (t) => {
  const { home, run } = connectionCli(t);
  writeJson(path.join(home, "mesh.json"), { mode: "relay" });
  const options = [["--relay", "https://relay.example.invalid"], ["--relay-config"], ["--bridge-token", bridgeToken]];
  for (const flags of [...options, ["--mode", "relay"]]) {
    const result = run(["ui", "--demo", ...flags]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /--demo.*relay/i);
    assertSecretFree(result, bridgeToken);
  }
  for (const flags of options) {
    const result = run(["ui", "--mode", "lan", ...flags]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Relay flags require --mode relay/);
  }

  const file = path.join(home, "relay-client.json");
  const start = () => run(["ui", "--port", "0"], mockCliListen("127.0.0.1", 0, { stopAfterListen: true }));
  const missing = start();
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stderr, /Configure relay-client\.json and restart to connect to the relay\.\s*$/);
  const warns = (message) => {
    const result = start();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, message);
    assertSecretFree(result, bridgeToken);
  };
  fs.writeFileSync(file, "{", { mode: 0o600 });
  warns(/Relay config must contain a JSON object/);
  writeJsonAtomic(file, { relay: "http://relay.example.invalid", bridgeToken });
  warns(/A remote relay URL must use HTTPS/);
  if (process.platform !== "win32") {
    fs.chmodSync(file, 0o644);
    warns(/regular private file \(chmod 600\)/);
  }
});

test("relay peer 设置按命令行、环境、私密配置文件的顺序解析", (t) => {
  const { dir, home } = connectionCli(t);
  const keys = ["DUOSHIP_HOME", "DUOSHIP_RELAY_URL", "DUOSHIP_PEER_ID", "DUOSHIP_PEER_TOKEN"];
  const previous = keys.map((key) => process.env[key]);
  const setEnv = (values) => keys.forEach((key, index) => {
    if (values[index] === undefined) delete process.env[key];
    else process.env[key] = values[index];
  });
  t.after(() => setEnv(previous));
  const defaults = { relay: "https://file.example.invalid", peerId: "file", peerToken: randomUUID() };
  const env = { relay: "https://env.example.invalid", peerId: "env", peerToken: randomUUID() };
  const cli = { relay: "https://cli.example.invalid", peerId: "cli", peerToken: randomUUID() };
  const file = path.join(dir, "custom.json");
  setEnv([home]);
  writeJsonAtomic(file, defaults);
  writeJsonAtomic(path.join(home, "relay-peer.json"), { ...defaults, peerId: "default" });
  assert.deepEqual(relayPeerOptions({ "relay-config": file }), defaults);
  assert.deepEqual(relayPeerOptions({ "relay-config": true }), { ...defaults, peerId: "default" });
  setEnv([home, env.relay, env.peerId, env.peerToken]);
  assert.deepEqual(relayPeerOptions({ "relay-config": file }), env);
  assert.deepEqual(relayPeerOptions({ "relay-config": file, relay: cli.relay, "peer-id": cli.peerId }, { token: cli.peerToken }), cli);
  fs.rmSync(path.join(home, "relay-peer.json"));
  assert.deepEqual(relayPeerOptions(), env);
  assert.throws(() => relayPeerOptions({ "relay-config": true }), { code: "ENOENT" });
  assert.throws(() => relayPeerOptions({ "relay-config": [file, file] }), /single path/);
  if (process.platform !== "win32") {
    fs.chmodSync(file, 0o644);
    assert.throws(() => relayPeerOptions({ "relay-config": file }), /regular private file/);
  }
});

test("node start 拒绝非中继模式与中继选项混用，并解析保存的 IPv6 地址", (t) => {
  const { home, run } = connectionCli(t);
  for (const flags of [["--relay", "https://relay.example.invalid"], ["--relay-config"],
    ["--peer-token", randomUUID()], ["--peer-token-stdin"]]) {
    const conflict = run(["node", "start", "--mode", "tailscale", ...flags]);
    assert.equal(conflict.status, 1, conflict.stderr);
    assert.match(conflict.stderr, /Relay flags require --mode relay/);
    const implicit = run(["node", "start", "--host", "0.0.0.0", ...flags]);
    assert.equal(implicit.status, 1, implicit.stderr);
    assert.match(implicit.stderr, /requires a loopback node address/);
  }
  writeJson(path.join(home, "mesh.json"), {
    mode: "lan", self: "peer", modes: { lan: { peers: { peer: { url: "http://[fd00::10]:4598" } } } },
  });
  fs.writeFileSync(path.join(home, "node.token"), randomUUID(), { mode: 0o600 });
  const ipv6 = run(["node", "start", "--token-file", path.join(home, "node.token")], mockCliListen("fd00::10", 4598));
  assert.equal(ipv6.status, 0, ipv6.stderr);
  assert.match(ipv6.stdout, /Listening on http:\/\/\[fd00::10\]:4598/);
});

test("node start --mode relay 读取命令行凭据、连接中继并在 SIGTERM 后退出", { timeout: 12_000 }, async (t) => {
  const { dir, env, args } = connectionCli(t);
  const peerId = "cli-peer";
  const peerToken = randomUUID();
  const config = { ...account, bridgeToken, peers: { [peerId]: { peerToken } }, basePath: prefix };
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, config);
  t.after(async () => {
    net.close();
    await relay.stop();
  });
  const file = path.join(dir, "custom.json");
  writeJsonAtomic(file, { relay: relay.url + prefix, peerId: "file-peer", peerToken: randomUUID() });
  const tcp = relay.server.listening;
  const windows = process.platform === "win32";
  let setup = tcp ? "" : mockCliListen("127.0.0.1", 0) + `
    import http from "node:http";
    import { Duplex } from "node:stream";
    import { createRelayServer } from ${JSON.stringify(new URL("../src/relay/relay-server.mjs", import.meta.url).href)};
    const { server } = createRelayServer(${JSON.stringify(config)});
    ${socketPair.toString()}
    http.Agent.prototype.createConnection = (options) => {
      assert.equal(Number(options.port), ${relay.port});
      return socketPair(server);
    };
  `;
  // Windows 发送 SIGTERM 会直接结束进程，用 IPC 触发同一个退出处理器。
  if (windows) setup += `process.once("message", () => { process.disconnect(); process.emit("SIGTERM"); });`;
  const child = spawn(process.execPath, args(["node", "start", "--mode", "relay", "--relay-config", file, "--peer-token-stdin"], setup), {
    env: { ...env, DUOSHIP_PEER_ID: peerId, DUOSHIP_PEER_TOKEN: randomUUID() },
    stdio: windows ? ["pipe", "pipe", "pipe", "ipc"] : "pipe",
  });
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdin.end(peerToken + "\n");
  await until(() => stdout.includes("[duoship-peer] Connected to relay.") || child.exitCode !== null || child.signalCode !== null);
  assert.match(stdout, /\[duoship-peer\] Connected to relay\./, stderr);
  assert.match(stdout, /Listening on http:\/\/127\.0\.0\.1:\d+/);
  const online = async () => (await net.request(relay.url + prefix + "/_bridge/peers", { headers: bridgeAuth })).json().peers[0].online;
  if (tcp) assert.equal(await online(), true);
  if (windows) child.send("SIGTERM");
  else assert.equal(child.kill("SIGTERM"), true);
  assert.deepEqual(await exit, { code: 0, signal: null });
  if (tcp) await until(async () => !(await online()));
  assertSecretFree({ stdout, stderr }, peerToken);
});

test("relay peer CLI 私密注册、更新及轮换凭据，删除最后一项后保留原配置形状", (t) => {
  const { cli, read, write, assertPrivate } = relayConfigFixture(t);
  const config = { host: "127.0.0.1", basePath: prefix, trustProxy: true, ...account, bridgeToken };
  write(config);
  const peer = (action, args = [], options) => cli("peer", [action, ...args], options);
  const firstToken = randomBytes(32).toString("hex");
  const secondToken = randomBytes(32).toString("hex");
  const verify = (result, status, ...tokens) => {
    assert.equal(result.status, status, result.stderr);
    assertSecretFree(result, bridgeToken, password, firstToken, secondToken, ...tokens);
    assertPrivate();
    return result;
  };
  assert.deepEqual(JSON.parse(verify(peer("list"), 0).stdout), []);
  assert.deepEqual(read(), config);
  verify(peer("add", ["qa-mac", "--tags", "qa,macOS", "--token-stdin"], { input: firstToken + "\r\n" }), 0);
  verify(peer("add", ["qa-win"]), 0);
  const generated = read().peers["qa-win"].peerToken;
  assert.match(generated, /^[\x21-\x7e]{24,}$/);
  assert.notEqual(generated, firstToken);
  const snapshot = read();
  for (const id of ["self", "LOCAL", "..", "qa/else", "qa\\else", "qa\n", "qa peer", "a".repeat(65)]) {
    verify(peer("add", [id, "--token", secondToken]), 1, generated);
  }
  for (const token of ["short", "x".repeat(32) + " ", "x".repeat(32) + "\n", firstToken, generated, password, bridgeToken]) {
    verify(peer("add", ["another", "--token", token]), 1, generated);
  }
  verify(peer("add", ["qa-mac", "--token", secondToken]), 1, generated);
  verify(peer("add", [secondToken, "--token", secondToken]), 1, generated);
  verify(peer("add", ["another", "--tags", bridgeToken, "--token", secondToken]), 1, generated);
  verify(peer("rotate", ["missing", "--token", secondToken]), 1, generated);
  verify(peer("remove", ["missing"]), 1, generated);
  verify(peer("add", ["another", "--token", secondToken, "--token-stdin"], { input: firstToken + "\n" }), 1, generated);
  assert.deepEqual(read(), snapshot);
  verify(peer("rotate", ["qa-mac", "--token", secondToken]), 0, generated);
  assert.deepEqual(read().peers["qa-mac"], { peerToken: secondToken, tags: ["qa", "macOS"] });
  assert.deepEqual(JSON.parse(verify(peer("list"), 0, generated).stdout), [
    { id: "qa-mac", tags: ["qa", "macOS"] }, { id: "qa-win", tags: [] },
  ]);
  verify(cli("set-account", ["--password-stdin"], { input: secondToken }), 1, generated);
  verify(cli("set-account", ["--password-stdin"], { input: password }), 0, generated);
  const { passwordHash } = read();
  assertPasswordHash(passwordHash, password);
  verify(peer("add", ["another", "--token", password]), 1, generated, passwordHash);
  verify(peer("remove", ["qa-mac"]), 0, generated, passwordHash);
  verify(peer("remove", ["qa-win"]), 0, generated, passwordHash);
  const { password: _old, ...rest } = config;
  assert.deepEqual(read(), { ...rest, passwordHash });
});

const serverSettings = { host: "127.0.0.1", port: 4621, basePath: prefix, trustProxy: true };

test("relay init 默认生成私密账号，保护已有配置并允许主动轮换", (t) => {
  const { cli, read, write, assertPrivate } = relayConfigFixture(t);
  const first = cli("init");
  assert.equal(first.status, 0);
  const saved = read();
  assert.equal(saved.username, "admin");
  assert.ok(/^[\w-]{24}$/.test(saved.password));
  assert.ok(/^[\w-]{43}$/.test(saved.bridgeToken));
  assert.equal(saved.passwordHash, undefined);
  assertSecretFree(first, saved.password, saved.bridgeToken);
  assertPrivate();
  assert.equal(cli("init").status, 1);
  assert.deepEqual(read(), saved);

  const custom = cli("set-account", ["--username", username, "--password", password]);
  assert.equal(custom.status, 0);
  assertSecretFree(custom, password, saved.bridgeToken);
  const hashed = read();
  write({ ...hashed, ...serverSettings });
  const force = cli("init", ["--force"]);
  assert.equal(force.status, 0);
  const rotated = read();
  assert.equal(rotated.username, username);
  assert.ok(/^[\w-]{24}$/.test(rotated.password) && rotated.password !== saved.password);
  assert.ok(/^[\w-]{43}$/.test(rotated.bridgeToken) && rotated.bridgeToken !== saved.bridgeToken);
  assert.equal(rotated.passwordHash, undefined);
  for (const [setting, value] of Object.entries(serverSettings)) assert.equal(rotated[setting], value);
  assertSecretFree(force, rotated.password, rotated.bridgeToken);
  assertPrivate();
});

test("自定义初始化密码统一保存为带独立随机盐的哈希", (t) => {
  const { cli, read, assertPrivate } = relayConfigFixture(t);
  const passphrase = `  ${password} with spaces  `;
  const flag = cli("init", ["--username", username, "--password", passphrase], {
    env: { DUOSHIP_USERNAME: "env.user", DUOSHIP_PASSWORD: "short" },
  });
  const first = read();
  assert.equal(flag.status, 0);
  assert.equal(first.username, username);
  assert.equal(first.password, undefined);
  assertPasswordHash(first.passwordHash, passphrase);
  assertSecretFree(flag, passphrase, first.passwordHash, first.bridgeToken);

  const stdin = cli("init", ["--force", "--password-stdin"], {
    input: `${passphrase}\r\nsecond line\n`, env: { DUOSHIP_USERNAME: "env.user", DUOSHIP_PASSWORD: "short" },
  });
  const second = read();
  assert.equal(stdin.status, 0);
  assert.equal(second.username, "env.user");
  assert.equal(second.password, undefined);
  assertPasswordHash(second.passwordHash, passphrase);
  assert.ok(first.passwordHash.split("$")[1] !== second.passwordHash.split("$")[1]);
  assertSecretFree(stdin, passphrase, second.passwordHash, second.bridgeToken);

  const env = cli("init", ["--force"], { env: { DUOSHIP_PASSWORD: passphrase } });
  assert.equal(env.status, 0);
  const third = read();
  assert.equal(third.username, second.username);
  assert.equal(third.password, undefined);
  assertPasswordHash(third.passwordHash, passphrase);
  assertSecretFree(env, passphrase, third.passwordHash, third.bridgeToken);
  assertPrivate();
});

test("relay set-account 保留桥接和服务端设置，并原子替换明文密码", (t) => {
  const { cli, read, write, assertPrivate } = relayConfigFixture(t);
  assert.equal(cli("set-account", ["--password", password]).status, 1);
  const initial = { ...serverSettings, username: "admin", password, bridgeToken };
  write(initial);
  for (const [args, input] of [[[], undefined], [["--password", "short"], undefined],
    [["--password-stdin"], ""], [["--password-stdin"], `${password}\rb\n`],
    [["--password", password, "--password-stdin"], password]]) {
    const rejected = cli("set-account", args, { input });
    assert.equal(rejected.status, 1);
    assertSecretFree(rejected, password, bridgeToken);
    assert.deepEqual(read(), initial);
  }
  const result = cli("set-account", ["--username", username, "--password-stdin"], { input: `${password}\r\nignored\n` });
  assert.equal(result.status, 0);
  const saved = read();
  assertPasswordHash(saved.passwordHash, password);
  assert.deepEqual(saved, { ...serverSettings, username, passwordHash: saved.passwordHash, bridgeToken });
  assertSecretFree(result, password, saved.passwordHash, bridgeToken);
  assertPrivate();
  assert.equal(cli("set-account", ["--password", password]).status, 0);
  assert.equal(read().username, username);
});

test("relay start 按 CLI、环境、文件优先级整体选择密码形式", (t) => {
  const { dir, write, read, cli } = relayConfigFixture(t);
  assert.equal(cli("init", ["--username", username, "--password", password]).status, 0);
  const saved = read();
  const { passwordHash } = saved;
  const env = process.env;
  process.env = { ...cleanEnv, DUOSHIP_HOME: dir };
  t.after(() => { process.env = env; });

  assert.equal(relayOptions({}).passwordHash, passwordHash);
  assert.equal(relayOptions({}).username, username);
  assert.equal(relayOptions({ password }).passwordHash, undefined);
  Object.assign(process.env, { DUOSHIP_USERNAME: "env.user", DUOSHIP_PASSWORD: password });
  assert.equal(relayOptions({}).password, password);
  assert.equal(relayOptions({}).passwordHash, undefined);
  assert.equal(relayOptions({}).username, "env.user");
  const cliHash = relayOptions({ username, "password-hash": passwordHash });
  assert.equal(cliHash.username, username);
  assert.equal(cliHash.passwordHash, passwordHash);
  assert.equal(cliHash.password, undefined);

  write({ ...saved, password, passwordHash: undefined });
  delete process.env.DUOSHIP_PASSWORD;
  process.env.DUOSHIP_PASSWORD_HASH = passwordHash;
  assert.equal(relayOptions({}).password, undefined);
  assert.equal(relayOptions({}).passwordHash, passwordHash);
  assert.equal(relayOptions({ password }).password, password);
  assert.equal(relayOptions({ password }).passwordHash, undefined);
  assert.doesNotThrow(() => createRelayServer(relayOptions({ username })));
  assert.throws(() => createRelayServer(relayOptions({ password: "" })), /Password/);
  assert.throws(() => createRelayServer(relayOptions({ password, "password-hash": passwordHash })), /either/);
  assert.equal(cli("start", ["--password-hash", "malformed"]).status, 1);
});

test("Docker 的默认参数与 Compose 初始化命令使用中继子命令", (t) => {
  const dockerfile = fs.readFileSync(new URL("../deploy/Dockerfile", import.meta.url), "utf8");
  const compose = fs.readFileSync(new URL("../deploy/docker-compose.yml", import.meta.url), "utf8");
  const entrypoint = JSON.parse(/^ENTRYPOINT (.+)$/m.exec(dockerfile)[1]);
  const cmd = JSON.parse(/^CMD (.+)$/m.exec(dockerfile)[1]);
  const composeCmd = JSON.parse(/^\s+command: (.+)$/m.exec(compose)[1]);
  assert.deepEqual(entrypoint, ["node", "bin/duoship.mjs", "relay"]);
  assert.deepEqual(cmd, ["start"]);
  assert.deepEqual(composeCmd, cmd);
  assert.match(compose, /^\s+- DUOSHIP_BASE_PATH$/m);
  for (const variable of ["USERNAME", "PASSWORD", "PASSWORD_HASH"]) {
    assert.match(compose, new RegExp(`^\\s+- DUOSHIP_${variable}$`, "m"));
  }
  assert.match(compose, /^\s+- DUOSHIP_TRUST_PROXY=true$/m);
  const home = tempDir(t);
  const init = spawnSync(process.execPath, [...entrypoint.slice(1), "init"], {
    encoding: "utf8", env: { ...cleanEnv, DUOSHIP_HOME: home },
  });
  assert.equal(init.status, 0, init.stderr);
  assert.ok(fs.existsSync(path.join(home, "relay-server.json")));
});

test("请求提前返回 413 时保留响应，缺少响应或连接异常时仍报错", async (t) => {
  const net = testNetwork(t);
  t.after(() => net.close());
  let req;
  t.mock.method(http, "request", () => {
    req = new EventEmitter();
    req.end = () => {};
    return req;
  });
  for (const code of ["EPIPE", "ECONNRESET"]) {
    const error = Object.assign(new Error(code), { code });
    const incoming = net.request("http://localhost", { earlyResponse: true });
    req.emit("error", error);
    req.emit("response", Object.assign(Readable.from([Buffer.from("too large")]), { statusCode: 413 }));
    req.emit("error", error);
    req.emit("close");
    assert.equal((await incoming).status, 413);
    const missing = net.request("http://localhost", { earlyResponse: true });
    req.emit("error", error);
    req.emit("close");
    await assert.rejects(missing, { code });
  }
  const refused = net.request("http://localhost", { earlyResponse: true });
  req.emit("error", Object.assign(new Error("Connection refused"), { code: "ECONNREFUSED" }));
  await assert.rejects(refused, { code: "ECONNREFUSED" });
});

test("子路径登录、Cookie、按 IP 限速、令牌隔离与同源校验", { timeout: 15_000 }, async (t) => {
  const scrypt = t.mock.method(crypto, "scryptSync", scryptSync);
  syncBuiltinESMExports();
  t.after(() => { scrypt.mock.restore(); syncBuiltinESMExports(); });
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, {
    ...account, bridgeToken, basePath: "/duoship/", trustProxy: true,
  });
  t.after(async () => { net.close(); await relay.stop(); });
  // 若实际绑定端口被沙箱拒绝，回退时会再构造一次服务。
  assert.ok([1, 2].includes(scrypt.mock.callCount()));
  scrypt.mock.resetCalls();
  const headers = { "X-Forwarded-Host": "workbench.example.invalid", "X-Forwarded-Proto": "HTTPS" };
  const req = (url, options = {}) => net.request(relay.url + prefix + url, {
    ...options, headers: { ...headers, ...options.headers },
  });
  assert.deepEqual((await req("/healthz")).json(), { ok: true, bridgeConnected: false });
  assert.equal((await req("/")).headers.location, prefix + "/login");
  const unauthenticated = await req("/api/state?summary=1");
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.headers["x-duoship-relay"], "1");
  assert.equal(unauthenticated.headers["referrer-policy"], "same-origin");
  assert.equal((await req("/app.js")).status, 401);
  assert.equal((await net.request(relay.url + "/duoship-other/healthz")).status, 404);
  assert.equal((await net.request(relay.url + "/duoship/%2e%2e/healthz")).status, 404);

  const page = await req("/login");
  assert.equal(page.status, 200);
  assert.equal(page.headers["referrer-policy"], "same-origin");
  assert.equal(page.headers["content-security-policy"],
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  assert.match(page.text(), /<title>Sign in · DuoShip<\/title>/);
  assert.match(page.text(), /登录工作台/);
  assert.ok(page.text().includes('action="/duoship/auth/login"'));
  assert.match(page.text(), /id="username" name="username" type="text" autocomplete="username"\s+autocapitalize="off" spellcheck="false" maxlength="64"\s+required/);
  assert.match(page.text(), /id="password" name="password" type="password" autocomplete="current-password"\s+maxlength="1024"\s+required/);
  assert.equal((await req("/_bridge/connect", { headers: passwordAuth })).status, 401);
  assert.equal((await req("/api/state", { headers: bridgeAuth })).status, 401);
  assert.equal((await req("/api/state", { headers: passwordAuth })).status, 401);
  assert.equal((await req("/api/state?token=" + password)).status, 401);

  const badAccount = await req("/auth/login", postJson({ ...account, username: "another.user" }));
  assert.equal(badAccount.status, 401);
  assert.equal(scrypt.mock.callCount(), 1);
  const badPassword = await req("/auth/login", postJson({ ...account, password: "incorrect" }));
  assert.equal(badPassword.status, 401);
  assert.equal(scrypt.mock.callCount(), 2);
  assert.deepEqual(badAccount.json(), badPassword.json());
  assert.equal((await req("/auth/login", postJson({ username, password: bridgeToken }, bridgeAuth))).status, 401);

  // 单字段的旧请求形状无法作为新账号凭证。
  const formerBody = { [["access", "Token"].join("")]: password };
  for (const body of ["{", "null", JSON.stringify(formerBody), JSON.stringify({ username, password: 42 }),
    JSON.stringify({ password })]) {
    const json = await req("/auth/login", {
      method: "POST", body,
      headers: { "Content-Type": "Application/JSON; charset=utf-8", "X-Forwarded-For": "203.0.113.40" },
    });
    assert.equal(json.status, 400);
    assert.match(json.headers["content-type"], /^application\/json/);
  }
  assert.equal(scrypt.mock.callCount(), 3);
  const unsafeUsername = `&<>'"`;
  for (const [status, attempted] of [[400, { username: unsafeUsername }], [401, { username: unsafeUsername, password }]]) {
    const failed = await req("/auth/login", postForm(attempted, { "X-Forwarded-For": "203.0.113.41" }));
    assert.equal(failed.status, status);
    const html = failed.text();
    assert.ok(html.includes('value="&amp;&lt;&gt;&#39;&quot;"'));
    assert.ok(!html.includes(unsafeUsername) && !html.includes(password));
    assert.doesNotMatch(html, /id="password"[^>]+\svalue=/);
    assert.match(html, /role="alert"/);
    assert.match(html, status === 400 ? /请输入账号和密码/ : /请核对账号和密码/);
  }

  const rejected = await req("/auth/login", {
    method: "POST", earlyResponse: true,
    headers: { "Content-Type": "APPLICATION/JSON", "Content-Length": 16 * 1024 + 1 },
  });
  assert.equal(rejected.status, 413);
  assert.match(rejected.headers["content-type"], /^application\/json/);
  const tooLong = await req("/auth/login", {
    ...postForm({ ...account, password: "a".repeat(16 * 1024) }, { "X-Forwarded-For": "203.0.113.41" }),
    earlyResponse: true,
  });
  assert.equal(tooLong.status, 413);
  assert.match(tooLong.text(), /登录信息过长/);

  const wrongIp = "203.0.113.42";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await req("/auth/login", postJson({ username, password: "wrong" }, { "X-Forwarded-For": wrongIp }))).status, 401);
  }
  const limited = await req("/auth/login", postForm(account, { "X-Forwarded-For": wrongIp }));
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  assert.match(limited.text(), /尝试次数过多/);
  assert.equal((await req("/auth/login", postJson(account, {
    Origin: "https://other.example.invalid", "X-Forwarded-For": "203.0.113.43",
  }))).status, 403);

  const loginHeaders = {
    Origin: "https://workbench.example.invalid", "Sec-Fetch-Site": "same-origin", "X-Forwarded-For": "203.0.113.43",
  };
  const nullOrigin = { Origin: "null", "Sec-Fetch-Site": "same-origin" };
  assert.equal((await req("/auth/login", postForm(account, { ...loginHeaders, ...nullOrigin }))).status, 403);
  const login = await req("/auth/login", postForm(account, loginHeaders));
  const session = sessionHeaders(login, 303);
  assert.equal(login.headers.location, prefix + "/");
  assert.equal(login.headers["referrer-policy"], "same-origin");
  const [cookieHeader] = login.headers["set-cookie"];
  for (const attr of ["HttpOnly", "SameSite=Lax", "Path=/duoship", "Secure"]) assert.ok(cookieHeader.includes(attr), attr);
  const cookie = session.Cookie;
  const tampered = cookie.slice(0, -7) + "invalid";
  assert.equal((await req("/api/state", { headers: { Cookie: tampered } })).status, 401);
  assert.equal((await req("/_bridge/connect", { headers: session })).status, 401);
  assert.equal((await req("/api/state?summary=1", { headers: session })).status, 503);
  for (const metadata of [
    { "Sec-Fetch-Site": "cross-site" },
    { Origin: "https://other.example.invalid" },
    { Origin: "http://workbench.example.invalid" },
    nullOrigin,
  ]) {
    assert.equal((await req("/api/tasks", postJson({ title: "Blocked" }, { Cookie: cookie, ...metadata }))).status, 403);
  }
  assert.equal((await req("/auth/logout", { method: "POST", headers: { Cookie: cookie, "Sec-Fetch-Site": "cross-site" } })).status, 403);
  assert.equal((await req("/auth/logout", { method: "POST", headers: { ...session, ...nullOrigin } })).status, 403);
  const renewed = await req("/auth/login", postJson(account, { ...loginHeaders, ...session }));
  const options = { headers: sessionHeaders(renewed) };
  assert.deepEqual(renewed.json(), { ok: true });
  assert.match(renewed.headers["set-cookie"][0], /; Secure$/);
  assert.equal((await req("/api/state?summary=1", { headers: session })).status, 401);
  assert.equal((await req("/api/state?summary=1", options)).status, 503);
  const logout = await req("/auth/logout", { method: "POST", headers: { ...options.headers, ...loginHeaders } });
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.location, prefix + "/login");
  assert.equal(logout.headers["referrer-policy"], "same-origin");
  assert.match(logout.headers["set-cookie"][0], /duoship_session=; Max-Age=0; Path=\/duoship/);
  assert.equal((await req("/api/state?summary=1", options)).status, 401);
});

test("根路径中继忽略未受信的转发信息", async (t) => {
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, { ...account, bridgeToken });
  t.after(async () => { net.close(); await relay.stop(); });
  const spoofed = { "X-Forwarded-Host": "other.example.invalid", "X-Forwarded-Proto": "https" };
  assert.equal((await net.request(relay.url + "/")).headers.location, "/login");
  const denied = await net.request(relay.url + "/auth/login", postJson(account, {
    ...spoofed, Origin: "https://other.example.invalid",
  }));
  assert.equal(denied.status, 403);
  const login = await net.request(relay.url + "/auth/login", postJson(account, { ...spoofed, Origin: relay.url }));
  sessionHeaders(login);
  const [cookie] = login.headers["set-cookie"];
  assert.match(cookie, /Path=\/;/);
  assert.doesNotMatch(cookie, /; Secure/);
});

test("桥接在并发边界收到连续取消和新请求时保持连接并清理在途请求", { timeout: 15_000 }, async (t) => {
  const net = testNetwork(t);
  const relay = await net.listen(startRelayServer, createRelayServer, { ...account, bridgeToken });
  let control, bridge, target, slowSocket;
  const active = new Map();
  t.after(async () => {
    await bridge?.stop();
    net.close();
    await relay.stop();
    if (target?.server.listening) await new Promise((resolve) => target.server.close(resolve));
  });
  const makeTarget = () => {
    const server = http.createServer((req, res) => {
      active.set(req.url, res);
      res.once("close", () => active.delete(req.url));
    });
    return { server };
  };
  target = await net.listen(async ({ port }) => {
    const target = makeTarget();
    await new Promise((resolve, reject) => {
      target.server.once("error", reject);
      target.server.listen(port, "127.0.0.1", resolve);
    });
    return { ...target, port: target.server.address().port };
  }, makeTarget);
  relay.server.prependListener("request", (req, res) => {
    if (req.url === "/_bridge/connect") control = res;
    if (req.url === "/api/slow") slowSocket = req.socket;
  });
  bridge = startBridge({ relay: relay.url, bridgeToken, target: target.url });
  const health = () => net.request(relay.url + "/healthz");
  await until(async () => (await health()).json().bridgeConnected);
  const login = await net.request(relay.url + "/auth/login", postJson(account));
  const slow = net.request(relay.url + "/api/slow", { headers: sessionHeaders(login) });
  await until(() => active.has("/api/slow"));
  assert.ok(slowSocket.timeout > 120_000);
  active.get("/api/slow").end("ready");
  const result = await slow;
  assert.equal(result.status, 200);
  assert.equal(result.text(), "ready");
  await until(() => active.size === 0);
  const connectedControl = control;
  const request = () => {
    const id = randomUUID();
    return { type: "request", id, path: "/held/" + id, method: "GET", bodyLength: 0 };
  };
  const send = (messages) => connectedControl.write(messages.map((message) => JSON.stringify(message) + "\n").join(""));

  // 测试两个边界：中继释放名额后的消息重叠，以及桥接达到自身上限时立即复用名额。
  for (const limit of [64, 128]) {
    const batch = Array.from({ length: limit - active.size }, request);
    send(batch);
    await until(() => active.size === limit || connectedControl.destroyed);
    assert.equal(active.size, limit);
    const canceled = batch[0];
    const replacement = request();
    send([{ type: "cancel", id: canceled.id }, replacement]);
    await until(() => active.has(replacement.path) || connectedControl.destroyed);
    assert.ok(active.has(replacement.path));
    await until(() => !active.has(canceled.path));
    assert.equal(active.size, limit);
    assert.equal(control, connectedControl);
    assert.equal(connectedControl.destroyed, false);
  }
  await bridge.stop();
  await until(() => active.size === 0);
  await until(async () => !(await health()).json().bridgeConnected);
});

test("中继 SSE 在离线时单次重试、恢复时立即连接、会话失效时返回子路径登录页", async () => {
  // 在独立上下文运行实际前端连接逻辑，用可控的 EventSource、探测请求和计时器重现故障。
  const source = fs.readFileSync(new URL("../src/ui/public/app.js", import.meta.url), "utf8");
  const auth = source.slice(source.indexOf("function getUiToken("), source.indexOf("async function apiJson("));
  const live = source.slice(source.indexOf("let hasConnectedSse"), source.indexOf("async function refreshJobs("));
  const sources = [];
  const probes = [];
  const timers = [];
  const redirects = [];
  const page = new URL("https://workbench.example.invalid/duoship/");
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const respond = (status) => ({ status, headers: new Headers({ "X-DuoShip-Relay": "1" }) });
  runInNewContext(auth + live + "\nconnectSse();", {
    state: { relay: true },
    $: () => ({ classList: { add() {} } }),
    setText() {},
    t: (key) => key,
    workbenchUrl: (url) => new URL("." + url, page),
    location: { replace: (url) => redirects.push(url.pathname) },
    EventSource: class {
      static CLOSED = 2;
      constructor(url) { this.url = url; sources.push(this); }
      addEventListener() {}
      fail(readyState = 2) { this.readyState = readyState; this.onerror?.(); }
    },
    fetch: (url) => new Promise((resolve, reject) => probes.push({ url, resolve, reject })),
    setTimeout: (callback, ms) => timers.push({ callback, ms }),
  });

  assert.equal(sources[0].url.pathname, "/duoship/api/events");
  sources[0].fail(0);
  assert.equal(probes.length, 0);
  sources[0].fail();
  sources[0].fail();
  assert.equal(probes.length, 1);
  assert.equal(probes[0].url.href, page.href + "api/state?summary=1");
  probes[0].resolve(respond(503));
  await settle();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 3000);
  timers.shift().callback();
  probes[1].reject(new Error("Network unavailable"));
  await settle();
  assert.equal(timers.length, 1);
  assert.equal(sources.length, 1);
  timers.shift().callback();
  probes[2].resolve(respond(200));
  await settle();
  assert.equal(timers.length, 0);
  assert.equal(sources.length, 2);
  sources[0].fail();
  assert.equal(probes.length, 3);
  sources[1].fail();
  probes[3].resolve(respond(401));
  await settle();
  assert.deepEqual(redirects, ["/duoship/login"]);
  assert.equal(timers.length, 0);
  assert.equal(sources.length, 2);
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
  const salt = randomBytes(16);
  const passwordHash = `scrypt$${salt.toString("base64url")}$${scryptSync(password, salt, 32).toString("base64url")}`;
  relay = await net.listen(startRelayServer, createRelayServer, { username, passwordHash, bridgeToken, basePath: prefix, trustProxy: true });
  ui = await net.listen(startUiServer, createUiServer, { projectRoot, jobsDir: path.join(root, "jobs") });
  const url = relay.url + prefix;
  const connect = () => startBridge({ relay: url + "/", bridgeToken, target: ui.url });
  const login = await net.request(url + "/auth/login", postJson(account));
  const headers = sessionHeaders(login);
  const get = (pathname, requestHeaders = headers) => net.request(url + pathname, { headers: requestHeaders });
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
    ...headers, ...passwordAuth, Origin: "https://workbench.example.invalid",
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

  const removed = await net.request(url + "/api/tasks/" + task.id, { method: "DELETE", headers });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json(), { deleted: true });
  assert.deepEqual((await get("/api/state?summary=1")).json().tasks, []);

  for (const upload of [
    // 声明长度已超限时，仅发送请求头，直接验证中继无需读取请求体即可拒绝。
    { headers: { ...headers, "Content-Length": REQUEST_LIMIT + 1 } },
    { headers, body: Buffer.alloc(REQUEST_LIMIT + 1), chunked: true },
  ]) {
    const rejected = await net.request(url + "/api/tasks", {
      method: "POST", earlyResponse: true, ...upload,
    });
    assert.equal(rejected.status, 413);
    assert.deepEqual(rejected.json(), { error: "Payload too large" });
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

for (const basePath of ["", prefix]) {
  test(`中继 peer 端到端 · ${basePath || "/"} · 凭据、作业、证据、取消和重连`, { timeout: 25_000 }, async (t) => {
    const root = tempDir(t);
    const controllerRoot = path.join(root, "controller");
    const peerRoot = path.join(root, "peer");
    const savedHome = process.env.DUOSHIP_HOME;
    const home = path.join(root, "home");
    process.env.DUOSHIP_HOME = home;
    t.after(() => {
      if (savedHome === undefined) delete process.env.DUOSHIP_HOME;
      else process.env.DUOSHIP_HOME = savedHome;
    });
    fs.mkdirSync(controllerRoot);
    fs.mkdirSync(peerRoot);
    const a = randomBytes(32).toString("base64url");
    const b = randomBytes(32).toString("base64url");
    const nodeToken = randomBytes(32).toString("base64url");
    const bearer = (value) => ({ Authorization: "Bearer " + value });
    const peers = { "peer-a": { peerToken: a, tags: ["qa", "desk"] }, "peer-b": { peerToken: b } };
    const net = testNetwork(t);
    const relay = await net.listen(startRelayServer, createRelayServer, { ...account, bridgeToken, peers, basePath });
    const relayConfig = { relay: relay.url + basePath + "/", bridgeToken };
    const base = relay.url + basePath;
    let primary, replacement, bridge, node, ui, openFile;
    t.after(async () => {
      openFile?.req.destroy();
      await primary?.stop();
      await replacement?.stop();
      await bridge?.stop();
      net.close();
      await Promise.all([relay.stop(), node?.stop(), ui?.stop()]);
    });
    writeJson(path.join(home, "mesh.json"), {
      self: "controller", mode: "lan",
      peers: { disallowedLegacy: { url: "http://legacy.invalid" } },
      modes: {
        lan: { peers: { "peer-a": { url: "http://lan.invalid", token: nodeToken } } },
        tailscale: { peers: { "peer-a": { url: "http://tailscale.invalid", token: nodeToken } } },
      },
    });
    t.mock.method(globalThis, "fetch", () => assert.fail("Relay mode used direct peer transport"));

    const req = (route, options) => net.request(base + route, options);
    const discovery = async () => (await req("/_bridge/peers", { headers: bridgeAuth })).json().peers;
    const browser = sessionHeaders(await req("/auth/login", postJson(account)));
    assert.deepEqual(await discovery(), [
      { id: "peer-a", tags: ["qa", "desk"], online: false }, { id: "peer-b", tags: [], online: false },
    ]);
    const routes = [
      ["/_bridge/connect", bridgeAuth], ["/_bridge/" + randomUUID() + "/ping", bridgeAuth],
      ["/_bridge/peers", bridgeAuth], ["/_bridge/peers/peer-a/health", bridgeAuth],
      ["/_peer/peer-a/connect", bearer(a)], ["/_peer/peer-a/" + randomUUID() + "/ping", bearer(a)],
      ["/_peer/peer-b/connect", bearer(b)], ["/_peer/peer-b/" + randomUUID() + "/ping", bearer(b)],
      ["/api/nodes", browser], ["/", browser], ["/login", browser], ["/auth/logout", browser],
    ];
    for (const [route, good] of routes) {
      for (const supplied of [browser, bridgeAuth, bearer(a), bearer(b)]) {
        if (JSON.stringify(supplied) === JSON.stringify(good)) continue;
        const method = route.endsWith("/ping") || route === "/auth/logout" ? "POST" : "GET";
        assert.equal((await req(route, { method, headers: supplied })).status, 401, route);
      }
    }
    for (const headers of [{}, browser, bridgeAuth, bearer(a), bearer(b)]) {
      assert.deepEqual((await req("/healthz", { headers })).json(), { ok: true, bridgeConnected: false });
    }
    assert.equal((await req("/api/nodes", { headers: { ...browser, ...bridgeAuth } })).status, 401);
    const peerB = net.open(base + "/_peer/peer-b/connect", { headers: {
      ...bearer(b), "X-DuoShip-Bridge-Instance": randomUUID(),
    } });
    try {
      const control = await peerB.incoming;
      assert.equal(control.statusCode, 200);
      let text = "";
      for await (const chunk of control.iterator({ destroyOnReturn: false })) {
        text += chunk;
        if (text.includes("\n")) break;
      }
      const { session } = JSON.parse(text.split("\n", 1)[0]);
      const ping = "/_peer/peer-b/" + session + "/ping";
      assert.equal((await req(ping, { method: "POST", headers: bearer(b) })).status, 204);
      for (const headers of [browser, bridgeAuth, bearer(a)]) {
        assert.equal((await req(ping, { method: "POST", headers })).status, 401);
      }
      assert.equal((await discovery())[1].online, true);
    } finally {
      peerB.req.destroy();
      await until(async () => !(await discovery())[1].online);
    }

    const worker = path.join(root, "qa-worker.mjs");
    fs.writeFileSync(worker, [
      'import fs from "node:fs";',
      'const prompt = fs.readFileSync(0, "utf8").trim();',
      'console.log(JSON.stringify({ type: "thread.started", thread_id: process.argv[2] || "fixture-session" }));',
      'if (prompt === "hold") setInterval(() => {}, 1000);',
      'else console.log(JSON.stringify({ type: "turn.completed", message: prompt + ":" + (process.argv[2] || "initial") }));',
    ].join("\n"));
    writeJson(path.join(peerRoot, ".duoship", "project.json"), {
      adapters: { worker: { command: process.execPath, args: [worker], resumeArgs: [worker, "{session_id}"] } },
    });
    node = await net.listen(startPeerNodeServer, createPeerNodeServer, {
      mode: "relay", token: nodeToken, projectRoot: peerRoot, defaultAdapter: "worker",
      defaultModel: "health-fixture", stateDir: path.join(root, "node-jobs"),
    });
    // 保留实际节点处理器，单独放一个可控制的流来验证首块到达和取消传播。
    const handler = node.server.listeners("request")[0];
    node.server.removeListener("request", handler);
    const seen = [];
    let fileClosed = false;
    const stalledFile = "/artifacts/peer-qa/target/stalled.bin";
    const tooLarge = "/artifacts/peer-qa/target/chunked.bin";
    node.server.on("request", (request, res) => {
      seen.push({ url: request.url, headers: request.headers });
      if (request.url === stalledFile) {
        res.once("close", () => { fileClosed = true; });
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        return res.write("first chunk");
      }
      if (request.url === tooLarge) {
        return Readable.from(function* () {
          for (let i = 0; i < 26; i += 1) yield Buffer.alloc(1024 * 1024);
        }()).pipe(res);
      }
      return handler(request, res);
    });
    const controlStreams = [];
    relay.server.prependListener("request", (request, res) => {
      if (request.url === basePath + "/_peer/peer-a/connect") controlStreams.push(res);
    });
    const connect = (onStatus) => startPeerBridge({
      relay: relayConfig.relay, peerId: "peer-a", peerToken: a, target: node.url, nodeToken, onStatus,
    });
    const statuses = [];
    primary = connect((status) => statuses.push(status));
    await until(() => statuses.includes("connected"));
    const client = createMeshClient(controllerRoot, { mode: "relay", relayConfig });
    let listing = await client.listNodes();
    assert.equal(listing.mode, "relay");
    assert.deepEqual(listing.nodes.map(({ id, online }) => [id, online]), [["controller", true], ["peer-a", true], ["peer-b", false]]);
    const live = listing.nodes[1];
    assert.deepEqual(live.tags, ["qa", "desk"]);
    assert.equal(live.platform, process.platform);
    assert.equal(live.arch, process.arch);
    assert.equal(live.defaultAdapter, "worker");
    assert.equal(live.defaultModel, "health-fixture");
    assert.equal(live.busy, false);
    assert.equal(live.queueLength, 0);
    assert.ok(live.aiClis.codex);
    assert.ok(Array.isArray(live.vmRuntimes));
    assert.ok(Array.isArray(live.vms));

    ui = await net.listen(startUiServer, createUiServer, { mode: "relay", relayConfig, projectRoot: controllerRoot });
    bridge = startBridge({ ...relayConfig, target: ui.url });
    await until(async () => (await req("/healthz")).json().bridgeConnected);
    const uiNodes = (await req("/api/nodes", { headers: browser })).json();
    assert.equal(uiNodes.mode, "relay");
    assert.deepEqual(uiNodes.nodes.map(({ id, online }) => [id, online]), listing.nodes.map(({ id, online }) => [id, online]));
    for (const value of [password, bridgeToken, a, b, nodeToken]) {
      assert.ok(!JSON.stringify(uiNodes).includes(value));
    }

    const peerEndpoint = "/_bridge/peers/peer-a";
    const getPeer = (route, options = {}) => req(peerEndpoint + route, { ...options, headers: { ...bridgeAuth, ...options.headers } });
    const callsBefore = seen.length;
    for (const [route, method] of [["/health", "POST"], ["/api/state", "GET"], ["/jobs/%2Felse", "GET"],
      ["/artifacts/x/y/file%5cname", "GET"], ["/captures/x/%2e%2e%2Fhidden", "GET"], ["/health?token=bad", "GET"]]) {
      assert.equal((await getPeer(route, { method })).status, 404, route);
    }
    assert.equal(seen.length, callsBefore);
    assert.equal((await getPeer("/health", { headers: {
      Cookie: browser.Cookie, Connection: "range,x-duoship-project", Range: "bytes=0-7", "X-DuoShip-Project": "irrelevant",
    } })).status, 200);
    const local = seen.at(-1).headers;
    assert.equal(local.authorization, bearer(nodeToken).Authorization);
    for (const field of ["cookie", "range", "x-duoship-project"]) assert.equal(local[field], undefined);

    const work = (prompt) => client.startJob({ target: "peer-a", adapter: "worker", prompt, waitSeconds: 0 });
    const job = await work("first");
    assert.equal((await client.waitJob(job.jobId, 5)).lastMessage, "first:initial");
    const reply = await client.replyJob(job.jobId, { prompt: "second", waitSeconds: 5 });
    assert.equal(reply.lastMessage, "second:fixture-session");
    assert.equal(reply.status, "completed");
    const hold = await work("hold");
    try {
      const queued = await work("queued");
      listing = await client.listNodes();
      assert.equal(listing.nodes[1].busy, true);
      assert.equal(listing.nodes[1].queueLength, 1);
      assert.equal((await client.cancelJob(queued.jobId)).status, "canceled");
      await client.cancelJob(hold.jobId);
      assert.equal((await client.waitJob(hold.jobId, 5)).status, "canceled");
    } finally {
      const current = node.runner.list().find(({ jobId }) => hold.jobId.endsWith("__" + jobId));
      if (current && ["running", "queued"].includes(current.status)) node.runner.cancel(current.jobId);
    }

    const qa = path.join(peerRoot, ".duoship", "artifacts", "peer-qa", "target");
    fs.mkdirSync(qa, { recursive: true });
    const run = { taskId: "peer-qa", targetId: "target", cases: [
      { id: "live", title: "Relay QA", status: "pass", screenshots: ["shot.png"] },
    ] };
    const runFile = path.join(qa, "run-result.json");
    writeJson(runFile, run);
    fs.writeFileSync(path.join(qa, "shot.png"), "QA screenshot payload");
    const oversized = path.join(qa, "oversized.bin");
    fs.closeSync(fs.openSync(oversized, "w"));
    fs.truncateSync(oversized, MAX_REMOTE_ARTIFACT_BYTES + 1);
    assert.equal((await net.request(node.url + "/artifacts/peer-qa/target/oversized.bin", { headers: bearer(nodeToken) })).status, 413);
    assert.equal((await getPeer("/artifacts/peer-qa/target/oversized.bin")).status, 413);
    assert.ok((await getPeer("/artifacts/peer-qa/target")).json().files.includes("shot.png"));
    await client.pullRemoteArtifacts("peer-a", "peer-qa", "target");
    const installed = path.join(controllerRoot, ".duoship", "artifacts", "peer-qa", "target");
    assert.equal(fs.readFileSync(path.join(installed, "shot.png"), "utf8"), "QA screenshot payload");
    writeJson(runFile, { ...run, cases: [{ ...run.cases[0], screenshots: ["chunked.bin"] }] });
    await assert.rejects(client.pullRemoteArtifacts("peer-a", "peer-qa", "target"));
    assert.deepEqual(fs.readdirSync(path.join(home, "tmp-pull")), []);
    assert.equal(fs.readFileSync(path.join(installed, "shot.png"), "utf8"), "QA screenshot payload");

    const captureId = "peer-capture";
    createBoardTask(controllerRoot, { id: captureId, title: "Relay capture", taskKind: "artifact" });
    const source = resolveArtifactDir(peerRoot, captureId);
    const dest = resolveArtifactDir(controllerRoot, captureId);
    fs.mkdirSync(source, { recursive: true });
    const media = path.join(source, "capture.wav");
    fs.writeFileSync(media, "relay capture");
    if (basePath) fs.truncateSync(media, MAX_REMOTE_ARTIFACT_BYTES + 1024);
    const manifest = registerDeliverables(source, captureId, [{ id: "audio", kind: "audio", path: "capture.wav" }]);
    const received = await client.pullRemoteCapture("peer-a", captureId);
    assert.equal(received.items[0].bytes, manifest.items[0].bytes);
    assert.equal(received.items[0].sha256, manifest.items[0].sha256);
    assert.equal(verifyDeliverablesIntegrity(dest, captureId).manifestSha256, received.manifestSha256);
    const fd = fs.openSync(media, "r+");
    try {
      fs.writeSync(fd, Buffer.from("X"), 0, 1, 0);
    } finally {
      fs.closeSync(fd);
    }
    await assert.rejects(client.pullRemoteCapture("peer-a", captureId), /SHA-256 mismatch/);
    assert.equal(loadDeliverables(dest, captureId).manifestSha256, received.manifestSha256);
    assert.ok(!fs.readdirSync(dest).some((name) => name.startsWith(".capture-")));

    if (basePath) {
      fs.truncateSync(media, MAX_CAPTURE_FILE_BYTES + 1);
      const capPath = "/captures/" + captureId + "/";
      assert.equal((await getPeer(capPath + "capture.wav")).status, 413);
      const overTotal = { ...manifest, items: Array.from({ length: 3 }, (_, i) => ({
        ...manifest.items[0], id: "audio-" + i, path: "audio-" + i + ".wav", bytes: MAX_CAPTURE_FILE_BYTES,
      })) };
      overTotal.manifestSha256 = computeManifestDigest(overTotal);
      writeJson(path.join(source, "deliverables.json"), overTotal);
      assert.equal((await getPeer(capPath + "deliverables.json")).status, 413);
    }

    openFile = net.open(base + peerEndpoint + stalledFile, { headers: bridgeAuth });
    const incoming = await openFile.incoming;
    incoming.on("error", () => {});
    const firstChunk = await new Promise((resolve) => incoming.once("data", resolve));
    assert.equal(firstChunk.toString(), "first chunk");
    assert.equal(fileClosed, false);
    openFile.req.destroy();
    await until(() => fileClosed);

    const currentControl = controlStreams.at(-1);
    currentControl.destroy();
    await until(async () => !(await discovery())[0].online, 200);
    const count = seen.length;
    const offline = await client.listNodes();
    assert.equal(offline.nodes[1].online, false);
    assert.equal(seen.length, count);
    await until(() => statuses.filter((status) => status === "connected").length === 2);
    assert.equal((await client.listNodes()).nodes[1].online, true);

    const replacementStatuses = [];
    replacement = connect((status) => replacementStatuses.push(status));
    await until(() => replacementStatuses.includes("connected"));
    await until(() => statuses.includes("replaced"));
    assert.equal((await client.listNodes()).nodes[1].online, true);
    await replacement.stop();
    await until(async () => !(await discovery())[0].online);
    assert.equal((await client.listNodes()).nodes[1].online, false);
    assert.deepEqual((await req("/healthz")).json(), { ok: true, bridgeConnected: true });
    const unavailable = createMeshClient(controllerRoot, { mode: "relay", relayConfig: { ...relayConfig, bridgeToken: a } });
    const isolated = await unavailable.listNodes();
    assert.deepEqual(isolated.nodes.map(({ id }) => id), ["controller"]);
    assert.equal(isolated.transport.code, "relay_unreachable");
  });
}
