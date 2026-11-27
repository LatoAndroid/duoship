import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertSafeBasename, getDefaultArtifactsRoot, getHomeStateDir, isPathInside, nowIso, readJsonIfExists,
} from "./config.mjs";
import { getTaskQaMatrix, listHistoricalQaRuns } from "./qa.mjs";
import { listPersistedJobs } from "./runner.mjs";
import { loadTaskWorkspaceManifest, validateTaskId } from "./worktree.mjs";

export const TIMELINE_PHASES = ["plan", "coding", "review", "qa", "land"];
export const TIMELINE_STATUSES = ["running", "passed", "failed", "info"];

function taskDirectory(projectRoot, taskId) {
  const root = getDefaultArtifactsRoot(projectRoot);
  const dir = path.join(root, validateTaskId(taskId));
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Timeline directory escaped artifacts root.");
  }
  return dir;
}

function readStages(dir) {
  const file = path.join(dir, "timeline.json");
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Timeline file cannot be a symbolic link.");
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).stages || [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function hasBoardPlan(projectRoot, taskId) {
  return readStages(taskDirectory(projectRoot, taskId)).some((stage) => stage.id === "plan");
}

function reclaimStaleTimelineLock(lock) {
  const stat = fs.lstatSync(lock, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || Date.now() - stat.mtimeMs < 30000) return;
  try {
    const entries = fs.readdirSync(lock);
    if (entries.length) {
      const owner = entries.length === 1 && /^owner-(\d+)-[a-f0-9-]+$/.exec(entries[0]);
      if (!owner) return;
      try {
        process.kill(Number(owner[1]), 0);
        return;
      } catch (error) {
        if (error.code !== "ESRCH") return;
      }
      fs.unlinkSync(path.join(lock, entries[0]));
    }
    // 新锁始终带独有的标记，另一进程抢到新锁时无法被这次 rmdir 删除。
    fs.rmdirSync(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

// 多个 CLI、MCP 与工作台进程共享此文件。锁覆盖完整的读取、修改和重命名。
function editStages(projectRoot, taskId, update) {
  const dir = taskDirectory(projectRoot, taskId);
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, ".timeline.lock");
  const nonce = randomUUID();
  const candidate = path.join(dir, `.timeline-${nonce}.lock`);
  const temporary = path.join(dir, `.timeline-${nonce}.tmp`);
  fs.mkdirSync(candidate);
  let acquired = false;
  try {
    fs.writeFileSync(path.join(candidate, `owner-${process.pid}-${nonce}`), "");
    const deadline = Date.now() + 2000;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      reclaimStaleTimelineLock(lock);
      if (!fs.existsSync(lock)) {
        try {
          fs.renameSync(candidate, lock);
          acquired = true;
          break;
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY"].includes(error.code) && !fs.existsSync(lock)) throw error;
        }
      }
      if (Date.now() >= deadline) throw new Error("Timed out waiting for the timeline lock.");
      Atomics.wait(wait, 0, 0, 20);
    }
    const stages = readStages(dir);
    const stage = update(stages);
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, taskId: validateTaskId(taskId), stages }, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temporary, path.join(dir, "timeline.json"));
    return stage;
  } finally {
    if (acquired) fs.renameSync(lock, candidate);
    fs.rmSync(candidate, { recursive: true, force: true });
    fs.rmSync(temporary, { force: true });
  }
}

function validateStage(input) {
  if (!TIMELINE_PHASES.includes(input.phase)) throw new Error("Invalid timeline phase.");
  if (input.status !== undefined && !TIMELINE_STATUSES.includes(input.status)) {
    throw new Error("Invalid timeline status.");
  }
}

