import http from "node:http";
import https from "node:https";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { bridgeEndpoints, checkBridgeToken, checkPeerToken, tokenMatches } from "./config.mjs";
import { exchange } from "./http.mjs";
import { HTTP_METHODS, IDLE_TIMEOUT_MS, REQUEST_LIMIT, TUNNEL_ID, isPeerId, peerRequestPath, requestHeaders, requestUrl, responseHeaders } from "./protocol.mjs";

// 中继结束浏览器响应后，桥接可能仍在等待另一条连接的上传回执。
const MAX_ACTIVE_JOBS = 128;

async function* controlMessages(stream) {
  let buffer = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) !== -1) {
      if (end > 64 * 1024) throw new Error("Bridge control message too large");
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      yield JSON.parse(line);
    }
    if (buffer.length > 64 * 1024) throw new Error("Bridge control message too large");
  }
}

export function startBridge({
  relay, bridgeToken, target = "http://127.0.0.1:4610", onStatus = () => {},
} = {}) {
  checkBridgeToken(bridgeToken);
  return startOutboundTunnel({ relay, target, onStatus, pathPrefix: "/_bridge", token: bridgeToken });
}

export function startPeerBridge({ relay, peerId, peerToken, target, nodeToken, onStatus } = {}) {
  if (!isPeerId(peerId)) throw new Error("Invalid peer ID.");
  checkPeerToken(peerToken);
  if (typeof nodeToken !== "string" || !nodeToken || /[^\x21-\x7e]/.test(nodeToken)) {
    throw new Error("A local node token is required.");
  }
  if (tokenMatches(nodeToken, peerToken)) throw new Error("Use a separate local node token.");
  return startOutboundTunnel({ relay, target, onStatus, pathPrefix: `/_peer/${peerId}`, token: peerToken, nodeToken });
}

