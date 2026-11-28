import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { createBoardView } from "../src/ui/public/board-view.js";
import { createFlowEditor } from "../src/ui/public/flow-editor.js";
import { validateFlowDefinition } from "../src/ui/public/flow-schema.js";
import { BUILTIN_FLOWS, flowPrompt } from "../src/ui/public/flow-state.js";
import { DICT } from "../src/ui/public/i18n.js";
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
  assert.deepEqual(visualNode.querySelector("#flow-target-options").options.map(({ value }) => value), ["any", "local", "auto", "test-device"]);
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
