const plan = {
  id: "plan", title: "Plan", titleZh: "需求确认", kind: "agent", phase: "plan", actor: "antigravity",
};
const coding = {
  id: "coding", title: "Implement", titleZh: "开发", kind: "agent", phase: "coding",
  actor: "codex", sandbox: "workspace-write", allowChallenge: true,
};
const review = {
  id: "review", title: "Review", titleZh: "独立审查", kind: "review_gate", phase: "review",
  actor: "antigravity-subagent", onFail: "coding", maxLoops: 2,
};
const qa = {
  id: "qa", title: "Verify", titleZh: "验收", kind: "qa_gate", phase: "qa",
  actor: "codex", target: "auto", onFail: "coding", maxLoops: 2,
};
const ship = {
  id: "ship", title: "Ship", titleZh: "合入", kind: "human_gate", phase: "land", action: "git_land",
};

export const BUILTIN_FLOWS = Object.freeze([
  { id: "duoship-standard", name: "DuoShip Standard", nameZh: "DuoShip 标准流程", taskKind: "code",
    steps: [plan, coding, review, qa, ship] },
  { id: "fast-solo", name: "Fast Solo", nameZh: "单人快线", taskKind: "code",
    steps: [coding, ship] },
  { id: "cross-review", name: "Cross Review", nameZh: "交叉审查", taskKind: "code",
    steps: [{ ...coding, actor: "claude" }, { ...review, actor: "codex" }, ship] },
  { id: "artifact-standard", name: "Artifact Standard", nameZh: "产物交付标准流程", taskKind: "artifact",
    steps: [plan, { id: "produce", title: "Produce", titleZh: "制作", kind: "agent", phase: "coding",
      actor: "codex", allowChallenge: true }, { ...review, onFail: "produce" },
    { ...ship, id: "deliver", title: "Deliver", titleZh: "交付", action: "artifact_deliver" }] },
].map((flow) => Object.freeze({ ...flow, builtin: true, steps: Object.freeze(flow.steps.map(Object.freeze)) })));

export function defaultFlowId(taskKind) {
  return taskKind === "artifact" ? "artifact-standard" : "duoship-standard";
}

export const FLOW_PHASE_BY_KIND = Object.freeze({
  agent: "coding", review_gate: "review", qa_gate: "qa", human_gate: "land",
});

const STATUS_PHASE = { backlog: "plan", coding: "coding", review: "review", testing: "qa", needs_human: "land" };

export function stepStatus(step) {
  if (step.kind === "human_gate") return "needs_human";
  return { review: "review", qa: "testing", land: "needs_human" }[step.phase] || "coding";
}

export function needsShipGate(task, flow) {
  return task.taskKind === "artifact" || Boolean(task.worktreeDir || task.worktreeNode) ||
    flow.steps.some(({ action }) => action === "git_land" || action === "artifact_deliver");
}

export function resolveTaskFlow(task, flows = BUILTIN_FLOWS) {
  const taskKind = task.taskKind === "artifact" ? "artifact" : "code";
  const selected = flows.find((flow) => flow.id === task.flowId && flow.taskKind === taskKind);
  const flow = selected ?? BUILTIN_FLOWS.find(({ id }) => id === defaultFlowId(taskKind));
  let index = 0;
  if (task.status === "shipped") index = flow.steps.length - 1;
  else {
    const explicit = selected || !task.flowId ? flow.steps.findIndex(({ id }) => id === task.currentStepId) : -1;
    const phase = STATUS_PHASE[task.status];
    const inferred = task.status === "backlog" ? 0 : flow.steps.findIndex((step) => step.phase === phase);
    const mapped = flow.steps.findIndex((step) => stepStatus(step) === task.status);
    const phases = Object.values(STATUS_PHASE);
    const closest = flow.steps.findLastIndex((step) => phases.indexOf(step.phase) <= phases.indexOf(phase));
    index = [explicit, inferred, mapped, closest, 0].find((i) => i >= 0);
  }
  return { flow, step: flow.steps[index], index };
}

export function flowLabel(item, field, zh) {
  return (zh && item[`${field}Zh`]) || item[field] || "";
}

export function flowChain(flow, zh) {
  return flow?.steps.map((step) => flowLabel(step, "title", zh)).join(" → ") || "";
}

export function flowPrompt(task, flows, zh) {
  const { flow, step } = resolveTaskFlow(task, flows);
  const header = zh ? `流程：${flowLabel(flow, "name", zh)}（${flow.id}）。当前步骤：${step.id}。`
    : `Flow: ${flowLabel(flow, "name", zh)} (${flow.id}). Current step: ${step.id}.`;
  const guide = zh ? "使用 duoship_flow_step 记录步骤进展。按步骤要求提交审查和验收证据，通过专用入口合入或交付。"
    : "Track progress with duoship_flow_step. Record the required review and QA evidence and use the dedicated tool to land or deliver.";
  return [header, ...flow.steps.map((entry, i) => {
    const details = [
      entry.actor && (zh ? `执行者 ${entry.actor}` : `actor ${entry.actor}`),
      entry.target && (zh ? `设备 ${entry.target}` : `target ${entry.target}`),
      ...[entry.model, entry.reasoningEffort, entry.sandbox, entry.action].filter(Boolean),
      entry.allowChallenge && (zh ? "允许提出异议" : "challenges allowed"),
      entry.onFail && (zh ? `失败返回 ${entry.onFail}，最多 ${entry.maxLoops} 次` : `on failure return to ${entry.onFail}, up to ${entry.maxLoops} times`),
    ].filter(Boolean);
    const instructions = flowLabel(entry, "instructions", zh);
    return `${i + 1}. ${flowLabel(entry, "title", zh)} [${entry.id}]${details.length ? ` (${details.join(", ")})` : ""}${instructions ? `\n   ${instructions}` : ""}`;
  }), guide].join("\n");
}
