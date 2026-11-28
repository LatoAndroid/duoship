import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { listFlows, resolveTaskFlow } from "./flows.mjs";
import { stepStatus } from "../ui/public/flow-state.js";
import { getBoardTask, updateBoardTask } from "./board.mjs";
import { assertSafeBasename, isPathInside, loadProjectConfig, nowIso, readJsonIfExists, withDirectoryLock, writeJsonAtomic } from "./config.mjs";
import { appendTimelineStage, reviewTimelineStage } from "./timeline.mjs";
import { validateTaskId } from "./worktree.mjs";

export const DELIVERABLES_FILE = "deliverables.json";
export const MAX_CAPTURE_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_CAPTURE_TOTAL_BYTES = 256 * 1024 * 1024;
const REVIEW_FILE = "review-verdict.json";
const KINDS = new Set(["video", "audio", "image", "copy", "markdown"]);
const SHA256 = /^[a-f0-9]{64}$/;

// 目录允许尚未创建。沿每一级现存目录检查实际路径，并拒绝符号链接。
export function resolveContainedPath(rootDir, relative) {
  const root = fs.realpathSync(rootDir);
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || /[\\:\0]/.test(part))) {
    throw new Error("Unsafe artifact path.");
  }
  let candidate = root;
  for (const part of parts) {
    candidate = path.join(candidate, part);
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!isPathInside(root, candidate) || stat && (
      stat.isSymbolicLink() || !isPathInside(root, fs.realpathSync(candidate))
    )) throw new Error("Artifact path escapes its directory or uses a symbolic link.");
  }
  return candidate;
}

export function resolveArtifactDir(projectRoot, taskOrId, artifactDir) {
  const id = validateTaskId(typeof taskOrId === "string" ? taskOrId : taskOrId.id);
  const custom = artifactDir ?? taskOrId?.artifactDir ?? "";
  const root = fs.realpathSync(projectRoot);
  const fallback = `.duoship/artifacts/${id}/deliverables`;
  const candidate = path.resolve(root, custom || fallback);
  const relative = path.relative(root, candidate).split(path.sep).join("/");
  if (!isPathInside(root, candidate) || relative.split("/").some((part) => part === ".git") ||
      (relative.split("/").some((part) => part.startsWith(".")) &&
        relative !== fallback && !relative.startsWith(`${fallback}/`))) {
    throw new Error("Artifact folder must be a project subfolder outside Git and DuoShip metadata.");
  }
  const dir = resolveContainedPath(root, relative);
  if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) throw new Error("Artifact path must be a directory.");
  return dir;
}

function resolveItemFile(artifactDir, name) {
  if (typeof name !== "string" || !name || name.split("/").some((part) =>
    [DELIVERABLES_FILE, REVIEW_FILE].includes(part) || part !== assertSafeBasename(part))) {
    throw new Error("Invalid deliverable filename.");
  }
  return resolveContainedPath(artifactDir, name);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function computeManifestDigest({ schemaVersion = 1, taskId, items }) {
  const payload = canonical({ schemaVersion, taskId, items });
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function normalizeItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 200) {
    throw new Error("A manifest must contain 1 to 200 deliverables.");
  }
  const ids = new Set();
  return items.map((item) => {
    if (!item || !KINDS.has(item.kind) || typeof item.id !== "string" ||
        !/^[\w-][\w.-]{0,63}$/.test(item.id) || ids.has(item.id)) {
      throw new Error("Deliverables need unique IDs and supported kinds.");
    }
    ids.add(item.id);
    const value = { id: item.id, kind: item.kind };
    for (const key of ["role", "title", "titleEn", "path", "url", "mime", "text"]) {
      if (item[key] === undefined) continue;
      if (typeof item[key] !== "string") throw new Error(`Deliverable ${key} must be text.`);
      value[key] = item[key];
    }
    if (value.path === "" || value.url === "") throw new Error("Deliverable path and URL must not be empty.");
    if (value.url && !/^https?:\/\/[^\s]+$/i.test(value.url)) throw new Error("Deliverable URL must use HTTP or HTTPS.");
    if (value.path && value.url) throw new Error("Use either a deliverable path or a URL.");
    if (!value.path && value.url && ["video", "audio", "image"].includes(value.kind)) {
      throw new Error("Register a local media file to bind its bytes to review.");
    }
    if (!value.path && !["copy", "markdown"].includes(value.kind)) throw new Error("Media needs a local file path.");
    if (!value.path && typeof value.text !== "string" && !value.title && !value.titleEn && !item.tags?.length) {
      throw new Error("Text deliverables need copy, a title, or tags.");
    }
    for (const key of ["durationSec", "width", "height"]) {
      if (item[key] === undefined) continue;
      if (!Number.isFinite(item[key]) || item[key] < 0 || (key !== "durationSec" && !Number.isInteger(item[key]))) {
        throw new Error(`Invalid deliverable ${key}.`);
      }
      value[key] = item[key];
    }
    if (item.tags !== undefined) {
      if (!Array.isArray(item.tags) || !item.tags.every((tag) => typeof tag === "string")) throw new Error("Invalid deliverable tags.");
      value.tags = [...item.tags];
    }
    if (item.provenance !== undefined) {
      if (typeof item.provenance !== "string" && !(item.provenance && typeof item.provenance === "object" &&
          !Array.isArray(item.provenance))) throw new Error("Invalid deliverable provenance.");
      value.provenance = item.provenance;
    }
    return value;
  });
}

