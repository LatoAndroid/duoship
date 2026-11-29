/**
 * Asynchronous Multi-Adapter Job Runner with optional Single-Node FIFO Queue Lock.
 *
 * - Controller local coding runs with `serial: false` (multiple parallel worktrees at once).
 * - Remote Peer QA node runs with `serial: true` (strict single-machine FIFO lock so GUI/VM tests never collide).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectChallenge,
  extractAssistantTextFromEvent,
  extractSessionIdFromEvent,
  killProcessTree,
  readOutputFileIfPresent,
  resolveAdapterCommand,
  spawnAdapterProcess,
  summarizeStreamEvent,
  writePromptFile,
} from "./adapters.mjs";
import { getDuoShipVersion, nowIso, readJsonIfExists } from "./config.mjs";

export const TERMINAL_JOB_STATES = new Set(["completed", "failed", "canceled"]);

export function listPersistedJobs(stateDir, { limit = 30, taskId, projectRoot, includeLegacyJobs = true } = {}) {
  if (!stateDir || !fs.existsSync(stateDir)) return [];
  const root = projectRoot && fs.realpathSync(projectRoot);
  const items = [];
  for (const file of fs.readdirSync(stateDir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const data = readJsonIfExists(path.join(stateDir, file), null);
      if (data?.jobId && (!taskId || data.taskId === taskId) &&
          (!root || (data.projectRoot ? data.projectRoot === root : includeLegacyJobs))) items.push(data);
    } catch {
      // 旧版执行器可能还在直接写入快照，其余作业仍应可见。
    }
  }
  return items
    .sort((a, b) => String(b.startedAt || b.createdAt || "").localeCompare(String(a.startedAt || a.createdAt || "")))
    .slice(0, limit);
}

export function createJobRunner({
  stateDir,
  workspaceRoot = "",
  projectRoot = "",
  defaultAdapter = "codex",
  defaultModel = "",
  defaultReasoningEffort = "",
  defaultSandbox = "workspace-write",
  serial = false,
  customAdapters = {},
}) {
  fs.mkdirSync(stateDir, { recursive: true });
  const jobs = new Map();
  const children = new Map();
  const queue = [];
  let activeSerialJobId = null;

  function snapshot(job) {
    return {
      jobId: job.jobId,
      taskId: job.taskId || "",
      ...(projectRoot ? { projectRoot } : {}),
      adapter: job.adapter,
      status: job.status,
      cwd: job.cwd,
      sandbox: job.sandbox,
      model: job.model || "",
      reasoningEffort: job.reasoningEffort || "",
      sessionId: job.sessionId || "",
      turnCount: job.turnCount,
      exitCode: job.exitCode,
      challengeDetected: Boolean(job.challengeDetected),
      currentStep: job.currentStep || "",
      lastMessage: job.lastMessage || "",
      tailEvents: job.tailEvents.slice(),
      tailEventSeq: job.tailEventSeq,
      stagePhase: job.stagePhase,
      stageTitle: job.stageTitle,
      stageRound: job.stageRound,
      stderrTail: job.stderrTail.slice(-25),
      error: job.error || "",
      createdAt: job.createdAt,
      startedAt: job.startedAt || "",
      finishedAt: job.finishedAt || "",
    };
  }

  function persist(job) {
    const file = path.join(stateDir, `${job.jobId}.json`);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(snapshot(job), null, 2) + "\n", "utf8");
    fs.renameSync(temporary, file);
  }

  function resolveCwd(requestedCwd) {
    const candidate = requestedCwd
      ? path.resolve(requestedCwd)
      : workspaceRoot
        ? path.resolve(workspaceRoot)
        : process.cwd();
    if (workspaceRoot) {
      const allowed = path.resolve(workspaceRoot);
      const rel = path.relative(allowed, candidate);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        throw new Error(`Working directory "${candidate}" is outside allowed workspaceRoot "${allowed}".`);
      }
    }
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isDirectory()) {
      throw new Error(`Working directory does not exist: ${candidate}`);
    }
    return candidate;
  }

  function runEntry(entry) {
    const job = jobs.get(entry.jobId);
    if (!job || job.status === "canceled") {
      if (serial) {
        activeSerialJobId = null;
        pumpQueue();
      }
      return;
    }

    if (serial) activeSerialJobId = job.jobId;
    const turnToken = ++job.activeTurnToken;
    job.status = "running";
    job.startedAt ||= nowIso();
    job.finishedAt = "";
    job.exitCode = null;
    job.error = "";
    job.challengeDetected = false;
    job.currentStep = "";
    job.turnCount += 1;

    const promptFile = writePromptFile(stateDir, job.jobId, job.turnCount, entry.prompt);
    const outputFile = path.join(stateDir, `${job.jobId}.turn${job.turnCount}.last.md`);

    let cmdSpec;
    try {
      cmdSpec = resolveAdapterCommand({
        adapter: job.adapter,
        cwd: job.cwd,
        sandbox: job.sandbox,
        model: job.model,
        reasoningEffort: job.reasoningEffort,
        sessionId: job.sessionId,
        resume: entry.resume,
        promptFile,
        outputFile,
        customAdapters,
      });
    } catch (err) {
      finishJobWithError(job, turnToken, err.message);
      return;
    }

    persist(job);

    let child;
    try {
      child = spawnAdapterProcess(cmdSpec, job.cwd, entry.env);
    } catch (err) {
      finishJobWithError(job, turnToken, `Failed to spawn ${cmdSpec.bin}: ${err.message}`);
      return;
    }

    children.set(job.jobId, { child, turnToken });
    let stdoutBuf = "";
    let stderrBuf = "";
    let streamedLastText = "";
    const rawStdoutLines = [];
    let persistTimer;

    function persistLive() {
      if (persistTimer) return;
      persistTimer = setTimeout(() => {
        persistTimer = undefined;
        if (job.activeTurnToken !== turnToken) return;
        try {
          persist(job);
        } catch {
          // 最终状态会重新写入完整快照。
        }
      }, 500);
    }

    const handleLine = (line, isStderr) => {
      if (job.activeTurnToken !== turnToken) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          const ev = JSON.parse(trimmed);
          const sid = extractSessionIdFromEvent(ev);
          if (sid && !job.sessionId) job.sessionId = sid;
          const text = extractAssistantTextFromEvent(ev);
          if (text) streamedLastText = text;
          const summary = summarizeStreamEvent(ev);
          if (summary) {
            job.currentStep = summary;
            job.tailEvents.push(summary);
            job.tailEventSeq += 1;
            if (job.tailEvents.length > 120) job.tailEvents.shift();
            persistLive();
          }
          return;
        } catch {
          // non-JSON line
        }
      }
      if (isStderr) {
        job.stderrTail.push(trimmed.slice(0, 240));
        if (job.stderrTail.length > 60) job.stderrTail.shift();
      } else {
        rawStdoutLines.push(trimmed);
        job.currentStep = trimmed.slice(0, 200);
        job.tailEvents.push(trimmed.slice(0, 200));
        job.tailEventSeq += 1;
        if (job.tailEvents.length > 120) job.tailEvents.shift();
        persistLive();
      }
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const l of lines) handleLine(l, false);
    });

    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
      const lines = stderrBuf.split(/\r?\n/);
      stderrBuf = lines.pop() || "";
      for (const l of lines) handleLine(l, true);
    });

    child.on("error", (err) => {
      if (job.activeTurnToken === turnToken) {
        job.error = `Agent process error: ${err.message}`;
      }
    });

    child.on("close", (code) => {
      const currentChild = children.get(job.jobId);
      if (currentChild && currentChild.turnToken === turnToken) {
        children.delete(job.jobId);
      }
      if (job.activeTurnToken !== turnToken) {
        return;
      }

      if (stdoutBuf.trim()) handleLine(stdoutBuf, false);
      if (stderrBuf.trim()) handleLine(stderrBuf, true);
      clearTimeout(persistTimer);

      const fileMsg = cmdSpec.readsOutputFile ? readOutputFileIfPresent(outputFile) : "";
      job.lastMessage = fileMsg || streamedLastText || rawStdoutLines.slice(-20).join("\n").trim();
      job.challengeDetected = detectChallenge(job.lastMessage);
      job.exitCode = typeof code === "number" ? code : -1;
      job.finishedAt = nowIso();

      if (job.status === "canceling" || job.status === "canceled") {
        job.status = "canceled";
      } else {
        job.status = code === 0 ? "completed" : "failed";
        if (code !== 0 && !job.error) {
          job.error = job.stderrTail.slice(-3).join(" | ") || `Exit code ${code}`;
        }
      }
      persist(job);

      if (serial && activeSerialJobId === job.jobId) {
        activeSerialJobId = null;
        pumpQueue();
      }
    });

    if (cmdSpec.useStdin) {
      child.stdin.write(entry.prompt + "\n", "utf8");
    }
    child.stdin.end();
  }

  function finishJobWithError(job, turnToken, message) {
    if (job.activeTurnToken !== turnToken) return;
    job.status = "failed";
    job.error = message;
    job.exitCode = -1;
    job.finishedAt = nowIso();
    persist(job);
    if (serial && activeSerialJobId === job.jobId) {
      activeSerialJobId = null;
      pumpQueue();
    }
  }

  function pumpQueue() {
    if (!serial || activeSerialJobId || queue.length === 0) return;
    const next = queue.shift();
    runEntry(next);
  }

  return {
    health() {
      const running = [...jobs.values()].filter((j) => j.status === "running").length;
      return {
        ok: true,
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        serial,
        busy: serial ? Boolean(activeSerialJobId) : running > 0,
        activeJobId: activeSerialJobId,
        runningJobs: running,
        queueLength: queue.length,
        defaultAdapter,
        defaultModel,
        defaultReasoningEffort,
        defaultSandbox,
        duoshipVersion: getDuoShipVersion(),
        workspaceRoot,
      };
    },
    start({ prompt, cwd, adapter, sandbox, model, reasoningEffort, taskId, env, stagePhase = "", stageTitle = "", stageRound } = {}) {
      if (!prompt || typeof prompt !== "string") {
        throw new Error("Missing required field: prompt");
      }
      const resolvedCwd = resolveCwd(cwd);
      const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
      const job = {
        jobId,
        taskId: taskId || "",
        adapter: adapter || defaultAdapter,
        status: "queued",
        cwd: resolvedCwd,
        sandbox: sandbox || defaultSandbox,
        model: model !== undefined && model !== "" ? model : defaultModel,
        reasoningEffort:
          reasoningEffort !== undefined && reasoningEffort !== ""
            ? reasoningEffort
            : defaultReasoningEffort,
        sessionId: "",
        turnCount: 0,
        activeTurnToken: 0,
        exitCode: null,
        challengeDetected: false,
        currentStep: "",
        lastMessage: "",
        tailEvents: [],
        tailEventSeq: 0,
        stagePhase,
        stageTitle,
        stageRound,
        stderrTail: [],
        error: "",
        createdAt: nowIso(),
        startedAt: "",
        finishedAt: "",
      };
      jobs.set(jobId, job);
      // Keep bounded in-memory job cache (last 200 completed/canceled jobs).
      if (jobs.size > 200) {
        for (const [oldId, oldJob] of jobs) {
          if (TERMINAL_JOB_STATES.has(oldJob.status)) {
            jobs.delete(oldId);
            if (jobs.size <= 200) break;
          }
        }
      }
      persist(job);
      const entry = { jobId, prompt, resume: false, env };
      if (serial) {
        queue.push(entry);
        pumpQueue();
      } else {
        runEntry(entry);
      }
      return snapshot(job);
    },
    get(jobId) {
      const mem = jobs.get(jobId);
      if (mem) return snapshot(mem);
      return readJsonIfExists(path.join(stateDir, `${jobId}.json`), null);
    },
    list() {
      return [...jobs.values()]
        .map(snapshot)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    reply(jobId, { prompt, env } = {}) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Job not found: ${jobId}`);
      if (!prompt || typeof prompt !== "string") throw new Error("Missing required field: prompt");
      if (job.status === "running" || job.status === "queued" || job.status === "canceling") {
        throw new Error(`Job ${jobId} is currently ${job.status}; wait until it exits before replying.`);
      }
      if (!job.sessionId) {
        throw new Error(`Job ${jobId} has no captured sessionId; start a fresh job instead.`);
      }
      job.status = "queued";
      job.challengeDetected = false;
      job.error = "";
      persist(job);
      const entry = { jobId, prompt, resume: true, env };
      if (serial) {
        queue.push(entry);
        pumpQueue();
      } else {
        runEntry(entry);
      }
      return snapshot(job);
    },
    cancel(jobId) {
      const job = jobs.get(jobId);
      if (!job) throw new Error(`Job not found: ${jobId}`);
      const qIdx = queue.findIndex((item) => item.jobId === jobId);
      if (qIdx >= 0) queue.splice(qIdx, 1);
      const entry = children.get(jobId);
      if (entry && entry.child && !entry.child.killed) {
        // Stay in `canceling` until the OS process exits so `reply` cannot race the serial lock.
        job.status = "canceling";
        killProcessTree(entry.child);
      } else {
        job.status = "canceled";
        job.finishedAt = nowIso();
      }
      persist(job);
      return snapshot(job);
    },
  };
}
