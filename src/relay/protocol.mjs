export const REQUEST_LIMIT = 2 * 1024 * 1024;
export const HEARTBEAT_MS = 15_000;
export const IDLE_TIMEOUT_MS = 45_000;
export const TUNNEL_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
export const MUTATIONS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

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
