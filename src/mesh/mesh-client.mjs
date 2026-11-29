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
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { getBoardTask } from "../core/board.mjs";
import {
  assertSafeBasename,
  connectionMode,
  getDuoShipVersion,
  getHomeStateDir,
  getRoleAgentProfile,
  isPathInside,
  loadMeshConfig,
  loadProjectConfig,
  meshPeers,
  readJsonIfExists,
  writePrivateFile,
} from "../core/config.mjs";
import {
  DELIVERABLES_FILE, registerTaskDeliverables, requireArtifactTask,
  resolveArtifactDir, resolveContainedPath, validateDeliverablesManifest, verifyDeliverablesIntegrity,
} from "../core/deliverables.mjs";
import { ingestQaRun, validateRunResult } from "../core/qa.mjs";
import { detectAiClis } from "../core/detect.mjs";
import { collectNodeLogs, performNodeSelfUpdate, runNodeDoctor, scheduleNodeRestart } from "../core/node-ops.mjs";
import { createJobRunner, TERMINAL_JOB_STATES } from "../core/runner.mjs";
import { validateTaskId } from "../core/worktree.mjs";
import { createHubClient, relayRequest as relayJsonRequest } from "../relay/hub-client.mjs";
import { relayCredentials, relayEndpoint } from "../relay/config.mjs";
import { exchange } from "../relay/http.mjs";
import { isPeerId } from "../relay/protocol.mjs";
import { captureFiles, limitBytes, MAX_CAPTURE_MANIFEST_BYTES, MAX_REMOTE_ARTIFACT_BYTES } from "./file-transfer.mjs";

const TARGET_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const MAX_STORED_ROUTES = 200;
const HEALTH_FIELDS = [
  "ok", "hostname", "platform", "arch", "serial", "busy", "activeJobId", "runningJobs", "queueLength",
  "defaultAdapter", "defaultModel", "defaultReasoningEffort", "defaultSandbox", "duoshipVersion", "workspaceRoot", "aiClis", "vmRuntimes", "tags", "vms",
];

function publicHealth(health) {
  if (!health || typeof health !== "object" || Array.isArray(health)) throw new Error("Invalid peer health.");
  const result = Object.fromEntries(HEALTH_FIELDS.filter((key) => Object.hasOwn(health, key)).map((key) => [key, health[key]]));
  if (result.aiClis && typeof result.aiClis === "object") {
    result.aiClis = Object.fromEntries(Object.entries(result.aiClis).filter(([, value]) => value && typeof value === "object")
      .map(([name, { available, bin, output }]) => [name, { available, bin, output }]));
  }
  if (Array.isArray(result.vmRuntimes)) {
    result.vmRuntimes = result.vmRuntimes.filter((entry) => entry && typeof entry === "object")
      .map(({ type, bin, available, vms, warning }) => ({
        type, bin, available, vms,
        ...(typeof warning === "string" && warning ? { warning } : {}),
      }));
  }
  for (const key of ["tags", "vms"]) {
    if (Array.isArray(result[key])) result[key] = result[key].filter((entry) => typeof entry === "string");
    else delete result[key];
  }
  return result;
}

function publicPeerUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return "";
    return url.origin + (url.pathname === "/" ? "" : url.pathname);
  } catch {
    return "";
  }
}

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

