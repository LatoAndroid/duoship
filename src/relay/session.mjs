import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { tokenMatches } from "./config.mjs";

const COOKIE = "duoship_session";
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_LIMIT = 5;

export function isSecure(req, trustProxy) {
  return Boolean(req.socket.encrypted || (trustProxy && req.headers["x-forwarded-proto"]?.toLowerCase() === "https"));
}

export function isSameOrigin(req, trustProxy) {
  if (["cross-site", "same-site"].includes(String(req.headers["sec-fetch-site"]).toLowerCase())) return false;
  const host = (trustProxy && req.headers["x-forwarded-host"]) || req.headers.host;
  if (typeof host !== "string" || !/^(?:[a-zA-Z0-9.-]+|\[[a-fA-F\d:.]+\])(?::\d+)?$/.test(host)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    const expected = new URL(`${isSecure(req, trustProxy) ? "https" : "http"}://${host}`).origin;
    return new URL(origin).origin === expected && /^https?:\/\/[^/?#@\s\\]+$/i.test(origin);
  } catch {
    return false;
  }
}

export function createLoginLimiter(trustProxy) {
  const attempts = new Map();
  let sweepAt = 0;
  function key(req) {
    const forwarded = req.headers["x-forwarded-for"]?.split(",").at(-1)?.trim();
    return trustProxy && isIP(forwarded) ? forwarded : req.socket.remoteAddress || "unknown";
  }
  return {
    attempt(req) {
      const now = Date.now();
      const cutoff = now - LOGIN_WINDOW_MS;
      if (now >= sweepAt) {
        for (const [ip, times] of attempts) if (times.at(-1) <= cutoff) attempts.delete(ip);
        sweepAt = now + LOGIN_WINDOW_MS;
      }
      const ip = key(req);
      const prior = (attempts.get(ip) || []).filter((time) => time > cutoff);
      if (prior.length >= LOGIN_LIMIT) return Math.ceil((prior[0] - cutoff) / 1000);
      if (!attempts.has(ip) && attempts.size >= 4096) return Math.ceil(LOGIN_WINDOW_MS / 1000);
      prior.push(now);
      attempts.set(ip, prior);
      return 0;
    },
    reset(req) { attempts.delete(key(req)); },
  };
}

export function createSessions(basePath, trustProxy) {
  const secret = randomBytes(32);
  const sessions = new Map();
  const sign = (id) => createHmac("sha256", secret).update(id).digest("base64url");
  function cookie(req, value, seconds) {
    return `${COOKIE}=${value}; Max-Age=${seconds}; Path=${basePath || "/"}; HttpOnly; SameSite=Lax${isSecure(req, trustProxy) ? "; Secure" : ""}`;
  }
  return {
    read(req) {
      for (const part of (req.headers.cookie || "").split(";")) {
        const match = /^duoship_session=([\w-]{43})\.([\w-]{43})$/.exec(part.trim());
        if (!match) continue;
        const [, id, signature] = match;
        const session = sessions.get(id);
        if (session?.expires > Date.now() && tokenMatches(signature, sign(id))) return session;
      }
      return null;
    },
    issue(req) {
      const now = Date.now();
      for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
      if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value);
      const id = randomBytes(32).toString("base64url");
      const session = { id, expires: now + SESSION_MS };
      sessions.set(id, session);
      return cookie(req, `${id}.${sign(id)}`, SESSION_MS / 1000);
    },
    clear(req, session) {
      if (session) sessions.delete(session.id);
      return cookie(req, "", 0);
    },
  };
}
