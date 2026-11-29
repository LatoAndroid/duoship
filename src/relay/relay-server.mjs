import http from "node:http";
import { getDuoShipVersion } from "../core/config.mjs";
import { MAX_CAPTURE_FILE_BYTES } from "../core/deliverables.mjs";
import { MAX_CAPTURE_MANIFEST_BYTES, MAX_REMOTE_ARTIFACT_BYTES } from "../mesh/file-transfer.mjs";
import { createAccountVerifier } from "./account.mjs";
import { bearerToken, checkBridgeToken, tokenMatches, relayEndpoint } from "./config.mjs";
import { loginPage, offlinePage, sendPage } from "./pages.mjs";
import { BodyLimitError, HTTP_METHODS, MUTATIONS, normalizeBasePath, peerRequestPath, readBody, readRelayJson, requestUrl } from "./protocol.mjs";
import { createLoginLimiter, createSessions, isSameOrigin, isSecure } from "./session.mjs";
import { createDeviceRegistry } from "./device-registry.mjs";
import { callHubPeer, createHub } from "./hub.mjs";
import { createTunnel, RELAY_SOCKET_TIMEOUT_MS } from "./tunnel.mjs";

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function redirect(res, status, path) {
  res.writeHead(status, { Location: path });
  res.end();
}