export function createMeshClient(projectRoot, { mode: override, relayConfig, hubProject } = {}) {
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

  function getConnection() {
    const mesh = loadMeshConfig();
    const mode = override === "legacy" ? override : connectionMode(mesh, override);
    return { self: mesh.self, mode, peers: meshPeers(mesh, mode) };
  }

  function requireRemote({ mode }, routeMode = mode) {
    if (mode === "local") throw new Error("Local-only mode supports jobs and files on this computer only.");
    if (routeMode !== mode) throw new Error("This job uses a different connection mode. Switch back to resume it.");
  }

  function validateRelayTarget({ mode }, target) {
    if (mode === "relay" && !isPeerId(target)) throw new Error("Invalid relay peer ID.");
  }

  function getRelayTransport() {
    const credentials = relayConfig?.bridgeToken
      ? { relay: relayConfig.relay, token: relayConfig.bridgeToken, bridge: true, proxyMode: relayConfig.proxyMode }
      : relayConfig ?? relayCredentials();
    return { ...relayEndpoint(credentials.relay), ...credentials };
  }

  function getHub(connection = getConnection()) {
    if (connection.mode !== "relay" || relayConfig?.proxyMode) return null;
    const credentials = connection.relay ??= getRelayTransport();
    return credentials.proxyMode ? null : createHubClient(projectRoot, { project: hubProject, credentials });
  }

  async function relayRequest({ url, basePath, token, proxyMode }, endpoint, { method, headers, payload, signal }) {
    const scope = proxyMode ? "/_bridge" : "/_hub";
    const res = await exchange(new URL(basePath + scope + "/peers" + endpoint, url), {
      method, signal, headers: { ...headers, Authorization: `Bearer ${token}`,
        ...(payload === undefined ? {} : { "Content-Length": Buffer.byteLength(payload) }) },
    }, payload === undefined ? undefined : Readable.from([payload]));
    return { status: res.statusCode, length: Number(res.headers["content-length"]), stream: res };
  }

  async function publishSnapshot(snap) {
    if (!snap?.taskId || getConnection().mode !== "relay" || relayConfig?.proxyMode) return snap;
    const { jobId, taskId, status, target, stagePhase, stageTitle, stageRound, createdAt, startedAt, finishedAt,
      adapter, model, reasoningEffort, currentStep, challengeDetected, lastMessage, tailEvents, tailEventSeq, exitCode, error } = snap;
    await Promise.resolve().then(() => getHub()?.call("/api/jobs", "POST", {
      jobId, taskId, status, target, stagePhase, stageTitle, stageRound, createdAt, startedAt, finishedAt,
      adapter, model, reasoningEffort, currentStep, challengeDetected, lastMessage, tailEvents, tailEventSeq, exitCode, error,
    }, 3500)).catch(() => {
      // 作业由执行设备持久化。中继暂时不可达时仍返回执行结果，下次查询会重传。
    });
    return snap;
  }

  async function peerFetch(peerName, endpoint, {
    method = "GET", body, timeoutMs = 15000, download, connection = getConnection(), routeMode, discovery = false,
  } = {}) {
    requireRemote(connection, routeMode);
    const { mode, peers } = connection;
    const cfg = mode !== "relay" && Object.hasOwn(peers, peerName) ? peers[peerName] : null;
    if (mode !== "relay" && !cfg?.url) {
      throw new Error(`Peer "${peerName}" is not configured for the active connection mode.`);
    }
    if (!discovery) validateRelayTarget(connection, peerName);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (!download) headers.Accept = "application/json";
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const payload = body === undefined ? undefined : JSON.stringify(body);
      let response;
      if (mode === "relay") {
        connection.relay ??= getRelayTransport();
        response = await relayRequest(connection.relay, discovery ? "" : `/${peerName}${endpoint}`, {
          method, headers, payload, signal: controller.signal,
        });
      } else {
        const token = resolvePeerToken(cfg);
        if (token) headers.Authorization = `Bearer ${token}`;
        const resp = await fetch(cfg.url.replace(/\/+$/, "") + endpoint, {
          method, headers, body: payload, signal: controller.signal,
          ...(download ? { redirect: "error" } : {}),
        });
        response = { status: resp.status, length: Number(resp.headers.get("content-length")),
          stream: resp.body ? Readable.fromWeb(resp.body) : null };
      }
      const { status, length, stream } = response;
      const ok = status >= 200 && status < 300;
      const source = discovery ? "Relay" : `Peer ${peerName}`;
      if (download) {
        if (!ok || !stream) {
          stream?.destroy();
          throw new Error(`${source} HTTP ${status}`);
        }
        const message = `Remote ${download.kind} exceeds its byte limit.`;
        if (length > download.limit) {
          stream.destroy();
          throw new Error(message);
        }
        await pipeline(stream, limitBytes(download.limit, message), fs.createWriteStream(download.file, {
          flags: "wx", mode: 0o600,
        }), {
          signal: controller.signal,
        });
        return;
      }
      const chunks = [];
      if (stream) for await (const chunk of stream) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString("utf8");
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      if (!ok) {
        throw new Error(`${source} HTTP ${status}: ${data?.error || text}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function fetchJob(route, suffix = "", options = {}) {
    return peerFetch(route.target, `/jobs/${encodeURIComponent(route.remoteJobId)}${suffix}`, {
      ...options, routeMode: route.mode ?? "legacy",
    });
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
    if (local && !local.target) return publishSnapshot({ ...local, target: "local" });
    const route = remoteRoutes.get(jobId);
    if (route) {
      const snap = await fetchJob(route);
      return publishSnapshot(snapshotRemote(route.target, jobId, snap));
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
    hub: getHub,
    async createRelayInvite(body) {
      const connection = getConnection();
      if (connection.mode !== "relay") throw new Error("Select relay mode to invite a device.");
      const { relay, token, bridge } = getRelayTransport();
      return relayJsonRequest(relay, (bridge ? "/_bridge" : "/_hub") + "/invites", { token, method: "POST", body });
    },
    async removeRelayPeer(id) {
      const connection = getConnection();
      if (connection.mode !== "relay" || !isPeerId(id)) throw new Error("A relay device ID is required.");
      const { relay, token } = getRelayTransport();
      return relayJsonRequest(relay, `/_hub/peers/${id}`, { token, method: "DELETE" });
    },
    async listNodes() {
      const connection = getConnection();
      const { self, mode, peers } = connection;
      const nodes = [{
        id: self, self: true, online: true,
        tags: (Object.hasOwn(peers, self) && peers[self]?.tags) || [process.platform, process.arch],
        ...localRunner.health(),
      }];
      const result = { self, mode, duoshipVersion: getDuoShipVersion(), nodes };
      let entries;
      if (mode === "relay") {
        try {
          connection.relay = getRelayTransport();
        } catch {
          return { ...result, transport: { code: "relay_config", error: "Join a relay or configure relay-client.json for a legacy controller." } };
        }
        try {
          const discovery = await peerFetch(undefined, "", { connection, timeoutMs: 3500, discovery: true });
          if (!Array.isArray(discovery.peers)) throw new Error("Invalid relay peer list.");
          entries = discovery.peers.filter((peer) => isPeerId(peer?.id));
        } catch {
          return { ...result, transport: { code: "relay_unreachable", error: "Could not reach the relay peer service. Check the relay URL and device credential." } };
        }
      } else {
        entries = Object.entries(peers).filter(([id]) => id !== self)
          .map(([id, cfg]) => ({ id, url: publicPeerUrl(cfg?.url), tags: cfg?.tags, vms: cfg?.vms }));
      }
      const remote = await Promise.all(entries.map(async ({ id, online, url, tags = [], vms = [], connectedAt, lastSeenAt, disconnectReason }) => {
        const node = { id, self: false, tags, vms, ...(mode !== "relay" ? { url } : { connectedAt, lastSeenAt, disconnectReason }) };
        if (online === false) return { ...node, online };
        try {
          const health = await peerFetch(id, "/health", { connection, timeoutMs: 3500 });
          return { ...node, ...publicHealth(health), online: true };
        } catch {
          return { ...node, online: false, error: "Peer did not respond to its health check." };
        }
      }));
      nodes.push(...remote.filter((node) => mode !== "relay" || node.id !== self));
      return result;
    },

    async doctorNode(target = "local") {
      const connection = getConnection();
      const localOnly = !target || target === "local" || target === "self" ||
        (connection.mode !== "relay" && target === connection.self);
      const localDoctor = () => runNodeDoctor({
        projectRoot,
        homeDir,
        defaultAdapter: localRunner.health().defaultAdapter,
        defaultSandbox: localRunner.health().defaultSandbox,
        runnerHealth: localRunner.health(),
      });
      if (localOnly) return localDoctor();
      try {
        return await peerFetch(target, "/doctor", { connection, timeoutMs: 15_000 });
      } catch (err) {
        if (connection.mode === "relay" && target === connection.self) return localDoctor();
        throw err;
      }
    },

    async getNodeLogs(target = "local", { lines = 120 } = {}) {
      const connection = getConnection();
      const safeLines = Math.max(1, Math.min(400, Number.parseInt(String(lines || 120), 10) || 120));
      const localOnly = !target || target === "local" || target === "self" ||
        (connection.mode !== "relay" && target === connection.self);
      const localLogs = () => collectNodeLogs({ homeDir, lines: safeLines, recentJobs: localRunner.list() });
      if (localOnly) return localLogs();
      try {
        return await peerFetch(target, `/logs?lines=${safeLines}`, { connection, timeoutMs: 15_000 });
      } catch (err) {
        if (connection.mode === "relay" && target === connection.self) return localLogs();
        throw err;
      }
    },

    async opsNode(target = "local", action = "restart", body = {}) {
      if (!["restart", "update"].includes(action)) {
        throw new Error(`Unsupported node op "${action}". Expected "restart" or "update".`);
      }
      const connection = getConnection();
      const localOnly = !target || target === "local" || target === "self" ||
        (connection.mode !== "relay" && target === connection.self);
      const localOp = () => {
        if (action === "restart") {
          const r = scheduleNodeRestart({ homeDir });
          return { ok: true, restarting: Boolean(r.scheduled), ...(r.reason ? { reason: r.reason } : {}) };
        }
        const res = performNodeSelfUpdate();
        const shouldRestart = body.restart !== false && (res.updated || body.forceRestart === true);
        const r = shouldRestart ? scheduleNodeRestart({ homeDir }) : { scheduled: false };
        return { ...res, restarting: Boolean(r.scheduled), ...(r.reason ? { restartReason: r.reason } : {}) };
      };
      if (localOnly) return localOp();
      try {
        return await peerFetch(target, `/ops/${action}`, {
          connection,
          method: "POST",
          body: body && typeof body === "object" ? body : {},
          timeoutMs: action === "update" ? 75_000 : 15_000,
        });
      } catch (err) {
        if (connection.mode === "relay" && target === connection.self) return localOp();
        throw err;
      }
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
      idempotencyKey = "",
    }) {
      const liveCfg = loadProjectConfig(projectRoot);
      const connection = getConnection();
      const local = target === "" || target === "local" || target === "self" ||
        (connection.mode !== "relay" && (!target || target === connection.self));
      if (!local) {
        requireRemote(connection);
        validateRelayTarget(connection, target);
      }
      const effectiveRole = role || (local ? "executor" : "qaRunner");
      const roleProfile = getRoleAgentProfile(liveCfg, effectiveRole);

      let stageRound;
      const phase = stagePhase || ({ reviewer: "review", qaRunner: "qa" })[effectiveRole] || "coding";
      let taskAdapter = "";
      let taskModel = "";
      if (taskId) {
        try {
          const hub = getHub(connection);
          const card = hub ? await hub.getTask(taskId) : getBoardTask(projectRoot, taskId);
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

      let resolvedAdapter = adapter || taskAdapter || roleProfile.adapter || "codex";
      if (resolvedAdapter === "auto") {
        // 自动探测目标节点实际可用的 AI CLI，避免一台装了 Claude 一台装了 Codex 时硬编码失败。
        const preferred = ["codex", "claude", "gemini"];
        if (local) {
          const clis = detectAiClis();
          resolvedAdapter = preferred.find((name) => clis[name]?.available) || roleProfile.adapter || "codex";
        } else {
          try {
            const health = await peerFetch(target, "/health", { connection, timeoutMs: 4000 });
            const order = [health?.defaultAdapter, ...preferred].filter(Boolean);
            resolvedAdapter = order.find((name) => health?.aiClis?.[name]?.available) || health?.defaultAdapter || "codex";
          } catch {
            resolvedAdapter = roleProfile.adapter || "codex";
          }
        }
      }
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
          idempotencyKey,
        });
        return await waitJob(snap.jobId, waitSeconds);
      }
      const remoteSnap = await peerFetch(target, "/jobs", {
        connection,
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
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      });
      const wrappedId = `${target}__${remoteSnap.jobId}`;
      remoteRoutes.set(wrappedId, { target, remoteJobId: remoteSnap.jobId, projectRoot: projectIdentity, mode: connection.mode });
      persistRoutes();
      const started = await publishSnapshot(snapshotRemote(target, wrappedId, remoteSnap));
      return waitSeconds > 0 ? await waitJob(wrappedId, waitSeconds) : started;
    },

    async peerChat({
      target = "local",
      message,
      sessionId = "",
      adapter = "auto",
      sandbox = "read-only",
      cwd = "",
      model = "",
      reasoningEffort = "",
      waitSeconds = 60,
      idempotencyKey = "",
    }) {
      if (!message || typeof message !== "string") {
        throw new Error("Missing required field: message");
      }
      const snap = sessionId
        ? await (async () => {
            const local = localRunner.get(sessionId);
            if (local && !local.target) {
              localRunner.reply(sessionId, { prompt: message });
              return await waitJob(sessionId, waitSeconds);
            }
            const route = remoteRoutes.get(sessionId);
            if (!route) throw new Error(`Chat session not found: ${sessionId}`);
            await fetchJob(route, "/reply", { method: "POST", body: { prompt: message } });
            return await waitJob(sessionId, waitSeconds);
          })()
        : await this.startJob({
            target,
            cwd,
            prompt: message,
            adapter,
            sandbox,
            model,
            reasoningEffort,
            stagePhase: "chat",
            waitSeconds,
            idempotencyKey,
          });
      return {
        sessionId: snap.jobId,
        remoteSessionId: snap.sessionId || "",
        target: snap.target || target,
        adapter: snap.adapter || adapter,
        sandbox: snap.sandbox || sandbox,
        status: snap.status,
        reply: snap.lastMessage || "",
        challengeDetected: Boolean(snap.challengeDetected),
        currentStep: snap.currentStep || "",
        error: snap.error || "",
        jobId: snap.jobId,
      };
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
      await fetchJob(route, "/reply", {
        method: "POST",
        body: { prompt },
      });
      return await waitJob(jobId, waitSeconds);
    },

    async cancelJob(jobId) {
      const local = localRunner.get(jobId);
      if (local && !local.target) return publishSnapshot({ ...localRunner.cancel(jobId), target: "local" });
      const route = remoteRoutes.get(jobId);
      if (!route) throw new Error(`Job not found: ${jobId}`);
      const snap = await fetchJob(route, "/cancel", { method: "POST" });
      return publishSnapshot(snapshotRemote(route.target, jobId, snap));
    },

    async pullRemoteCapture(peerName, taskId, destDir) {
      const connection = getConnection();
      requireRemote(connection);
      validateRelayTarget(connection, peerName);
      const hub = getHub(connection);
      const task = hub ? await hub.getTask(taskId) : requireArtifactTask(projectRoot, taskId);
      if (task?.taskKind !== "artifact") throw new Error("Artifact task not found.");
      if (task.status === "shipped") throw new Error("This artifact task has already shipped.");
      const dir = resolveArtifactDir(projectRoot, task);
      if (destDir && path.resolve(destDir) !== dir) throw new Error("Destination must be the task artifact folder.");
      fs.mkdirSync(dir, { recursive: true });
      const staging = fs.mkdtempSync(path.join(dir, ".capture-"));
      const prefix = `/captures/${encodeURIComponent(task.id)}`;
      const receive = (name, limit) => peerFetch(peerName, `${prefix}/${encodeURIComponent(name)}`, {
        connection, timeoutMs: 120000, download: { file: resolveContainedFile(staging, name), limit, kind: "capture" },
      });
      try {
        await receive(DELIVERABLES_FILE, MAX_CAPTURE_MANIFEST_BYTES);
        const manifest = validateDeliverablesManifest(readJsonIfExists(path.join(staging, DELIVERABLES_FILE)), task.id);
        const files = captureFiles(manifest);
        for (const [name, item] of files) await receive(name, item.bytes);
        verifyDeliverablesIntegrity(staging, task.id, manifest);
        if (hub) return await hub.registerDeliverables(task.id, manifest.items, staging);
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
      const connection = getConnection();
      requireRemote(connection);
      const safeTaskId = validateTaskId(taskId);
      if (typeof targetId !== "string" || !TARGET_ID_RE.test(targetId)) {
        throw new Error(`Invalid targetId: "${targetId}"`);
      }
      assertSafeBasename(targetId, "target ID");

      const pullRoot = path.join(homeDir, "tmp-pull");
      fs.mkdirSync(pullRoot, { recursive: true, mode: 0o700 });
      const tmpRoot = fs.mkdtempSync(path.join(pullRoot, "qa-"));
      const prefix = `/artifacts/${encodeURIComponent(safeTaskId)}/${encodeURIComponent(targetId)}`;
      const receive = (name, timeoutMs) => peerFetch(peerName, `${prefix}/${encodeURIComponent(name)}`, {
        connection, timeoutMs, download: {
          file: resolveContainedFile(tmpRoot, name), limit: MAX_REMOTE_ARTIFACT_BYTES, kind: "artifact",
        },
      });
      try {
        // 先验证暂存清单的身份和文件名，再下载媒体或写入项目。
        await receive("run-result.json", 15000);
        let runResult;
        try {
          runResult = readJsonIfExists(resolveContainedFile(tmpRoot, "run-result.json"));
        } catch {
          throw new Error(`Peer ${peerName} returned invalid JSON in run-result.json.`);
        }
        validateRunResult(runResult);
        if (runResult.taskId !== safeTaskId || runResult.targetId !== targetId) {
          throw new Error(`Mismatched run-result.json identity: expected ${safeTaskId}/${targetId}.`);
        }
        const declaredFiles = new Set();
        for (const c of runResult.cases) {
          for (const list of [c.screenshots || [], c.gifs || [], c.videos || []]) {
            for (const item of list) {
              const rawName = typeof item === "string" ? item : item?.path;
              if (rawName) declaredFiles.add(assertSafeSingleFileName(rawName));
            }
          }
        }
        for (const name of declaredFiles) await receive(name, 30000);
        const hub = getHub(connection);
        return hub ? await hub.ingestQa(runResult, tmpRoot) : ingestQaRun(projectRoot, runResult, { sourceDir: tmpRoot });
      } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    },
  };
}