function hashFile(file) {
  if (!fs.statSync(file).isFile()) throw new Error("Deliverable path must point to a regular file.");
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(128 * 1024);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes = 0;
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile()) throw new Error("Deliverable path must point to a regular file.");
    for (let count; (count = fs.readSync(fd, buffer)) > 0;) {
      bytes += count;
      hash.update(buffer.subarray(0, count));
    }
    const after = fs.fstatSync(fd);
    if (bytes !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error("Deliverable changed while hashing. Retry when the file is ready.");
    }
  } finally {
    fs.closeSync(fd);
  }
  return { sha256: hash.digest("hex"), bytes };
}

export function validateDeliverablesManifest(manifest, taskId) {
  if (manifest?.schemaVersion !== 1 || manifest.taskId !== validateTaskId(taskId) ||
      !SHA256.test(manifest.manifestSha256 || "") || !Number.isFinite(Date.parse(manifest.updatedAt))) {
    throw new Error("Invalid deliverables manifest identity or version.");
  }
  const items = normalizeItems(manifest.items).map((item, i) => {
    if (!item.path) return item;
    const { sha256, bytes } = manifest.items[i];
    if (!SHA256.test(sha256 || "") || !Number.isSafeInteger(bytes) || bytes < 0) {
      throw new Error(`Invalid file hash or byte count for "${item.id}".`);
    }
    return { ...item, sha256, bytes };
  });
  const { schemaVersion, updatedAt, manifestSha256 } = manifest;
  const normalized = { schemaVersion, taskId: manifest.taskId, updatedAt, manifestSha256, items };
  if (computeManifestDigest(normalized) !== manifest.manifestSha256) {
    throw new Error("Deliverables manifest SHA-256 mismatch.");
  }
  return normalized;
}

export function loadDeliverables(artifactDir, taskId) {
  if (!fs.existsSync(artifactDir)) return null;
  const manifest = readJsonIfExists(resolveContainedPath(artifactDir, DELIVERABLES_FILE), null);
  return manifest && validateDeliverablesManifest(manifest, taskId);
}

export function registerDeliverables(artifactDir, taskId, input) {
  return withDirectoryLock(artifactDir, "deliverables", () => registerManifest(artifactDir, validateTaskId(taskId), input));
}