function isApi(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

const PEER_RESPONSE_LIMITS = {
  artifacts: MAX_REMOTE_ARTIFACT_BYTES, captures: MAX_CAPTURE_FILE_BYTES, manifest: MAX_CAPTURE_MANIFEST_BYTES,
};

export function createRelayServer({
  username, password, passwordHash, bridgeToken, peers, basePath = "", trustProxy = false,
  proxyMode = false, hubDir, configFile, publicUrl,
} = {}) {
  if (bridgeToken !== undefined || proxyMode) checkBridgeToken(bridgeToken);
  const verifyAccount = createAccountVerifier({ username, password, passwordHash, bridgeToken });
  basePath = normalizeBasePath(basePath);
  if (publicUrl !== undefined && relayEndpoint(publicUrl).basePath !== basePath) {
    throw new Error("The public relay URL must use the configured base path.");
  }
  const sessions = createSessions(basePath, trustProxy === true);
  const limiter = createLoginLimiter(trustProxy === true);
  const joinLimiter = createLoginLimiter(trustProxy === true);
  const devices = createDeviceRegistry({ bridgeToken, password, passwordHash, peers, configFile, sendJson,
    onChange: () => hub?.nodesChanged(),
  });
  const peerCall = (...args) => callHubPeer(devices, ...args);
  const hub = proxyMode ? null : createHub({ hubDir, sendJson, peerCall, devices: async () => {
    const nodes = await Promise.all(devices.list().map(async (device) => {
      if (!device.online) return device;
      try {
        const health = await peerCall(device.id, "GET", "/health", { timeoutMs: 1800 });
        const platform = ["darwin", "win32", "linux", "freebsd"].includes(health.platform) ? health.platform : "";
        const arch = ["arm64", "x64", "ia32", "arm", "riscv64"].includes(health.arch) ? health.arch : "";
        const defaultSandbox = ["read-only", "workspace-write", "danger-full-access"].includes(health.defaultSandbox)
          ? health.defaultSandbox : "";
        const duoshipVersion = typeof health.duoshipVersion === "string" && /^[a-zA-Z0-9._+-]{1,40}$/.test(health.duoshipVersion)
          ? health.duoshipVersion : "";
        return { ...device, platform, arch, busy: health.busy === true,
          queueLength: Number.isSafeInteger(health.queueLength) ? health.queueLength : 0,
          ...(defaultSandbox ? { defaultSandbox } : {}),
          ...(duoshipVersion ? { duoshipVersion } : {}) };
      } catch {
        return devices.list().find(({ id }) => id === device.id) || null;
      }
    }));
    return { self: "", mode: "relay", hub: true, duoshipVersion: getDuoShipVersion(), nodes: nodes.filter(Boolean) };
  } });

  function inviteUrl(req) {
    if (publicUrl) return publicUrl;
    const host = (trustProxy && req.headers["x-forwarded-host"]) || req.headers.host;
    if (typeof host !== "string" || !/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F\d:.]+\])(?::\d+)?$/.test(host)) return undefined;
    const candidate = `${isSecure(req, trustProxy) ? "https" : "http"}://${host}${basePath}`;
    try {
      relayEndpoint(candidate);
      return candidate;
    } catch {
      return undefined;
    }
  }

  async function invite(req, res) {
    const result = devices.invite(await readRelayJson(req, 16 * 1024));
    return sendJson(res, 201, { ...result, relay: inviteUrl(req) });
  }

  const tunnel = createTunnel({ sendJson, offline(req, res, pathname) {
    if (req.method === "GET" && pathname === "/") {
      res.setHeader("Retry-After", "3");
      return sendPage(res, 503, offlinePage(basePath));
    }
    return sendJson(res, 503, { error: "Workbench host offline", bridgeConnected: false });
  } });

  async function login(req, res) {
    const contentType = req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    const json = contentType === "application/json";
    const loginError = (status, error, username) => json
      ? sendJson(res, status, { error }) : sendPage(res, status, loginPage(basePath, status, username));
    const retryAfter = limiter.attempt(req);
    if (retryAfter) {
      res.setHeader("Retry-After", String(retryAfter));
      return loginError(429, "Too many login attempts");
    }
    let credentials;
    const timeout = setTimeout(() => req.destroy(), 30_000);
    try {
      const body = (await readBody(req, 16 * 1024)).toString("utf8");
      if (json) credentials = JSON.parse(body);
      if (contentType === "application/x-www-form-urlencoded") {
        const form = new URLSearchParams(body);
        credentials = { username: form.get("username"), password: form.get("password") };
      }
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof BodyLimitError) {
        res.setHeader("Connection", "close");
        return loginError(413, "Payload too large");
      }
      if (req.headers.authorization) return loginError(401, "Incorrect username or password");
      return loginError(400, "Invalid login request");
    } finally {
      clearTimeout(timeout);
    }
    const { username, password } = credentials ?? {};
    if (typeof username !== "string" || typeof password !== "string") {
      return req.headers.authorization ? loginError(401, "Incorrect username or password") :
        loginError(400, "Enter your username and password", username);
    }
    if (!verifyAccount(username, password) || req.headers.authorization || tokenMatches(password, bridgeToken) || devices.identify(password)) {
      return loginError(401, "Incorrect username or password", username);
    }
    limiter.reset(req);
    const previous = sessions.read(req);
    if (previous) {
      sessions.clear(req, previous);
      tunnel.endSession(previous);
      hub?.endSession(previous);
    }
    res.setHeader("Set-Cookie", sessions.issue(req));
    if (json) return sendJson(res, 200, { ok: true });
    return redirect(res, 303, basePath + "/");
  }

  async function route(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("X-DuoShip-Relay", "1");
    const url = requestUrl(req.url);
    if (!url) return sendJson(res, 400, { error: "Invalid request path" });
    if (basePath && url.pathname === basePath && req.method === "GET") {
      if (req.headers.authorization && (!proxyMode || !sessions.read(req) || tokenMatches(bearerToken(req), bridgeToken) || devices.identify(bearerToken(req)) || devices.isRevoked(bearerToken(req)))) {
        return sendJson(res, 401, { error: "Unauthorized" });
      }
      return redirect(res, 302, basePath + "/" + url.search);
    }
    if (!url.pathname.startsWith(basePath + "/")) return sendJson(res, 404, { error: "Not found" });
    const pathname = url.pathname.slice(basePath.length);

    if (pathname === "/_peer/join" && req.method === "POST") {
      if (req.headers.authorization || sessions.read(req)) return sendJson(res, 401, { error: "Use the invitation code to join." });
      const retryAfter = joinLimiter.attempt(req);
      if (retryAfter) {
        res.setHeader("Retry-After", String(retryAfter));
        return sendJson(res, 429, { error: "Too many join attempts. Try again later." });
      }
      const result = devices.redeem((await readRelayJson(req, 16 * 1024)).code);
      joinLimiter.reset(req);
      return sendJson(res, 200, result);
    }
    if (pathname === "/_peer" || pathname.startsWith("/_peer/")) {
      const [, , id, ...parts] = pathname.split("/");
      const peer = devices.authenticate(id, bearerToken(req));
      if (!peer) return sendJson(res, 401, { error: "Unauthorized" });
      return peer.tunnel.handle(req, res, "/" + parts.join("/"));
    }

    const bridgeRoute = pathname === "/_bridge" || pathname.startsWith("/_bridge/");
    const hubRoute = pathname === "/_hub" || pathname.startsWith("/_hub/");
    if (bridgeRoute || hubRoute) {
      const token = bearerToken(req);
      const bridge = tokenMatches(token, bridgeToken);
      const deviceId = hubRoute && devices.identify(token);
      if (!bridge && !deviceId) return sendJson(res, 401, { error: "Unauthorized" });
      const scope = bridgeRoute ? "/_bridge" : "/_hub";
      if (pathname === scope + "/invites" && req.method === "POST") return invite(req, res);
      if (pathname === scope + "/peers" && req.method === "GET") {
        return sendJson(res, 200, { peers: devices.list() });
      }
      if (pathname.startsWith(scope + "/peers/")) {
        const [, , , id, ...parts] = pathname.split("/");
        if (!parts.length && req.method === "DELETE") return sendJson(res, 200, devices.remove(id));
        const peer = devices.get(id);
        const subpath = "/" + parts.join("/");
        const resource = peerRequestPath(req.method, subpath + url.search);
        if (!peer || !resource) return sendJson(res, 404, { error: "Peer or operation not found" });
        return peer.tunnel.forward(req, res, url, subpath, { responseLimit: PEER_RESPONSE_LIMITS[resource] });
      }
      if (bridgeRoute && proxyMode) return tunnel.handle(req, res, pathname.slice(scope.length));
      if (hubRoute && hub) return hub.handle(req, res, { pathname, url, owner: token, actor: deviceId || "bridge" });
      return sendJson(res, 404, { error: "This operation is unavailable in the current relay mode." });
    }

    if (req.method === "GET" && pathname === "/healthz") {
      return sendJson(res, 200, proxyMode ? { ok: true, bridgeConnected: tunnel.connected } : { ok: true, mode: "hub" });
    }
    const signIn = req.method === "POST" && pathname === "/auth/login";
    const signOut = req.method === "POST" && pathname === "/auth/logout";
    const session = sessions.read(req);
    if (!signIn && req.headers.authorization && (!proxyMode || !session ||
        tokenMatches(bearerToken(req), bridgeToken) || devices.identify(bearerToken(req)) || devices.isRevoked(bearerToken(req)))) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    if (req.method === "GET" && pathname === "/login") return sendPage(res, 200, loginPage(basePath));
    if (!signIn && !signOut && !session) {
      if (req.method === "GET" && pathname === "/") return redirect(res, 302, basePath + "/login");
      return sendJson(res, 401, { error: "Unauthorized" });
    }
    if (MUTATIONS.has(req.method) && !isSameOrigin(req, trustProxy === true)) {
      return sendJson(res, 403, { error: "Cross-origin request rejected" });
    }
    if (signIn) return login(req, res);
    if (signOut) {
      res.setHeader("Set-Cookie", sessions.clear(req, session));
      tunnel.endSession(session);
      hub?.endSession(session);
      if (req.headers.accept?.includes("application/json")) return sendJson(res, 200, { ok: true });
      return redirect(res, 303, basePath + "/login");
    }
    if (!HTTP_METHODS.has(req.method) || (!isApi(pathname) && MUTATIONS.has(req.method))) {
      return sendJson(res, 405, { error: "Method not allowed" });
    }
    if (pathname === "/healthz" || pathname === "/login" || pathname === "/auth" || pathname.startsWith("/auth/")) {
      return sendJson(res, 404, { error: "Not found" });
    }
    if (hub) {
      if (pathname === "/api/nodes/invite" && req.method === "POST") return invite(req, res);
      const node = pathname.match(/^\/api\/nodes\/([^/]+)$/);
      if (node && req.method === "DELETE") return sendJson(res, 200, devices.remove(node[1]));
      const nodeDiag = pathname.match(/^\/api\/nodes\/([^/]+)\/(doctor|logs)$/);
      if (nodeDiag && req.method === "GET") {
        const peerId = decodeURIComponent(nodeDiag[1]);
        const kind = nodeDiag[2];
        const linesParam = kind === "logs" && url.searchParams.get("lines");
        const safeLines = linesParam ? Math.max(1, Math.min(400, Number.parseInt(linesParam, 10) || 120)) : null;
        const endpoint = kind === "logs" && safeLines ? `/logs?lines=${safeLines}` : `/${kind}`;
        return sendJson(res, 200, await peerCall(peerId, "GET", endpoint, { timeoutMs: 15_000 }));
      }
      const nodeOps = pathname.match(/^\/api\/nodes\/([^/]+)\/ops\/(restart|update)$/);
      if (nodeOps && req.method === "POST") {
        const peerId = decodeURIComponent(nodeOps[1]);
        const action = nodeOps[2];
        const body = await readRelayJson(req, 16 * 1024);
        return sendJson(res, 200, await peerCall(peerId, "POST", `/ops/${action}`, {
          body,
          timeoutMs: action === "update" ? 75_000 : 15_000,
        }));
      }
      return hub.handle(req, res, { pathname, url, session });
    }
    return tunnel.forward(req, res, url, pathname, { session });
  }

  // 中继的响应上传可以持续数小时。请求头和空闲连接仍有独立超时。
  const server = http.createServer({ requestTimeout: 0, headersTimeout: 15_000 }, (req, res) => {
    route(req, res).catch((error) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      sendJson(res, error.status || 500, { error: error.status ? error.message : "Relay request failed" });
    });
  });
  server.timeout = RELAY_SOCKET_TIMEOUT_MS;

  return {
    server,
    async stop() {
      tunnel.close();
      devices.close();
      await hub?.stop();
      if (server.listening) {
        await new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        });
      }
    },
  };
}

export async function startRelayServer({ host = "127.0.0.1", port = 4620, ...options } = {}) {
  const relay = createRelayServer(options);
  try {
    await new Promise((resolve, reject) => {
      relay.server.once("error", reject);
      relay.server.listen(port, host, () => {
        relay.server.removeListener("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await relay.stop();
    throw error;
  }
  return { ...relay, host, port: relay.server.address().port };
}
