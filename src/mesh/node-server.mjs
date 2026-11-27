/**
 * Symmetric Peer Mesh Node Daemon (`duoship node start`).
 *
 * Runs identically on ANY participating machine (macOS / Windows / Linux) inside
 * the logged-in interactive desktop session so real GUI / Office COM / VM QA tests work natively.
 *
 * Network-layer agnostic: plain HTTP + timing-safe Bearer Token.
 * Works over LAN IP, Tailscale, EasyTier, ZeroTier, SSH tunnel, or reverse proxy.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  assertSafeBasename,
  getDefaultArtifactsRoot,
  getHomeStateDir,
  getNodeTokenPath,
  isPathInside,
  loadProjectConfig,
  writePrivateFile,
} from "../core/config.mjs";
import { detectAiClis, detectVmRuntimes } from "../core/detect.mjs";
import {
  DELIVERABLES_FILE, MAX_CAPTURE_FILE_BYTES, findDeliverableFile, loadDeliverables,
  resolveArtifactDir, resolveContainedPath,
} from "../core/deliverables.mjs";
import { getBoardTask } from "../core/board.mjs";
import { validateTaskId } from "../core/worktree.mjs";
import { createJobRunner } from "../core/runner.mjs";

const SANDBOX_RANK = {
  "read-only": 1,
  "workspace-write": 2,
  "danger-full-access": 3,
};

function enforceSandboxCeiling(requested, maxAllowed) {
  const ceiling = SANDBOX_RANK[maxAllowed] ? maxAllowed : "workspace-write";
  if (!requested) return ceiling;
  if (!SANDBOX_RANK[requested]) {
    throw new Error(`Invalid sandbox mode "${requested}".`);
  }
  if (SANDBOX_RANK[requested] > SANDBOX_RANK[ceiling]) {
    throw new Error(
      `Sandbox escalation blocked: requested "${requested}" exceeds node ceiling "${ceiling}". Restart node with --sandbox ${requested} if intended.`
    );
  }
  return requested;
}
function isLoopback(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function safeTokenMatch(actual, expected) {
  const a = Buffer.from(actual || "", "utf8");
  const b = Buffer.from(expected || "", "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > 4 * 1024 * 1024) {
        reject(new Error("Request body exceeds 4MB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

export function ensureNodeToken(tokenFile = getNodeTokenPath(), { rotate = false } = {}) {
  if (!rotate && fs.existsSync(tokenFile)) {
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 24) return existing;
  }
  const token = crypto.randomBytes(32).toString("hex");
  writePrivateFile(tokenFile, token + "\n");
  return token;
}

export function createPeerNodeServer({
  host = "127.0.0.1",
  port = 4590,
  token,
  tokenFile = getNodeTokenPath(),
  projectRoot = "",
  defaultAdapter = "codex",
  defaultModel = "",
  defaultReasoningEffort = "",
  defaultSandbox = "workspace-write",
  stateDir = path.join(getHomeStateDir(), "node-jobs"),
} = {}) {
  const resolvedToken =
    (token && token.trim()) ||
    (process.env.DUOSHIP_NODE_TOKEN && process.env.DUOSHIP_NODE_TOKEN.trim()) ||
    (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : "");

  if (!isLoopback(host) && resolvedToken.length < 24) {
    throw new Error(
      `Security block: binding non-loopback host "${host}" requires a >= 24 char Bearer token.`
    );
  }
  if (!resolvedToken) {
    throw new Error(
      `No Bearer token found. Run \`duoship node init\` to generate ${tokenFile}.`
    );
  }

  const projectCfg = projectRoot ? loadProjectConfig(projectRoot) : { adapters: {} };
  const artifactsRoot = projectRoot
    ? getDefaultArtifactsRoot(projectRoot)
    : path.join(getHomeStateDir(), "artifacts");

  const runner = createJobRunner({
    stateDir,
    workspaceRoot: projectRoot,
    defaultAdapter,
    defaultModel,
    defaultReasoningEffort,
    defaultSandbox,
    serial: true,
    customAdapters: projectCfg.adapters || {},
  });

  const cachedClis = detectAiClis();
  const cachedVms = detectVmRuntimes();

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization || "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!safeTokenMatch(provided, resolvedToken)) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          ...runner.health(),
          aiClis: cachedClis,
          vmRuntimes: cachedVms,
        });
      }
      if (req.method === "GET" && pathname === "/jobs") {
        return sendJson(res, 200, { jobs: runner.list() });
      }
      if (req.method === "POST" && pathname === "/jobs") {
        const body = await readJsonBody(req);
        const safeSandbox = enforceSandboxCeiling(body.sandbox, defaultSandbox);
        return sendJson(res, 202, runner.start({ ...body, sandbox: safeSandbox }));
      }
      const jobMatch = pathname.match(/^\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobMatch) {
        const snap = runner.get(decodeURIComponent(jobMatch[1]));
        if (!snap) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, snap);
      }
      const replyMatch = pathname.match(/^\/jobs\/([^/]+)\/reply$/);
      if (req.method === "POST" && replyMatch) {
        const body = await readJsonBody(req);
        return sendJson(res, 202, runner.reply(decodeURIComponent(replyMatch[1]), body));
      }
      const cancelMatch = pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
      if (req.method === "POST" && cancelMatch) {
        return sendJson(res, 200, runner.cancel(decodeURIComponent(cancelMatch[1])));
      }

      const captureMatch = pathname.match(/^\/captures\/([^/]+)\/([^/]+)$/);
      if (req.method === "GET" && captureMatch) {
        const taskId = validateTaskId(decodeURIComponent(captureMatch[1]));
        const name = assertSafeBasename(decodeURIComponent(captureMatch[2]), "capture filename");
        let dir;
        if (projectRoot) {
          const task = getBoardTask(projectRoot, taskId);
          if (task && task.taskKind !== "artifact") return sendJson(res, 404, { error: "Capture not found" });
          dir = resolveArtifactDir(projectRoot, task || taskId);
        } else {
          dir = resolveContainedPath(getHomeStateDir(), `artifacts/${taskId}/deliverables`);
        }
        if (!fs.existsSync(dir)) return sendJson(res, 404, { error: "Capture not found" });
        const manifestFile = resolveContainedPath(dir, DELIVERABLES_FILE);
        const cap = name === DELIVERABLES_FILE ? 1024 * 1024 : MAX_CAPTURE_FILE_BYTES;
        const manifestStat = fs.statSync(manifestFile, { throwIfNoEntry: false });
        if (!manifestStat?.isFile()) return sendJson(res, 404, { error: "Capture not found" });
        if (manifestStat.size > 1024 * 1024) return sendJson(res, 413, { error: "Capture manifest exceeds byte limit" });
        const manifest = loadDeliverables(dir, taskId);
        const file = name === DELIVERABLES_FILE ? manifestFile : findDeliverableFile(dir, manifest, name);
        const stat = file && fs.statSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile()) return sendJson(res, 404, { error: "Capture file not found" });
        if (stat.size > cap) return sendJson(res, 413, { error: "Capture exceeds byte limit" });
        const stream = fs.createReadStream(file, {
          flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
          ...(stat.size ? { end: stat.size - 1 } : {}),
        });
        stream.once("open", () => {
          if (res.destroyed) return stream.destroy();
          res.writeHead(200, { "Content-Length": stat.size, "X-Content-Type-Options": "nosniff" });
          if (stat.size) stream.pipe(res);
          else {
            stream.destroy();
            res.end();
          }
        });
        stream.once("error", () => res.headersSent ? res.destroy() : sendJson(res, 404, { error: "Capture file not found" }));
        res.once("close", () => stream.destroy());
        return;
      }

      // Artifact listing & file download with cross-platform path.relative containment checks.
      const resolvedArtifactsRoot = path.resolve(artifactsRoot);
      const listMatch = pathname.match(/^\/artifacts\/([^/]+)\/([^/]+)$/);
      if (req.method === "GET" && listMatch) {
        const tId = assertSafeBasename(decodeURIComponent(listMatch[1]), "taskId");
        const targetId = assertSafeBasename(decodeURIComponent(listMatch[2]), "targetId");
        const dir = path.resolve(resolvedArtifactsRoot, tId, targetId);
        if (!isPathInside(resolvedArtifactsRoot, dir)) {
          return sendJson(res, 403, { error: "Forbidden path" });
        }
        if (!fs.existsSync(dir)) return sendJson(res, 404, { error: "Artifacts not found" });
        const files = fs
          .readdirSync(dir)
          .filter((f) => fs.statSync(path.join(dir, f)).isFile());
        return sendJson(res, 200, { taskId: tId, targetId, files });
      }

      const fileMatch = pathname.match(/^\/artifacts\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (req.method === "GET" && fileMatch) {
        const tId = assertSafeBasename(decodeURIComponent(fileMatch[1]), "taskId");
        const targetId = assertSafeBasename(decodeURIComponent(fileMatch[2]), "targetId");
        const fileName = assertSafeBasename(decodeURIComponent(fileMatch[3]), "filename");
        const full = path.resolve(resolvedArtifactsRoot, tId, targetId, fileName);
        if (!isPathInside(resolvedArtifactsRoot, full)) {
          return sendJson(res, 403, { error: "Forbidden path" });
        }
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
          return sendJson(res, 404, { error: "File not found" });
        }
        const buf = fs.readFileSync(full);
        res.writeHead(200, { "Content-Length": buf.length });
        return res.end(buf);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || String(err) });
    }
  });

  return {
    server,
    runner,
    start() {
      return new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ host, port: typeof addr === "object" && addr ? addr.port : port });
        });
      });
    },
    stop() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
