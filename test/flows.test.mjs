import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createBoardTask, getBoardTask, updateBoardTask } from "../src/core/board.mjs";
import { getDefaultArtifactsRoot } from "../src/core/config.mjs";
import { deliverArtifact, recordArtifactReview, registerTaskDeliverables, resolveArtifactDir } from "../src/core/deliverables.mjs";
import {
  advanceTaskFlow, BUILTIN_FLOWS, deleteFlow, getFlow, listFlows, resolveTaskFlow, saveFlow, validateFlowDefinition, validateFlowId,
} from "../src/core/flows.mjs";
import { buildTaskTimeline, mutateTaskTimeline } from "../src/core/timeline.mjs";

const cli = fileURLToPath(new URL("../bin/duoship.mjs", import.meta.url));
const draft = (id = "work-flow") => ({
  id, name: "Work flow", nameZh: "交付流程", steps: [
    { id: "draft", title: "Draft", kind: "agent", phase: "plan" },
    { id: "edit", title: "Edit", titleZh: "编辑", kind: "agent", actor: "custom", target: "tag:验收组",
      model: "model/v2", reasoningEffort: "high", sandbox: "read-only", instructions: "Use the brief.\nRecord the result." },
    { id: "check", title: "Check", kind: "review_gate", actor: "claude", onFail: "edit" },
    { id: "approve", title: "Approve", kind: "human_gate", action: "approve" },
  ],
});

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "duoship-flows-")));
  const project = path.join(dir, "project");
  const state = path.join(dir, "state");
  fs.mkdirSync(project);
  const previous = process.env.DUOSHIP_HOME;
  process.env.DUOSHIP_HOME = state;
  t.after(() => {
    if (previous === undefined) delete process.env.DUOSHIP_HOME;
    else process.env.DUOSHIP_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { project, state, dir };
}

test("流程预设不可变，自定义定义校验步骤顺序及声明字段", () => {
  assert.deepEqual(BUILTIN_FLOWS.map(({ id, steps }) => [id, steps.map((step) => step.id)]), [
    ["duoship-standard", ["plan", "coding", "review", "qa", "ship"]],
    ["fast-solo", ["coding", "ship"]],
    ["cross-review", ["coding", "review", "ship"]],
    ["artifact-standard", ["plan", "produce", "review", "deliver"]],
  ]);
  assert.throws(() => BUILTIN_FLOWS[0].steps[1].actor = "injected", TypeError);
  assert.equal(validateFlowDefinition(draft()).steps[2].maxLoops, 2);
  assert.equal(validateFlowDefinition(draft()).steps[2].phase, "review");
  assert.throws(() => validateFlowDefinition({ ...draft(), name: "" }), { messageZh: /流程名称须填写/ });
  for (const value of [null, [], "flow", Object.create({ id: "unsafe" }), { ...draft(), command: "echo" },
    { ...draft(), id: "../bad" }, { ...draft(), id: "bad\n" }, { ...draft(), id: "fast-solo" },
    { ...draft(), name: "" }, { ...draft(), descriptionZh: "字".repeat(241) }, { ...draft(), taskKind: false },
    { ...draft(), steps: Array(13).fill(draft().steps[0]) }, { ...draft(), steps: [] },
    { ...draft(), steps: [, draft().steps[0]] }, JSON.parse('{"__proto__":{}}')]) {
    assert.throws(() => validateFlowDefinition(value));
  }
  for (const fields of [
    { onFail: "check" }, { onFail: "approve" }, { onFail: "unknown" }, { id: "edit" }, { id: "Bad" },
    { actor: ".injected" }, { actor: "codex --flag" }, { model: "--bad; shell" }, { model: {} },
    { target: "../mac" }, { target: "tag:" }, { target: "tag:qa; shell" }, { target: "tag:" + "x".repeat(49) },
    { sandbox: "unrestricted" }, { phase: "ship" }, { kind: ["review_gate"] }, { reasoningEffort: 2 },
    { reasoningEffort: "extreme" }, { maxLoops: 0 }, { maxLoops: 6 }, { maxLoops: 1.5 },
    { action: "git_land" }, { allowChallenge: "true" }, { instructions: "nul\0" },
    { hook: "run" }, { command: ["echo"] }, JSON.parse('{"constructor":{}}'),
  ]) {
    const flow = draft();
    flow.steps[2] = { ...flow.steps[2], ...fields };
    assert.throws(() => validateFlowDefinition(flow), undefined, JSON.stringify(fields));
  }
});

test("流程文件安全写入，目录与文件符号链接被拒绝，容量限制为 64", (t) => {
  const { project, dir } = fixture(t);
  const custom = saveFlow(project, draft(), { mode: "create" });
  const saved = path.join(project, ".duoship", "flows", custom.id + ".json");
  assert.deepEqual(JSON.parse(fs.readFileSync(saved)), custom);
  assert.deepEqual(getFlow(project, custom.id), custom);
  assert.throws(() => saveFlow(project, draft(), { mode: "create" }), { status: 409 });
  assert.throws(() => saveFlow(project, draft("absent"), { mode: "update" }), { status: 404 });
  assert.throws(() => deleteFlow(project, "fast-solo"), /read-only/);
  assert.throws(() => saveFlow(project, draft("fast-solo")), /read-only/);
  assert.throws(() => deleteFlow(project, "absent"), { status: 404 });
  const outside = path.join(dir, "outside.json");
  fs.writeFileSync(outside, "{}");
  const link = path.join(path.dirname(saved), "link.json");
  fs.symlinkSync(outside, link);
  assert.throws(() => saveFlow(project, draft("link")), /symbolic link/);
  assert.throws(() => deleteFlow(project, "link"), /symbolic link/);
  assert.equal(listFlows(project).some(({ id }) => id === "link"), false);
  fs.unlinkSync(link);
  const root = path.join(dir, "linked-flow-root");
  fs.mkdirSync(path.join(root, ".duoship"), { recursive: true });
  fs.symlinkSync(path.dirname(saved), path.join(root, ".duoship", "flows"), "dir");
  assert.throws(() => saveFlow(root, draft("linked")), /symbolic link/);
  assert.equal(fs.readFileSync(outside, "utf8"), "{}");
  for (let i = 1; i < 64; i++) saveFlow(project, draft(`flow-${i}`));
  assert.equal(listFlows(project).length, 68);
  assert.throws(() => saveFlow(project, draft("overflow")), { status: 400 });
  assert.equal(saveFlow(project, { ...draft(), name: "Renamed" }).name, "Renamed");
  assert.deepEqual(deleteFlow(project, custom.id), { deleted: true });
  assert.equal(getFlow(project, custom.id), null);
});

test("流程 ID 拒绝保留名称和 Object.prototype 属性", () => {
  for (const id of ["constructor", "prototype", "toString", "__proto__"]) {
    assert.throws(() => validateFlowId(id), /lowercase flow ID/);
    assert.throws(() => validateFlowDefinition(draft(id)), /lowercase flow ID/);
  }
  assert.equal(validateFlowId("constructor-check"), "constructor-check");
});

test("任务流程保存步骤、失败回跳及熔断，旧任务和失效流程按状态恢复", (t) => {
  const { project } = fixture(t);
  const flow = saveFlow(project, draft());
  assert.throws(() => createBoardTask(project, { flowId: "missing" }), /Flow not found/);
  assert.throws(() => createBoardTask(project, { flowId: flow.id, taskKind: "artifact" }), /same task type/);
  assert.throws(() => createBoardTask(project, { flowId: { old: true } }), /lowercase flow ID/);
  assert.throws(() => createBoardTask(project, { stepLoops: JSON.parse('{"__proto__":1}') }), /loop count/);
  const task = createBoardTask(project, { id: "pipeline", flowId: flow.id });
  const step = (action, stepId) => advanceTaskFlow(project, task.id, { action, stepId });
  assert.equal(task.currentStepId, undefined);
  const started = step("start");
  assert.equal(started.task.currentStepId, "draft");
  assert.equal(started.stage.stepId, "draft");
  assert.equal(started.stage.status, "running");
  const drafted = step("pass", "draft");
  assert.equal(drafted.stage.id, started.stage.id);
  assert.equal(drafted.task.currentStepId, "edit");
  assert.throws(() => step("pass", "draft"), { status: 409 });
  assert.equal(step("pass").task.status, "review");
  for (let loop = 1; loop <= 2; loop++) {
    const result = step("fail", "check");
    assert.equal(result.loopedTo, "edit");
    assert.equal(result.loopCount, loop);
    assert.equal(result.maxLoops, 2);
    assert.equal(result.task.reviewRound, loop);
    assert.equal(result.stage.status, "failed");
    assert.equal(step("goto", "check").task.status, "review");
  }
  const stopped = step("fail");
  assert.equal(stopped.circuitBreakerTripped, true);
  assert.equal(stopped.task.status, "needs_human");
  assert.equal(stopped.task.challengeActive, true);
  assert.deepEqual(getBoardTask(project, task.id).stepLoops, { check: 3 });
  assert.throws(() => step("goto", "undefined-step"), { status: 400 });
  assert.throws(() => step("pass"), /Resolve the task challenge/);
  const timeline = buildTaskTimeline(project, task.id);
  assert.throws(() => step("start", "check"), { status: 409, message: /Resolve the task challenge/ });
  assert.equal(getBoardTask(project, task.id).status, "needs_human");
  assert.deepEqual(buildTaskTimeline(project, task.id).stages, timeline.stages);
  assert.throws(() => updateBoardTask(project, task.id, { currentStepId: "foreign" }), /step in this task/);
  updateBoardTask(project, task.id, { challengeActive: false, currentStepId: "approve" });
  assert.equal(step("pass").task.status, "shipped");
  assert.throws(() => step("start"), /already shipped/);
  assert.equal(buildTaskTimeline(project, task.id).stages.filter(({ stepId, status }) => stepId === "check" && status === "failed").length, 3);
  const legacy = createBoardTask(project, { id: "legacy", status: "testing" });
  assert.equal(legacy.flowId, undefined);
  assert.equal(stepStatusFor(legacy), "qa");
  assert.equal(advanceTaskFlow(project, legacy.id, { action: "start" }).task.currentStepId, "qa");
  const removed = createBoardTask(project, { id: "removed", flowId: flow.id, currentStepId: "edit", status: "review" });
  deleteFlow(project, flow.id);
  assert.equal(stepStatusFor(removed), "review");
  assert.equal(advanceTaskFlow(project, removed.id, { action: "start" }).task.flowId, "duoship-standard");

  function stepStatusFor(card) {
    return resolveTaskFlow(card, listFlows(project)).step.id;
  }
});

test("合入与产物交付继续使用专用门禁，步骤失败或写入失败保全状态", (t) => {
  const { project } = fixture(t);
  const code = createBoardTask(project, { id: "land", flowId: "fast-solo" });
  const move = (task, action, stepId) => advanceTaskFlow(project, task.id, { action, stepId });
  move(code, "start");
  const gate = move(code, "pass");
  assert.equal(gate.task.currentStepId, "ship");
  assert.throws(() => move(code, "pass"), /Use the land operation/);
  const tracked = saveFlow(project, { id: "tracked", name: "Tracked work", steps: [draft().steps[0]] });
  const hasWorktree = createBoardTask(project, { id: "tracked-worktree", flowId: tracked.id, worktreeDir: "worktree" });
  assert.throws(() => move(hasWorktree, "pass"), /Use the land operation/);

  const artifact = createBoardTask(project, { id: "artifact-flow", flowId: "artifact-standard" });
  assert.equal(artifact.taskKind, "artifact");
  move(artifact, "goto", "review");
  assert.throws(() => move(artifact, "pass"), /SHA-256/);
  const dir = resolveArtifactDir(project, artifact);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "copy.md"), "deliverable");
  registerTaskDeliverables(project, artifact.id, [{ id: "copy", kind: "copy", path: "copy.md" }]);
  recordArtifactReview(project, getBoardTask(project, artifact.id), { verdict: "PASS", reviewer: "independent" });
  assert.equal(getBoardTask(project, artifact.id).currentStepId, "review");
  assert.equal(move(artifact, "pass").task.currentStepId, "deliver");
  assert.equal(buildTaskTimeline(project, artifact.id).stages.some(({ stepId, status }) => stepId === "review" && status === "running"), false);
  assert.throws(() => move(artifact, "pass"), /artifact delivery/);
  assert.throws(() => advanceTaskFlow(project, artifact.id, { action: "goto", stepId: "deliver", status: "shipped" }), /shipped/);
  assert.throws(() => updateBoardTask(project, artifact.id, { status: "shipped" }), /artifact delivery/);
  assert.equal(deliverArtifact(project, artifact.id, { mode: "mark_shipped" }).task.status, "shipped");

  const unhandled = createBoardTask(project, { id: "unhandled", flowId: "fast-solo" });
  assert.equal(move(unhandled, "fail").circuitBreakerTripped, true);
  const broken = createBoardTask(project, { id: "broken", flowId: "fast-solo" });
  const timeline = path.join(getDefaultArtifactsRoot(project), broken.id, "timeline.json");
  fs.writeFileSync(timeline, "{");
  assert.throws(() => move(broken, "start"), SyntaxError);
  assert.equal(getBoardTask(project, broken.id).status, "backlog");
  assert.equal(getBoardTask(project, broken.id).currentStepId, undefined);
  assert.throws(() => mutateTaskTimeline(project, code.id, { phase: "coding", stepId: "../invalid" }), /step ID/);
});

