import { isPeerId, validateModelName, validateReasoningEffort } from "./identifiers.js";
import { BUILTIN_FLOWS, FLOW_PHASE_BY_KIND } from "./flow-state.js";

export const MAX_CUSTOM_FLOWS = 64;
export const MAX_FLOW_STEPS = 12;
const FLOW_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const STEP_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ADAPTER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/;
const FLOW_KEYS = new Set(["id", "name", "nameZh", "description", "descriptionZh", "taskKind", "steps"]);
const STEP_KEYS = new Set(["id", "title", "titleZh", "kind", "phase", "actor", "model", "reasoningEffort",
  "target", "sandbox", "instructions", "instructionsZh", "allowChallenge", "action", "onFail", "maxLoops"]);

function invalid(message, messageZh) {
  return Object.assign(new Error(message), { messageZh });
}

export function validateFlowId(id, custom = false) {
  if (typeof id !== "string" || !FLOW_ID.test(id) || CONTROLS.test(id) ||
      id === "prototype" || Object.hasOwn(Object.prototype, id)) {
    throw invalid("Use a non-reserved lowercase flow ID of up to 48 letters, digits, underscores or hyphens.",
      "流程 ID 最多 48 个字符，以小写字母或数字开头，可包含下划线和连字符，且不能使用保留名称。");
  }
  if (custom && BUILTIN_FLOWS.some((flow) => flow.id === id)) throw invalid("Built-in flows are read-only. Duplicate the preset to customize it.",
    "内置预设为只读。请复制后再自定义。");
  return id;
}

export function isFlowStepId(id) {
  return typeof id === "string" && STEP_ID.test(id) && !CONTROLS.test(id) &&
    id !== "prototype" && !Object.hasOwn(Object.prototype, id);
}

function checkFields(raw, allowed, label, labelZh) {
  if (!raw || ![null, Object.prototype].includes(Object.getPrototypeOf(raw)) || typeof raw !== "object") {
    throw invalid(`${label} must be an object.`, `${labelZh}须为对象。`);
  }
  for (const key of Reflect.ownKeys(raw)) {
    if (!allowed.has(key) || !Object.hasOwn(Object.getOwnPropertyDescriptor(raw, key), "value")) {
      throw invalid(`${label} has an unsupported field: ${String(key)}.`, `${labelZh}不支持字段 ${String(key)}，请移除。`);
    }
  }
}

function textField(value, label, labelZh, limit, { required = false, multiline = false } = {}) {
  if (typeof value !== "string" || value.length > limit || (required && !value.trim()) ||
      (multiline ? value.includes("\0") : CONTROLS.test(value))) {
    throw invalid(`${label} must be ${required ? "non-empty " : ""}text of up to ${limit} characters ${multiline ? "without NUL characters" : "without control characters"}.`,
      `${labelZh}${required ? "须填写文本，" : ""}最多 ${limit} 个字符，请移除${multiline ? "空字符" : "控制字符"}。`);
  }
  return value;
}

