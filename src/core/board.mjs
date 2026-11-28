/**
 * File-as-Database Kanban Task Board Store.
 *
 * Each task is stored in its own Markdown file with YAML-like frontmatter:
 *   `<projectRoot>/.duoship/board/tasks/<taskId>.md`
 *
 * Benefits:
 * - Zero database setup; 100% readable/editable by both humans and any AI agent.
 * - One file per task guarantees zero Git merge conflicts when multiple computers create/edit tasks.
 */

import fs from "node:fs";
import path from "node:path";
import { DUOSHIP_DIRNAME, loadProjectConfig, nowIso, withDirectoryLock } from "./config.mjs";
import { appendTimelineStage, hasBoardPlan } from "./timeline.mjs";
import { resolveArtifactDir } from "./deliverables.mjs";
import { validateTaskId } from "./worktree.mjs";
import { getFlow, listFlows } from "./flows.mjs";
import { isFlowStepId } from "../ui/public/flow-schema.js";
import { resolveTaskFlow } from "../ui/public/flow-state.js";

export const BOARD_COLUMNS = [
  "backlog",
  "coding",
  "review",
  "needs_human",
  "testing",
  "shipped",
];

export function getTasksDir(projectRoot) {
  return path.join(projectRoot, DUOSHIP_DIRNAME, "board", "tasks");
}

export function getArchiveDir(projectRoot) {
  return path.join(projectRoot, DUOSHIP_DIRNAME, "board", "archive");
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: content };
  const rawYaml = match[1];
  const body = match[2];
  const meta = Object.create(null);
  for (const line of rawYaml.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    const valStr = trimmed.slice(idx + 1).trim();
    try {
      meta[key] = JSON.parse(valStr);
    } catch {
      meta[key] = valStr;
    }
  }
  return { meta, body };
}

const FRONTMATTER_KEYS = [
    "id",
    "title",
    "taskKind",
    "flowId",
    "currentStepId",
    "stepLoops",
    "artifactDir",
    "deliveryHook",
    "status",
    "priority",
    "repos",
    "qaLevel",
    "qaTargets",
    "qaSuites",
    "executorAdapter",
    "executorModel",
    "reviewerAdapter",
    "reviewerModel",
    "qaAdapter",
    "qaModel",
    "reviewRound",
    "maxReviewRounds",
    "challengeActive",
    "worktreeDir",
    "createdByNode",
    "createdAt",
    "updatedAt",
];

const INPUT_KEYS = new Set([...FRONTMATTER_KEYS, "description", "body", "lang", "appendLog",
  "forceOverride", "filePath", "archived", "task_id", "project_root"]);

function isFrontmatterKey(key) {
  return key && key.trim() === key && !key.startsWith("#") && !/[:\x00-\x1f\x7f]/.test(key)
    && key !== "__proto__" && key !== "prototype" && !(key in Object.prototype);
}

function extensionFields(input) {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) =>
    isFrontmatterKey(key) && !INPUT_KEYS.has(key) && value !== undefined));
}

function serializeFrontmatter(meta) {
  const lines = ["---"];
  const seen = new Set();
  for (const key of FRONTMATTER_KEYS) {
    if (meta[key] !== undefined) {
      lines.push(`${key}: ${JSON.stringify(meta[key])}`);
      seen.add(key);
    }
  }
  for (const [k, v] of Object.entries(meta)) {
    if (!seen.has(k) && v !== undefined) {
      lines.push(`${k}: ${JSON.stringify(v)}`);
    }
  }
  lines.push("---");
  return lines.join("\n");
}

export function validateImportedTaskId(id) {
  if (validateTaskId(id) !== id) throw new Error("Expected a canonical lowercase task ID.");
}

export function normalizeImportedTask(content, id) {
  validateImportedTaskId(id);
  const { meta, body } = parseFrontmatter(content);
  meta.id = id;
  if (meta.stepLoops !== undefined) meta.stepLoops = readStepLoops(meta.stepLoops, true);
  if (meta.taskKind === "artifact") meta.artifactDir = `.duoship/artifacts/${id}/deliverables`;
  const safe = Object.fromEntries(Object.entries(meta).filter(([key]) => isFrontmatterKey(key)));
  return `${serializeFrontmatter(safe)}

${body.trim()}
`;
}

export function slugifyTaskId(title) {
  const datePrefix = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const ascii = String(title || "task")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const suffix = ascii || Math.random().toString(36).slice(2, 8);
  return `${datePrefix}-${suffix}`;
}

