import { assertSafeBasename } from "../core/config.mjs";

export const REQUEST_LIMIT = 2 * 1024 * 1024;
export const HEARTBEAT_MS = 15_000;
export const IDLE_TIMEOUT_MS = 45_000;
export const TUNNEL_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
export const MUTATIONS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export { isPeerId } from "../ui/public/identifiers.js";

export function peerRequestPath(method, raw) {
  const url = requestUrl(raw);
  if (!url) return null;
  try {
    const [resource, ...segments] = url.pathname.slice(1).split("/");
    const names = segments.map((part) => assertSafeBasename(decodeURIComponent(part)));
    if (resource === "worktrees" && names.length === 2) {
      if (method === "GET" && names[1] === "diff" && (!url.search || url.search === "?full=1")) return resource;
      if (method === "POST" && ["land", "review"].includes(names[1]) && !url.search) return resource;
    }
    if (resource === "logs" && method === "GET" && !names.length && (!url.search || /^\?lines=\d{1,3}$/.test(url.search))) {
      return resource;
    }
    if (url.search) return null;
    if (resource === "health" && method === "GET" && !names.length) return resource;
    if (resource === "doctor" && method === "GET" && !names.length) return resource;
    if (resource === "ops" && method === "POST" && names.length === 1 && ["restart", "update"].includes(names[0])) {
      return resource;
    }
    if (resource === "jobs") {
      if (method === "GET" && names.length <= 1) return resource;
      if (method === "POST" && (!names.length || (names.length === 2 && ["reply", "cancel"].includes(segments[1])))) return resource;
    }
    if (method === "GET") {
      if (resource === "artifacts" && (names.length === 2 || names.length === 3)) return resource;
      if (resource === "captures" && names.length === 2) return names[1] === "deliverables.json" ? "manifest" : resource;
    }
  } catch {
    return null;
  }
  return null;
}

const REQUEST_HEADERS = [
  "accept", "content-type", "range", "if-range", "last-event-id", "x-duoship-project",
];
const RESPONSE_HEADERS = [
  "content-type", "content-length", "content-encoding", "content-range", "accept-ranges",
  "content-disposition", "content-security-policy", "cross-origin-resource-policy",
];

function selectHeaders(headers, allowed) {
  // Connection 可额外声明逐跳头部，已在允许列表中的名称也要移除。
  const hopByHop = new Set(String(headers.connection || "").toLowerCase().split(",").map((name) => name.trim()));
  return Object.fromEntries(allowed.filter((name) => typeof headers[name] === "string" && !hopByHop.has(name))
    .map((name) => [name, headers[name]]));
}

export const requestHeaders = (headers) => selectHeaders(headers, REQUEST_HEADERS);
export const responseHeaders = (headers) => selectHeaders(headers, RESPONSE_HEADERS);

export function normalizeBasePath(path = "") {
  if (path === "" || path === "/") return "";
  if (typeof path !== "string" || !/^\/?[a-zA-Z0-9._~-]+(?:\/[a-zA-Z0-9._~-]+)*\/?$/.test(path) ||
      path.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new Error("Invalid base path. Use a path such as /duoship.");
  }
  return "/" + path.replace(/^\/|\/$/g, "");
}

export function requestUrl(raw) {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") ||
      /[\\#\x00-\x20\x7f]/.test(raw)) return null;
  const pathname = raw.split("?", 1)[0];
  const url = new URL(raw, "http://localhost");
  // 拒绝 URL 解析器会折叠的路径，防止前后两层对挂载边界的判断不一致。
  if (url.pathname !== pathname || pathname.includes("//")) return null;
  return url;
}

export async function readBody(req, limit = REQUEST_LIMIT) {
  let size = 0;
  const chunks = [];
  if (Number(req.headers["content-length"]) <= limit || req.headers["content-length"] === undefined) {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > limit) break;
      chunks.push(chunk);
    }
    if (size <= limit) return Buffer.concat(chunks, size);
  }
  req.resume();
  throw new BodyLimitError();
}

export class BodyLimitError extends Error {}

export class RelayRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function readRelayJson(req, limit) {
  try {
    const parsed = JSON.parse((await readBody(req, limit)).toString("utf8") || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch (error) {
    if (error instanceof BodyLimitError) throw new RelayRequestError(413, "Request body is too large.");
  }
  throw new RelayRequestError(400, "Expected a JSON object.");
}
