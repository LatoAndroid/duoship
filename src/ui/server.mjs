/**
 * Local Web Workbench HTTP + SSE Server (`duoship ui`).
 * Serves the static bilingual SPA, live REST API, SSE file-change events, and cached QA media.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  archiveBoardTask,
  archiveShippedTasks,
  createBoardTask,
  deleteBoardTask,
  getBoardTask,
  listArchivedTasks,
  listBoardTasks,
  restoreBoardTask,
  updateBoardTask,
} from "../core/board.mjs";
import { advanceTaskFlow, deleteFlow, listFlows, saveFlow } from "../core/flows.mjs";
import { listBuiltinAdapters } from "../core/adapters.mjs";
import {
  assertSafeBasename,
  connectionMode,
  getDefaultArtifactsRoot,
  getHomeStateDir,
  getNodeTokenPath,
  isPathInside,
  loadMeshConfig,
  loadProjectConfig,
  loadQaMatrixConfig,
  readJsonIfExists, writeJsonAtomic,
  loadProjectRegistry, registerProject, removeProject, useProject,
  saveAgentSettings,
} from "../core/config.mjs";
import {
  appendTimelineStage, buildTaskTimeline, listTimelinePreviews, mutateTaskTimeline,
} from "../core/timeline.mjs";
import { detectCliDefaultModels } from "../core/detect.mjs";
import { listPersistedJobs } from "../core/runner.mjs";
import {
  exportStaticHtmlReport,
  getTaskQaMatrix,
  listQaCases,
  recommendQaPlan,
} from "../core/qa.mjs";
import {
  cleanTaskWorkspace,
  getTaskWorkspaceDiff,
  landTaskWorkspace,
  listTaskWorkspaces,
  validateTaskId,
} from "../core/worktree.mjs";
import {
  deliverArtifact, findDeliverableFile, getArtifactReviewState, loadDeliverables,
  registerTaskDeliverables, resolveArtifactDir, resolveContainedPath, verifyDeliverablesIntegrity,
} from "../core/deliverables.mjs";
import { createMeshClient } from "../mesh/mesh-client.mjs";
import { readBody } from "../relay/protocol.mjs";
import { flowPrompt } from "./public/flow-state.js";
import { taskBlockers } from "./public/task-state.js";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "public");

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".aac": "audio/aac",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req) {
  const value = JSON.parse((await readBody(req)).toString("utf8") || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value;
}

function isLoopbackHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function safeTokenMatch(actual, expected) {
  const a = Buffer.from(actual || "", "utf8");
  const b = Buffer.from(expected || "", "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isLoopbackRemoteAddress(addr) {
  const ip = String(addr || "").toLowerCase();
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function isAllowedLoopbackHeaderHost(hostHeader, req = null) {
  const h = String(hostHeader || "").toLowerCase();
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h)) return true;
  // Allow private Tailscale Serve (*.ts.net) reverse-proxy requests arriving on local loopback.
  if (
    /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net(:\d+)?$/.test(h) &&
    (!req?.socket?.remoteAddress || isLoopbackRemoteAddress(req.socket.remoteAddress))
  ) {
    return true;
  }
  return false;
}

function isSameOrigin(req, enforceLoopbackHost = false) {
  const host = req.headers.host;
  if (!host) return false;
  if (enforceLoopbackHost && !isAllowedLoopbackHeaderHost(host, req)) {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function serveFile(res, filePath, extraHeaders = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext] || "application/octet-stream";
  let buf = fs.readFileSync(filePath);
  if (ext === ".html" && res.hasHeader("X-DuoShip-Relay")) {
    buf = Buffer.from(buf.toString("utf8").replace("<head>", '<head><meta name="duoship-relay" content="1">'));
  }
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": buf.length,
    "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=60",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(buf);
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const limit = BigInt(size - 1);
  const start = match[1] ? BigInt(match[1]) : BigInt(size) - BigInt(match[2]);
  const end = match[1] && match[2] ? BigInt(match[2]) : limit;
  if (start > limit || start > end) return null;
  return { start: Number(start < 0n ? 0n : start), end: Number(end > limit ? limit : end) };
}

function streamArtifact(req, res, file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return sendJson(res, 404, { error: "Artifact not found" });
  const size = stat.size;
  const headers = {
    "Content-Type": MIME_MAP[path.extname(file).toLowerCase()] || "application/octet-stream",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';",
  };
  // 未发布验证器，带 If-Range 的请求直接返回完整当前文件。
  const wantsRange = req.headers.range !== undefined && req.headers["if-range"] === undefined;
  const range = wantsRange ? parseRange(req.headers.range, size) : null;
  if (wantsRange && !range) {
    res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}`, "Content-Length": 0 });
    return res.end();
  }
  if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
  headers["Content-Length"] = range ? range.end - range.start + 1 : size;
  if (req.method === "HEAD" || !size) {
    res.writeHead(range ? 206 : 200, headers);
    return res.end();
  }
  const stream = fs.createReadStream(file, {
    start: range?.start ?? 0, end: range?.end ?? size - 1, flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  });
  stream.once("open", () => {
    if (res.destroyed) return stream.destroy();
    res.writeHead(range ? 206 : 200, headers);
    stream.pipe(res);
  });
  stream.once("error", () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) sendJson(res, 404, { error: "Artifact not found" });
  });
  res.once("close", () => stream.destroy());
}

export function createUiServer({
  projectRoot,
  host = "127.0.0.1",
  demo = false,
  token = "",
  mode: modeOverride,
  relayConfig,
  hub,
  jobsDir: defaultJobsDir = path.join(getHomeStateDir(), "controller-jobs"),
} = {}) {
  const mode = hub ? "relay" : modeOverride ?? connectionMode(loadMeshConfig());
  const requireAuth = !isLoopbackHost(host);
  if (mode === "relay" && requireAuth) throw new Error("A Workbench in relay mode must listen on loopback.");
  const resolvedToken =
    (token && token.trim()) ||
    (process.env.DUOSHIP_UI_TOKEN && process.env.DUOSHIP_UI_TOKEN.trim()) ||
    (requireAuth && fs.existsSync(getNodeTokenPath())
      ? fs.readFileSync(getNodeTokenPath(), "utf8").trim()
      : "");

  if (requireAuth && resolvedToken.length < 24) {
    throw new Error(
      `Security block: binding DuoShip UI to non-loopback host "${host}" requires a >= 24 char token (--token or DUOSHIP_UI_TOKEN).`
    );
  }

  let activeProject = demo || hub ? null : registerProject(projectRoot, { activate: true });
  const legacyJobsRoot = activeProject?.path;
  let meshClient = null;
  function getMeshClient() {
    if (!meshClient) meshClient = createMeshClient(activeProject?.path || projectRoot, { mode, relayConfig });
    return meshClient;
  }
  const sseClients = new Set();
  const watchers = [];
  const pending = new Map();
  const landingTasks = new Set();
  const hubFlowWatchers = new Map();

  function broadcastUpdate(type, taskIds = null, projectId = activeProject?.id) {
    const payload = `event: ${type}\ndata: ${JSON.stringify({ type, taskIds, projectId, ts: Date.now() })}\n\n`;
    for (const res of sseClients) {
      if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write(payload);
    }
  }

  function broadcastForProject(type, taskId, sourceProject = activeProject) {
    if (sourceProject !== activeProject) return;
    const change = pending.get(type) || { ids: new Set(), all: false };
    clearTimeout(change.timer);
    if (taskId) change.ids.add(taskId);
    else change.all = true;
    change.timer = setTimeout(() => {
      pending.delete(type);
      broadcastUpdate(type, change.all ? null : [...change.ids]);
    }, 200);
    pending.set(type, change);
  }

  // 目录可能在服务启动后才创建，先监听最近的已存在父目录，再切换到目标目录。
  function watchDirectory(target, { recursive = false, onChange, validateTarget = () => true }) {
    let watcher;
    let watchedDir;
    let fallback;
    let scanTimer;
    let snapshot = directorySnapshot();
    function directorySnapshot(dir = target, relative = "", entries = new Map()) {
      if (!relative && !validateTarget()) return entries;
      try {
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (item.name.startsWith(".") || item.isSymbolicLink()) continue;
          const absolute = path.join(dir, item.name);
          const name = path.join(relative, item.name);
          const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
          if (!stat || stat.isSymbolicLink()) continue;
          entries.set(name, { version: `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`, directory: stat.isDirectory() });
          if (recursive && stat.isDirectory()) directorySnapshot(absolute, name, entries);
        }
      } catch (error) {
        if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error;
      }
      return entries;
    }
    function scanChanges() {
      const next = directorySnapshot();
      for (const [name, entry] of next) if (snapshot.get(name)?.version !== entry.version) onChange(name, entry);
      for (const [name, entry] of snapshot) if (!next.has(name)) onChange(name, entry);
      snapshot = next;
    }
    function usePolling() {
      watcher?.close();
      watcher = undefined;
      if (fallback) return;
      fallback = setInterval(scanChanges, 400);
    }
    function arm() {
      if (!validateTarget()) return usePolling();
      let dir = target;
      while (!fs.existsSync(dir) && dir !== path.dirname(dir)) dir = path.dirname(dir);
      if (dir === watchedDir && watcher) return;
      watcher?.close();
      try {
        // FSEvents 可能延迟送达，且文件名可能只是监听根目录名。从实际差异生成通知。
        watcher = fs.watch(dir, { recursive: dir === target && recursive }, () => {
          if (scanTimer) return;
          scanTimer = setTimeout(() => {
            scanTimer = undefined;
            if (!fallback) arm();
            scanChanges();
          }, 35);
        });
        watchedDir = dir;
        watcher.on("error", usePolling);
      } catch {
        usePolling();
      }
    }
    arm();
    scanChanges();
    return () => {
      watcher?.close();
      clearTimeout(scanTimer);
      clearInterval(fallback);
    };
  }

  const closeJobs = demo || hub ? () => {} : watchDirectory(path.resolve(defaultJobsDir), { onChange(name) {
    if (name && !name.endsWith(".json")) return;
    let taskId;
    if (name) {
      try {
        const job = readJsonIfExists(path.join(defaultJobsDir, assertSafeBasename(name)), null);
        if ((job?.projectRoot || legacyJobsRoot) !== activeProject?.path) return;
        taskId = job?.taskId;
      } catch {
        // 旧执行器可能仍在写入，使用通用通知。
      }
    }
    scheduleBroadcast("job_delta", taskId);
  } });

  const artifactWatchers = new Map();
  function refreshArtifactWatchers() {
    const root = activeProject.path;
    const watchedRoot = path.resolve(getDefaultArtifactsRoot(root));
    const next = new Map();
    for (const task of [...listBoardTasks(root), ...listArchivedTasks(root)]) {
      if (task.taskKind !== "artifact") continue;
      try {
        const dir = resolveArtifactDir(root, task);
        if (!isPathInside(watchedRoot, dir)) next.set(task.id, dir);
      } catch {
        // 失效的目录会在打开该任务时显示错误。
      }
    }
    for (const [id, watcher] of artifactWatchers) {
      if (next.get(id) !== watcher.dir) {
        watcher.close();
        artifactWatchers.delete(id);
      }
    }
    for (const [id, dir] of next) {
      if (artifactWatchers.has(id)) continue;
      const close = watchDirectory(dir, { recursive: true, onChange() { scheduleBroadcast("timeline_delta", id); } });
      artifactWatchers.set(id, { dir, close });
    }
  }

  function watchProjectFlows(projectRoot, onChange) {
    return watchDirectory(path.join(projectRoot, ".duoship", "flows"), {
      validateTarget() {
        try {
          resolveContainedPath(projectRoot, ".duoship/flows");
          return true;
        } catch {
          return false;
        }
      },
      onChange(name) { if (name.endsWith(".json")) onChange(); },
    });
  }

  function watchHubFlows({ id, path: projectRoot }) {
    if (!hubFlowWatchers.has(id)) {
      hubFlowWatchers.set(id, watchProjectFlows(projectRoot, () => broadcastUpdate("board_changed", null, id)));
    }
  }

  function armProjectWatchers(projectRoot) {
    const configDir = path.resolve(projectRoot, ".duoship");
    watchers.push(watchProjectFlows(projectRoot, () => scheduleBroadcast("board_changed")));
    watchers.push(watchDirectory(path.resolve(getDefaultArtifactsRoot(projectRoot)), { recursive: true, onChange(name, entry) {
      const [taskId, child] = name.split(path.sep);
      if (taskId === "_baselines" || (!child && !entry.directory)) return;
      try {
        if (validateTaskId(taskId) !== taskId) return;
      } catch {
        return;
      }
      scheduleBroadcast("timeline_delta", taskId);
    } }));
    watchers.push(watchDirectory(path.join(configDir, "board"), { recursive: true, onChange(name) {
      if (!name || /^(tasks|archive)(?:[\\/]|$)/.test(name)) {
        refreshArtifactWatchers();
        scheduleBroadcast("board_changed");
      }
    } }));
    watchers.push(watchDirectory(configDir, { onChange(name) {
      if (!name || ["project.json", "qa-matrix.json"].includes(name)) scheduleBroadcast("board_changed");
    } }));
    refreshArtifactWatchers();
  }

  function closeProjectWatchers() {
    for (const close of watchers.splice(0)) close();
    for (const { close } of artifactWatchers.values()) close();
    artifactWatchers.clear();
    for (const change of pending.values()) clearTimeout(change.timer);
    pending.clear();
  }

  function switchProject(project) {
    if (project.id === activeProject?.id) return;
    closeProjectWatchers();
    activeProject = project;
    meshClient = null;
    armProjectWatchers(project.path);
    broadcastUpdate("board_changed");
  }

  function projectList() {
    return {
      ...loadProjectRegistry(),
      activeProjectRoot: activeProject.path,
      activeId: activeProject.id,
    };
  }

  if (activeProject) armProjectWatchers(activeProject.path);

  function scheduleBroadcast(type, id) { broadcastForProject(type, id); }
  const fallbackProjectRoot = projectRoot;
  async function handle(req, res, context = {}) {
    const requestProject = context.project || activeProject;
    const projectRoot = requestProject?.path || fallbackProjectRoot;
    const scheduleBroadcast = (type, id) => hub
      ? broadcastUpdate(type, id ? [id] : null, requestProject.id)
      : broadcastForProject(type, id, requestProject);
    const jobsDir = hub ? path.join(projectRoot, ".duoship", "jobs") : defaultJobsDir;
    const jobOptions = { projectRoot, includeLegacyJobs: projectRoot === legacyJobsRoot, useLocalWorktree: !hub };
    const timelineOptions = { jobsDir, ...jobOptions };
    const url = context.url || new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;

    // Protect all API routes: DNS-rebinding Host check on loopback, Origin check on mutations, Bearer token when non-loopback.
    if (!hub && pathname.startsWith("/api/")) {
      if (!requireAuth && !isAllowedLoopbackHeaderHost(req.headers.host, req)) {
        return sendJson(res, 403, { error: "Disallowed Host header for loopback workbench." });
      }
      if (!isSameOrigin(req, !requireAuth) || req.headers["sec-fetch-site"] === "cross-site") {
        return sendJson(res, 403, { error: "Cross-origin request rejected." });
      }
      if (requireAuth) {
        const auth = req.headers.authorization || "";
        const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : url.searchParams.get("token") || "";
        if (!safeTokenMatch(provided, resolvedToken)) {
          return sendJson(res, 401, { error: "Unauthorized" });
        }
      }
    }

    try {
      if (demo && pathname.startsWith("/api/")) {
        if (req.method === "GET" && pathname === "/api/state") return sendJson(res, 200, { demo: true });
        return sendJson(res, 404, { error: "Demo workspace runs in the browser." });
      }
      const expectedProject = req.headers["x-duoship-project"] || url.searchParams.get("project");
      if (expectedProject && expectedProject !== requestProject?.id && !pathname.startsWith("/api/projects") && !(hub && (pathname === "/api/nodes" || pathname.startsWith("/api/nodes/")))) {
        return sendJson(res, 409, { error: "The active project changed. Refresh the workbench and retry." });
      }
      const projects = () => hub ? hub.projects({ current: requestProject }) : projectList();
      if (hub && pathname.startsWith("/api/projects") && req.method !== "GET") {
        if (context.device) return sendJson(res, 405, { error: "Use the Hub project endpoint." });
        if (pathname === "/api/projects" && req.method === "POST") {
          const input = await readJsonBody(req);
          const result = hub.projects({ action: "add", input });
          if (input.activate === true) broadcastUpdate("board_changed");
          return sendJson(res, 201, result);
        }
        if (pathname === "/api/projects/active" && req.method === "PUT") {
          const result = hub.projects({ action: "activate", input: await readJsonBody(req) });
          broadcastUpdate("board_changed");
          return sendJson(res, 200, result);
        }
        const remove = pathname.match(/^\/api\/projects\/([^/]+)$/);
        if (remove && req.method === "DELETE") {
          const id = decodeURIComponent(remove[1]);
          const result = hub.projects({ action: "remove", input: { id } });
          hubFlowWatchers.get(id)?.();
          hubFlowWatchers.delete(id);
          broadcastUpdate("board_changed");
          return sendJson(res, 200, result);
        }
        return sendJson(res, 405, { error: "Method not allowed." });
      }
      if (pathname === "/api/projects") {
        if (req.method === "GET") return sendJson(res, 200, projects());
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const project = registerProject(body.path, {
            name: body.name, autoInit: body.autoInit === true, activate: body.activate === true,
          });
          if (body.activate === true) switchProject(project);
          return sendJson(res, 201, projectList());
        }
      }
      if (req.method === "PUT" && pathname === "/api/projects/active") {
        const body = await readJsonBody(req);
        switchProject(useProject(body.id || body.path));
        return sendJson(res, 200, projectList());
      }
      const removeProjectMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
      if (req.method === "DELETE" && removeProjectMatch) {
        const id = decodeURIComponent(removeProjectMatch[1]);
        const registry = removeProject(id, activeProject.id);
        if (id === activeProject.id) switchProject(registry.projects.find((project) => project.id === registry.activeId));
        return sendJson(res, 200, projectList());
      }
      if (req.method === "GET" && pathname === "/api/events") {
        if (context.device) return sendJson(res, 405, { error: "Open the Workbench to subscribe to events." });
        if (hub) watchHubFlows(requestProject);
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "X-Accel-Buffering": "no",
          Connection: "keep-alive",
        });
        res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
        sseClients.add(res);
        const expiration = context.session && setTimeout(() => res.end(), Math.max(0, context.session.expires - Date.now()));
        res.relaySession = context.session;
        // 空闲工作台也定期写出 SSE 注释，保持代理链路畅通。
        const heartbeat = setInterval(() => {
          if (!res.writableNeedDrain) res.write(": keepalive\n\n");
        }, 15_000);
        res.on("close", () => {
          clearInterval(heartbeat);
          clearTimeout(expiration);
          sseClients.delete(res);
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/state") {
        if (hub && !context.device) watchHubFlows(requestProject);
        const project = loadProjectConfig(projectRoot);
        const qaMatrix = loadQaMatrixConfig(projectRoot);
        const tasks = listBoardTasks(projectRoot);
        const archivedTasks = listArchivedTasks(projectRoot);
        const worktrees = hub || url.searchParams.get("summary") === "1" ? [] : listTaskWorkspaces(projectRoot);
        const qaCases = listQaCases(projectRoot);
        const mesh = hub ? { self: "" } : loadMeshConfig();
        const liveJobs = listPersistedJobs(jobsDir, { ...jobOptions, limit: 25 });
        return sendJson(res, 200, {
          demo,
          projectRoot: hub ? requestProject.id : projectRoot,
          hub: Boolean(hub),
          projectId: requestProject.id,
          projects: projects(),
          project: { ...project, deliveryHooks: Object.fromEntries(Object.entries(project.deliveryHooks)
            .map(([id, { label, labelZh }]) => [id, { label, labelZh }])) },
          qaMatrix,
          qaCases,
          tasks,
          flows: listFlows(projectRoot),
          archivedTasks,
          worktrees,
          liveJobs,
          meshSelf: mesh.self,
          connectionMode: hub ? "relay" : mode,
          detectedDefaults: hub ? {} : detectCliDefaultModels(),
          availableAdapters: listBuiltinAdapters(),
        });
      }

      if (req.method === "GET" && pathname === "/api/jobs") {
        if (url.searchParams.get("active") !== "1") {
          return sendJson(res, 200, { jobs: listPersistedJobs(jobsDir, { ...jobOptions, limit: 30 }) });
        }
        const all = listPersistedJobs(jobsDir, { ...jobOptions, limit: Infinity });
        const active = new Set(listBoardTasks(projectRoot).map((task) => task.id));
        return sendJson(res, 200, { jobs: all.filter((job, index) =>
          index < 30 || (active.has(job.taskId) && ["queued", "running", "canceling"].includes(job.status))) });
      }

      if (req.method === "POST" && pathname === "/api/tasks/archive-shipped") {
        const body = await readJsonBody(req);
        const out = archiveShippedTasks(projectRoot, {
          olderThanDays: Number(body.olderThanDays || 0),
          lang: body.lang || "",
        });
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, out);
      }

      if (pathname === "/api/settings/models") {
        if (req.method === "GET") {
          const project = loadProjectConfig(projectRoot);
          return sendJson(res, 200, {
            roles: project.agentProfiles,
            modelCatalog: project.modelCatalog,
            detectedDefaults: hub ? {} : detectCliDefaultModels(),
            availableAdapters: listBuiltinAdapters(),
          });
        }
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          const saved = saveAgentSettings(projectRoot, body);
          scheduleBroadcast("board_changed");
          return sendJson(res, 200, {
            ...saved,
            detectedDefaults: hub ? {} : detectCliDefaultModels(),
            availableAdapters: listBuiltinAdapters(),
          });
        }
      }

      if (req.method === "GET" && pathname === "/api/nodes") {
        const nodes = hub ? await hub.devices() : await getMeshClient().listNodes();
        return sendJson(res, 200, nodes);
      }

      if (!hub && mode === "relay" && pathname === "/api/nodes/invite" && req.method === "POST") {
        return sendJson(res, 201, await getMeshClient().createRelayInvite(await readJsonBody(req)));
      }
      const nodeDiagMatch = !hub && pathname.match(/^\/api\/nodes\/([^/]+)\/(doctor|logs)$/);
      if (nodeDiagMatch && req.method === "GET") {
        const peerId = decodeURIComponent(nodeDiagMatch[1]);
        if (nodeDiagMatch[2] === "doctor") return sendJson(res, 200, await getMeshClient().doctorNode(peerId));
        const lines = Number.parseInt(url.searchParams.get("lines") || "120", 10) || 120;
        return sendJson(res, 200, await getMeshClient().getNodeLogs(peerId, { lines }));
      }
      const nodeOpsMatch = !hub && pathname.match(/^\/api\/nodes\/([^/]+)\/ops\/(restart|update)$/);
      if (nodeOpsMatch && req.method === "POST") {
        const peerId = decodeURIComponent(nodeOpsMatch[1]);
        const action = nodeOpsMatch[2];
        return sendJson(res, 200, await getMeshClient().opsNode(peerId, action, await readJsonBody(req)));
      }
      const nodeMatch = !hub && mode === "relay" && pathname.match(/^\/api\/nodes\/([^/]+)$/);
      if (nodeMatch && req.method === "DELETE") {
        return sendJson(res, 200, await getMeshClient().removeRelayPeer(decodeURIComponent(nodeMatch[1])));
      }

      if (pathname === "/api/flows") {
        if (req.method === "GET") return sendJson(res, 200, { flows: listFlows(projectRoot) });
        if (req.method === "POST") {
          const flow = saveFlow(projectRoot, await readJsonBody(req), { mode: "create" });
          scheduleBroadcast("board_changed");
          return sendJson(res, 201, flow);
        }
      }

      const flowMatch = pathname.match(/^\/api\/flows\/([^/]+)$/);
      if (flowMatch && ["PUT", "DELETE"].includes(req.method)) {
        const id = decodeURIComponent(flowMatch[1]);
        let result;
        if (req.method === "DELETE") result = deleteFlow(projectRoot, id);
        else {
          const body = await readJsonBody(req);
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a flow object.");
          if (body.id !== undefined && body.id !== id) throw new Error("The flow ID must match the URL.");
          result = saveFlow(projectRoot, { ...body, id }, { mode: "update" });
        }
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, result);
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        return sendJson(res, 200, { projectRoot: hub ? requestProject.id : projectRoot, tasks: listBoardTasks(projectRoot) });
      }

      function taskInput(body, taskId) {
        if (!hub) return body;
        if (body.deliveryHook) throw new Error("Delivery hooks run on a device. Use mark_shipped on the Relay Hub.");
        if (body.artifactDir !== undefined && body.artifactDir !== "" &&
            body.artifactDir !== `.duoship/artifacts/${taskId}/deliverables`) {
          throw new Error("Hub artifact tasks use their shared deliverables folder.");
        }
        return body;
      }

      if (req.method === "POST" && pathname === "/api/tasks") {
        const body = await readJsonBody(req);
        const created = createBoardTask(projectRoot, {
          ...taskInput(body, body.id),
          createdByNode: hub ? context.actor || "hub" : loadMeshConfig().self,
        });
        scheduleBroadcast("board_changed");
        return sendJson(res, 201, created);
      }

      function assertNotLanding(taskId) {
        if (hub && landingTasks.has(`${requestProject.id}/${taskId}`)) {
          throw Object.assign(new Error("This task is being landed. Refresh after it finishes."), { status: 409 });
        }
      }

      const taskFlowMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/flow$/);
      if (req.method === "POST" && taskFlowMatch) {
        const taskId = validateTaskId(decodeURIComponent(taskFlowMatch[1]));
        const input = await readJsonBody(req);
        assertNotLanding(taskId);
        const result = advanceTaskFlow(projectRoot, taskId, input);
        scheduleBroadcast("board_changed");
        scheduleBroadcast("timeline_delta", taskId);
        return sendJson(res, 200, result);
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        if (req.method === "GET") {
          const t = getBoardTask(projectRoot, taskId);
          if (!t) return sendJson(res, 404, { error: "Task not found" });
          return sendJson(res, 200, t);
        }
        if (req.method === "PATCH") {
          const body = await readJsonBody(req);
          assertNotLanding(taskId);
          const updated = updateBoardTask(projectRoot, taskId, taskInput(body, taskId));
          scheduleBroadcast("board_changed");
          return sendJson(res, 200, updated);
        }
        if (req.method === "DELETE") {
          assertNotLanding(taskId);
          const ok = deleteBoardTask(projectRoot, taskId);
          scheduleBroadcast("board_changed");
          return sendJson(res, ok ? 200 : 404, { deleted: ok });
        }
      }

      const deliverablesMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/deliverables(?:\/file\/(.+))?$/);
      if (deliverablesMatch) {
        const taskId = decodeURIComponent(deliverablesMatch[1]);
        const task = getBoardTask(projectRoot, taskId) || listArchivedTasks(projectRoot).find(({ id }) => id === taskId);
        if (task?.taskKind !== "artifact") return sendJson(res, 404, { error: "Artifact task not found" });
        const dir = resolveArtifactDir(projectRoot, task);
        if (deliverablesMatch[2] && ["GET", "HEAD"].includes(req.method)) {
          const file = findDeliverableFile(dir, loadDeliverables(dir, task.id), decodeURIComponent(deliverablesMatch[2]));
          return file ? streamArtifact(req, res, file) : sendJson(res, 404, { error: "Artifact not found" });
        }
        if (!deliverablesMatch[2] && req.method === "GET") {
          const manifest = loadDeliverables(dir, task.id);
          const state = getArtifactReviewState(dir, task, manifest);
          let verified = null;
          if (manifest && url.searchParams.get("verify") === "1") {
            try {
              verifyDeliverablesIntegrity(dir, task.id, manifest);
              verified = true;
            } catch {
              verified = false;
            }
          }
          return sendJson(res, 200, { manifest, ...state, verified });
        }
        if (!deliverablesMatch[2] && req.method === "POST") {
          const body = await readJsonBody(req);
          const manifest = registerTaskDeliverables(projectRoot, task.id, body.items);
          scheduleBroadcast("timeline_delta", task.id);
          return sendJson(res, 201, manifest);
        }
      }

      const deliveryMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/deliver$/);
      if (req.method === "POST" && deliveryMatch) {
        const taskId = decodeURIComponent(deliveryMatch[1]);
        const body = await readJsonBody(req);
        if (hub) {
          const task = getBoardTask(projectRoot, taskId);
          if (body.mode === "hook" || body.hookId || (body.mode === undefined && task?.deliveryHook)) {
            return sendJson(res, 403, { error: "Delivery hooks run on a device. Use mark_shipped on the Relay Hub." });
          }
          if (body.mode === undefined) body.mode = "mark_shipped";
          body.skipReviewGate = false;
        }
        if (body.requireReady) {
          const task = getBoardTask(projectRoot, taskId);
          if (task?.status !== "shipped") {
            const blocked = task && task.status === "needs_human" && taskBlockers(task,
              buildTaskTimeline(projectRoot, taskId, timelineOptions));
            if (!blocked || blocked.failedQa) {
              return sendJson(res, 409, { error: String(body.lang).startsWith("zh")
                ? "任务状态或验收结果已变化。请检查最新进展后重试。"
                : "Task status or QA results changed. Review the latest progress before retrying." });
            }
          }
        }
        const result = deliverArtifact(projectRoot, taskId, body);
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, result);
      }

      const timelineMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/timeline$/);
      if (timelineMatch && ["GET", "POST"].includes(req.method)) {
        const taskId = validateTaskId(assertSafeBasename(decodeURIComponent(timelineMatch[1]), "task ID"));
        if (req.method === "GET") return sendJson(res, 200, buildTaskTimeline(projectRoot, taskId, timelineOptions));
        const stage = mutateTaskTimeline(projectRoot, taskId, await readJsonBody(req));
        scheduleBroadcast("timeline_delta", taskId);
        return sendJson(res, 200, stage);
      }

      const diffMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/diff$/);
      if (req.method === "GET" && diffMatch) {
        const taskId = decodeURIComponent(diffMatch[1]);
        const previews = listTimelinePreviews(projectRoot, taskId);
        try {
          const full = url.searchParams.get("full") === "1";
          const node = hub && getBoardTask(projectRoot, taskId)?.worktreeNode;
          if (hub && !node) throw new Error("This task has no worktree device.");
          const diff = hub
            ? await hub.peerCall(node, "GET", `/worktrees/${validateTaskId(taskId)}/diff${full ? "?full=1" : ""}`, { project: requestProject.id })
            : getTaskWorkspaceDiff(projectRoot, taskId, { full });
          return sendJson(res, 200, { ...diff, previews });
        } catch (err) {
          return sendJson(res, 200, { taskId, repos: [], previews, note: err.message });
        }
      }

      const archMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/archive$/);
      if (req.method === "POST" && archMatch) {
        const taskId = decodeURIComponent(archMatch[1]);
        const body = await readJsonBody(req);
        assertNotLanding(taskId);
        const archived = archiveBoardTask(projectRoot, taskId, { lang: body.lang || "" });
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, archived);
      }

      const restoreMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/restore$/);
      if (req.method === "POST" && restoreMatch) {
        const taskId = decodeURIComponent(restoreMatch[1]);
        const body = await readJsonBody(req);
        const restored = restoreBoardTask(projectRoot, taskId, { lang: body.lang || "" });
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, restored);
      }

      const qaMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/qa$/);
      if (req.method === "GET" && qaMatch) {
        const taskId = decodeURIComponent(qaMatch[1]);
        return sendJson(res, 200, getTaskQaMatrix(projectRoot, taskId));
      }

      const recMatch = pathname.match(/^\/api\/qa\/recommend$/);
      if (req.method === "POST" && recMatch) {
        const body = await readJsonBody(req);
        return sendJson(
          res,
          200,
          recommendQaPlan(projectRoot, body.changedFiles || [], body.overrideLevel || "")
        );
      }

      const reviewMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/review$/);
      if (hub && req.method === "POST" && reviewMatch) {
        const taskId = validateTaskId(decodeURIComponent(reviewMatch[1]));
        const body = await readJsonBody(req);
        assertNotLanding(taskId);
        const record = await hub.review(requestProject, taskId, body);
        scheduleBroadcast("board_changed");
        scheduleBroadcast("timeline_delta", taskId);
        return sendJson(res, 200, record);
      }

      if (hub && context.device && pathname === "/api/jobs" && req.method === "POST") {
        const job = await readJsonBody(req);
        const jobId = assertSafeBasename(job.jobId, "job ID");
        const taskId = validateTaskId(job.taskId);
        if (!getBoardTask(projectRoot, taskId)) return sendJson(res, 404, { error: "Task not found." });
        const safeJob = { ...job, taskId, jobId, projectRoot: fs.realpathSync(projectRoot),
          target: job.target === "local" ? context.actor : job.target };
        fs.mkdirSync(jobsDir, { recursive: true });
        writeJsonAtomic(path.join(jobsDir, `${jobId}.json`), safeJob);
        scheduleBroadcast("job_delta", taskId);
        return sendJson(res, 200, { saved: true });
      }

      const landMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/land$/);
      if (req.method === "POST" && landMatch) {
        const taskId = decodeURIComponent(landMatch[1]);
        const body = await readJsonBody(req);
        const isZh = String(body.lang || "").startsWith("zh");
        const task = getBoardTask(projectRoot, taskId);
        if (task?.taskKind === "artifact") throw new Error("Use /deliver for artifact tasks.");
        if (body.requireReady) {
          const blockers = task && taskBlockers(task, buildTaskTimeline(projectRoot, taskId, timelineOptions));
          if (!task || task.status !== "needs_human" || Object.values(blockers).some(Boolean)) {
            return sendJson(res, 409, {
              error: isZh ? "任务状态或验收结果已变化。请检查最新进展后重试。"
                : "Task status or QA results changed. Review the latest progress before retrying.",
            });
          }
        }
        if (hub && !task?.worktreeNode) return sendJson(res, 409, { error: "Assign a device to this task's worktree first." });
        assertNotLanding(taskId);
        const land = appendTimelineStage(projectRoot, taskId, { phase: "land", status: "running" });
        const key = hub ? `${requestProject.id}/${taskId}` : null;
        if (hub) landingTasks.add(key);
        let result;
        try {
          result = hub
            ? await hub.peerCall(task.worktreeNode, "POST", `/worktrees/${validateTaskId(taskId)}/land`, {
              project: requestProject.id, body: { push: body.push === true },
            })
            : landTaskWorkspace(projectRoot, taskId, {
              push: Boolean(body.push),
              skipReviewGate: Boolean(body.skipReviewGate),
            });
        } catch (error) {
          appendTimelineStage(projectRoot, taskId, {
            id: land.id, phase: "land", status: "failed", summary: error.message,
          });
          throw error;
        } finally {
          if (hub) landingTasks.delete(key);
        }
        if (getBoardTask(projectRoot, taskId)) {
          const summary = result.landed.map((l) => `${l.repoId}@${l.baseBranch} (${l.commit})`).join(", ");
          updateBoardTask(projectRoot, taskId, {
            status: "shipped",
            challengeActive: false,
            worktreeDir: "",
            lang: body.lang || "",
            appendLog: isZh
              ? `已通过工作台合入主干并清理工作区（${summary}）。`
              : `Landed via DuoShip UI (${summary}).`,
          });
        }
        appendTimelineStage(projectRoot, taskId, {
          id: land.id, phase: "land", status: "passed",
          summary: "Merged the approved changes.", summaryZh: "已合入通过验收的改动。",
          commits: Object.fromEntries(result.landed.map((entry) => [entry.repoId, entry.commit])),
        });
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, result);
      }

      const completeMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/complete$/);
      if (req.method === "POST" && completeMatch) {
        const taskId = validateTaskId(decodeURIComponent(completeMatch[1]));
        const body = await readJsonBody(req);
        const isZh = String(body.lang || "").startsWith("zh");
        const task = getBoardTask(projectRoot, taskId);
        if (!task) return sendJson(res, 404, { error: "Task not found" });
        if (task.taskKind === "artifact") {
          throw new Error(isZh ? "产物任务请通过交付操作完成。" : "Use /deliver for artifact tasks.");
        }
        assertNotLanding(taskId);
        const updated = updateBoardTask(projectRoot, taskId, {
          status: "shipped",
          challengeActive: false,
          worktreeDir: "",
          ...(task.worktreeNode ? { worktreeNode: "" } : {}),
          lang: body.lang || "",
          appendLog: isZh ? "已在工作台直接确认并标记为已上线。" : "Marked shipped directly via DuoShip workbench.",
        });
        appendTimelineStage(projectRoot, taskId, {
          phase: "land",
          status: "passed",
          summary: "Marked shipped after confirmation.",
          summaryZh: "已确认完成并标记为已上线。",
        });
        scheduleBroadcast("board_changed");
        scheduleBroadcast("timeline_delta", taskId);
        return sendJson(res, 200, updated);
      }

      const cleanMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/clean$/);
      if (req.method === "POST" && cleanMatch) {
        const taskId = decodeURIComponent(cleanMatch[1]);
        const body = await readJsonBody(req);
        const isZh = String(body.lang || "").startsWith("zh");
        if (hub) return sendJson(res, 403, { error: "Clean the worktree on its device." });
        const result = cleanTaskWorkspace(projectRoot, taskId, {
          force: Boolean(body.force),
          deleteRemote: Boolean(body.deleteRemote),
        });
        if (getBoardTask(projectRoot, taskId)) {
          updateBoardTask(projectRoot, taskId, {
            worktreeDir: "",
            lang: body.lang || "",
            appendLog: isZh ? "已清理隔离工作区。" : "Worktree cleaned via DuoShip UI.",
          });
        }
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, result);
      }

      const reworkMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/rework$/);
      if (req.method === "POST" && reworkMatch) {
        const taskId = decodeURIComponent(reworkMatch[1]);
        const body = await readJsonBody(req);
        const isZh = String(body.lang || "").startsWith("zh");
        assertNotLanding(taskId);
        const existing = getBoardTask(projectRoot, taskId);
        if (!existing) return sendJson(res, 404, { error: "Task not found" });
        if (existing.reviewRound >= existing.maxReviewRounds && body.forceOverride !== true) {
          return sendJson(res, 409, {
            error: isZh
              ? `已触发 2 轮熔断上限：任务 "${taskId}" 已达最大返工轮次 (${existing.maxReviewRounds})。如需强制继续请显式确认。`
              : `Hard circuit-breaker: task "${taskId}" already reached maxReviewRounds (${existing.maxReviewRounds}). Pass forceOverride=true to override manually.`,
            code: "MAX_REVIEW_ROUNDS_REACHED",
          });
        }
        if (existing.taskKind === "artifact" && existing.status === "shipped") throw new Error("This artifact task has already shipped.");
        const timecode = body.timecode !== undefined ? String(body.timecode).trim() : "";
        if (timecode && !/^(?:\d+:[0-5]\d:[0-5]\d|\d+:[0-5]\d)$/.test(timecode)) {
          throw new Error(isZh ? "时间点格式为 0:06 或 1:02:03。" : "Enter a timecode like 0:06 or 1:02:03.");
        }
        const itemId = body.itemId !== undefined ? assertSafeBasename(body.itemId, "deliverable ID") : "";
        if (itemId && (existing.taskKind !== "artifact" ||
            !loadDeliverables(resolveArtifactDir(projectRoot, existing), existing.id)?.items.some(({ id }) => id === itemId))) {
          throw new Error(isZh ? "该产物已不存在，请刷新后重试。" : "This deliverable is no longer available. Refresh and try again.");
        }
        const comment = String(body.note || (isZh ? "工作台打回修改" : "Rework requested from DuoShip UI")).trim();
        const note = [timecode && `[${timecode}]`, itemId && `[${itemId}]`, comment].filter(Boolean).join(" ");
        const round = existing.reviewRound + 1;
        const phase = existing.challengeActive
          ? ({ coding: "coding", review: "review", testing: "qa" })[existing.status] || "review"
          : "review";
        mutateTaskTimeline(projectRoot, taskId, {
          stage: {
            id: `revision-${round}`, phase,
            status: "info", title: "Revision requested", titleZh: "已提出修改意见",
            round, summary: note,
          },
          event: { id: "request", text: note, timecode, itemId },
        });
        const updated = updateBoardTask(projectRoot, taskId, {
          status: "coding",
          challengeActive: false,
          reviewRound: round,
          forceOverride: body.forceOverride === true,
          lang: body.lang || "",
          appendLog: isZh ? `退回修改：${note}` : `Rework requested: ${note}`,
        });
        scheduleBroadcast("board_changed");
        return sendJson(res, 200, {
          task: updated,
          reworkPrompt: [
            isZh ? `请继续任务 ${taskId}，使用中文回复并修复以下审校/验收问题：\n${note}`
              : `Resume task ${taskId} in DuoShip and fix the following review/QA issue:\n${note}`,
            flowPrompt(updated, listFlows(projectRoot), isZh),
          ].join("\n\n"),
        });
      }

      const exportMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/export$/);
      if (req.method === "POST" && exportMatch) {
        const taskId = decodeURIComponent(exportMatch[1]);
        const out = exportStaticHtmlReport(projectRoot, taskId);
        return sendJson(res, 200, {
          ...out,
          downloadUrl: `/api/artifacts/${encodeURIComponent(taskId)}/report.html`,
        });
      }

      if (["GET", "HEAD"].includes(req.method) && pathname.startsWith("/api/artifacts/")) {
        const relative = decodeURIComponent(pathname.slice("/api/artifacts/".length));
        const root = path.resolve(getDefaultArtifactsRoot(projectRoot));
        if (!fs.existsSync(root)) return sendJson(res, 404, { error: "Artifact not found" });
        let file;
        try {
          if (fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe artifact root.");
          if (isPathInside(projectRoot, root)) {
            resolveContainedPath(projectRoot, path.relative(projectRoot, root).split(path.sep).join("/"));
          }
          file = resolveContainedPath(root, relative);
        } catch {
          return sendJson(res, 404, { error: "Artifact not found" });
        }
        return streamArtifact(req, res, file);
      }

      if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "Not found" });

      // Serve static UI SPA assets
      const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const staticPath = path.resolve(PUBLIC_DIR, safeRel);
      if (isPathInside(PUBLIC_DIR, staticPath) && fs.existsSync(staticPath) && fs.statSync(staticPath).isFile()) {
        return serveFile(res, staticPath);
      }
      return serveFile(res, path.join(PUBLIC_DIR, "index.html"));
    } catch (err) {
      if (res.destroyed || res.writableEnded) return;
      return sendJson(res, err.status || 400, { error: err.message || String(err) });
    }
  }

  const server = http.createServer(handle);
  return {
    server,
    handle,
    broadcast(type, projectId) { broadcastUpdate(type, null, projectId); },
    endSession(session) {
      if (!session) return;
      for (const res of sseClients) if (res.relaySession === session) res.end();
    },
    async stop() {
      for (const close of hubFlowWatchers.values()) close();
      hubFlowWatchers.clear();
      closeJobs();
      closeProjectWatchers();
      for (const res of sseClients) res.end();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    },
  };
}

export function startUiServer({ port = 4600, host = "127.0.0.1", ...options } = {}) {
  const ui = createUiServer({ host, ...options });
  return new Promise((resolve, reject) => {
    ui.server.once("error", reject);
    ui.server.listen(port, host, () => {
      ui.server.removeListener("error", reject);
      resolve();
    });
  }).then(() => ({ ...ui, host, port: ui.server.address().port }), async (error) => {
    await ui.stop();
    throw error;
  });
}