export function listBoardTasks(projectRoot) {
  return readTasksFromDir(getTasksDir(projectRoot));
}

export function getBoardTask(projectRoot, taskId) {
  const id = validateTaskId(taskId);
  const fullPath = path.join(getTasksDir(projectRoot), `${id}.md`);
  if (!fs.existsSync(fullPath)) return null;
  const content = fs.readFileSync(fullPath, "utf8");
  return readTask(fullPath, content);
}

function readTask(fullPath, content, archived = false, useStoredId = false) {
  const { meta, body } = parseFrontmatter(content);
  const id = (useStoredId && meta.id) || path.basename(fullPath, ".md");
  return {
    ...extensionFields(meta),
    id,
    ...readTaskKind(meta),
    ...readTaskFlow(meta),
    title: meta.title || id,
    status: BOARD_COLUMNS.includes(meta.status) ? meta.status : archived ? "shipped" : "backlog",
    priority: meta.priority || "medium",
    repos: Array.isArray(meta.repos) ? meta.repos : [],
    qaLevel: meta.qaLevel || "L1",
    qaTargets: Array.isArray(meta.qaTargets) ? meta.qaTargets : [],
    qaSuites: Array.isArray(meta.qaSuites) ? meta.qaSuites : [],
    executorAdapter: meta.executorAdapter || "",
    executorModel: meta.executorModel || "",
    reviewerAdapter: meta.reviewerAdapter || "",
    reviewerModel: meta.reviewerModel || "",
    qaAdapter: meta.qaAdapter || "",
    qaModel: meta.qaModel || "",
    reviewRound: Number(meta.reviewRound || 0),
    maxReviewRounds: meta.taskKind === "artifact" ? 2 : Number(meta.maxReviewRounds || 2),
    challengeActive: Boolean(meta.challengeActive),
    worktreeDir: meta.worktreeDir || "",
    createdByNode: meta.createdByNode || "",
    createdAt: meta.createdAt || "",
    updatedAt: String(meta.updatedAt || ""),
    ...(archived ? { archived } : {}),
    body: body.trim(),
    filePath: fullPath,
  };
}

function readStepLoops(raw, strict = false) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || ![null, Object.prototype].includes(Object.getPrototypeOf(raw))) {
    if (strict) throw new Error("Step loop counts must be an object.");
    return undefined;
  }
  return Object.fromEntries(Object.entries(raw).filter(([key, value]) => {
    const valid = isFlowStepId(key) && Number.isSafeInteger(value) && value >= 0;
    if (strict && !valid) throw new Error("Invalid step loop count.");
    return valid;
  }));
}

function readTaskFlow(meta) {
  return {
    ...(meta.flowId !== undefined ? { flowId: meta.flowId } : {}),
    ...(isFlowStepId(meta.currentStepId) ? { currentStepId: meta.currentStepId } : {}),
    ...(meta.stepLoops !== undefined ? { stepLoops: readStepLoops(meta.stepLoops) } : {}),
  };
}

function normalizeFlowFields(projectRoot, input, existing = {}) {
  let { taskKind, flowId, currentStepId, stepLoops } = { ...existing, ...input };
  taskKind ??= existing.taskKind;
  flowId ??= existing.flowId;
  currentStepId ??= existing.currentStepId;
  stepLoops ??= existing.stepLoops;
  const flowChanged = input.flowId !== undefined && flowId !== existing.flowId;
  if (input.flowId !== undefined && input.flowId !== "") {
    const flow = getFlow(projectRoot, input.flowId);
    if (!flow) throw new Error("Flow not found.");
    if (taskKind !== undefined && taskKind !== flow.taskKind) throw new Error("The flow and task must use the same task type.");
    taskKind = flow.taskKind;
  }
  if (flowChanged) {
    if (input.currentStepId === undefined) currentStepId = undefined;
    if (input.stepLoops === undefined) stepLoops = undefined;
  }
  if (input.currentStepId !== undefined && input.currentStepId !== "") {
    const flows = listFlows(projectRoot);
    const flow = resolveTaskFlow({ taskKind, flowId }, flows).flow;
    if (!flow.steps.some(({ id }) => id === input.currentStepId)) throw new Error("Choose a step in this task’s flow.");
  } else if (existing.currentStepId && !flowChanged && input.currentStepId === undefined &&
       input.status !== undefined && input.status !== existing.status && BOARD_COLUMNS.includes(input.status)) {
    // 旧入口仍可按状态提交审查、验收与合入结果。
    currentStepId = input.status === "backlog" ? undefined :
      resolveTaskFlow({ taskKind, flowId, status: input.status }, listFlows(projectRoot)).step.id;
  }
  return {
    taskKind,
    flowId: flowId === "" ? undefined : flowId,
    currentStepId: currentStepId || undefined,
    stepLoops: input.stepLoops === undefined ? stepLoops : readStepLoops(input.stepLoops, true),
  };
}

