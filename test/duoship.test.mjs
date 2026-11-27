import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildWindowsCmdLine,
  detectChallenge,
  registerAdapter,
  resolveAdapterCommand,
  summarizeStreamEvent,
} from "../src/core/adapters.mjs";
import {
  archiveBoardTask,
  archiveShippedTasks,
  createBoardTask,
  deleteBoardTask,
  getBoardTask,
  listArchivedTasks,
  listBoardTasks,
  restoreBoardTask,
  updateBoardTask,
} from "../src/core/board.mjs";
import {
  assertSafeBasename,
  isPathInside,
  loadProjectConfig,
  saveAgentSettings,
  writeJson,
} from "../src/core/config.mjs";
import { findGitBin, isProtectedBranch } from "../src/core/git.mjs";
import {
  exportStaticHtmlReport,
  getTaskQaMatrix,
  ingestQaRun,
  recommendQaPlan,
} from "../src/core/qa.mjs";
import {
  cleanTaskWorkspace,
  createTaskWorkspace,
  getTaskWorkspaceDiff,
  landTaskWorkspace,
  pushTaskTestBranches,
  recordReviewVerdict,
  tagReleaseAcrossRepos,
} from "../src/core/worktree.mjs";
import { createPeerNodeServer } from "../src/mesh/node-server.mjs";
import { startUiServer } from "../src/ui/server.mjs";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = path.join(PKG_ROOT, "bin", "duoship.mjs");
const GIT_BIN = findGitBin();

// Minimal valid 1x1 PNG & GIF bytes for media ingest + HTML export tests.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const TINY_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

