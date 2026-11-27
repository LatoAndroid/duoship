/**
 * Symmetric Peer Mesh Client & Unified Local/Remote Job Dispatcher.
 *
 * Security & durability invariants:
 * - Remote routes persist to `~/.duoship/controller-routes.json` (bounded LRU of 200 entries).
 * - `pullRemoteArtifacts` validates taskId/targetId, fetches & validates `run-result.json` FIRST,
 *   then downloads ONLY single-segment media filenames declared inside it within a strict root boundary.
 */

import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { getBoardTask } from "../core/board.mjs";
import {
  assertSafeBasename,
  getHomeStateDir,
  getRoleAgentProfile,
  isPathInside,
  loadMeshConfig,
  loadProjectConfig,
  readJsonIfExists,
  writePrivateFile,
} from "../core/config.mjs";
import {
  DELIVERABLES_FILE, MAX_CAPTURE_FILE_BYTES, MAX_CAPTURE_TOTAL_BYTES, registerTaskDeliverables, requireArtifactTask,
  resolveArtifactDir, resolveContainedPath, validateDeliverablesManifest, verifyDeliverablesIntegrity,
} from "../core/deliverables.mjs";
import { ingestQaRun, validateRunResult } from "../core/qa.mjs";
import { createJobRunner, TERMINAL_JOB_STATES } from "../core/runner.mjs";
import { validateTaskId } from "../core/worktree.mjs";

const TARGET_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_REMOTE_ARTIFACT_BYTES = 25 * 1024 * 1024;
const MAX_STORED_ROUTES = 200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assertSafeSingleFileName(fileName) {
  return assertSafeBasename(fileName, "remote artifact filename");
}

function resolveContainedFile(baseDir, fileName) {
  const safe = assertSafeSingleFileName(fileName);
  const full = path.resolve(baseDir, safe);
  if (!isPathInside(baseDir, full)) {
    throw new Error(`Path traversal rejected for "${fileName}"`);
  }
  return full;
}

function resolvePeerToken(peerCfg) {
  if (peerCfg.token && typeof peerCfg.token === "string") return peerCfg.token.trim();
  if (peerCfg.tokenEnv && process.env[peerCfg.tokenEnv]) {
    return process.env[peerCfg.tokenEnv].trim();
  }
  if (peerCfg.tokenFile) {
    const expanded = peerCfg.tokenFile.replace(/^~(?=$|\/|\\)/, os.homedir());
    if (fs.existsSync(expanded)) return fs.readFileSync(expanded, "utf8").trim();
  }
  return "";
}

