import fs from "node:fs";
import { withDirectoryLock, writeJsonAtomic } from "./config.mjs";
import { resolveContainedPath, getArtifactReviewState, loadDeliverables, resolveArtifactDir } from "./deliverables.mjs";
import { getBoardTask, updateBoardTask, withBoardTaskLock } from "./board.mjs";
import { mutateTaskTimeline } from "./timeline.mjs";
import { MAX_CUSTOM_FLOWS, validateFlowDefinition, validateFlowId } from "../ui/public/flow-schema.js";
import { BUILTIN_FLOWS, needsShipGate, resolveTaskFlow, stepStatus } from "../ui/public/flow-state.js";

export { BUILTIN_FLOWS, MAX_CUSTOM_FLOWS, resolveTaskFlow, validateFlowDefinition, validateFlowId };

const FLOWS_DIR = ".duoship/flows";

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function flowFile(projectRoot, id) {
  return resolveContainedPath(projectRoot, `${FLOWS_DIR}/${validateFlowId(id, true)}.json`);
}

export function withFlowStoreLock(projectRoot, operation) {
  return withDirectoryLock(resolveContainedPath(projectRoot, FLOWS_DIR), "flows", operation);
}

export function parseFlowFile(file, id) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Expected a flow JSON file under 256 KiB.");
  const flow = validateFlowDefinition(JSON.parse(fs.readFileSync(file, "utf8")));
  if (flow.id !== id) throw new Error("The flow ID must match its file name.");
  return flow;
}

export function customFlowFiles(projectRoot) {
  const dir = resolveContainedPath(projectRoot, FLOWS_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => file.endsWith(".json")).sort();
}

export function getFlow(projectRoot, id) {
  validateFlowId(id);
  const builtin = BUILTIN_FLOWS.find((flow) => flow.id === id);
  if (builtin) return builtin;
  const file = flowFile(projectRoot, id);
  return fs.existsSync(file) ? parseFlowFile(file, id) : null;
}

export function listFlows(projectRoot) {
  const flows = [...BUILTIN_FLOWS];
  let files;
  try {
    files = customFlowFiles(projectRoot);
  } catch {
    return flows;
  }
  for (const file of files.slice(0, MAX_CUSTOM_FLOWS)) {
    try {
      const flow = getFlow(projectRoot, validateFlowId(file.slice(0, -5), true));
      if (flow) flows.push(flow);
    } catch {
      // 文件可能正在由外部编辑器写入。其余流程仍可使用。
    }
  }
  return flows;
}

export function saveFlow(projectRoot, raw, { mode = "upsert" } = {}) {
  const flow = validateFlowDefinition(raw);
  return withFlowStoreLock(projectRoot, () => {
    const file = flowFile(projectRoot, flow.id);
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw requestError(400, "Expected a regular flow file.");
    if (mode === "create" && existing) throw requestError(409, "A flow with this ID already exists.");
    if (mode === "update" && !existing) throw requestError(404, "Flow not found.");
    if (!existing && customFlowFiles(projectRoot).length >= MAX_CUSTOM_FLOWS) {
      throw requestError(400, `A project can store up to ${MAX_CUSTOM_FLOWS} custom flows.`);
    }
    writeJsonAtomic(file, flow);
    return flow;
  });
}

export function deleteFlow(projectRoot, id) {
  validateFlowId(id, true);
  // 先检查路径和文件是否存在，删除不存在的流程无需创建目录。
  const file = flowFile(projectRoot, id);
  if (!fs.existsSync(file)) throw requestError(404, "Flow not found.");
  return withFlowStoreLock(projectRoot, () => {
    const current = flowFile(projectRoot, id);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) throw requestError(404, "Flow not found.");
    if (!stat.isFile()) throw requestError(400, "Expected a regular flow file.");
    fs.unlinkSync(current);
    return { deleted: true };
  });
}

