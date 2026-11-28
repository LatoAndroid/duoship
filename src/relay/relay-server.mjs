import http from "node:http";
import { createAccountVerifier } from "./account.mjs";
import { bearerToken, checkBridgeToken, tokenMatches } from "./config.mjs";
import { loginPage, offlinePage, sendPage } from "./pages.mjs";
import { BodyLimitError, HTTP_METHODS, MUTATIONS, normalizeBasePath, readBody, requestUrl } from "./protocol.mjs";
import { createLoginLimiter, createSessions, isSameOrigin } from "./session.mjs";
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

export function createRelayServer({ username, password, passwordHash, bridgeToken, basePath = "", trustProxy = false } = {}) {
  checkBridgeToken(bridgeToken);
  const verifyAccount = createAccountVerifier({ username, password, passwordHash, bridgeToken });
  basePath = normalizeBasePath(basePath);
  const sessions = createSessions(basePath, trustProxy === true);
  const limiter = createLoginLimiter(trustProxy === true);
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
      return loginError(400, "Invalid login request");
    } finally {
      clearTimeout(timeout);
    }
    const { username, password } = credentials ?? {};
    if (typeof username !== "string" || typeof password !== "string") {
      return loginError(400, "Enter your username and password", username);
    }
    if (!verifyAccount(username, password)) return loginError(401, "Incorrect username or password", username);
    limiter.reset(req);
    const previous = sessions.read(req);
    if (previous) {
      sessions.clear(req, previous);
      tunnel.endSession(previous);
    }
    res.setHeader("Set-Cookie", sessions.issue(req));
    if (json) return sendJson(res, 200, { ok: true });
    return redirect(res, 303, basePath + "/");
  }

  async function route(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-DuoShip-Relay", "1");
    const url = requestUrl(req.url);
    if (!url) return sendJson(res, 400, { error: "Invalid request path" });
    if (basePath && url.pathname === basePath && req.method === "GET") {
      return redirect(res, 302, basePath + "/" + url.search);
    }
    if (!url.pathname.startsWith(basePath + "/")) return sendJson(res, 404, { error: "Not found" });
    const pathname = url.pathname.slice(basePath.length);

    if (pathname === "/_bridge" || pathname.startsWith("/_bridge/")) {
      if (!tokenMatches(bearerToken(req), bridgeToken)) return sendJson(res, 401, { error: "Unauthorized" });
      return tunnel.handle(req, res, pathname);
    }

    if (req.method === "GET") {
      if (pathname === "/healthz") return sendJson(res, 200, { ok: true, bridgeConnected: tunnel.connected });
      if (pathname === "/login") return sendPage(res, 200, loginPage(basePath));
    }

    const signIn = req.method === "POST" && pathname === "/auth/login";
    const signOut = req.method === "POST" && pathname === "/auth/logout";
    const session = sessions.read(req);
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
      if (req.headers.accept?.includes("application/json")) return sendJson(res, 200, { ok: true });
      return redirect(res, 303, basePath + "/login");
    }
    if (!HTTP_METHODS.has(req.method) || (!isApi(pathname) && MUTATIONS.has(req.method))) {
      return sendJson(res, 405, { error: "Method not allowed" });
    }
    if (pathname === "/healthz" || pathname === "/login" || pathname === "/auth" || pathname.startsWith("/auth/")) {
      return sendJson(res, 404, { error: "Not found" });
    }
    return tunnel.forward(req, res, url, pathname, session);
  }

  // 中继的响应上传可以持续数小时。请求头和空闲连接仍有独立超时。
  const server = http.createServer({ requestTimeout: 0, headersTimeout: 15_000 }, (req, res) => {
    route(req, res).catch(() => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      sendJson(res, 500, { error: "Relay request failed" });
    });
  });
  server.timeout = RELAY_SOCKET_TIMEOUT_MS;

  return {
    server,
    async stop() {
      tunnel.close();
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
  await new Promise((resolve, reject) => {
    relay.server.once("error", reject);
    relay.server.listen(port, host, () => {
      relay.server.removeListener("error", reject);
      resolve();
    });
  });
  return { ...relay, host, port: relay.server.address().port };
}