export function createMeshClient(projectRoot) {
  const projectCfg = loadProjectConfig(projectRoot);
  const projectIdentity = fs.realpathSync(projectRoot);
  const homeDir = getHomeStateDir();
  const stateDir = path.join(homeDir, "controller-jobs");
  const routesFile = path.join(homeDir, "controller-routes.json");

  const localRunner = createJobRunner({
    stateDir,
    projectRoot: projectIdentity,
    defaultAdapter: projectCfg.agents?.executor || "codex",
    defaultSandbox: "workspace-write",
    serial: false,
    customAdapters: projectCfg.adapters || {},
  });

  const remoteRoutes = new Map();
  const savedRoutes = readJsonIfExists(routesFile, {});
  if (savedRoutes && typeof savedRoutes === "object") {
    for (const [k, v] of Object.entries(savedRoutes)) {
      if (v && v.target && v.remoteJobId) remoteRoutes.set(k, v);
    }
  }

  function persistRoutes() {
    const entries = [...remoteRoutes.entries()].slice(-MAX_STORED_ROUTES);
    remoteRoutes.clear();
    const out = {};
    for (const [k, v] of entries) {
      remoteRoutes.set(k, v);
      out[k] = v;
    }
    try {
      writePrivateFile(routesFile, JSON.stringify(out, null, 2) + "\n");
    } catch {
      // ignore if home is read-only
    }
  }

  async function peerFetch(peerName, endpoint, { method = "GET", body, timeoutMs = 15000, raw = false, download } = {}) {
    const mesh = loadMeshConfig();
    const cfg = mesh.peers?.[peerName];
    if (!cfg || !cfg.url) {
      throw new Error(`Peer "${peerName}" is not configured in ~/.duoship/mesh.json.`);
    }
    const token = resolvePeerToken(cfg);
    const baseUrl = cfg.url.replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (!raw && !download) headers.Accept = "application/json";
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const resp = await fetch(`${baseUrl}${endpoint}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
        ...(download ? { redirect: "error" } : {}),
      });
      if (download) {
        if (!resp.ok || !resp.body) {
          await resp.body?.cancel();
          throw new Error(`Peer ${peerName} HTTP ${resp.status}`);
        }
        if (Number(resp.headers.get("content-length")) > download.limit) {
          await resp.body.cancel();
          throw new Error("Remote capture exceeds its byte limit.");
        }
        let bytes = 0;
        const cap = new Transform({
          transform(chunk, _encoding, done) {
            bytes += chunk.length;
            if (bytes > download.limit) return done(new Error("Remote capture exceeds its byte limit."));
            done(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(resp.body), cap, fs.createWriteStream(download.file, { flags: "wx" }));
        return;
      }
      if (raw) {
        if (!resp.ok) throw new Error(`Peer ${peerName} HTTP ${resp.status}`);
        const contentLen = Number(resp.headers.get("content-length") || 0);
        if (contentLen > MAX_REMOTE_ARTIFACT_BYTES) {
          throw new Error(`Remote artifact exceeds ${MAX_REMOTE_ARTIFACT_BYTES} byte safety cap.`);
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.length > MAX_REMOTE_ARTIFACT_BYTES) {
          throw new Error(`Remote artifact exceeds ${MAX_REMOTE_ARTIFACT_BYTES} byte safety cap.`);
        }
        return buf;
      }
      const text = await resp.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      if (!resp.ok) {
        throw new Error(`Peer ${peerName} HTTP ${resp.status}: ${data.error || text}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function isLocalTarget(target) {
    const mesh = loadMeshConfig();
    return !target || target === "local" || target === "self" || target === mesh.self;
  }

  function snapshotRemote(target, jobId, snap) {
    const record = { ...snap, jobId, target, projectRoot: remoteRoutes.get(jobId)?.projectRoot || projectIdentity };
    if (record.taskId) {
      const file = resolveContainedFile(stateDir, `${jobId}.json`);
      const temporary = `${file}.${process.pid}.tmp`;
      const snapshot = JSON.stringify(record, null, 2) + "\n";
      if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== snapshot) {
        fs.writeFileSync(temporary, snapshot);
        fs.renameSync(temporary, file);
      }
    }
    return record;
  }

  async function getSnapshot(jobId) {
    const local = localRunner.get(jobId);
    if (local && !local.target) return { ...local, target: "local" };
    const route = remoteRoutes.get(jobId);
    if (route) {
      const snap = await peerFetch(route.target, `/jobs/${encodeURIComponent(route.remoteJobId)}`);
      return snapshotRemote(route.target, jobId, snap);
    }
    if (local?.target) return local;
    throw new Error(`Job not found: ${jobId}`);
  }

  async function waitJob(jobId, waitSeconds = 90) {
    const capped = Math.max(0, Math.min(Number(waitSeconds) || 0, 180));
    const deadline = Date.now() + capped * 1000;
    let snap = await getSnapshot(jobId);
    while (!TERMINAL_JOB_STATES.has(snap.status) && Date.now() < deadline) {
      await sleep(1200);
      snap = await getSnapshot(jobId);
    }
    return snap;
  }

  return {
    async listNodes() {
      const mesh = loadMeshConfig();
      const nodes = [
        {
          id: mesh.self,
          self: true,
          online: true,
          tags: mesh.peers?.[mesh.self]?.tags || [process.platform, process.arch],
          ...localRunner.health(),
        },
      ];
      const remoteEntries = Object.entries(mesh.peers || {}).filter(([id]) => id !== mesh.self);
      await Promise.all(
        remoteEntries.map(async ([id, cfg]) => {
          try {
            const health = await peerFetch(id, "/health", { timeoutMs: 3500 });
            nodes.push({
              id,
              self: false,
              online: true,
              url: cfg.url,
              tags: cfg.tags || [],
              vms: cfg.vms || [],
              ...health,
            });
          } catch (err) {
            nodes.push({
              id,
              self: false,
              online: false,
              url: cfg.url || "",
              tags: cfg.tags || [],
              vms: cfg.vms || [],
              error: err.message,
            });
          }
        })
      );
      return { self: mesh.self, nodes };
    },

    async startJob({
      target = "local",
      cwd = "",
      prompt,
      adapter = "",
      sandbox = "",
      model = "",
      reasoningEffort = "",
      role = "",
      taskId = "",
      stagePhase = "",
      stageTitle = "",
      waitSeconds = 20,
    }) {
      const liveCfg = loadProjectConfig(projectRoot);
      const local = isLocalTarget(target);
      const effectiveRole = role || (local ? "executor" : "qaRunner");
      const roleProfile = getRoleAgentProfile(liveCfg, effectiveRole);

      let stageRound;
      const phase = stagePhase || ({ reviewer: "review", qaRunner: "qa" })[effectiveRole] || "coding";
      let taskAdapter = "";
      let taskModel = "";
      if (taskId) {
        try {
          const card = getBoardTask(projectRoot, taskId);
          if (card) {
            stageRound = card.reviewRound + 1;
            if (effectiveRole === "reviewer") {
              taskAdapter = card.reviewerAdapter || "";
              taskModel = card.reviewerModel || "";
            } else if (effectiveRole === "qaRunner") {
              taskAdapter = card.qaAdapter || "";
              taskModel = card.qaModel || "";
            } else {
              taskAdapter = card.executorAdapter || "";
              taskModel = card.executorModel || "";
            }
          }
        } catch {
          // Non-standard taskId; skip board lookup
        }
      }

      const resolvedAdapter = adapter || taskAdapter || roleProfile.adapter || "codex";
      const sameAdapterAsProfile = resolvedAdapter === roleProfile.adapter;
      const resolvedModel =
        model || taskModel || (sameAdapterAsProfile ? roleProfile.model : "");
      const resolvedEffort =
        reasoningEffort || (sameAdapterAsProfile ? roleProfile.reasoningEffort : "");

      if (local) {
        const snap = localRunner.start({
          prompt,
          cwd: cwd || projectRoot,
          adapter: resolvedAdapter,
          sandbox: sandbox || "workspace-write",
          model: resolvedModel,
          reasoningEffort: resolvedEffort,
          taskId,
          stagePhase: phase,
          stageTitle,
          stageRound,
        });
        return await waitJob(snap.jobId, waitSeconds);
      }
      const remoteSnap = await peerFetch(target, "/jobs", {
        method: "POST",
        body: {
          prompt,
          cwd,
          adapter: resolvedAdapter,
          sandbox,
          model: resolvedModel,
          reasoningEffort: resolvedEffort,
          taskId,
          stagePhase: phase,
          stageTitle,
          stageRound,
        },
      });
      const wrappedId = `${target}__${remoteSnap.jobId}`;
      remoteRoutes.set(wrappedId, { target, remoteJobId: remoteSnap.jobId, projectRoot: projectIdentity });
      persistRoutes();
      const started = snapshotRemote(target, wrappedId, remoteSnap);
      return waitSeconds > 0 ? await waitJob(wrappedId, waitSeconds) : started;
    },

    waitJob,
    getSnapshot,

    async replyJob(jobId, { prompt, waitSeconds = 60 }) {
      const local = localRunner.get(jobId);
      if (local && !local.target) {
        localRunner.reply(jobId, { prompt });
        return await waitJob(jobId, waitSeconds);
      }
      const route = remoteRoutes.get(jobId);
      if (!route) throw new Error(`Job not found: ${jobId}`);
      await peerFetch(route.target, `/jobs/${encodeURIComponent(route.remoteJobId)}/reply`, {
        method: "POST",
        body: { prompt },
      });
      return await waitJob(jobId, waitSeconds);
    },

    async cancelJob(jobId) {
      const local = localRunner.get(jobId);
      if (local && !local.target) return { ...localRunner.cancel(jobId), target: "local" };
      const route = remoteRoutes.get(jobId);
      if (!route) throw new Error(`Job not found: ${jobId}`);
      const snap = await peerFetch(
        route.target,
        `/jobs/${encodeURIComponent(route.remoteJobId)}/cancel`,
        { method: "POST" }
      );
      return snapshotRemote(route.target, jobId, snap);
    },

    async pullRemoteCapture(peerName, taskId, destDir) {
      const task = requireArtifactTask(projectRoot, taskId);
      if (task.status === "shipped") throw new Error("This artifact task has already shipped.");
      const dir = resolveArtifactDir(projectRoot, task);
      if (destDir && path.resolve(destDir) !== dir) throw new Error("Destination must be the task artifact folder.");
      fs.mkdirSync(dir, { recursive: true });
      const staging = fs.mkdtempSync(path.join(dir, ".capture-"));
      const prefix = `/captures/${encodeURIComponent(task.id)}`;
      const receive = (name, limit) => peerFetch(peerName, `${prefix}/${encodeURIComponent(name)}`, {
        timeoutMs: 120000, download: { file: path.join(staging, name), limit },
      });
      try {
        await receive(DELIVERABLES_FILE, 1024 * 1024);
        const manifest = validateDeliverablesManifest(readJsonIfExists(path.join(staging, DELIVERABLES_FILE)), task.id);
        const files = new Map();
        for (const item of manifest.items) {
          if (!item.path) continue;
          const name = assertSafeBasename(item.path, "capture filename");
          const previous = files.get(name);
          if (previous && (previous.bytes !== item.bytes || previous.sha256 !== item.sha256)) {
            throw new Error("Conflicting metadata for remote capture file.");
          }
          if (name === DELIVERABLES_FILE || name === "review-verdict.json" || item.bytes > MAX_CAPTURE_FILE_BYTES) {
            throw new Error("Unsafe or oversized remote capture.");
          }
          files.set(name, item);
        }
        const total = [...files.values()].reduce((sum, { bytes }) => sum + bytes, 0);
        if (total > MAX_CAPTURE_TOTAL_BYTES) throw new Error("Remote capture exceeds total byte limit.");
        for (const [name, item] of files) await receive(name, item.bytes);
        verifyDeliverablesIntegrity(staging, task.id, manifest);
        const current = requireArtifactTask(projectRoot, task.id);
        if (current.status === "shipped" || resolveArtifactDir(projectRoot, current) !== dir) {
          throw new Error("Task changed during the capture pull. Retry with the current task.");
        }
        // 先完成整批校验，再换清单。失败时旧清单及其媒体仍可使用。
        const generation = `capture-${randomUUID()}`;
        const installed = resolveContainedPath(dir, generation);
        fs.unlinkSync(path.join(staging, DELIVERABLES_FILE));
        if (files.size) fs.renameSync(staging, installed);
        try {
          return registerTaskDeliverables(projectRoot, task.id, manifest.items.map((item) =>
            item.path ? { ...item, path: `${generation}/${item.path}` } : item));
        } catch (error) {
          fs.rmSync(installed, { recursive: true, force: true });
          throw error;
        }
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    },

    async pullRemoteArtifacts(peerName, taskId, targetId) {
      const safeTaskId = validateTaskId(taskId);
      if (!TARGET_ID_RE.test(String(targetId || ""))) {
        throw new Error(`Invalid targetId: "${targetId}"`);
      }

      // 1. Fetch and validate run-result.json BEFORE writing any peer-supplied files to disk.
      const runBuf = await peerFetch(
        peerName,
        `/artifacts/${encodeURIComponent(safeTaskId)}/${encodeURIComponent(targetId)}/run-result.json`,
        { raw: true, timeoutMs: 15000 }
      );
      let runResult;
      try {
        runResult = JSON.parse(runBuf.toString("utf8"));
      } catch {
        throw new Error(`Peer ${peerName} returned invalid JSON in run-result.json.`);
      }
      validateRunResult(runResult);
      if (runResult.taskId !== safeTaskId || runResult.targetId !== targetId) {
        throw new Error(
          `Mismatched run-result.json identity: expected ${safeTaskId}/${targetId}, got ${runResult.taskId}/${runResult.targetId}`
        );
      }

      // 2. Collect ONLY safe single-segment filenames explicitly declared in run-result.json.
      const declaredFiles = new Set();
      for (const c of runResult.cases || []) {
        for (const list of [c.screenshots || [], c.gifs || [], c.videos || []]) {
          for (const item of list) {
            const rawName = typeof item === "string" ? item : item?.path;
            if (!rawName) continue;
            declaredFiles.add(assertSafeSingleFileName(rawName));
          }
        }
      }

      // 3. Stage strictly inside an isolated temp directory with path containment checks.
      const tmpRoot = path.resolve(homeDir, "tmp-pull", safeTaskId, targetId);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.mkdirSync(tmpRoot, { recursive: true });

      try {
        fs.writeFileSync(resolveContainedFile(tmpRoot, "run-result.json"), runBuf);
        for (const safeName of declaredFiles) {
          const destPath = resolveContainedFile(tmpRoot, safeName);
          const buf = await peerFetch(
            peerName,
            `/artifacts/${encodeURIComponent(safeTaskId)}/${encodeURIComponent(targetId)}/${encodeURIComponent(safeName)}`,
            { raw: true, timeoutMs: 30000 }
          );
          fs.writeFileSync(destPath, buf);
        }
        return ingestQaRun(projectRoot, runResult, { sourceDir: tmpRoot });
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  };
}