function readTaskKind(meta) {
  return {
    taskKind: meta.taskKind === "artifact" ? "artifact" : "code",
    artifactDir: meta.artifactDir || "",
    deliveryHook: meta.deliveryHook || "",
  };
}

function normalizeTaskKind(projectRoot, id, input) {
  const kind = input.taskKind ?? "code";
  if (!["code", "artifact"].includes(kind)) throw new Error("Invalid taskKind.");
  if (kind === "code") return { taskKind: kind };
  if (input.artifactDir !== undefined && typeof input.artifactDir !== "string") throw new Error("Invalid artifact folder.");
  const dir = resolveArtifactDir(projectRoot, id, input.artifactDir || "");
  const hook = input.deliveryHook || "";
  if (hook && (typeof hook !== "string" || !Object.hasOwn(loadProjectConfig(projectRoot).deliveryHooks, hook))) {
    throw new Error("Delivery hook is not declared in project.json.");
  }
  return { taskKind: kind, artifactDir: path.relative(fs.realpathSync(projectRoot), dir).split(path.sep).join("/"), deliveryHook: hook };
}

export function createBoardTask(projectRoot, input) {
  const dir = getTasksDir(projectRoot);
  fs.mkdirSync(dir, { recursive: true });
  const rawId = input.id ? validateTaskId(input.id) : validateTaskId(slugifyTaskId(input.title));
  let id = rawId;
  let counter = 2;
  while (fs.existsSync(path.join(dir, `${id}.md`)) ||
      fs.existsSync(path.join(getArchiveDir(projectRoot), `${id}.md`)) ||
      hasBoardPlan(projectRoot, id)) {
    const suffix = `-${counter++}`;
    id = `${rawId.slice(0, 64 - suffix.length)}${suffix}`;
  }

  const flowFields = normalizeFlowFields(projectRoot, input);
  const kind = normalizeTaskKind(projectRoot, id, { ...input, taskKind: flowFields.taskKind });
  const artifact = kind.taskKind === "artifact";
  if (artifact && input.status === "shipped") throw new Error("Use the artifact delivery operation to ship.");
  const ts = nowIso();
  const meta = {
    ...extensionFields(input),
    ...flowFields,
    ...kind,
    id,
    title: input.title || id,
    status: BOARD_COLUMNS.includes(input.status) ? input.status : "backlog",
    priority: input.priority || "medium",
    repos: !artifact && Array.isArray(input.repos) ? input.repos : [],
    qaLevel: input.qaLevel || "L1",
    qaTargets: Array.isArray(input.qaTargets) ? input.qaTargets : [],
    qaSuites: Array.isArray(input.qaSuites) ? input.qaSuites : [],
    executorAdapter: input.executorAdapter || "",
    executorModel: input.executorModel || "",
    reviewerAdapter: input.reviewerAdapter || "",
    reviewerModel: input.reviewerModel || "",
    qaAdapter: input.qaAdapter || "",
    qaModel: input.qaModel || "",
    reviewRound: 0,
    maxReviewRounds: artifact ? 2 : Number(input.maxReviewRounds ?? 2),
    challengeActive: false,
    worktreeDir: artifact ? "" : input.worktreeDir || "",
    createdByNode: input.createdByNode || "",
    createdAt: ts,
    updatedAt: ts,
  };

  const isZh = String(input.lang || "").startsWith("zh");
  const body =
    input.body ||
    (isZh
      ? `## 目标\n${input.description || input.title || ""}\n\n## 硬边界\n- 遵守仓库规范与现有接口契约。\n\n## 自主优化区\n- 执行端可在不突破硬边界的前提下优化结构与测试；若需求与代码冲突，立即提出 \`[CHALLENGE]\`。\n\n## 活动日志\n- [${ts}] 创建任务。\n`
      : `## Objective\n${input.description || input.title || ""}\n\n## Hard Invariants\n- Follow repository rules and existing contracts.\n\n## Freedom Zone\n- Executor agent may optimize internal structure, tests, and performance within hard invariants, and raise \`[CHALLENGE]\` if the spec conflicts with real code.\n\n## Activity Log\n- [${ts}] Task created.\n`);

  const fullPath = path.join(dir, `${id}.md`);
  fs.writeFileSync(fullPath, `${serializeFrontmatter(meta)}\n\n${body.trim()}\n`, "utf8");
  try {
    appendTimelineStage(projectRoot, id, {
      id: "plan", phase: "plan", status: "passed", startedAt: ts, finishedAt: ts,
      summary: "The task and its scope are on the workbench.", summaryZh: "需求和任务边界已记录。",
    });
  } catch (error) {
    fs.unlinkSync(fullPath);
    throw error;
  }
  return getBoardTask(projectRoot, id);
}