export function validateFlowDefinition(raw) {
  checkFields(raw, FLOW_KEYS, "Flow", "流程");
  const id = validateFlowId(raw.id, true);
  const taskKind = raw.taskKind === undefined ? "code" : raw.taskKind;
  if (!["code", "artifact"].includes(taskKind)) throw invalid("Choose a code or artifact flow.", "请选择代码或产物流程。");
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > MAX_FLOW_STEPS) {
    throw invalid(`A flow needs between 1 and ${MAX_FLOW_STEPS} steps.`, `请设置 1–${MAX_FLOW_STEPS} 个步骤。`);
  }
  const flow = { id, name: textField(raw.name, "Flow name", "流程名称", 80, { required: true }), taskKind };
  for (const [key, zh, limit] of [["nameZh", "中文名称", 80], ["description", "简介", 240], ["descriptionZh", "中文简介", 240]]) {
    if (raw[key] !== undefined) flow[key] = textField(raw[key], key, zh, limit);
  }
  const seen = new Set();
  flow.steps = Array.from(raw.steps, (entry, index) => {
    const label = `Step ${index + 1}`;
    const zh = `第 ${index + 1} 步`;
    checkFields(entry, STEP_KEYS, label, zh);
    if (!isFlowStepId(entry.id) || seen.has(entry.id)) throw invalid(`${label} needs a unique lowercase ID of up to 32 characters.`, `${zh}须提供唯一的小写 ID，最多 32 个字符。`);
    if (typeof entry.kind !== "string" || !Object.hasOwn(FLOW_PHASE_BY_KIND, entry.kind)) throw invalid(`${label} has an invalid kind.`, `${zh}须选择有效的步骤类型。`);
    const phase = entry.phase === undefined ? FLOW_PHASE_BY_KIND[entry.kind] : entry.phase;
    if (!["plan", "coding", "review", "qa", "land"].includes(phase)) throw invalid(`${label} has an invalid phase.`, `${zh}须选择有效的阶段。`);
    const step = { id: entry.id, title: textField(entry.title, `${label} title`, `${zh}的标题`, 80, { required: true }), kind: entry.kind, phase };
    for (const [key, fieldZh, limit] of [["titleZh", "中文标题", 80], ["instructions", "执行要求", 2000],
      ["instructionsZh", "中文执行要求", 2000]]) {
      if (entry[key] !== undefined) step[key] = textField(entry[key], `${label} ${key}`, `${zh}的${fieldZh}`, limit, { multiline: limit === 2000 });
    }
    if (entry.actor !== undefined) {
      if (typeof entry.actor !== "string" || !ADAPTER_NAME_RE.test(entry.actor) || CONTROLS.test(entry.actor)) throw invalid(`${label} has an invalid actor.`, `${zh}须填写有效的执行者名称。`);
      step.actor = entry.actor;
    }
    for (const [key, fieldZh, validate] of [["model", "模型", validateModelName],
      ["reasoningEffort", "推理强度", validateReasoningEffort]]) {
      if (entry[key] === undefined) continue;
      const value = textField(entry[key], `${label} ${key}`, `${zh}的${fieldZh}`, 128);
      try {
        step[key] = validate(value);
      } catch (error) {
        throw invalid(error.message, `${zh}须填写有效的${fieldZh}。`);
      }
    }
    if (entry.target !== undefined) {
      const target = entry.target;
      const tag = typeof target === "string" && /^tag:[\p{L}\p{N}\p{M}_. -]{1,48}$/u.test(target) &&
        !CONTROLS.test(target) && target.slice(4).trim() === target.slice(4);
      if (!["any", "local", "auto"].includes(target) && !isPeerId(target) && !tag) throw invalid(`${label} has an invalid target.`, `${zh}须选择有效的设备，或填写设备 ID、tag:标签。`);
      step.target = target;
    }
    if (entry.sandbox !== undefined) {
      if (!["", "read-only", "workspace-write", "danger-full-access"].includes(entry.sandbox)) throw invalid(`${label} has an invalid sandbox.`, `${zh}须选择有效的沙箱权限。`);
      step.sandbox = entry.sandbox;
    }
    if (entry.allowChallenge !== undefined) {
      if (typeof entry.allowChallenge !== "boolean") throw invalid(`${label} allowChallenge must be true or false.`, `${zh}的 allowChallenge 须设为 true 或 false。`);
      step.allowChallenge = entry.allowChallenge;
    }
    if (entry.action !== undefined) {
      if (entry.kind !== "human_gate" || !["git_land", "artifact_deliver", "approve"].includes(entry.action)) {
        throw invalid(`${label} has an invalid human gate action.`, `${zh}须为人工批准步骤选择有效操作。`);
      }
      step.action = entry.action;
    }
    if (entry.onFail !== undefined) {
      if (!seen.has(entry.onFail)) throw invalid(`${label} must return to an earlier step on failure.`, `${zh}的失败回跳目标须为前面的步骤。`);
      step.onFail = entry.onFail;
    }
    const maxLoops = entry.maxLoops === undefined && step.onFail ? 2 : entry.maxLoops;
    if (maxLoops !== undefined) {
      if (!Number.isInteger(maxLoops) || maxLoops < 1 || maxLoops > 5) throw invalid(`${label} must allow between 1 and 5 loops.`, `${zh}的重试次数须为 1–5 的整数。`);
      step.maxLoops = maxLoops;
    }
    seen.add(step.id);
    return step;
  });
  return flow;
}