function registerManifest(artifactDir, id, input) {
  // 目录已有清单时仅容许同一任务更新，校验失败的同一任务清单可以重新登记修复。
  const previous = readJsonIfExists(resolveContainedPath(artifactDir, DELIVERABLES_FILE), null);
  if (previous && previous.taskId !== id) throw new Error("Artifact folder belongs to another task.");
  const items = normalizeItems(input).map((item) => {
    if (!item.path) return item;
    const file = resolveItemFile(artifactDir, item.path);
    const hashes = hashFile(file);
    if (["copy", "markdown"].includes(item.kind) && item.text === undefined) {
      if (hashes.bytes > 1024 * 1024) throw new Error("Text deliverables must be at most 1 MiB.");
      item.text = fs.readFileSync(file, "utf8");
    }
    return { ...item, ...hashes };
  });
  const manifest = { schemaVersion: 1, taskId: id, updatedAt: nowIso(), items };
  manifest.manifestSha256 = computeManifestDigest(manifest);
  writeJsonAtomic(path.join(artifactDir, DELIVERABLES_FILE), manifest);
  return manifest;
}

export function verifyDeliverablesIntegrity(artifactDir, taskId, manifest = loadDeliverables(artifactDir, taskId)) {
  if (!manifest) throw new Error("Register deliverables before review or delivery.");
  const checked = validateDeliverablesManifest(manifest, taskId);
  for (const item of checked.items) {
    if (!item.path) continue;
    const { sha256, bytes } = hashFile(resolveItemFile(artifactDir, item.path));
    if (sha256 !== item.sha256 || bytes !== item.bytes) throw new Error(`Deliverable SHA-256 mismatch for "${item.id}".`);
  }
  return checked;
}

export function findDeliverableFile(artifactDir, manifest, relative) {
  if (!manifest?.items.some((item) => item.path === relative)) return null;
  return resolveItemFile(artifactDir, relative);
}

export function requireArtifactTask(projectRoot, taskId) {
  const task = getBoardTask(projectRoot, taskId);
  if (task?.taskKind !== "artifact") throw new Error("Artifact task not found.");
  return task;
}

export function registerTaskDeliverables(projectRoot, taskId, items) {
  const task = requireArtifactTask(projectRoot, taskId);
  if (task.status === "shipped") throw new Error("This artifact task has already shipped.");
  const dir = resolveArtifactDir(projectRoot, task);
  return withDirectoryLock(dir, "deliverables", () => {
    const current = currentArtifactTask(projectRoot, task.id, dir);
    if (current.status === "shipped") throw new Error("This artifact task has already shipped.");
    return registerManifest(dir, current.id, items);
  });
}

function currentArtifactTask(projectRoot, taskId, dir) {
  const task = requireArtifactTask(projectRoot, taskId);
  if (resolveArtifactDir(projectRoot, task) !== dir) throw new Error("The artifact folder changed. Retry with the current task.");
  return task;
}

function loadArtifactReview(dir) {
  if (!fs.existsSync(dir)) return null;
  return readJsonIfExists(resolveContainedPath(dir, REVIEW_FILE), null);
}

export function getArtifactReviewState(dir, task, manifest) {
  const review = loadArtifactReview(dir);
  const reviewPassed = Boolean(manifest && review?.verdict === "PASS" && review.taskId === task.id &&
    review.reviewRound === task.reviewRound && review.manifestSha256 === manifest.manifestSha256);
  return { review, reviewPassed };
}

export function recordArtifactReview(projectRoot, task, options) {
  const dir = resolveArtifactDir(projectRoot, task);
  return withDirectoryLock(dir, "deliverables", () =>
    recordArtifactVerdict(projectRoot, currentArtifactTask(projectRoot, task.id, dir), dir, options));
}