export function withBoardTaskLock(projectRoot, taskId, operation) {
  return withDirectoryLock(getTasksDir(projectRoot), validateTaskId(taskId), operation);
}

export function updateBoardTask(projectRoot, taskId, patch, options = {}) {
  if (options.flowTransition) return writeBoardUpdate(projectRoot, taskId, patch, options);
  return withBoardTaskLock(projectRoot, taskId, () => writeBoardUpdate(projectRoot, taskId, patch, options));
}

function writeBoardUpdate(projectRoot, taskId, patch, { artifactDelivered = false, flowTransition = false }) {
  const existing = getBoardTask(projectRoot, taskId);
  if (!existing) {
    throw new Error(`Board task not found: ${taskId}`);
  }
  if (patch.taskKind !== undefined && patch.taskKind !== existing.taskKind) throw new Error("Task type cannot be changed.");
  const artifact = existing.taskKind === "artifact";
  if (artifact && existing.status !== "shipped" && patch.status === "shipped" && !artifactDelivered) {
    throw new Error("Use the artifact delivery operation to ship.");
  }
  const kind = artifact && (patch.artifactDir !== undefined || patch.deliveryHook !== undefined)
    ? normalizeTaskKind(projectRoot, existing.id, { ...existing, ...patch }) : readTaskKind(existing);
  const flowFields = normalizeFlowFields(projectRoot, patch, existing);
  const ts = nowIso();
  const nextMaxRounds = artifact ? 2 :
    patch.maxReviewRounds !== undefined
      ? Number(patch.maxReviewRounds)
      : existing.maxReviewRounds;
  const nextRound =
    patch.reviewRound !== undefined ? Number(patch.reviewRound) : existing.reviewRound;
  if (artifact && (!Number.isInteger(nextRound) || nextRound < existing.reviewRound)) {
    throw new Error("Artifact review rounds cannot be reset.");
  }
  if (!flowTransition && !patch.forceOverride && nextRound > nextMaxRounds &&
      (patch.reviewRound !== undefined || patch.maxReviewRounds !== undefined)) {
    throw new Error(
      `Review round limit exceeded for "${existing.id}": ${nextRound} > maxReviewRounds (${nextMaxRounds}). Pass forceOverride=true to override.`
    );
  }
  const requestedStatus =
    patch.status && BOARD_COLUMNS.includes(patch.status)
      ? patch.status
      : existing.status;
  if (
    !flowTransition && !patch.forceOverride &&
    requestedStatus === "coding" &&
    existing.status !== "coding" &&
    existing.reviewRound >= existing.maxReviewRounds
  ) {
    throw new Error(
      `Circuit-breaker: task "${existing.id}" reached maxReviewRounds (${existing.maxReviewRounds}) and cannot return to "coding" without forceOverride=true.`
    );
  }

  const nextMeta = {
    ...extensionFields(existing),
    ...extensionFields(patch),
    ...flowFields,
    ...kind,
    id: existing.id,
    title: patch.title ?? existing.title,
    status: requestedStatus,
    priority: patch.priority ?? existing.priority,
    repos: artifact ? [] : Array.isArray(patch.repos) ? patch.repos : existing.repos,
    qaLevel: patch.qaLevel ?? existing.qaLevel,
    qaTargets: Array.isArray(patch.qaTargets) ? patch.qaTargets : existing.qaTargets,
    qaSuites: Array.isArray(patch.qaSuites) ? patch.qaSuites : existing.qaSuites,
    executorAdapter: patch.executorAdapter ?? existing.executorAdapter,
    executorModel: patch.executorModel ?? existing.executorModel,
    reviewerAdapter: patch.reviewerAdapter ?? existing.reviewerAdapter,
    reviewerModel: patch.reviewerModel ?? existing.reviewerModel,
    qaAdapter: patch.qaAdapter ?? existing.qaAdapter,
    qaModel: patch.qaModel ?? existing.qaModel,
    reviewRound: nextRound,
    maxReviewRounds: nextMaxRounds,
    challengeActive:
      patch.challengeActive !== undefined
        ? Boolean(patch.challengeActive)
        : existing.challengeActive,
    worktreeDir: artifact ? "" : patch.worktreeDir ?? existing.worktreeDir,
    createdByNode: existing.createdByNode,
    createdAt: existing.createdAt,
    updatedAt: ts,
  };

  let nextBody = patch.body !== undefined ? String(patch.body) : existing.body;
  if (patch.appendLog) {
    const logLine = `- [${ts}] ${patch.appendLog}`;
    if (nextBody.includes("## Activity Log") || nextBody.includes("## 活动日志")) {
      nextBody = `${nextBody.trimEnd()}\n${logLine}`;
    } else {
      const heading = String(patch.lang || "").startsWith("zh") ? "## 活动日志" : "## Activity Log";
      nextBody = `${nextBody.trimEnd()}\n\n${heading}\n${logLine}`;
    }
  }

  fs.writeFileSync(
    existing.filePath,
    `${serializeFrontmatter(nextMeta)}\n\n${nextBody.trim()}\n`,
    "utf8"
  );
  return getBoardTask(projectRoot, existing.id);
}

