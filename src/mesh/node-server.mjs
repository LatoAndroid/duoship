/**
 * Symmetric Peer Mesh Node Daemon (`duoship node start`).
 *
 * Runs identically on ANY participating machine (macOS / Windows / Linux) inside
 * the logged-in interactive desktop session so real GUI / Office COM / VM QA tests work natively.
 *
 * Network-layer agnostic: plain HTTP + timing-safe Bearer Token.
 * Relay mode keeps the daemon on loopback behind its outbound tunnel.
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
  loadProjectConfig,
  writePrivateFile,
} from "../core/config.mjs";
import { detectAiClis, detectVmRuntimes } from "../core/detect.mjs";
import {
  collectNodeLogs,
  getDuoShipPackageRoot,
  performNodeSelfUpdate,
  runNodeDoctor,
  scheduleNodeRestart,
} from "../core/node-ops.mjs";
import {
  DELIVERABLES_FILE, MAX_CAPTURE_FILE_BYTES, findDeliverableFile, loadDeliverables,
  resolveArtifactDir, resolveContainedPath,
} from "../core/deliverables.mjs";
import { getBoardTask } from "../core/board.mjs";
import { getTaskWorkspaceDiff, landTaskWorkspace, recordReviewVerdict, validateTaskId } from "../core/worktree.mjs";
import { createJobRunner } from "../core/runner.mjs";
import { hubProjectSlug } from "../relay/hub-project.mjs";
import { isLoopback, tokenMatches } from "../relay/config.mjs";
import { requestUrl } from "../relay/protocol.mjs";
import { captureFiles, FileLimitError, MAX_CAPTURE_MANIFEST_BYTES, MAX_REMOTE_ARTIFACT_BYTES } from "./file-transfer.mjs";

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

function sendFile(res, file, limit, expectedBytes) {
  let fd;
  try {
    const entry = file && fs.lstatSync(file, { throwIfNoEntry: false });
    if (!entry?.isFile()) return sendJson(res, 404, { error: "File not found" });
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return sendJson(res, 404, { error: "File not found" });
    if (stat.size > limit) return sendJson(res, 413, { error: "File exceeds byte limit" });
    if (expectedBytes !== undefined && expectedBytes !== stat.size) {
      return sendJson(res, 409, { error: "Capture size changed. Register the capture again." });
    }
    res.writeHead(200, { "Content-Length": stat.size, "X-Content-Type-Options": "nosniff" });
    if (!stat.size) return res.end();
    const stream = fs.createReadStream(file, { fd, end: stat.size - 1 });
    fd = undefined;
    stream.once("error", () => res.destroy());
    res.once("close", () => stream.destroy());
    stream.pipe(res);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function ensureNodeToken(tokenFile = getNodeTokenPath(), { rotate = false } = {}) {
  if (!rotate && fs.existsSync(tokenFile)) {
    const entry = fs.lstatSync(tokenFile);
    if (!entry.isFile()) throw new Error("Node token must be a regular file.");
    const existing = fs.readFileSync(tokenFile, "utf8").trim();
    if (existing.length >= 24) {
      if (process.platform !== "win32" && (entry.mode & 0o077)) fs.chmodSync(tokenFile, 0o600);
      return existing;
    }
  }
  const token = crypto.randomBytes(32).toString("hex");
  writePrivateFile(tokenFile, token + "\n");
  return token;
}

export function createPeerNodeServer({
  mode,
  host = "127.0.0.1",
  port = mode === "relay" ? 0 : 4590,
  token,
  tokenFile = getNodeTokenPath(),
  projectRoot = "",
  defaultAdapter = "codex",
  defaultModel = "",
  defaultReasoningEffort = "",
  defaultSandbox = "workspace-write",
  stateDir = path.join(getHomeStateDir(), "node-jobs"),
  homeDir = getHomeStateDir(),
  pkgRoot = getDuoShipPackageRoot(),
  onRestart = null,
} = {}) {
  if (mode === "relay" && !isLoopback(host)) throw new Error("A relay peer node must listen on loopback.");
  host = host.replace(/^\[(.+)\]$/, "$1");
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

  let cachedClis = detectAiClis();
  let cachedVms = detectVmRuntimes();
  let vms = cachedVms.flatMap((runtime) => runtime.vms);
  const eventRing = [];
  const recordEvent = (msg) => {
    eventRing.push(`[${new Date().toISOString()}] ${msg}`);
    if (eventRing.length > 200) eventRing.shift();
  };
  recordEvent(`node started (mode=${mode || "direct"}, adapter=${defaultAdapter}, sandbox=${defaultSandbox})`);

  const triggerRestart = () => (typeof onRestart === "function"
    ? onRestart()
    : scheduleNodeRestart({ pkgRoot, homeDir }));

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization || "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!tokenMatches(provided, resolvedToken)) {
      return sendJson(res, 401, { error: "Unauthorized" });
    }

    const url = requestUrl(req.url);
    if (!url) return sendJson(res, 400, { error: "Invalid request path" });
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          ...runner.health(),
          aiClis: cachedClis,
          vmRuntimes: cachedVms,
          ...(vms.length ? { vms } : {}),
        });
      }
      if (req.method === "GET" && pathname === "/doctor") {
        const report = runNodeDoctor({
          projectRoot,
          homeDir,
          defaultAdapter,
          defaultSandbox,
          runnerHealth: runner.health(),
          pkgRoot,
        });
        cachedClis = report.aiClis;
        cachedVms = report.vmRuntimes;
        vms = report.vms;
        return sendJson(res, 200, report);
      }
      if (req.method === "GET" && pathname === "/logs") {
        const lines = url.searchParams.get("lines") || "120";
        return sendJson(res, 200, collectNodeLogs({
          homeDir,
          lines,
          extraLines: eventRing,
          recentJobs: runner.list(),
        }));
      }
      if (req.method === "POST" && pathname === "/ops/restart") {
        recordEvent("remote restart requested");
        const restart = triggerRestart();
        return sendJson(res, 200, { ok: true, restarting: Boolean(restart?.scheduled), ...(restart?.reason ? { reason: restart.reason } : {}) });
      }
      if (req.method === "POST" && pathname === "/ops/update") {
        const body = await readJsonBody(req);
        recordEvent("remote self-update requested");
        const result = performNodeSelfUpdate({ pkgRoot });
        const shouldRestart = body.restart !== false && (result.updated || body.forceRestart === true);
        const restart = shouldRestart ? triggerRestart() : { scheduled: false };
        recordEvent(`self-update finished (updated=${result.updated}, commit=${result.afterCommit}, restarting=${Boolean(restart?.scheduled)})`);
        return sendJson(res, 200, {
          ...result,
          restarting: Boolean(restart?.scheduled),
          ...(restart?.reason ? { restartReason: restart.reason } : {}),
        });
      }
      if (req.method === "GET" && pathname === "/jobs") {
        return sendJson(res, 200, { jobs: runner.list() });
      }
      if (req.method === "POST" && pathname === "/jobs") {
        const body = await readJsonBody(req);
        const safeSandbox = enforceSandboxCeiling(body.sandbox, defaultSandbox);
        const started = runner.start({ ...body, sandbox: safeSandbox });
        recordEvent(`job started: ${started.jobId} (adapter=${started.adapter}, sandbox=${started.sandbox})`);
        return sendJson(res, 202, started);
      }
      const jobMatch = pathname.match(/^\/jobs\/([^/]+)$/);
      if (req.method === "GET" && jobMatch) {
        const snap = runner.get(assertSafeBasename(decodeURIComponent(jobMatch[1]), "job ID"));
        if (!snap) return sendJson(res, 404, { error: "Job not found" });
        return sendJson(res, 200, snap);
      }
      const replyMatch = pathname.match(/^\/jobs\/([^/]+)\/reply$/);
      if (req.method === "POST" && replyMatch) {
        const body = await readJsonBody(req);
        const jobId = assertSafeBasename(decodeURIComponent(replyMatch[1]), "job ID");
        const existing = runner.get(jobId);
        if (existing?.sandbox) enforceSandboxCeiling(existing.sandbox, defaultSandbox);
        const replied = runner.reply(jobId, body);
        recordEvent(`job resumed: ${jobId}`);
        return sendJson(res, 202, replied);
      }
      const cancelMatch = pathname.match(/^\/jobs\/([^/]+)\/cancel$/);
      if (req.method === "POST" && cancelMatch) {
        return sendJson(res, 200, runner.cancel(assertSafeBasename(decodeURIComponent(cancelMatch[1]), "job ID")));
      }

      const worktree = pathname.match(/^\/worktrees\/([^/]+)\/(diff|land|review)$/);
      if (worktree && mode === "relay") {
        if (!projectRoot || req.headers["x-duoship-project"] !== hubProjectSlug(projectRoot)) {
          return sendJson(res, 404, { error: "This device serves a different project. Check its project root and Hub project ID." });
        }
        const taskId = validateTaskId(decodeURIComponent(worktree[1]));
        const operation = worktree[2];
        if (operation === "diff" && req.method === "GET") {
          return sendJson(res, 200, getTaskWorkspaceDiff(projectRoot, taskId, { full: url.search === "?full=1" }));
        }
        if (operation !== "diff" && req.method === "POST") {
          const body = await readJsonBody(req);
          if (operation === "review") {
            return sendJson(res, 200, recordReviewVerdict(projectRoot, taskId, {
              verdict: body.verdict, reviewer: body.reviewer, summary: body.summary,
            }));
          }
          return sendJson(res, 200, landTaskWorkspace(projectRoot, taskId, {
            push: body.push === true, requireReview: true,
          }));
        }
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
        const manifestStat = fs.statSync(manifestFile, { throwIfNoEntry: false });
        if (!manifestStat?.isFile()) return sendJson(res, 404, { error: "Capture not found" });
        if (manifestStat.size > MAX_CAPTURE_MANIFEST_BYTES) return sendJson(res, 413, { error: "Capture manifest exceeds byte limit" });
        const manifest = loadDeliverables(dir, taskId);
        if (!manifest) return sendJson(res, 404, { error: "Capture not found" });
        const files = captureFiles(manifest);
        if (name === DELIVERABLES_FILE) return sendFile(res, manifestFile, MAX_CAPTURE_MANIFEST_BYTES);
        const item = files.get(name);
        const file = item && findDeliverableFile(dir, manifest, name);
        return sendFile(res, file, MAX_CAPTURE_FILE_BYTES, item?.bytes);
      }

      // Artifact listing & file download with cross-platform path.relative containment checks.
      const resolvedArtifactsRoot = path.resolve(artifactsRoot);
      const listMatch = pathname.match(/^\/artifacts\/([^/]+)\/([^/]+)$/);
      if (req.method === "GET" && listMatch) {
        const tId = assertSafeBasename(decodeURIComponent(listMatch[1]), "taskId");
        const targetId = assertSafeBasename(decodeURIComponent(listMatch[2]), "targetId");
        if (!fs.existsSync(resolvedArtifactsRoot)) return sendJson(res, 404, { error: "Artifacts not found" });
        const dir = resolveContainedPath(resolvedArtifactsRoot, `${tId}/${targetId}`);
        if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return sendJson(res, 404, { error: "Artifacts not found" });
        const files = fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
        return sendJson(res, 200, { taskId: tId, targetId, files });
      }

      const fileMatch = pathname.match(/^\/artifacts\/([^/]+)\/([^/]+)\/([^/]+)$/);
      if (req.method === "GET" && fileMatch) {
        const tId = assertSafeBasename(decodeURIComponent(fileMatch[1]), "taskId");
        const targetId = assertSafeBasename(decodeURIComponent(fileMatch[2]), "targetId");
        const fileName = assertSafeBasename(decodeURIComponent(fileMatch[3]), "filename");
        if (!fs.existsSync(resolvedArtifactsRoot)) return sendJson(res, 404, { error: "File not found" });
        const full = resolveContainedPath(resolvedArtifactsRoot, `${tId}/${targetId}/${fileName}`);
        return sendFile(res, full, MAX_REMOTE_ARTIFACT_BYTES);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (res.headersSent) return res.destroy();
      const status = err instanceof FileLimitError ? 413 : Number.isInteger(err?.status) ? err.status : 400;
      return sendJson(res, status, { error: err.message || String(err), ...(err?.code ? { code: err.code } : {}) });
    }
  });

  return {
    server,
    runner,
    start() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.removeListener("error", reject);
          const addr = server.address();
          resolve({ host, port: typeof addr === "object" && addr ? addr.port : port });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (mode === "relay") server.closeAllConnections();
      });
    },
  };
}

export async function startPeerNodeServer(options) {
  const service = createPeerNodeServer(options);
  return { ...service, ...await service.start() };
}