function startOutboundTunnel({ relay, target, onStatus = () => {}, pathPrefix, token, nodeToken }) {
  const { relay: remoteUrl, target: localUrl, basePath } = bridgeEndpoints(relay, target);
  const RelayAgent = remoteUrl.protocol === "https:" ? https.Agent : http.Agent;
  const remoteAgent = new RelayAgent({ keepAlive: true, maxFreeSockets: 4 });
  const localAgent = new http.Agent({ keepAlive: true, maxFreeSockets: 4 });
  const lifetime = new AbortController();
  const instance = randomUUID();
  let hasConnected = false;
  let lastStatus;
  let backoff = 250;

  function report(status) {
    if (status === lastStatus) return;
    lastStatus = status;
    onStatus(status);
  }

  function remote(path, { headers, ...options }, input) {
    const url = new URL(basePath + pathPrefix + "/" + path, remoteUrl);
    return exchange(url, {
      ...options, agent: remoteAgent, headers: { ...headers, Authorization: `Bearer ${token}` },
    }, input);
  }

  async function proxy(job, session, signal) {
    const endpoint = `${session}/${job.id}`;
    const headers = requestHeaders(job.headers || {});
    if (nodeToken) headers.authorization = `Bearer ${nodeToken}`;
    let result;
    let input;
    try {
      if (job.bodyLength) {
        input = await remote(endpoint + "/body", { signal });
        if (input.statusCode !== 200 || Number(input.headers["content-length"]) !== job.bodyLength) {
          input.destroy();
          throw new Error("Bridge request body unavailable");
        }
        headers["content-length"] = String(job.bodyLength);
      }
      // URL 的连接地址始终取自本机配置，代理请求只提供路径和允许的请求头。
      const response = await exchange(localUrl, {
        path: job.path, method: job.method, agent: localAgent, headers, signal,
      }, input);
      result = { status: response.statusCode, headers: responseHeaders(response.headers), stream: response };
    } catch {
      input?.destroy();
      if (signal.aborted) return;
      const body = JSON.stringify({ error: nodeToken ? "Local peer node is unavailable" : "Local Workbench is unavailable" });
      result = {
        status: 502, headers: { "content-type": "application/json; charset=utf-8", "content-length": String(Buffer.byteLength(body)) },
        stream: Readable.from([body]),
      };
    }
    try {
      const reply = await remote(endpoint + "/response", {
        method: "POST", signal,
        headers: { "X-DuoShip-Response": Buffer.from(JSON.stringify([result.status, result.headers])).toString("base64url") },
      }, result.stream);
      reply.resume();
      if (reply.statusCode !== 204 && reply.statusCode !== 404) throw new Error("Bridge response rejected");
    } finally {
      result.stream.destroy();
    }
  }

  async function connect() {
    const connection = new AbortController();
    const abort = () => connection.abort();
    lifetime.signal.addEventListener("abort", abort, { once: true });
    const jobs = new Map();
    const draining = new Set();
    let timeout;
    const armTimeout = () => {
      clearTimeout(timeout);
      timeout = setTimeout(abort, IDLE_TIMEOUT_MS);
    };
    armTimeout();
    try {
      const stream = await remote("connect", {
        signal: connection.signal,
        headers: { "X-DuoShip-Bridge-Instance": instance, "X-DuoShip-Bridge-Resume": hasConnected ? "1" : "0" },
      });
      if (stream.statusCode !== 200) {
        stream.destroy();
        if (stream.statusCode === 409) report("replaced");
        return;
      }
      let session;
      for await (const message of controlMessages(stream)) {
        armTimeout();
        if (!session && message.type === "ready" && TUNNEL_ID.test(message.session)) {
          session = message.session;
          hasConnected = true;
          backoff = 250;
          report("connected");
          continue;
        }
        if (!session) throw new Error("Bridge session was not established");
        if (message.type === "ping") {
          const reply = await remote(`${session}/ping`, { method: "POST", signal: connection.signal });
          reply.resume();
          if (reply.statusCode !== 204) throw new Error("Bridge heartbeat rejected");
        } else if (message.type === "cancel") {
          const job = jobs.get(message.id);
          if (!job) continue;
          jobs.delete(message.id);
          draining.add(job);
          job.controller.abort();
        } else if (message.type === "request") {
          const validPath = nodeToken ? peerRequestPath(message.method, message.path)
            : requestUrl(message.path) && HTTP_METHODS.has(message.method);
          if (!TUNNEL_ID.test(message.id) || !validPath ||
              !Number.isInteger(message.bodyLength) || message.bodyLength < 0 || message.bodyLength > REQUEST_LIMIT ||
              jobs.size >= MAX_ACTIVE_JOBS || jobs.has(message.id)) {
            throw new Error("Invalid bridge request");
          }
          const controller = new AbortController();
          const task = proxy(message, session, controller.signal)
            // 浏览器取消时，响应上传和控制消息可能经不同连接到达。
            .catch(() => controller.abort())
            .finally(() => {
              if (!draining.delete(job)) jobs.delete(message.id);
            });
          const job = { controller, task };
          jobs.set(message.id, job);
        }
      }
    } finally {
      abort();
      lifetime.signal.removeEventListener("abort", abort);
      clearTimeout(timeout);
      const running = [...jobs.values(), ...draining];
      for (const { controller } of jobs.values()) controller.abort();
      await Promise.all(running.map(({ task }) => task));
    }
  }

  async function run() {
    while (!lifetime.signal.aborted) {
      try {
        await connect();
      } catch {
        // 丢弃旧会话的所有请求。重连后仅处理新请求，避免重放写操作。
      }
      if (lifetime.signal.aborted || lastStatus === "replaced") break;
      report("reconnecting");
      const jitter = Math.floor(Math.random() * backoff / 4);
      await delay(backoff + jitter, undefined, { signal: lifetime.signal }).catch(() => {});
      backoff = Math.min(backoff * 2, 10_000);
    }
  }

  const running = run().finally(() => {
    remoteAgent.destroy();
    localAgent.destroy();
  });
  return {
    async stop() {
      lifetime.abort();
      await running;
    },
  };
}