test("本地 CLI 和 MCP 读写流程及步骤，旧扩展字段可读并回退", (t) => {
  const { project, state, dir } = fixture(t);
  const file = path.join(dir, "flow.json");
  fs.writeFileSync(file, JSON.stringify(draft()));
  const run = (args, input) => {
    const result = spawnSync(process.execPath, [cli, ...args, "--project-root", project], {
      input, encoding: "utf8", env: { ...process.env, DUOSHIP_HOME: state },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const mcp = (name, args) => {
    const result = run(["mcp"], JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) + "\n");
    assert.ok(result.result && !result.result.isError, JSON.stringify(result));
    return JSON.parse(result.result.content[0].text);
  };
  assert.equal(run(["flow", "save", file]).id, "work-flow");
  assert.equal(run(["flow", "show", "work-flow"]).steps.length, 4);
  assert.equal(run(["flow", "list"]).length, 5);
  const task = run(["task", "create", "--id", "cli", "--flow", "work-flow"]);
  assert.equal(task.flowId, "work-flow");
  assert.equal(mcp("duoship_flow_step", { task_id: task.id, action: "start" }).task.currentStepId, "draft");
  assert.equal(mcp("duoship_board_update", { task_id: task.id, currentStepId: "edit" }).currentStepId, "edit");
  assert.equal(mcp("duoship_timeline_append", { task_id: task.id, phase: "coding", step_id: "edit" }).stepId, "edit");
  assert.equal(mcp("duoship_flow_save", { flow: draft("mcp-flow") }).id, "mcp-flow");
  assert.equal(mcp("duoship_flows_list", {}).flows.length, 6);
  assert.deepEqual(mcp("duoship_flow_delete", { flow_id: "mcp-flow" }), { deleted: true });
  assert.deepEqual(run(["flow", "delete", "work-flow"]), { deleted: true });
  fs.writeFileSync(task.filePath, '---\nflowId: {"legacy":true}\nstatus: "coding"\n---\n');
  const legacy = updateBoardTask(project, task.id, { title: "Updated" });
  assert.deepEqual(legacy.flowId, { legacy: true });
  assert.equal(resolveTaskFlow(legacy, listFlows(project)).step.id, "coding");
});