function recordArtifactVerdict(projectRoot, task, dir, { verdict, reviewer, summary, manifestSha256 }) {
  if (task.status === "shipped") throw new Error("This artifact task has already shipped.");
  const manifest = verifyDeliverablesIntegrity(dir, task.id);
  if (manifestSha256 !== undefined && manifestSha256 !== manifest.manifestSha256) {
    throw new Error("The manifest SHA-256 changed during review. Review the current deliverables.");
  }
  const finalVerdict = verdict !== "PASS" && task.reviewRound >= task.maxReviewRounds ? "ESCALATE" : verdict;
  const record = {
    taskId: task.id, verdict: finalVerdict, reviewer, summary, manifestSha256: manifest.manifestSha256,
    reviewRound: task.reviewRound, recordedAt: nowIso(),
  };
  resolveContainedPath(dir, REVIEW_FILE);
  writeJsonAtomic(path.join(dir, REVIEW_FILE), record);
  const active = task.currentStepId ? resolveTaskFlow(task, listFlows(projectRoot)) : null;
  const reviewing = active?.step.kind === "review_gate" && task.currentStepId === active.step.id;
  const hasFollowingStep = reviewing && active.index < active.flow.steps.length - 1;
  const status = reviewing ? stepStatus(active.step) : "review";
  appendTimelineStage(projectRoot, task.id, {
    ...reviewTimelineStage(record), stepId: reviewing ? active.step.id : undefined,
  });
  updateBoardTask(projectRoot, task.id, {
    status: finalVerdict === "ESCALATE" || (finalVerdict === "PASS" && !hasFollowingStep) ? "needs_human" : status,
    currentStepId: reviewing ? active.step.id : undefined,
    appendLog: `盲审 / Review: ${finalVerdict} (${reviewer}) ${summary}`.trim(),
  });
  return record;
}

export function deliverArtifact(projectRoot, taskId, options) {
  const task = requireArtifactTask(projectRoot, taskId);
  if (task.status === "shipped") return { task, alreadyShipped: true };
  const dir = resolveArtifactDir(projectRoot, task);
  return withDirectoryLock(dir, "deliverables", () =>
    runArtifactDelivery(projectRoot, currentArtifactTask(projectRoot, taskId, dir), dir, options));
}

function runArtifactDelivery(projectRoot, task, dir, { hookId, mode, skipReviewGate = false, lang = "" } = {}) {
  if (task.status === "shipped") return { task, alreadyShipped: true };
  if (task.challengeActive) throw new Error("Resolve the task challenge before delivery.");
  if (mode !== undefined && !["hook", "mark_shipped"].includes(mode)) throw new Error("Invalid delivery mode.");
  const manifest = verifyDeliverablesIntegrity(dir, task.id);
  if (skipReviewGate !== true && (task.status !== "needs_human" || !getArtifactReviewState(dir, task, manifest).reviewPassed)) {
    throw new Error("Review-First: review the current deliverables SHA-256 before delivery.");
  }
  const selected = mode === "mark_shipped" ? "" : hookId ?? task.deliveryHook;
  const isZh = String(lang).startsWith("zh");
  const hooks = loadProjectConfig(projectRoot).deliveryHooks;
  if (typeof selected !== "string" || (selected && !Object.hasOwn(hooks, selected))) {
    throw new Error("Delivery hook is not declared in project.json.");
  }
  if (mode === "hook" && !selected) throw new Error("Choose a configured delivery hook.");
  const hook = selected ? hooks[selected] : null;
  const stage = appendTimelineStage(projectRoot, task.id, {
    phase: "land", status: "running", title: "Delivery", titleZh: "交付",
  });
  try {
    if (hook) {
      const variables = {
        "{artifactDir}": dir,
        "{manifestPath}": path.join(dir, DELIVERABLES_FILE),
        "{taskId}": task.id,
      };
      const args = hook.args.map((arg) => Object.hasOwn(variables, arg) ? variables[arg] : arg);
      const result = spawnSync(hook.command, args, {
        cwd: projectRoot, shell: false, windowsHide: true, timeout: 120000, stdio: "ignore",
      });
      if (result.error || result.status !== 0) {
        throw new Error(`Delivery hook "${selected}" failed (${result.error?.code || result.signal || result.status}).`);
      }
    }
    const shipped = updateBoardTask(projectRoot, task.id, {
      status: "shipped", lang, appendLog: isZh ? "交付完成。" : "Delivery completed.",
    }, { artifactDelivered: true });
    appendTimelineStage(projectRoot, task.id, {
      id: stage.id, phase: "land", status: "passed", title: "Delivery complete", titleZh: "交付完成",
    });
    return { task: shipped, hookId: selected || null, manifestSha256: manifest.manifestSha256 };
  } catch (error) {
    appendTimelineStage(projectRoot, task.id, { id: stage.id, phase: "land", status: "failed", summary: error.message });
    throw error;
  }
}