function runGitChecked(cwd, args) {
  const res = spawnSync(GIT_BIN, ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

function initMockPolyrepo(tmpDir) {
  const root = path.join(tmpDir, "poly");
  const origins = path.join(tmpDir, "origins");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(origins, { recursive: true });
  fs.writeFileSync(path.join(root, "AGENTS.md"), "# rules\n", "utf8");

  for (const [repoName, branch] of [
    ["app-desktop", "main"],
    ["app-server", "main"],
  ]) {
    const bare = path.join(origins, `${repoName}.git`);
    spawnSync(GIT_BIN, ["init", "--bare", bare], { encoding: "utf8" });
    const repoDir = path.join(root, repoName);
    fs.mkdirSync(repoDir, { recursive: true });
    spawnSync(GIT_BIN, ["init", "-b", branch, repoDir], { encoding: "utf8" });
    runGitChecked(repoDir, ["config", "user.email", "test@duoship.dev"]);
    runGitChecked(repoDir, ["config", "user.name", "DuoShip Test"]);
    runGitChecked(repoDir, ["remote", "add", "origin", bare]);
    fs.writeFileSync(path.join(repoDir, "README.md"), `# ${repoName}\n`, "utf8");
    runGitChecked(repoDir, ["add", "."]);
    runGitChecked(repoDir, ["commit", "-m", "initial"]);
    runGitChecked(repoDir, ["push", "-u", "origin", branch]);
  }

  writeJson(path.join(root, ".duoship", "project.json"), {
    version: 1,
    name: "notecraft-mock",
    mode: "polyrepo",
    protectedBranches: ["main", "master", "develop", "1.2.2"],
    repos: [
      { id: "app-desktop", path: "app-desktop", aliases: ["desktop"] },
      { id: "app-server", path: "app-server", aliases: ["server"] },
    ],
    sharedLinks: ["AGENTS.md"],
    sensitivePatterns: ["auth-state.json", ".env"],
  });

  writeJson(path.join(root, ".duoship", "qa-matrix.json"), {
    version: 1,
    targets: [
      { id: "mac-desktop", label: "macOS Desktop", os: "darwin", arch: "arm64", defaultEnabled: true },
      { id: "win-desktop", label: "Windows Desktop", os: "win32", arch: "x64", defaultEnabled: false },
    ],
    suites: [
      { id: "pdf-dark-export", title: "Dark Mode PDF Export" },
      { id: "smoke", title: "Core Smoke" },
    ],
    routingRules: [
      { id: "server-only", match: ["app-server/"], level: "L0", targets: [], suites: [], reason: "Backend only" },
      { id: "pdf-l2", match: ["ExportPdf"], level: "L2", targets: ["mac-desktop", "win-desktop"], suites: ["pdf-dark-export"], reason: "PDF export changed" },
    ],
  });

  return { root, origins };
}

test("protected branch guard & cross-platform path safety", () => {
  for (const b of ["main", "master", "develop", "1.2.2", "v1.0.0", "feature/abc", ""]) {
    assert.equal(isProtectedBranch(b), true, `${b} must be protected`);
  }
  assert.equal(isProtectedBranch("task/20261126-demo"), false);

  // Cross-platform path containment & filename validation
  const root = path.resolve(os.tmpdir(), "duoship-contain-root");
  assert.equal(isPathInside(root, path.join(root, "sub", "file.png")), true);
  assert.equal(isPathInside(root, root), false);
  assert.equal(isPathInside(root, path.resolve(root, "..", "escape.png")), false);
  assert.equal(isPathInside(root, `${root}-sibling/file.png`), false);

  assert.equal(assertSafeBasename("01-shot.png"), "01-shot.png");
  for (const bad of ["../a.png", "a/b.png", "a\\b.png", ".env", "..", "", "bad\0name.png"]) {
    assert.throws(() => assertSafeBasename(bad), /Unsafe/);
  }

  // Windows cmd quoting safely preserves spaces and metacharacters
  const winLine = buildWindowsCmdLine("C:\\Program Files\\nodejs\\codex.cmd", [
    "exec",
    "--cd",
    "C:\\My Projects\\app",
    "-c",
    'approval_policy="never"',
  ]);
  assert.ok(winLine.includes('"C:\\Program Files\\nodejs\\codex.cmd"'));
  assert.ok(winLine.includes('"C:\\My Projects\\app"'));
});

test("adapters, model selection, reasoning effort, and project model settings", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-models-"));
  try {
    const { root } = initMockPolyrepo(tmp);

    // Save per-role adapter + exact model + reasoning effort
    const saved = saveAgentSettings(root, {
      roles: {
        executor: { adapter: "codex", model: "gpt-5.4", reasoningEffort: "high" },
        reviewer: { adapter: "antigravity-subagent", model: "", reasoningEffort: "" },
        qaRunner: { adapter: "codex", model: "gpt-5.3-codex", reasoningEffort: "medium" },
      },
    });
    assert.equal(saved.roles.executor.model, "gpt-5.4");
    assert.equal(saved.roles.executor.reasoningEffort, "high");
    assert.equal(saved.roles.reviewer.adapter, "antigravity-subagent");
    assert.equal(saved.agents.reviewer, "antigravity-subagent");

    const reloaded = loadProjectConfig(root);
    assert.equal(reloaded.agentProfiles.executor.model, "gpt-5.4");
    assert.equal(reloaded.agentProfiles.qaRunner.model, "gpt-5.3-codex");

    // Reject shell-unsafe model strings
    assert.throws(
      () => saveAgentSettings(root, { role: "executor", model: "gpt-5; rm -rf /" }),
      /Invalid model/
    );

    const codexNew = resolveAdapterCommand({
      adapter: "codex",
      cwd: "/tmp/x",
      model: "gpt-5.4",
      reasoningEffort: "high",
      outputFile: "/tmp/out.md",
    });
    assert.equal(codexNew.adapter, "codex");
    assert.ok(codexNew.args.includes("--model"));
    assert.ok(codexNew.args.includes("gpt-5.4"));
    assert.ok(codexNew.args.includes('model_reasoning_effort="high"'));
    assert.ok(!codexNew.args.includes("--full-auto"));

    const codexResume = resolveAdapterCommand({
      adapter: "codex",
      cwd: "/tmp/x",
      model: "gpt-5.4",
      reasoningEffort: "medium",
      outputFile: "/tmp/out.md",
      sessionId: "thr-123",
      resume: true,
    });
    assert.deepEqual(codexResume.args.slice(0, 3), ["exec", "resume", "thr-123"]);
    assert.ok(codexResume.args.includes('model="gpt-5.4"'));
    assert.ok(codexResume.args.includes('model_reasoning_effort="medium"'));

    // Unverified adapter throws a clear extension pointer error
    assert.throws(
      () => resolveAdapterCommand({ adapter: "unverified-cli", cwd: "/tmp/x" }),
      /docs\/adapters\.md/
    );

    // Programmatic adapter extension hook works cleanly
    registerAdapter("demo-ext", ({ cwd, model }) => ({
      adapter: "demo-ext",
      bin: "/usr/local/bin/demo-ext",
      args: ["--cwd", cwd, "--model", model],
      useStdin: true,
      readsOutputFile: false,
      env: {},
    }));
    const extCmd = resolveAdapterCommand({ adapter: "demo-ext", cwd: "/tmp/x", model: "latest-v2" });
    assert.deepEqual(extCmd.args, ["--cwd", "/tmp/x", "--model", "latest-v2"]);

    const customCmd = resolveAdapterCommand({
      adapter: "my-local-llm",
      cwd: "/tmp/work",
      model: "qwen-coder-32b",
      reasoningEffort: "high",
      promptFile: "/tmp/p.md",
      outputFile: "/tmp/o.md",
      customAdapters: {
        "my-local-llm": {
          command: "/usr/local/bin/my-llm",
          args: ["--dir", "{cwd}", "--model", "{model}", "--effort", "{reasoning_effort}", "--out", "{output_file}"],
          readsOutputFile: true,
        },
      },
    });
    assert.deepEqual(customCmd.args, [
      "--dir",
      "/tmp/work",
      "--model",
      "qwen-coder-32b",
      "--effort",
      "high",
      "--out",
      "/tmp/o.md",
    ]);

    assert.equal(detectChallenge("[CHALLENGE]\n- conflict"), true);
    assert.equal(detectChallenge("Intro\n[CHALLENGE]: conflict"), true);
    assert.equal(detectChallenge("All good, no issues"), false);

    // Rich stream progress summarization for live UI feed
    assert.equal(
      summarizeStreamEvent({ type: "item.started", item: { type: "command_execution", command: "npm test" } }),
      "cmd.start: npm test"
    );
    assert.equal(
      summarizeStreamEvent({ type: "item.completed", item: { type: "file_change", changes: [{ path: "public/i18n.mjs" }] } }),
      "file.change: i18n.mjs"
    );
    assert.equal(summarizeStreamEvent({ type: "item.completed" }), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("polyrepo worktree create, sibling drift detection, sensitive history guard, merge rollback, land, and tag-release", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-wt-test-"));
  try {
    const { root, origins } = initMockPolyrepo(tmp);
    const wsRoot = path.join(tmp, "worktrees");

    const m1 = createTaskWorkspace(root, { taskId: "t1-feature", repos: ["desktop"], workspacesRoot: wsRoot });
    assert.equal(m1.slot, 1);
    assert.ok(fs.existsSync(path.join(m1.taskDir, "app-desktop", ".git")));
    assert.equal(fs.lstatSync(path.join(m1.taskDir, "app-server")).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(m1.taskDir, "AGENTS.md")).isSymbolicLink(), true);

    // Codex adapter automatically adds external worktree git metadata dir under workspace-write sandbox
    const wtCodex = resolveAdapterCommand({
      adapter: "codex",
      cwd: m1.taskDir,
      sandbox: "workspace-write",
      outputFile: path.join(tmp, "out.md"),
    });
    assert.ok(
      wtCodex.args.includes("--add-dir"),
      "Codex adapter must pass --add-dir for worktree git metadata so git commit succeeds inside workspace-write sandbox"
    );

    // Sibling baseline HEAD drift detection (even when working tree is clean!)
    const serverMain = path.join(root, "app-server");
    fs.writeFileSync(path.join(serverMain, "drift.txt"), "drifted\n", "utf8");
    runGitChecked(serverMain, ["add", "drift.txt"]);
    runGitChecked(serverMain, ["commit", "-m", "unexpected sibling commit"]);
    const driftDiff = getTaskWorkspaceDiff(root, "t1-feature", { workspacesRoot: wsRoot });
    assert.equal(driftDiff.unexpectedSiblingChanges.length, 1);
    assert.equal(driftDiff.unexpectedSiblingChanges[0].repoId, "app-server");
    assert.equal(driftDiff.unexpectedSiblingChanges[0].headDrifted, true);
    // Reset sibling back so later tests stay clean
    runGitChecked(serverMain, ["reset", "--hard", "HEAD~1"]);

    const m2 = createTaskWorkspace(root, { taskId: "t2-parallel", repos: ["desktop", "server"], workspacesRoot: wsRoot });
    assert.equal(m2.slot, 2);

    const desktopWt = path.join(m1.taskDir, "app-desktop");
    fs.writeFileSync(path.join(desktopWt, "new-file.js"), "export const ok = true;\n", "utf8");
    runGitChecked(desktopWt, ["add", "new-file.js"]);
    runGitChecked(desktopWt, ["commit", "-m", "feat: add new-file"]);

    const diff = getTaskWorkspaceDiff(root, "t1-feature", { full: true, workspacesRoot: wsRoot });
    assert.equal(diff.repos.length, 1);
    assert.ok(diff.repos[0].diff.includes("export const ok = true;"));

    // Sensitive file guard blocks uncommitted sensitive file
    fs.writeFileSync(path.join(desktopWt, "auth-state.json"), '{"secret":1}', "utf8");
    assert.throws(() => pushTaskTestBranches(root, "t1-feature", { workspacesRoot: wsRoot }), /sensitive files/i);
    fs.unlinkSync(path.join(desktopWt, "auth-state.json"));

    // Clean push succeeds
    const pushRes = pushTaskTestBranches(root, "t1-feature", { workspacesRoot: wsRoot });
    assert.equal(pushRes.pushed[0].branch, "task/t1-feature");

    // Review-First gate blocks landing without a commit-bound PASS verdict
    assert.throws(
      () => landTaskWorkspace(root, "t1-feature", { push: true, workspacesRoot: wsRoot }),
      /Review-First gate/i
    );

    // Record commit-bound PASS verdict -> landing succeeds
    const verdict = recordReviewVerdict(root, "t1-feature", {
      verdict: "PASS",
      reviewer: "claude-adversarial",
      summary: "Verified clean diff",
      workspacesRoot: wsRoot,
    });
    assert.equal(verdict.verdict, "PASS");

    const landRes = landTaskWorkspace(root, "t1-feature", { push: true, workspacesRoot: wsRoot });
    assert.equal(landRes.landed[0].commits, 1);
    assert.equal(fs.existsSync(m1.taskDir), false);
    assert.ok(fs.existsSync(path.join(root, "app-desktop", "new-file.js")));
    const remoteBranches = runGitChecked(path.join(origins, "app-desktop.git"), ["branch"]);
    assert.ok(!remoteBranches.includes("task/t1-feature"));
    assert.ok(remoteBranches.includes("main"));

    // Verify committed-then-deleted sensitive file in history is STILL blocked on t2
    const t2Desktop = path.join(m2.taskDir, "app-desktop");
    fs.writeFileSync(path.join(t2Desktop, "auth-state.json"), '{"leak":true}', "utf8");
    runGitChecked(t2Desktop, ["add", "auth-state.json"]);
    runGitChecked(t2Desktop, ["commit", "-m", "accidental secret"]);
    runGitChecked(t2Desktop, ["rm", "auth-state.json"]);
    runGitChecked(t2Desktop, ["commit", "-m", "remove secret"]);
    assert.throws(
      () => pushTaskTestBranches(root, "t2-parallel", { workspacesRoot: wsRoot }),
      /commit history/i
    );
    cleanTaskWorkspace(root, "t2-parallel", { force: true, workspacesRoot: wsRoot });
    assert.equal(fs.existsSync(m2.taskDir), false);

    // Multi-repo merge rollback when repo #2 has a merge conflict
    const m3 = createTaskWorkspace(root, { taskId: "t3-rollback", repos: ["desktop", "server"], workspacesRoot: wsRoot });
    const preDesktopHead = runGitChecked(path.join(root, "app-desktop"), ["rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(m3.taskDir, "app-desktop", "ok-merge.txt"), "repo1 change\n", "utf8");
    runGitChecked(path.join(m3.taskDir, "app-desktop"), ["add", "."]);
    runGitChecked(path.join(m3.taskDir, "app-desktop"), ["commit", "-m", "repo1 ok"]);

    // Create conflicting README edits on both task branch and base branch in app-server
    fs.writeFileSync(path.join(m3.taskDir, "app-server", "README.md"), "TASK VERSION\n", "utf8");
    runGitChecked(path.join(m3.taskDir, "app-server"), ["add", "."]);
    runGitChecked(path.join(m3.taskDir, "app-server"), ["commit", "-m", "task readme"]);
    fs.writeFileSync(path.join(root, "app-server", "README.md"), "MAIN CONFLICT VERSION\n", "utf8");
    runGitChecked(path.join(root, "app-server"), ["add", "."]);
    runGitChecked(path.join(root, "app-server"), ["commit", "-m", "main conflict"]);

    recordReviewVerdict(root, "t3-rollback", { verdict: "PASS", workspacesRoot: wsRoot });
    assert.throws(
      () => landTaskWorkspace(root, "t3-rollback", { workspacesRoot: wsRoot }),
      /rolled back/i
    );
    // Repo #1 MUST have rolled back cleanly to preDesktopHead!
    assert.equal(runGitChecked(path.join(root, "app-desktop"), ["rev-parse", "HEAD"]), preDesktopHead);
    cleanTaskWorkspace(root, "t3-rollback", { force: true, workspacesRoot: wsRoot });

    // Trunk + Tag release helper
    const tagged = tagReleaseAcrossRepos(root, "v1.3.0", { repos: ["desktop", "server"], push: true });
    assert.equal(tagged.length, 2);
    assert.ok(runGitChecked(path.join(origins, "app-desktop.git"), ["tag"]).includes("v1.3.0"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("board CRUD, 2-round circuit breaker, QA matrix routing, traversal blocks & report.html syntax check", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-board-qa-"));
  try {
    const { root } = initMockPolyrepo(tmp);

    const created = createBoardTask(root, {
      id: "20261126-dark-pdf",
      title: "Fix dark mode PDF header",
      priority: "urgent",
      repos: ["app-desktop"],
      qaLevel: "L2",
      qaTargets: ["mac-desktop", "win-desktop"],
      executorAdapter: "codex",
      executorModel: "gpt-5.3-codex",
      reviewerAdapter: "claude",
      reviewerModel: "claude-sonnet-4-6",
    });
    assert.equal(created.status, "backlog");
    assert.equal(created.executorModel, "gpt-5.3-codex");
    assert.equal(created.reviewerModel, "claude-sonnet-4-6");
    assert.equal(listBoardTasks(root).length, 1);

    const updated = updateBoardTask(root, created.id, {
      status: "needs_human",
      challengeActive: true,
      reviewRound: 2,
      appendLog: "Reached review round 2",
    });
    assert.equal(updated.status, "needs_human");
    assert.equal(updated.reviewRound, 2);

    // Circuit-breaker rejects round 3 or returning to coding once maxReviewRounds reached
    assert.throws(
      () => updateBoardTask(root, created.id, { reviewRound: 3 }),
      /limit exceeded/i
    );
    assert.throws(
      () => updateBoardTask(root, created.id, { status: "coding" }),
      /Circuit-breaker/i
    );
    // Explicit forceOverride succeeds
    const overridden = updateBoardTask(root, created.id, { status: "coding", forceOverride: true });
    assert.equal(overridden.status, "coding");

    // Risk-based QA router
    const l0 = recommendQaPlan(root, ["app-server/src/Main.java"]);
    assert.equal(l0.level, "L0");
    assert.deepEqual(l0.targets, []);

    const l2 = recommendQaPlan(root, ["app-desktop/src/ExportPdf/theme.css"]);
    assert.equal(l2.level, "L2");
    assert.deepEqual(l2.targets.sort(), ["mac-desktop", "win-desktop"]);

    const l3 = recommendQaPlan(root, ["README.md"], "L3");
    assert.equal(l3.level, "L3");
    assert.equal(l3.targets.length, 2);

    // Media ingest + traversal rejection on case.id & targetId
    const srcMedia = path.join(tmp, "incoming-media");
    fs.mkdirSync(srcMedia, { recursive: true });
    fs.writeFileSync(path.join(srcMedia, "shot1.png"), TINY_PNG);
    fs.writeFileSync(path.join(srcMedia, "flow1.gif"), TINY_GIF);

    assert.throws(
      () =>
        ingestQaRun(root, {
          taskId: created.id,
          targetId: "mac-desktop",
          cases: [{ id: "../../evil", title: "Traversal", status: "pass" }],
        }),
      /Invalid case\.id/
    );

    const ingested = ingestQaRun(
      root,
      {
        taskId: created.id,
        targetId: "mac-desktop",
        targetLabel: "macOS Desktop",
        os: "darwin",
        arch: "arm64",
        commit: "abc1234",
        cases: [
          {
            id: "pdf-dark-export",
            title: "Dark Mode PDF Header <script>alert(1)</script>",
            status: "pass",
            durationMs: 3200,
            assertions: ["Header contrast 15.1:1"],
            screenshots: [{ path: "shot1.png", label: "Dark PDF preview" }],
            gifs: [{ path: "flow1.gif", label: "Export flow" }],
          },
        ],
      },
      { sourceDir: srcMedia }
    );
    assert.equal(ingested.status, "pass");
    assert.ok(ingested.cases[0].baselineScreenshot.includes("_baselines/mac-desktop/pdf-dark-export.png"));

    const matrix = getTaskQaMatrix(root, created.id);
    assert.equal(matrix.summary.pass, 1);

    // Export standalone HTML and verify its inline <script> parses cleanly with ZERO SyntaxErrors!
    const exported = exportStaticHtmlReport(root, created.id);
    assert.ok(fs.existsSync(exported.outputPath));
    const html = fs.readFileSync(exported.outputPath, "utf8");
    assert.ok(html.includes("data:image/png;base64,"));
    assert.ok(html.includes("data:image/gif;base64,"));
    assert.ok(html.includes("Content-Security-Policy"));
    assert.ok(!html.includes("<script>alert(1)</script>"));
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch && scriptMatch[1], "Exported report.html must contain inline script");
    assert.doesNotThrow(() => new Function(scriptMatch[1]), "Exported report.html inline JS must be syntactically valid");

    const emptyRun = ingestQaRun(root, {
      taskId: created.id,
      targetId: "win-desktop",
      cases: [{ id: "only-skip", title: "Skipped case", status: "skipped" }],
    });
    assert.equal(emptyRun.status, "skipped");

    assert.throws(
      () => startUiServer({ projectRoot: root, host: "0.0.0.0", port: 0 }),
      /requires a >= 24 char token/i
    );

    // Language-aware task creation + archive / restore / bulk archive shipped
    const zhTask = createBoardTask(root, {
      id: "20261127-zh-archive",
      title: "中文归档测试任务",
      status: "shipped",
      lang: "zh-CN",
    });
    assert.ok(zhTask.body.includes("## 目标"));
    assert.ok(zhTask.body.includes("创建任务"));
    const bulk = archiveShippedTasks(root, { lang: "zh-CN" });
    assert.equal(bulk.count, 1);
    assert.equal(listArchivedTasks(root).length, 1);
    assert.equal(getBoardTask(root, zhTask.id), null);
    const restored = restoreBoardTask(root, zhTask.id, { lang: "zh-CN" });
    assert.equal(restored.id, zhTask.id);
    assert.ok(restored.body.includes("已从归档恢复"));
    archiveBoardTask(root, zhTask.id, { lang: "zh-CN" });
    assert.equal(listArchivedTasks(root).length, 1);

    assert.equal(deleteBoardTask(root, created.id), true);
    assert.equal(getBoardTask(root, created.id), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Peer Node enforces sandbox ceiling & Web UI persists model settings via /api/settings/models", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-http-test-"));
  const { root } = initMockPolyrepo(tmp);
  const token = "a".repeat(32);

  const nodeSrv = createPeerNodeServer({
    host: "127.0.0.1",
    port: 0,
    token,
    projectRoot: root,
    defaultSandbox: "workspace-write",
    stateDir: path.join(tmp, "node-state"),
  });
  const uiSrv = await startUiServer({ projectRoot: root, host: "127.0.0.1", port: 0 });
  const nodeAddr = await nodeSrv.start();

  try {
    // Peer node blocks sandbox escalation above node ceiling
    const escResp = await fetch(`http://127.0.0.1:${nodeAddr.port}/jobs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prompt: "test", sandbox: "danger-full-access" }),
    });
    assert.equal(escResp.status, 400);
    const escBody = await escResp.json();
    assert.match(escBody.error, /Sandbox escalation blocked/i);

    // Web UI GET & PUT /api/settings/models
    const uiBase = `http://127.0.0.1:${uiSrv.port}`;
    const putResp = await fetch(`${uiBase}/api/settings/models`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roles: {
          executor: { adapter: "codex", model: "gpt-5.4", reasoningEffort: "high" },
          reviewer: { adapter: "antigravity-subagent", model: "", reasoningEffort: "" },
        },
      }),
    });
    assert.equal(putResp.status, 200);
    const putData = await putResp.json();
    assert.equal(putData.roles.executor.model, "gpt-5.4");
    assert.equal(putData.roles.reviewer.adapter, "antigravity-subagent");

    const getResp = await fetch(`${uiBase}/api/settings/models`);
    assert.equal(getResp.status, 200);
    const getData = await getResp.json();
    assert.equal(getData.roles.executor.model, "gpt-5.4");
    assert.equal(getData.roles.executor.reasoningEffort, "high");
  } finally {
    await nodeSrv.stop();
    await uiSrv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("MCP stdio server end-to-end: batching, parse errors, model config, async CHALLENGE & resume", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-mcp-test-"));
  const { root } = initMockPolyrepo(tmp);
  const fakeHome = path.join(tmp, "home");
  fs.mkdirSync(fakeHome, { recursive: true });

  const mockCodex = path.join(tmp, "mock-codex.mjs");
  fs.writeFileSync(
    mockCodex,
    `#!/usr/bin/env node
import fs from "node:fs";
const args = process.argv.slice(2);
const prompt = fs.readFileSync(0, "utf8").trim();
let outFile = "";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--output-last-message" && args[i + 1]) outFile = args[i + 1];
}
const isResume = args[0] === "exec" && args[1] === "resume";
const sid = isResume ? args[2] : "thr-mcp-001";
console.log(JSON.stringify({ type: "thread.started", thread_id: sid }));
const msg = (!isResume && prompt.includes("TRIGGER_CHALLENGE"))
  ? "[CHALLENGE]\\n- Conflict at demo.js:1\\n- Proposal: use cleaner contract"
  : "COMPLETED resume=" + isResume + " sid=" + sid + " args=" + args.join(" ");
if (outFile) fs.writeFileSync(outFile, msg + "\\n", "utf8");
console.log(JSON.stringify({ type: "turn.completed", message: msg }));
`,
    "utf8"
  );
  fs.chmodSync(mockCodex, 0o755);

  const child = spawn(process.execPath, [CLI_BIN, "mcp", "--project-root", root], {
    env: {
      ...process.env,
      DUOSHIP_HOME: fakeHome,
      DUOSHIP_CODEX_BIN: mockCodex,
      DUOSHIP_PROJECT_ROOT: root,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  const pending = new Map();
  let rawWaiter = null;
  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() || "";
    for (const l of lines) {
      if (!l.trim()) continue;
      const msg = JSON.parse(l);
      if (rawWaiter) {
        const fn = rawWaiter;
        rawWaiter = null;
        fn(msg);
        continue;
      }
      if (!Array.isArray(msg) && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });

  function rpc(id, method, params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`RPC timeout for ${method}`)), 10000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  function rawRpc(line) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Raw RPC timeout")), 10000);
      rawWaiter = (msg) => {
        clearTimeout(timer);
        resolve(msg);
      };
      child.stdin.write(line + "\n");
    });
  }

  try {
    const init = await rpc(1, "initialize", { protocolVersion: "2099-01-01" });
    assert.equal(init.result.serverInfo.name, "duoship");
    assert.equal(init.result.protocolVersion, "2025-03-26");

    // Malformed JSON returns -32700 Parse error
    const parseErr = await rawRpc("{not valid json");
    assert.equal(parseErr.error.code, -32700);

    // JSON-RPC 2.0 batch request array support
    const batchRes = await rawRpc(
      JSON.stringify([
        { jsonrpc: "2.0", id: 101, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 102, method: "ping" },
      ])
    );
    assert.ok(Array.isArray(batchRes));
    assert.equal(batchRes.length, 2);
    assert.equal(batchRes[0].id, 101);
    assert.equal(batchRes[1].id, 102);

    const badCall = await rpc(20, "tools/call", {
      name: "duoship_board_create",
      arguments: { priority: "high" },
    });
    assert.equal(badCall.error.code, -32602);

    const toolsRes = await rpc(2, "tools/list");
    const names = new Set(toolsRes.result.tools.map((t) => t.name));
    assert.ok(names.has("duoship_board_create"));
    assert.ok(names.has("duoship_models_config"));
    assert.ok(names.has("duoship_review_record"));
    assert.ok(names.has("duoship_agent_start"));
    assert.ok(names.has("duoship_qa_export"));

    // Configure executor exact model via MCP & verify agent_start picks it up automatically!
    const modelSetRes = await rpc(25, "tools/call", {
      name: "duoship_models_config",
      arguments: {
        action: "set",
        role: "executor",
        adapter: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "high",
      },
    });
    const modelCfg = JSON.parse(modelSetRes.result.content[0].text);
    assert.equal(modelCfg.roles.executor.model, "gpt-5.3-codex");

    const startRes = await rpc(3, "tools/call", {
      name: "duoship_agent_start",
      arguments: {
        target: "local",
        cwd: path.join(root, "app-desktop"),
        prompt: "TRIGGER_CHALLENGE inspect contract",
        wait_seconds: 10,
      },
    });
    const p1 = JSON.parse(startRes.result.content[0].text);
    assert.equal(p1.status, "completed");
    assert.equal(p1.challengeDetected, true);
    assert.equal(p1.model, "gpt-5.3-codex");
    assert.equal(p1.reasoningEffort, "high");
    assert.equal(p1.sessionId, "thr-mcp-001");

    const replyRes = await rpc(4, "tools/call", {
      name: "duoship_agent_reply",
      arguments: {
        job_id: p1.jobId,
        prompt: "ACCEPT_AMENDMENT proceed",
        wait_seconds: 10,
      },
    });
    const p2 = JSON.parse(replyRes.result.content[0].text);
    assert.equal(p2.status, "completed");
    assert.equal(p2.challengeDetected, false);
    assert.equal(p2.turnCount, 2);
    assert.ok(p2.lastMessage.includes("resume=true"));
    assert.ok(p2.lastMessage.includes('model="gpt-5.3-codex"'));
  } finally {
    child.kill("SIGTERM");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