export function deleteBoardTask(projectRoot, taskId) {
  return withBoardTaskLock(projectRoot, taskId, () => {
    const existing = getBoardTask(projectRoot, taskId);
    if (!existing) return false;
    fs.unlinkSync(existing.filePath);
    return true;
  });
}

function readTasksFromDir(dir, archived = false) {
  if (!fs.existsSync(dir)) return [];
  const tasks = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".md")) continue;
    const fullPath = path.join(dir, file);
    const content = fs.readFileSync(fullPath, "utf8");
    tasks.push(readTask(fullPath, content, archived, true));
  }
  return tasks.sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
}

export function listArchivedTasks(projectRoot) {
  return readTasksFromDir(getArchiveDir(projectRoot), true);
}

export function archiveBoardTask(projectRoot, taskId, { lang = "" } = {}) {
  return withBoardTaskLock(projectRoot, taskId, () => {
    const existing = getBoardTask(projectRoot, taskId);
    if (!existing) throw new Error(`Board task not found: ${taskId}`);
    const isZh = String(lang).startsWith("zh");
    writeBoardUpdate(projectRoot, existing.id, {
      lang, appendLog: isZh ? "已归档任务。" : "Task archived.",
    }, {});
    const archDir = getArchiveDir(projectRoot);
    fs.mkdirSync(archDir, { recursive: true });
    const dest = path.join(archDir, `${existing.id}.md`);
    fs.renameSync(existing.filePath, dest);
    return { ...existing, archived: true, filePath: dest };
  });
}

export function restoreBoardTask(projectRoot, taskId, { lang = "" } = {}) {
  const id = validateTaskId(taskId);
  return withBoardTaskLock(projectRoot, id, () => {
    const archPath = path.join(getArchiveDir(projectRoot), `${id}.md`);
    if (!fs.existsSync(archPath)) throw new Error(`Archived task not found: ${id}`);
    const dest = path.join(getTasksDir(projectRoot), `${id}.md`);
    fs.renameSync(archPath, dest);
    const isZh = String(lang).startsWith("zh");
    return writeBoardUpdate(projectRoot, id, {
      lang, appendLog: isZh ? "已从归档恢复。" : "Restored from archive.",
    }, {});
  });
}

export function archiveShippedTasks(projectRoot, { olderThanDays = 0, lang = "" } = {}) {
  const tasks = listBoardTasks(projectRoot).filter((t) => t.status === "shipped");
  const cutoff = olderThanDays > 0 ? Date.now() - olderThanDays * 86400 * 1000 : Infinity;
  const archivedIds = [];
  for (const t of tasks) {
    const ts = Date.parse(t.updatedAt || t.createdAt || "") || 0;
    if (olderThanDays === 0 || ts <= cutoff) {
      archiveBoardTask(projectRoot, t.id, { lang });
      archivedIds.push(t.id);
    }
  }
  return { archivedIds, count: archivedIds.length };
}