function terminalStatus(task, flow) {
  if (task.taskKind === "artifact") throw requestError(409, "Use the artifact delivery operation to ship this task.");
  if (needsShipGate(task, flow)) {
    throw requestError(409, "Use the land operation to ship this task.");
  }
  return "shipped";
}

export function advanceTaskFlow(projectRoot, taskId, input) {
  if (!input || !["start", "pass", "fail", "goto"].includes(input.action)) {
    throw requestError(400, "Choose start, pass, fail, or goto.");
  }
  const { action, stepId } = input;
  return withBoardTaskLock(projectRoot, taskId, () => {
    const task = getBoardTask(projectRoot, taskId);
    if (!task) throw requestError(404, "Task not found.");
    if (task.status === "shipped") throw requestError(409, "This task has already shipped.");
    const { flow, step, index } = resolveTaskFlow(task, listFlows(projectRoot));
    const next = { flowId: flow.id, currentStepId: step.id, status: stepStatus(step) };
    const result = {};
    let recorded = step;
    let stageStatus = "running";
    if (action !== "goto" && stepId !== undefined && stepId !== step.id) {
      throw requestError(409, "The active step has changed. Refresh the task before trying again.");
    }
    if (task.challengeActive && (action === "start" || action === "pass")) {
      throw requestError(409, `Resolve the task challenge before ${action === "start" ? "starting" : "passing"} a step.`);
    }
    if (action === "goto") {
      recorded = flow.steps.find(({ id }) => id === stepId);
      if (!recorded) throw requestError(400, "Choose a step in this task’s flow.");
      if (input.status === "shipped") throw requestError(400, "Choose a step without requesting a shipped status.");
      next.currentStepId = recorded.id;
      next.status = stepStatus(recorded);
    } else if (action === "pass") {
      const following = flow.steps[index + 1];
      if (step.action === "git_land" || step.action === "artifact_deliver") terminalStatus(task, flow);
      if (step.kind === "review_gate" && task.taskKind === "artifact") {
        const dir = resolveArtifactDir(projectRoot, task);
        if (!getArtifactReviewState(dir, task, loadDeliverables(dir, task.id)).reviewPassed) {
          throw requestError(409, "Review the current deliverables SHA-256 before passing this step.");
        }
      }
      next.currentStepId = following?.id || step.id;
      next.status = following ? stepStatus(following) : terminalStatus(task, flow);
      stageStatus = "passed";
    } else if (action === "fail") {
      stageStatus = "failed";
      const loops = task.flowId && task.flowId !== flow.id ? {} : task.stepLoops;
      const loopCount = (loops?.[step.id] ?? 0) + 1;
      const target = flow.steps.find(({ id }) => id === step.onFail);
      if (target) next.stepLoops = { ...loops, [step.id]: loopCount };
      const reviewLimit = (task.taskKind === "artifact" || flow.id === "duoship-standard") &&
        step.kind === "review_gate" && task.reviewRound >= task.maxReviewRounds;
      if (target && loopCount <= step.maxLoops && !reviewLimit && !task.challengeActive) {
        next.currentStepId = target.id;
        next.status = stepStatus(target);
        if (step.kind === "review_gate") next.reviewRound = task.reviewRound + 1;
        Object.assign(result, { loopedTo: target.id, loopCount, maxLoops: step.maxLoops });
      } else {
        next.status = "needs_human";
        next.challengeActive = true;
        result.circuitBreakerTripped = true;
      }
    }

    const original = fs.readFileSync(task.filePath);
    const updated = updateBoardTask(projectRoot, task.id, next, { flowTransition: true });
    try {
      const stage = mutateTaskTimeline(projectRoot, task.id, { stage: {
        stepId: recorded.id, phase: recorded.phase, status: stageStatus,
        title: recorded.title, titleZh: recorded.titleZh, actor: recorded.actor, model: recorded.model,
      } }, { flowStep: true });
      return { task: updated, stage, ...result };
    } catch (error) {
      fs.writeFileSync(task.filePath, original);
      throw error;
    }
  });
}