function safeMedia(media) {
  const item = typeof media === "string" ? { url: media } : media;
  if (!item || typeof item.url !== "string") throw new Error("Timeline media requires a URL.");
  const url = new URL(item.url, "http://localhost");
  if (!(item.url.startsWith("/api/artifacts/") && url.pathname.startsWith("/api/artifacts/")) &&
      !/^https?:\/\//i.test(item.url)) {
    throw new Error("Timeline media must be an artifact URL or an HTTP(S) URL.");
  }
  return { url: item.url, label: String(item.label || ""), labelZh: String(item.labelZh || ""),
    kind: item.kind === "video" || /\.(webm|mp4)(?:[?#]|$)/i.test(item.url) ? "video" : "image" };
}

export function mutateTaskTimeline(projectRoot, taskId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Expected a timeline update object.");
  const { stage, event, media } = input;
  const fields = stage || input;
  const stageId = fields.stageId || fields.id || input.stageId;
  const eventText = typeof event === "string" ? event.trim() : String(event?.text || "").trim();
  if (event !== undefined && !eventText) throw new Error("Timeline event requires text.");
  const attachment = media === undefined ? null : safeMedia(media);

  return editStages(projectRoot, taskId, (stages) => {
    const existing = stageId
      ? stages.find((item) => item.id === stageId)
      : !stage && (eventText || attachment) && input.status === undefined && input.title === undefined
        ? stages.findLast((item) => item.phase === fields.phase)
        : undefined;
    const phase = fields.phase ?? existing?.phase;
    validateStage({ ...fields, phase });
    if (existing && phase !== existing.phase) throw new Error("Cannot change the phase of an existing stage.");
    const now = nowIso();
    const record = existing || {
      id: stageId ? assertSafeBasename(stageId, "stage ID") : randomUUID(),
      phase, status: "info", startedAt: now, events: [], media: [],
    };
    for (const field of ["title", "titleZh", "summary", "summaryZh", "actor", "actorZh", "model",
      "startedAt", "finishedAt", "jobId", "status", "verdict"]) {
      if (fields[field] === undefined) continue;
      if (typeof fields[field] !== "string") throw new Error(`Timeline ${field} must be text.`);
      record[field] = fields[field];
    }
    if (Number.isInteger(fields.round) && fields.round > 0) record.round = fields.round;
    if (fields.commits) record.commits = fields.commits;
    if (fields.status && fields.finishedAt === undefined) {
      record.finishedAt = fields.status === "running" ? "" : record.finishedAt || now;
    }
    if (eventText && (!event?.id || !record.events.some((item) => item.id === event.id))) record.events.push({
      id: event?.id,
      seq: (record.events.at(-1)?.seq || 0) + 1,
      text: eventText, textZh: typeof event === "object" ? String(event.textZh || "") : "",
      at: typeof event === "object" && event.at ? String(event.at) : now,
    });
    if (attachment && !record.media.some((entry) => entry.url === attachment.url)) record.media.push(attachment);
    if (!existing) stages.push(record);
    return record;
  });
}

export function appendTimelineStage(projectRoot, taskId, stage) {
  return mutateTaskTimeline(projectRoot, taskId, { stage });
}

export function appendTimelineEvent(projectRoot, taskId, target, event) {
  return mutateTaskTimeline(projectRoot, taskId, { ...target, event });
}

export function attachTimelineMedia(projectRoot, taskId, target, media) {
  return mutateTaskTimeline(projectRoot, taskId, { ...target, media });
}

export function reviewTimelineStage(record) {
  return {
    id: `review:${record.recordedAt}`.replaceAll(":", "_"),
    phase: "review", status: record.verdict === "PASS" ? "passed" : "failed",
    actor: record.reviewer, summary: record.summary, verdict: record.verdict, commits: record.commits,
    startedAt: record.recordedAt, finishedAt: record.recordedAt,
  };
}

function taskWorkspace(projectRoot, taskId) {
  try {
    return loadTaskWorkspaceManifest(projectRoot, taskId).manifest;
  } catch {
    const parent = path.dirname(path.resolve(projectRoot));
    const manifest = readJsonIfExists(path.join(parent, ".task-meta", "manifest.json"), null);
    return manifest?.taskId === taskId ? manifest : null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

// 读取工作树的 HEAD 与索引修订标识，避免实时接口启动 Git 或计算 Diff。
function diffRevision(workspace) {
  const versions = [];
  for (const [repo, info] of Object.entries(workspace?.repos || {})) {
    const gitEntry = path.join(info.worktreePath, ".git");
    const entryStat = fs.statSync(gitEntry, { throwIfNoEntry: false });
    if (!entryStat) continue;
    const gitDir = entryStat.isDirectory() ? gitEntry
      : path.resolve(info.worktreePath, readText(gitEntry).replace(/^gitdir:\s*/, ""));
    const head = readText(path.join(gitDir, "HEAD"));
    const commonDir = path.resolve(gitDir, readText(path.join(gitDir, "commondir")) || ".");
    const ref = head.startsWith("ref: ") ? head.slice(5) : "";
    const refPath = path.resolve(commonDir, ref);
    const commit = ref && isPathInside(commonDir, refPath)
      ? readText(refPath) || readText(path.join(commonDir, "packed-refs")).split("\n").find((line) => line.endsWith(` ${ref}`))
      : head;
    const index = fs.statSync(path.join(gitDir, "index"), { throwIfNoEntry: false });
    versions.push([repo, info.baseCommit, commit, index?.mtimeMs, index?.size]);
  }
  return createHash("sha256").update(JSON.stringify(versions)).digest("hex");
}

function jobStage(job) {
  const events = job.tailEvents || [];
  const firstSeq = Math.max(1, (job.tailEventSeq || events.length) - events.length + 1);
  return {
    id: `job:${job.jobId}`, jobId: job.jobId,
    phase: TIMELINE_PHASES.includes(job.stagePhase) ? job.stagePhase : "coding",
    title: job.stageTitle || "", status: ["queued", "running", "canceling"].includes(job.status)
      ? "running" : job.status === "completed" && !job.challengeDetected ? "passed"
        : job.status === "canceled" ? "info" : "failed",
    actor: job.adapter, model: job.model, round: job.stageRound,
    startedAt: job.startedAt || job.createdAt, finishedAt: job.finishedAt,
    summary: String(job.error || job.lastMessage || job.currentStep || "").split("\n").find((line) => line.trim())?.slice(0, 240),
    events: events.map((text, index) => ({ seq: firstSeq + index, text })),
    media: [],
  };
}

export function listTimelinePreviews(projectRoot, taskId) {
  const id = validateTaskId(taskId);
  const dir = path.join(taskDirectory(projectRoot, id), "_preview");
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(png|jpe?g|webp|gif)$/i.test(entry.name))
    .map(({ name }) => ({ name, label: name, url: `/api/artifacts/${encodeURIComponent(id)}/_preview/${encodeURIComponent(name)}` }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function qaEvidenceStage(target, cases) {
  return {
    id: `qa:${target.id || target.targetId}:${target.finishedAt || target.commit}`, phase: "qa",
    actor: target.label, actorZh: target.labelZh,
    status: target.status === "pass" ? "passed" : ["fail", "blocked"].includes(target.status) ? "failed" : "info",
    startedAt: target.startedAt || target.finishedAt, finishedAt: target.finishedAt,
    summary: target.summary, commit: target.commit,
    events: cases.flatMap((cell) => cell.assertions || []).map((text, i) => ({ seq: i + 1, text })),
    media: cases.flatMap((cell) => [...(cell.screenshots || []), ...(cell.gifs || [])]
      .filter((item) => !item.missing)
      .map((item) => safeMedia({ label: item.label, url: `${cell.artifactBaseUrl}/${encodeURIComponent(item.path)}` }))),
  };
}

export function buildTaskTimeline(projectRoot, taskId, { jobsDir = path.join(getHomeStateDir(), "controller-jobs") } = {}) {
  const id = validateTaskId(taskId);
  const persisted = readStages(taskDirectory(projectRoot, id));
  const byJob = new Map();
  const stages = new Map();
  for (const stage of persisted) {
    if (stage.jobId) byJob.set(stage.jobId, stage);
    else stages.set(stage.id, stage);
  }
  const seenJobs = new Set();
  for (const job of listPersistedJobs(jobsDir, { limit: Infinity, taskId: id })) {
    if (job.taskId !== id || seenJobs.has(job.jobId)) continue;
    seenJobs.add(job.jobId);
    const live = jobStage(job);
    const recorded = byJob.get(job.jobId);
    if (recorded) {
      stages.set(live.id, {
        ...live, ...recorded, id: live.id, status: live.status, startedAt: live.startedAt, finishedAt: live.finishedAt,
        events: [...live.events, ...(recorded.events || []).map((event) => ({ ...event, source: "notes" }))],
      });
    } else {
      stages.set(live.id, live);
    }
  }
  for (const [jobId, stage] of byJob) {
    if (!seenJobs.has(jobId)) stages.set(`job:${jobId}`, {
      ...stage, id: `job:${jobId}`, events: (stage.events || []).map((event) => ({ ...event, source: "notes" })),
    });
  }
  const workspace = taskWorkspace(projectRoot, id);
  const verdict = workspace?.taskDir
    ? readJsonIfExists(path.join(workspace.taskDir, ".task-meta", "review-verdict.json"), null) : null;
  if (verdict?.recordedAt) {
    const stage = reviewTimelineStage(verdict);
    if (!stages.has(stage.id)) stages.set(stage.id, stage);
  }
  const qa = getTaskQaMatrix(projectRoot, id);
  for (const run of listHistoricalQaRuns(projectRoot, id)) {
    const stage = qaEvidenceStage(run, run.cases);
    stages.set(stage.id, stage);
  }
  for (const target of qa.targets) {
    const stage = qaEvidenceStage(target, qa.cases.map(({ id }) => qa.cells[id]?.[target.id]).filter(Boolean));
    stages.set(stage.id, stage);
  }
  const planOrder = ({ phase, id }) => phase === "plan" ? (id === "plan" ? 0 : 1) : 2;
  const timeline = [...stages.values()].sort((a, b) =>
    planOrder(a) - planOrder(b) ||
    String(a.startedAt || "").localeCompare(String(b.startedAt || "")) ||
    TIMELINE_PHASES.indexOf(a.phase) - TIMELINE_PHASES.indexOf(b.phase));
  const rounds = new Map();
  for (const stage of timeline) {
    if (!["coding", "review", "qa"].includes(stage.phase)) continue;
    if (stage.phase === "coding") {
      const round = stage.round || (rounds.get("coding") || 0) + 1;
      stage.round = round;
      rounds.set("coding", round);
    } else {
      stage.round ||= rounds.get("coding") || 1;
    }
  }
  const attached = new Set(timeline.flatMap((stage) => (stage.media || []).map((item) => item.url)));
  const previews = listTimelinePreviews(projectRoot, id).filter((item) => !attached.has(item.url));
  return { taskId: id, stages: timeline, previews, qa, diffRevision: diffRevision(workspace) };
}
