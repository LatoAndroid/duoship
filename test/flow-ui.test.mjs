import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createBoardView } from "../src/ui/public/board-view.js";
import { createFlowEditor } from "../src/ui/public/flow-editor.js";
import { validateFlowDefinition } from "../src/ui/public/flow-schema.js";
import { BUILTIN_FLOWS, flowPrompt } from "../src/ui/public/flow-state.js";
import { DICT } from "../src/ui/public/i18n.js";
import { createTaskSheet } from "../src/ui/public/task-sheet.js";
import { patchStepper } from "../src/ui/public/timeline-view.js";
import { createWorkbenchControls } from "../src/ui/public/workbench-controls.js";

// 用最小 DOM 测试真实的事件处理器和渲染函数，无需安装浏览器依赖。
class Node {
  constructor(tag = "", text = "") {
    this.tag = tag;
    this.text = text;
    this.value = "";
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.className = "";
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  get options() { return this.children; }
  get selectedIndex() { return this.options.findIndex(({ value }) => value === this.value); }
  set selectedIndex(index) { this.value = this.options[index]?.value ?? ""; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this.text = String(value); this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  add(node) { this.append(node); }
  replaceChildren(...nodes) { this.children = [...nodes]; this.text = ""; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  addEventListener(kind, listener) {
    const listeners = this.listeners.get(kind) || [];
    listeners.push(listener);
    this.listeners.set(kind, listeners);
  }
  async dispatch(kind, target = this) {
    for (const listener of this.listeners.get(kind) || []) await listener({ target, preventDefault() {} });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  querySelectorAll(selector) {
    const matches = selector.split(", ").map((part) => {
      if (part.startsWith("#")) return (node) => node.id === part.slice(1);
      if (part.startsWith(".")) return (node) => node.className.split(" ").includes(part.slice(1));
      if (part === "[data-flow-mode]") return (node) => Boolean(node.dataset.flowMode);
      if (part.startsWith("[data-step-action")) {
        const action = part.match(/"([^"]+)"/)?.[1];
        return (node) => node.dataset.stepAction === action && !node.disabled;
      }
      return (node) => node.tag === part;
    });
    return this.children.flatMap((child) => [
      ...matches.some((match) => match(child)) ? [child] : [], ...child.querySelectorAll(selector),
    ]);
  }
}

function setup(t) {
  const { document, Option } = globalThis;
  globalThis.document = { createElement: (tag) => new Node(tag) };
  globalThis.Option = class extends Node {
    constructor(label, value) { super("option", label); this.value = value; }
  };
  t.after(() => {
    if (document === undefined) delete globalThis.document; else globalThis.document = document;
    if (Option === undefined) delete globalThis.Option; else globalThis.Option = Option;
  });
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Node());
    return nodes.get(id);
  };
  const newField = (value) => Object.assign(new Node("input"), { value, dataset: {} });
  $("new-task-form").elements = {
    taskKind: newField("code"), artifactDir: newField(""), title: newField(""),
  };
  const visual = new Node("button");
  visual.dataset.flowMode = "visual";
  const json = new Node("button");
  json.dataset.flowMode = "json";
  $("flow-editor-form").append(visual, json);
  return { $, visual, json };
}

const userText = '<img src=x onerror="document.body.remove()">';
const draft = validateFlowDefinition({
  id: "demo-flow", name: userText, nameZh: "定制流程", steps: [
    { id: "first", title: "Compose", titleZh: "撰写", kind: "agent", actor: "codex" },
    { id: "second", title: userText, titleZh: "审查", kind: "review_gate", onFail: "first",
      actor: "claude", target: "test-device", maxLoops: 3, instructions: "Read the actual result." },
    { id: "third", title: "Approve", titleZh: "批准", kind: "human_gate", action: "approve" },
  ],
});
const english = (key) => DICT["en-US"][key] || key;
const chinese = (key) => DICT["zh-CN"][key] || key;

async function openFlowEditor(t, custom) {
  const { $, ...modes } = setup(t);
  const state = { flows: custom ? [custom] : BUILTIN_FLOWS, demoMode: true, demoBundle: {} };
  const editor = createFlowEditor({ state, $, t: english, isZh: () => false, renderAll() {}, showToast() {} });
  editor.render();
  await $(custom ? "flows-custom" : "flows-builtins").children[0].querySelector("button").dispatch("click");
  const row = (index) => $("flow-visual-editor").querySelector(".flow-builder").children[index];
  const control = (index, name) => row(index).querySelectorAll("input, select, textarea").find((node) => node.name === name);
  const stepAction = (index, action) => row(index).querySelector(`[data-step-action="${action}"]`).dispatch("click");
  const steps = () => JSON.parse($("flow-json-editor").value).steps;
  return { $, ...modes, state, control, stepAction, steps };
}

test("流程编辑器复制预设、双向同步、保留无效 JSON、调整步骤及演示模式 CRUD", async (t) => {
  const { $, visual, json } = setup(t);
  const original = structuredClone(draft);
  const state = {
    flows: [...BUILTIN_FLOWS, original], demoMode: true, demoBundle: {},
    nodes: { nodes: [{ id: "test-device", online: true }, { id: "offline", online: false }] },
  };
  const editor = createFlowEditor({ state, $, t: english, isZh: () => false, renderAll() { editor.render(); }, showToast() {} });
  editor.render();
  const builtin = $("flows-builtins").children[0];
  assert.equal(builtin.querySelector("h3").textContent, "DuoShip Standard");
  assert.equal($("flows-custom").querySelector("h3").textContent, userText);
  assert.equal($("flows-custom").querySelector("img"), undefined);
  await builtin.querySelector("button").dispatch("click");
  assert.equal($("flow-editor-modal").open, true);
  const raw = $("flow-json-editor");
  const visualNode = $("flow-visual-editor");
  const input = (key, node = visualNode) => node.querySelectorAll("input, select, textarea").find(({ name }) => name === key);
  const control = (index, key) => input(key, visualNode.querySelector(".flow-builder").children[index]);
  assert.deepEqual(visualNode.querySelector("#flow-target-options").options.map(({ value }) => value), ["any", "local", "auto", "test-device"]);
  assert.equal(control(0, "target").getAttribute("list"), "flow-target-options");
  assert.equal(control(1, "target").getAttribute("list"), "flow-target-options");
  input("name").value = "Visual draft";
  await input("name").dispatch("input");
  assert.equal(JSON.parse(raw.value).name, "Visual draft");
  await json.dispatch("click");
  assert.equal($("flow-json-panel").hidden, false);
  const copied = JSON.parse(raw.value);
  assert.equal(copied.id, "duoship-standard-copy");
  assert.equal(copied.builtin, undefined);
  raw.value = "{";
  await raw.dispatch("input");
  await visual.dispatch("click");
  assert.equal(raw.value, "{");
  assert.equal($("flow-json-panel").hidden, false);
  assert.equal($("flow-editor-error").textContent, english("flows.invalidJson"));
  await $("flow-editor-form").dispatch("submit");
  assert.equal($("flow-editor-modal").open, true);

  raw.value = JSON.stringify({ ...copied, name: "JSON draft", steps: draft.steps });
  await raw.dispatch("input");
  await visual.dispatch("click");
  assert.equal(input("name").value, "JSON draft");
  let steps = visualNode.querySelector(".flow-builder");
  assert.deepEqual(input("onFail", steps.children[1]).options.map(({ value }) => value), ["", "first"]);
  const firstId = input("id", steps.children[0]);
  firstId.value = "write";
  await firstId.dispatch("input");
  await firstId.dispatch("change");
  assert.equal(JSON.parse(raw.value).steps[1].onFail, "write");
  steps = visualNode.querySelector(".flow-builder");
  await steps.children[2].querySelectorAll("button").find(({ dataset }) => dataset.stepAction === "moveUp").dispatch("click");
  assert.deepEqual(JSON.parse(raw.value).steps.map(({ id }) => id), ["write", "third", "second"]);
  await visualNode.querySelector("#btn-add-flow-step").dispatch("click");
  assert.equal(JSON.parse(raw.value).steps.length, 4);
  steps = visualNode.querySelector(".flow-builder");
  await steps.children[3].querySelectorAll("button").find(({ dataset }) => dataset.stepAction === "removeStep").dispatch("click");
  assert.equal(JSON.parse(raw.value).steps.length, 3);
  await $("flow-editor-form").dispatch("submit");
  assert.equal($("flow-editor-modal").open, false);
  assert.equal(state.flows.at(-1).name, "JSON draft");
  assert.equal(state.flows.at(-1).steps[2].onFail, "write");
  const row = $("flows-custom").children.at(-1);
  await row.querySelector("button").dispatch("click");
  assert.equal(input("id").readOnly, true);
  await json.dispatch("click");
  await $("btn-cancel-flow").dispatch("click");
  await $("btn-new-flow").dispatch("click");
  assert.equal(input("name").value, "");
  await $("btn-cancel-flow").dispatch("click");
  await row.querySelectorAll("button")[1].dispatch("click");
  await $("flow-delete-form").dispatch("submit");
  assert.equal(state.flows.some(({ id }) => id === copied.id), false);
});

test("复制标准流程后清空并重填开发步骤 ID，保存时恢复两个回跳链接", async (t) => {
  const { $, state, control } = await openFlowEditor(t);
  let id = control(1, "id");
  id.value = "";
  await id.dispatch("input");
  await id.dispatch("change");
  id = control(1, "id");
  id.value = "impl";
  await id.dispatch("input");
  await id.dispatch("change");
  await $("flow-editor-form").dispatch("submit");
  assert.equal($("flow-editor-modal").open, false);
  assert.equal($("flow-editor-error").hidden, true);
  const saved = state.flows.find(({ id }) => id === "duoship-standard-copy");
  assert.deepEqual(saved.steps.slice(2, 4).map(({ onFail, maxLoops }) => [onFail, maxLoops]), [["impl", 2], ["impl", 2]]);
});

test("清空目标步骤 ID 时 JSON 省略回跳字段", async (t) => {
  const { $, visual, json, control, steps } = await openFlowEditor(t);
  const id = control(1, "id");
  id.value = "";
  await id.dispatch("input");
  await id.dispatch("change");
  assert.equal(control(2, "onFail").value, "");
  await json.dispatch("click");
  assert.doesNotMatch($("flow-json-editor").value, /"onFail":\s*""/);
  for (const step of steps().slice(2, 4)) {
    assert.equal(Object.hasOwn(step, "onFail"), false);
    assert.equal(Object.hasOwn(step, "maxLoops"), false);
  }
  await visual.dispatch("click");
  const restoredId = control(1, "id");
  restoredId.value = "impl";
  await restoredId.dispatch("input");
  assert.deepEqual(steps().slice(2, 4).map(({ onFail, maxLoops }) => [onFail, maxLoops]), [["impl", 2], ["impl", 2]]);
});

const similarStepIds = validateFlowDefinition({ id: "similar-ids", name: "Similar IDs", steps: [
  { id: "step", title: "First", kind: "agent" },
  { id: "step-2", title: "Second", kind: "agent" },
  { id: "review", title: "Review", kind: "review_gate", onFail: "step-2", maxLoops: 4 },
] });

test("重命名经过重复 ID 时，回跳仍指向原步骤", async (t) => {
  const { $, control, steps } = await openFlowEditor(t, similarStepIds);
  const id = control(0, "id");
  for (const value of ["step-2", "step-20"]) {
    id.value = value;
    await id.dispatch("input");
  }
  await id.dispatch("change");
  assert.equal(steps()[2].onFail, "step-2");
  assert.equal(control(2, "onFail").value, "step-2");
  await $("flow-editor-form").dispatch("submit");
  assert.equal($("flow-editor-modal").open, false);
});

test("调整或删除目标步骤会清除失效回跳，保留其他可用回跳", async (t) => {
  const { control, stepAction, steps } = await openFlowEditor(t, similarStepIds);
  await stepAction(1, "moveUp");
  assert.equal(steps()[2].onFail, "step-2");
  const onFail = control(2, "onFail");
  onFail.value = "step";
  await onFail.dispatch("input");
  await onFail.dispatch("change");
  await stepAction(2, "moveUp");
  assert.equal(steps()[1].onFail, undefined);
  assert.equal(steps()[1].maxLoops, undefined);
  const newTarget = control(1, "onFail");
  newTarget.value = "step-2";
  await newTarget.dispatch("input");
  await newTarget.dispatch("change");
  const maxLoops = control(1, "maxLoops");
  Object.assign(maxLoops, { value: "4", valueAsNumber: 4 });
  await maxLoops.dispatch("input");
  await stepAction(0, "removeStep");
  assert.equal(steps()[0].onFail, undefined);
  assert.equal(steps()[0].maxLoops, undefined);
});

function approvalSheet(t, flow) {
  const { $ } = setup(t);
  const root = $("task-sheet");
  const actions = [];
  const sheet = createTaskSheet(root, {
    t: english, lang: () => "en-US", isDev: () => false, taskTitle: ({ title }) => title, formatDate: () => "",
    title: $("title"), meta: $("meta"), stepper: $("stepper"), flows: () => [flow],
    onAction: (...args) => actions.push(args),
  });
  const toolbar = root.querySelector(".action-bar");
  return { sheet, actions, toolbar, notice: root.querySelector(".task-notice"), revision: root.querySelector(".revision-form"),
    buttons: () => toolbar.children.map(({ textContent }) => textContent) };
}

test("代码任务最终审批随工作树切换为合入，并始终可请求修改", async (t) => {
  const flow = validateFlowDefinition({ id: "code-approval", name: "Code approval", steps: [
    { id: "coding", title: "Code", kind: "agent" },
    { id: "done", title: "Finish", kind: "human_gate", action: "approve" },
  ] });
  const { sheet, actions, toolbar, buttons } = approvalSheet(t, flow);
  const card = { id: "code-task", title: "Code task", status: "needs_human", flowId: flow.id, currentStepId: "done" };
  sheet.patchTask({ ...card, worktreeDir: "workspace" }, [], "");
  sheet.patchTimeline({});
  assert.deepEqual(buttons(), [english("action.land"), english("workbench.revise")]);
  await toolbar.children[0].dispatch("click");
  assert.equal(actions[0][0], "land");
  sheet.patchTask(card, [], "");
  assert.deepEqual(buttons(), [english("flows.approve"), english("workbench.revise")]);
  sheet.patchTask({ ...card, worktreeNode: "remote" }, [], "");
  assert.deepEqual(buttons(), [english("action.land"), english("workbench.revise")]);
});

test("产物任务可在制作前审批大纲或请求修改，验收失败时保留阻断提示", async (t) => {
  const flow = validateFlowDefinition({ id: "outline-flow", name: "Outline approval", taskKind: "artifact", steps: [
    { id: "plan", title: "Plan", kind: "agent", phase: "plan" },
    { id: "outline_approve", title: "Approve outline", kind: "human_gate", action: "approve" },
    { id: "produce", title: "Produce", kind: "agent" },
    { id: "review", title: "Review", kind: "review_gate" },
    { id: "deliver", title: "Deliver", kind: "human_gate", action: "artifact_deliver" },
  ] });
  const { sheet, actions, toolbar, buttons, notice, revision } = approvalSheet(t, flow);
  const card = { id: "outline-task", title: "Outline task", taskKind: "artifact", status: "needs_human",
    flowId: flow.id, currentStepId: "outline_approve" };
  sheet.patchTask(card, [], "");
  sheet.patchTimeline({});
  assert.notEqual(notice.textContent, english("artifact.awaitingReview"));
  assert.deepEqual(buttons(), [english("flows.approve"), english("workbench.revise")]);
  await toolbar.children[1].dispatch("click");
  assert.equal(revision.hidden, false);
  assert.deepEqual(buttons(), [english("flows.approve")]);
  await revision.querySelector(".btn-dismiss").dispatch("click");
  await toolbar.children[0].dispatch("click");
  assert.deepEqual(actions, [["flow", card, { action: "pass", stepId: "outline_approve" }]]);
  sheet.patchTimeline({ qa: { summary: { fail: 1 } } });
  assert.deepEqual(buttons(), [english("workbench.requestChange")]);
  assert.equal(notice.textContent, english("workbench.blockedQa"));
});

test("新建任务流程随类型筛选，卡片进度、抽屉步骤和提示词使用同一份定义", async (t) => {
  const { $ } = setup(t);
  const task = { id: "ui-check", title: "Interface check", status: "review", flowId: draft.id, currentStepId: "second" };
  const state = { flows: [...BUILTIN_FLOWS, draft], tasks: [task], activity: new Map(), liveJobs: [],
    search: "", priorityFilter: "all", dateFilter: "all", nodes: null, layout: "board" };
  let zh = false;
  const localize = (key) => zh ? chinese(key) : english(key);
  const escapeHtml = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const controls = createWorkbenchControls({ state, $, t: localize, isZh: () => zh });
  const selector = $("modal-flow-select");
  controls.updateFlowPicker();
  assert.equal(selector.value, "duoship-standard");
  assert.equal(selector.options.length, 4);
  selector.value = draft.id;
  await selector.dispatch("change");
  assert.equal($("modal-flow-preview").textContent, `Compose → ${userText} → Approve`);
  $("new-task-form").elements.taskKind.value = "artifact";
  controls.updateFlowPicker();
  assert.equal(selector.value, "artifact-standard");
  assert.equal(selector.options.length, 1);

  const board = createBoardView({ state, $, t: localize, isZh: () => zh, isDevMode: () => false,
    taskTitle: ({ title }) => title, taskPlainSummary: () => "", formatShortDate: () => "", escapeHtml });
  board.renderBoard();
  const cards = $("kanban-grid");
  assert.deepEqual([...cards.innerHTML.matchAll(/data-lane="(.*?)"/g)].map((match) => match[1]), ["backlog", "coding", "needs_human", "shipped"]);
  assert.match(cards.innerHTML, /Step 2\/3 · &lt;img/);
  assert.equal((cards.innerHTML.match(/<i class=/g) || []).length, 3);
  assert.doesNotMatch(cards.innerHTML, /<img/);
  zh = true;
  board.renderBoard();
  assert.match(cards.innerHTML, /第 2\/3 步 · 审查/);
  assert.match(cards.innerHTML, /定制流程/);

  const stepper = new Node("ol");
  patchStepper(stepper, task, state.flows, { t: chinese, zh: true, dev: true, blocked: true });
  assert.equal(stepper.children.length, 3);
  assert.equal(stepper.children[0].className, "done");
  assert.equal(stepper.children[1].className, "current blocked");
  assert.equal(stepper.children[1].getAttribute("aria-current"), "step");
  assert.match(stepper.children[1].textContent, /审查↺claude/);
  patchStepper(stepper, task, state.flows, { t: english, zh: false, dev: false, blocked: false });
  assert.equal(stepper.children[1].querySelector(".step-title").textContent, userText);
  assert.equal(stepper.querySelector(".step-actor"), undefined);
  assert.doesNotMatch(stepper.children[1].textContent, /claude/);
  const prompt = flowPrompt(task, state.flows, true);
  assert.match(prompt, /定制流程.*当前步骤：second/);
  assert.match(prompt, /1\. 撰写.*codex/);
  assert.match(prompt, /2\. 审查.*claude.*test-device.*返回 first，最多 3 次/);
  assert.match(prompt, /Read the actual result/);
  const index = fs.readFileSync(new URL("../src/ui/public/index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../src/ui/public/app.js", import.meta.url), "utf8");
  assert.match(index, /data-tab="flows".*?>Flows<\/button>/);
  assert.match(index, /id="view-flows"/);
  assert.match(index, /name="flowId" id="modal-flow-select"/);
  assert.match(app, /launchBrief\(task, resume\).*flowPrompt\(task, state\.flows/);
  assert.match(app, /payload\.flowId = data\.get\("flowId"\)/);
  assert.equal(chinese("nav.flows"), "流程编排");
});

test("等你拍板抽屉始终有可操作按钮，且看板卡片和工具栏支持快捷完成与一键归档", async (t) => {
  const { $ } = setup(t);
  const root = $("sheet-always-actionable");
  const actions = [];
  const sheet = createTaskSheet(root, {
    t: chinese, lang: () => "zh-CN", isDev: () => false, taskTitle: ({ title }) => title, formatDate: () => "",
    title: $("t"), meta: $("m"), stepper: $("s"), flows: () => BUILTIN_FLOWS,
    onAction: (...args) => actions.push(args),
  });
  const toolbar = root.querySelector(".action-bar");
  const quick = root.querySelector(".task-quick-actions");
  const quickLabels = () => quick.children.map(({ textContent }) => textContent);

  // 1. 时间线尚未加载时，等你拍板仍有兜底操作（直接标为已上线 + 归档）
  const noWtCode = { id: "settled-in-chat", title: "聊天里已确认", status: "needs_human", flowId: "duoship-standard", currentStepId: "ship" };
  sheet.patchTask(noWtCode, [], "");
  assert.equal(quick.hidden, false);
  assert.deepEqual(quickLabels(), [chinese("workbench.markShippedDirect"), chinese("workbench.archive")]);

  // 2. 时间线到达且无工作树时，主按钮直接切换为「标为已上线」，兜底区只留「归档此任务」（不重复）
  sheet.patchTimeline({ stages: [] });
  assert.deepEqual(toolbar.children.map(({ textContent }) => textContent), [chinese("action.markShipped"), chinese("workbench.revise")]);
  assert.deepEqual(quickLabels(), [chinese("workbench.archive")]);
  await toolbar.children[0].dispatch("click");
  assert.equal(actions[0][0], "complete");

  // 3. 验收阻断时，仍可通过兜底区直接标为已上线或归档，绝不出现零按钮
  sheet.patchTimeline({ qa: { summary: { fail: 1 } } });
  assert.deepEqual(quickLabels(), [chinese("workbench.markShippedDirect"), chinese("workbench.archive")]);
  await quick.children[0].dispatch("click");
  assert.equal(actions[1][0], "complete");

  // 4. 产物任务达到 2 轮上限且审校阻断时，依然提供「归档此任务」
  sheet.patchTask({ id: "art-limit", title: "超限产物", taskKind: "artifact", status: "needs_human", reviewRound: 2 }, [], "");
  sheet.patchDeliverables({ manifest: { items: [] }, reviewPassed: false, verified: false });
  assert.deepEqual(quickLabels(), [chinese("workbench.archive")]);
  await quick.children[0].dispatch("click");
  assert.equal(actions[2][0], "archive");

  // 5. 看板卡片为等你拍板和已上线渲染快捷按钮，并在顶部工具栏显示一键归档已完成
  const calls = [];
  const state = {
    lang: "zh-CN", flows: BUILTIN_FLOWS, showArchive: false, demoMode: false,
    tasks: [
      { id: "nh-code", title: "待拍板代码", status: "needs_human", priority: "high", flowId: "duoship-standard", currentStepId: "ship" },
      { id: "shipped-1", title: "已上线任务", status: "shipped", priority: "medium", flowId: "duoship-standard" },
    ],
    archivedTasks: [], activity: new Map(), liveJobs: [],
    search: "", priorityFilter: "all", dateFilter: "all", layout: "board",
  };
  const board = createBoardView({
    state, $, t: chinese, isZh: () => true, isDevMode: () => false,
    taskTitle: ({ title }) => title, taskPlainSummary: () => "", formatStepText: (v) => v, formatShortDate: () => "",
    escapeHtml: String,
    apiJson: async (url, opts) => { calls.push([url, opts?.method]); return { count: 1 }; },
    showToast() {}, showFeedbackBanner() {}, loadState: async () => {}, renderAll() {},
  });
  board.renderBoard();
  const gridHtml = $("kanban-grid").innerHTML;
  assert.match(gridHtml, /data-card-action="complete" data-task-id="nh-code"/);
  assert.match(gridHtml, /data-card-action="archive" data-task-id="nh-code"/);
  assert.match(gridHtml, /data-card-action="archive" data-task-id="shipped-1"/);
  assert.equal($("btn-toolbar-archive-shipped").hidden, false);
  assert.equal($("btn-toolbar-archive-shipped").textContent, `${chinese("action.archiveShipped")} (1)`);
  await $("btn-toolbar-archive-shipped").dispatch("click");
  assert.deepEqual(calls, [["/api/tasks/archive-shipped", "POST"]]);
});
