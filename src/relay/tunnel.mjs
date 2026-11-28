import { randomUUID } from "node:crypto";
import { validateHeaderName, validateHeaderValue } from "node:http";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { limitBytes } from "../mesh/file-transfer.mjs";
import {
  BodyLimitError, HEARTBEAT_MS, IDLE_TIMEOUT_MS, TUNNEL_ID, readBody, requestHeaders, responseHeaders,
} from "./protocol.mjs";

const MAX_PENDING = 64;
const MAX_CONTROL_BACKLOG = 256 * 1024;
const RESPONSE_TIMEOUT_MS = 120_000;
export const RELAY_SOCKET_TIMEOUT_MS = IDLE_TIMEOUT_MS + 15_000;

function decodeResponse(value) {
  if (typeof value !== "string" || value.length > 8192) throw new Error("Invalid response metadata");
  const [status, rawHeaders] = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  if (!Number.isInteger(status) || status < 200 || status > 599 || !rawHeaders || typeof rawHeaders !== "object") {
    throw new Error("Invalid response metadata");
  }
  const headers = responseHeaders(rawHeaders);
  for (const [name, header] of Object.entries(headers)) {
    validateHeaderName(name);
    validateHeaderValue(name, header);
  }
  return { status, headers };
}

export function createTunnel({ sendJson, offline, label = "Workbench", onPresence = () => {} }) {
  let active = null;
  let owner;
  const replaced = new Set();
  const pending = new Map();

  function remove(job, cancel) {
    if (!pending.delete(job.id)) return;
    clearTimeout(job.timer);
    job.body = undefined;
    if (cancel) {
      job.upload?.destroy();
      if (job.dispatched) writeControl(job.bridge, { type: "cancel", id: job.id });
    }
  }

  function fail(job, status) {
    remove(job, true);
    const { res, req, pathname } = job;
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    res.setTimeout(RELAY_SOCKET_TIMEOUT_MS);
    if (!req.complete) {
      res.setHeader("Connection", "close");
      req.resume();
    }
    if (status === 503) return offline(req, res, pathname);
    const errors = { 413: "Payload too large", 504: `${label} did not respond`, 502: `${label} response failed` };
    return sendJson(res, status, { error: errors[status] });
  }

  function disconnect(bridge, reason = "disconnected") {
    if (active !== bridge) return;
    active = null;
    clearInterval(bridge.heartbeat);
    bridge.res.destroy();
    for (const job of pending.values()) fail(job, 503);
    onPresence(reason, Date.now());
  }

  function writeControl(bridge, message) {
    if (active !== bridge) return;
    if (bridge.res.destroyed || bridge.res.writableLength > MAX_CONTROL_BACKLOG) return disconnect(bridge);
    bridge.res.write(JSON.stringify(message) + "\n");
  }

  function connect(req, res) {
    const instance = req.headers["x-duoship-bridge-instance"];
    if (!TUNNEL_ID.test(instance)) return sendJson(res, 400, { error: "Invalid bridge instance" });
    if (replaced.has(instance) || (owner && owner !== instance && req.headers["x-duoship-bridge-resume"] === "1")) {
      return sendJson(res, 409, { error: "Bridge was replaced" });
    }
    if (active) disconnect(active, "replaced");
    if (owner && owner !== instance) {
      // 旧实例即使漏收首次 ready，也不能再次夺回已接管的连接。
      if (replaced.size >= MAX_PENDING) replaced.delete(replaced.values().next().value);
      replaced.add(owner);
    }
    // 控制流可重建，进程身份保持稳定，即使上一次握手响应丢失。
    owner = instance;
    const bridge = { id: randomUUID(), res, lastHeartbeat: Date.now() };
    active = bridge;
    onPresence("connected", bridge.lastHeartbeat);
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    res.once("close", () => disconnect(bridge));
    bridge.heartbeat = setInterval(() => {
      if (Date.now() - bridge.lastHeartbeat >= IDLE_TIMEOUT_MS) return disconnect(bridge, "idle_timeout");
      writeControl(bridge, { type: "ping" });
    }, HEARTBEAT_MS);
    writeControl(bridge, { type: "ready", session: bridge.id });
  }

  function acknowledge(res) {
    res.writeHead(204);
    res.end();
  }

  async function handle(req, res, pathname) {
    if (req.method === "GET" && pathname === "/connect") return connect(req, res);
    const [, session, requestId, operation, extra] = pathname.split("/");
    if (extra !== undefined) return sendJson(res, 404, { error: "Unknown bridge operation" });
    if (!active || active.id !== session) return sendJson(res, 404, { error: "Bridge session ended" });
    if (req.method === "POST" && requestId === "ping" && operation === undefined) {
      active.lastHeartbeat = Date.now();
      onPresence("heartbeat", active.lastHeartbeat);
      return acknowledge(res);
    }

    const job = pending.get(requestId);
    if (!job || !job.dispatched || job.bridge !== active) return sendJson(res, 404, { error: "Request ended" });
    if (req.method === "GET" && operation === "body" && job.body) {
      const body = job.body;
      job.body = undefined;
      res.writeHead(200, { "Content-Length": body.length, "Content-Type": "application/octet-stream" });
      return res.end(body);
    }
    if (req.method !== "POST" || operation !== "response" || job.upload) {
      return sendJson(res, 404, { error: "Unknown bridge operation" });
    }

    let upstream;
    try {
      upstream = decodeResponse(req.headers["x-duoship-response"]);
    } catch {
      fail(job, 502);
      return sendJson(res, 400, { error: "Invalid response metadata" });
    }
    const limit = job.responseLimit;
    if (limit !== undefined && Number(upstream.headers["content-length"]) > limit) {
      fail(job, 413);
      req.resume();
      res.setHeader("Connection", "close");
      return sendJson(res, 413, { error: "Payload too large" });
    }
    job.upload = req;
    clearTimeout(job.timer);
    job.res.setTimeout(RELAY_SOCKET_TIMEOUT_MS);
    const streaming = upstream.headers["content-type"]?.startsWith("text/event-stream");
    if (streaming) {
      upstream.headers["cache-control"] = "no-cache";
      upstream.headers["x-accel-buffering"] = "no";
      if (job.session) job.timer = setTimeout(() => fail(job, 502), Math.max(0, job.session.expires - Date.now()));
    }
    if (limit !== undefined) upstream.headers["x-accel-buffering"] = "no";
    job.res.writeHead(upstream.status, upstream.headers);
    try {
      if (limit === undefined) await pipeline(req, job.res);
      else await pipeline(req, limitBytes(limit, "Peer file exceeds byte limit"), job.res);
      acknowledge(res);
    } catch {
      res.destroy();
    }
  }

  async function forward(req, res, url, pathname, { session, responseLimit, timeoutMs = RESPONSE_TIMEOUT_MS } = {}) {
    if (!active) return offline(req, res, pathname);
    if (pending.size >= MAX_PENDING) return sendJson(res, 503, { error: `${label} is busy. Try again shortly.` });

    const job = { id: randomUUID(), bridge: active, req, res, pathname, session, responseLimit, dispatched: false };
    pending.set(job.id, job);
    res.once("close", () => remove(job, !res.writableFinished));
    // 等待上游响应头时，由请求计时器先返回 504，避免连接空闲超时提前关闭。
    res.setTimeout(timeoutMs + 1000);
    job.timer = setTimeout(() => fail(job, 504), timeoutMs);
    let body;
    try {
      body = await readBody(req);
    } catch (error) {
      return fail(job, error instanceof BodyLimitError ? 413 : 502);
    }
    if (!pending.has(job.id)) return;

    const headers = requestHeaders(req.headers);
    if (body.length) job.body = body;
    if (url.searchParams.has("token")) url.searchParams.delete("token");
    job.dispatched = true;
    writeControl(job.bridge, {
      type: "request", id: job.id, path: pathname + url.search, method: req.method, headers, bodyLength: body.length,
    });
  }

  async function requestJson(method, pathname, { body, project, timeoutMs } = {}) {
    const url = new URL(pathname, "http://localhost");
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.headers = { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(project ? { "x-duoship-project": project } : {}) };
    const chunks = [];
    let bytes = 0;
    let status;
    const res = new Writable({ write(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) return done(new Error("Peer response exceeds its byte limit."));
      chunks.push(chunk);
      done();
    } });
    res.setTimeout = () => {};
    res.setHeader = () => {};
    res.writeHead = (value) => { status = value; res.headersSent = true; };
    const response = new Promise((resolve, reject) => {
      res.once("error", reject);
      res.once("close", () => reject(new Error(`${label} connection closed.`)));
      res.once("finish", () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (status >= 400) reject(Object.assign(new Error(data.error || `${label} HTTP ${status}`), { status }));
          else resolve(data);
        } catch (error) {
          reject(error);
        }
      });
    });
    forward(req, res, url, url.pathname, { timeoutMs }).catch((error) => res.destroy(error));
    return response;
  }

  return {
    get connected() { return active !== null; },
    close(reason) { if (active) disconnect(active, reason); },
    endSession(session) {
      if (!session) return;
      for (const job of pending.values()) if (job.session === session) fail(job, 502);
    },
    handle,
    forward,
    requestJson,
  };
}
