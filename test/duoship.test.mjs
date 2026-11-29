import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildWindowsCmdLine,
  detectChallenge,
  extractAssistantTextFromEvent,
  findCodexBin,
  registerAdapter,
  resolveAdapterCommand,
  summarizeStreamEvent,
} from "../src/core/adapters.mjs";
import { redactLogText } from "../src/core/node-ops.mjs";
import {
  archiveBoardTask,
  archiveShippedTasks,
  createBoardTask,
  deleteBoardTask,
  getBoardTask,
  listArchivedTasks,
  listBoardTasks,
  normalizeImportedTask,
  restoreBoardTask,
  updateBoardTask,
} from "../src/core/board.mjs";
import {
  assertSafeBasename,
  getDuoShipVersion,
  isPathInside,
  loadProjectConfig,
  loadProjectRegistry,
  registerProject,
  useProject,
  saveAgentSettings,
  writeJson,
} from "../src/core/config.mjs";
import { detectPeerAddress, detectVmRuntimes } from "../src/core/detect.mjs";
import {
  computeManifestDigest, deliverArtifact, loadDeliverables, registerDeliverables,
  resolveArtifactDir, verifyDeliverablesIntegrity,
} from "../src/core/deliverables.mjs";
import { createMeshClient } from "../src/mesh/mesh-client.mjs";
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
import { appendTimelineEvent, appendTimelineStage, attachTimelineMedia, buildTaskTimeline } from "../src/core/timeline.mjs";
import { createJobRunner } from "../src/core/runner.mjs";
import { createUiServer, startUiServer } from "../src/ui/server.mjs";
import { DICT } from "../src/ui/public/i18n.js";
import { createTaskSheet } from "../src/ui/public/task-sheet.js";
import { createTimelineView } from "../src/ui/public/timeline-view.js";
import { createWorkbenchControls } from "../src/ui/public/workbench-controls.js";

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_BIN = path.join(PKG_ROOT, "bin", "duoship.mjs");
const GIT_BIN = findGitBin();
const testRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "duoship-suite-")));
process.env.DUOSHIP_HOME = path.join(testRoot, "home");
after(() => fs.rmSync(testRoot, { recursive: true, force: true }));

// Minimal valid 1x1 PNG & GIF bytes for media ingest + HTML export tests.
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const TINY_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

// 内存双工流仍经过 Node 的 HTTP 解析器和生产请求处理器，便于在禁用端口的沙箱中验证。
function openHttpStream(server, url, { method = "GET", headers = {}, body, keepOpen = false } = {}) {
  let response = "";
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      response += chunk.toString("utf8");
      done();
    },
  });
  const payload = body || "";
  const requestHeaders = { Host: "127.0.0.1", Connection: keepOpen ? "keep-alive" : "close", ...headers };
  if (payload) requestHeaders["Content-Length"] = Buffer.byteLength(payload);
  const header = Object.entries(requestHeaders).map(([key, value]) => `${key}: ${value}`).join("\r\n");
  server.emit("connection", socket);
  socket.push(`${method} ${url} HTTP/1.1\r\n${header}\r\n\r\n${payload}`);
  return { socket, text: () => response };
}

async function memoryHttp(server, url, options) {
  const { socket, text } = openHttpStream(server, url, options);
  try {
    await until(() => socket.destroyed || socket.writableEnded);
    const output = text();
    return {
      status: Number(output.match(/^HTTP\/1.1 (\d{3})/)?.[1]),
      json: async () => JSON.parse(output.slice(output.indexOf("\r\n\r\n") + 4)),
      raw: output,
    };
  } finally {
    socket.destroy();
  }
}

async function until(condition, waitMs = 3500) {
  const timeout = Date.now() + waitMs;
  while (!condition()) {
    if (Date.now() > timeout) throw new Error("等待测试条件超时");
    await delay(20);
  }
}

function sseEvents(raw) {
  return Array.from(raw.matchAll(/event: (\w+)\ndata: ([^\n]+)\n\n/g), ([, type, payload]) => {
    const event = JSON.parse(payload);
    assert.equal(event.type, type);
    return event;
  });
}

// 只模拟渲染所需的 DOM 和滚动输入，真实布局及浏览器事件另行实测。
function setupWorkbenchDom(t) {
  class Node extends EventTarget {
    children = [];
    dataset = {};
    classList = { add() {}, remove() {}, toggle() {} };
    style = { setProperty() {} };
    scrollTop = 0;
    clientHeight = 0;
    scrollHeight = 0;
    #open = false;
    constructor(tagName) {
      super();
      this.tagName = tagName;
    }
    get childNodes() { return this.children; }
    get firstChild() { return this.children[0]; }
    get lastChild() { return this.children.at(-1); }
    get nextElementSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1]; }
    get open() { return this.#open; }
    set open(value) {
      if (value !== this.#open) {
        this.#open = value;
        queueMicrotask(() => this.dispatchEvent(new Event("toggle")));
      }
    }
    append(...nodes) {
      for (const node of nodes.flatMap((child) => child.isFragment ? child.children : [child])) {
        node.parent = this;
        this.children.push(node);
      }
    }
    after(node) {
      node.parent = this.parent;
      this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, node);
    }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    matches(selector) {
      return selector.split(",").some((entry) => {
        const rule = entry.trim();
        if (rule.startsWith(".")) return this.className?.split(" ").includes(rule.slice(1));
        if (rule === "[data-full-image]") return Object.hasOwn(this.dataset, "fullImage");
        if (rule === "[hidden]") return this.hidden;
        if (rule === "details:not([open])") return this.tagName === "details" && !this.open;
        throw new Error(`Unsupported test selector: ${rule}`);
      });
    }
    closest(selector) {
      for (let node = this; node; node = node.parent) {
        if (node.matches(selector)) return node;
      }
      return null;
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.matches(selector) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    setAttribute() {}
    removeAttribute() {}
    focus() {}
    scrollTo({ top, behavior }) {
      this.lastScrollBehavior = behavior;
      if (behavior !== "smooth") this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
    }
  }
  const original = Object.fromEntries(["document", "requestAnimationFrame", "matchMedia"].map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]
  ));
  globalThis.document = { createElement: (tag) => new Node(tag), createDocumentFragment: () => Object.assign(new Node(), { isFragment: true }) };
  globalThis.requestAnimationFrame = queueMicrotask;
  globalThis.matchMedia = () => ({ matches: false });
  t.after(() => {
    for (const [name, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return {
    node: () => new Node(),
    find(node, className) {
      if (node.className?.split(" ").includes(className)) return node;
      for (const child of node.children) {
        const found = this.find(child, className);
        if (found) return found;
      }
    },
  };
}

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

test("polyrepo worktree create, sibling drift detection, sensitive history guard, merge rollback, land, and tag-release", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-wt-test-"));
  try {
    const { root, origins } = initMockPolyrepo(tmp);
    const wsRoot = path.join(tmp, "worktrees");

    const m1 = createTaskWorkspace(root, { taskId: "t1-feature", repos: ["desktop"], workspacesRoot: wsRoot });
    assert.equal(m1.slot, 1);
    assert.ok(fs.existsSync(path.join(m1.taskDir, "app-desktop", ".git")));
    assert.equal(fs.lstatSync(path.join(m1.taskDir, "app-server")).isSymbolicLink(), true);
    const sharedRules = path.join(m1.taskDir, "AGENTS.md");
    assert.equal(fs.readFileSync(sharedRules, "utf8"), fs.readFileSync(path.join(root, "AGENTS.md"), "utf8"));
    if (process.platform !== "win32") {
      assert.equal(fs.lstatSync(sharedRules).isSymbolicLink(), true);
    }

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

    const candidate = createBoardTask(root, { id: "t1-feature", title: "Land fixture", status: "needs_human" });
    assert.equal(candidate.id, "t1-feature");
    const ui = createUiServer({ projectRoot: root, jobsDir: path.join(tmp, "jobs") });
    const previousRoot = process.env.DUOSHIP_WORKSPACES_ROOT;
    process.env.DUOSHIP_WORKSPACES_ROOT = wsRoot;
    try {
      ingestQaRun(root, { taskId: candidate.id, targetId: "local",
        cases: [{ id: "smoke", title: "Smoke check", status: "fail" }],
      });
      const endpoint = `/api/tasks/${candidate.id}/land`;
      const attempt = () => memoryHttp(ui.server, endpoint, {
        method: "POST", body: JSON.stringify({ requireReady: true, push: true }),
      });
      assert.equal((await attempt()).status, 409);
      assert.equal(getBoardTask(root, candidate.id).status, "needs_human");
      ingestQaRun(root, { taskId: candidate.id, targetId: "local",
        cases: [{ id: "smoke", title: "Smoke check", status: "pass" }],
      });
      const landed = await attempt();
      assert.equal(landed.status, 200, landed.raw);
      assert.equal((await landed.json()).landed[0].commits, 1);
      assert.equal(getBoardTask(root, candidate.id).status, "shipped");
      const stages = buildTaskTimeline(root, candidate.id, { jobsDir: path.join(tmp, "jobs") }).stages;
      assert.equal(stages.find(({ phase }) => phase === "review").verdict, "PASS");
      assert.equal(stages.find(({ phase }) => phase === "land").status, "passed");
    } finally {
      await ui.stop();
      if (previousRoot === undefined) delete process.env.DUOSHIP_WORKSPACES_ROOT;
      else process.env.DUOSHIP_WORKSPACES_ROOT = previousRoot;
    }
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

    const prevHome = process.env.DUOSHIP_HOME;
    const prevUiToken = process.env.DUOSHIP_UI_TOKEN;
    process.env.DUOSHIP_HOME = path.join(tmp, "empty-duoship-home");
    delete process.env.DUOSHIP_UI_TOKEN;
    try {
      assert.throws(
        () => startUiServer({ projectRoot: root, host: "0.0.0.0", port: 0 }),
        /requires a >= 24 char token/i
      );
    } finally {
      if (prevHome === undefined) delete process.env.DUOSHIP_HOME;
      else process.env.DUOSHIP_HOME = prevHome;
      if (prevUiToken === undefined) delete process.env.DUOSHIP_UI_TOKEN;
      else process.env.DUOSHIP_UI_TOKEN = prevUiToken;
    }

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

test("Peer Node enforces sandbox ceiling & Web UI persists model settings via /api/settings/models", async (t) => {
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
  let uiSrv;
  let nodeAddr;
  try {
    uiSrv = await startUiServer({ projectRoot: root, host: "127.0.0.1", port: 0 });
    nodeAddr = await nodeSrv.start();
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
    t.diagnostic(`回环端口受限（${error.code}），使用内存双工流验证相同 HTTP 处理器。`);
    uiSrv = createUiServer({ projectRoot: root });
  }
  const request = (owner, address, url, options) => address
    ? fetch(`http://127.0.0.1:${address.port}${url}`, options)
    : memoryHttp(owner.server, url, options);
  try {
    const healthResp = await request(nodeSrv, nodeAddr, "/health", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(healthResp.status, 200);
    const healthBody = await healthResp.json();
    assert.equal(healthBody.defaultSandbox, "workspace-write");

    const escResp = await request(nodeSrv, nodeAddr, "/jobs", {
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
    const putResp = await request(uiSrv, uiSrv.port ? uiSrv : null, "/api/settings/models", {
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

    const getResp = await request(uiSrv, uiSrv.port ? uiSrv : null, "/api/settings/models");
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
  let mockCodexBin = mockCodex;
  if (process.platform === "win32") {
    // Windows 不能直接启动带 shebang 的脚本，使用与 Codex CLI 相同的 cmd 入口。
    mockCodexBin = path.join(tmp, "mock codex.cmd");
    fs.writeFileSync(mockCodexBin, `@echo off\r\n"${process.execPath}" "%~dp0mock-codex.mjs" %*\r\n`, "utf8");
  } else {
    fs.chmodSync(mockCodex, 0o755);
  }

  const child = spawn(process.execPath, [CLI_BIN, "mcp", "--project-root", root], {
    env: {
      ...process.env,
      DUOSHIP_HOME: fakeHome,
      DUOSHIP_CODEX_BIN: mockCodexBin,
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
    assert.ok(names.has("duoship_timeline_append"));
    for (const name of ["duoship_projects_list", "duoship_deliverables_register", "duoship_artifact_deliver", "duoship_capture_pull"]) {
      assert.ok(names.has(name), name);
    }
    const call = async (id, name, args = {}) => {
      const message = await rpc(id, "tools/call", { name, arguments: args });
      assert.equal(message.result?.isError, false, JSON.stringify(message));
      assert.ok(message.result?.content[0].text, JSON.stringify(message));
      return JSON.parse(message.result.content[0].text);
    };
    const artifactProject = path.join(tmp, "content-studio");
    fs.mkdirSync(artifactProject);
    writeJson(path.join(fakeHome, "projects.json"), {
      activeId: "content", projects: [{ id: "content", path: artifactProject, name: "Content Studio" }],
    });
    assert.equal((await call(30, "duoship_projects_list")).activeId, "content");
    const artifactTask = { project_root: artifactProject, task_id: "rpc-copy" };
    assert.equal((await call(31, "duoship_board_create", {
      project_root: artifactProject, id: artifactTask.task_id, title: "Copy", taskKind: "artifact",
    })).taskKind, "artifact");
    const registered = await call(32, "duoship_deliverables_register", {
      ...artifactTask, items: [{ id: "copy", kind: "copy", text: "Ready" }],
    });
    const reviewed = await call(33, "duoship_review_record", {
      ...artifactTask, verdict: "PASS", manifestSha256: registered.manifestSha256,
    });
    assert.equal(reviewed.manifestSha256, registered.manifestSha256);
    assert.equal((await call(34, "duoship_artifact_deliver", { ...artifactTask, mode: "mark_shipped" })).task.status, "shipped");
    const append = await rpc(26, "tools/call", {
      name: "duoship_timeline_append",
      arguments: { task_id: "rpc-timeline", phase: "review", status: "passed", title: "Reviewed", event: "Checked the patch." },
    });
    const stage = JSON.parse(append.result.content[0].text);
    assert.equal(stage.phase, "review");
    assert.equal(stage.events[0].text, "Checked the patch.");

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
        stage_phase: "review",
        stage_title: "Review fixture",
        wait_seconds: 10,
      },
    });
    const p1 = JSON.parse(startRes.result.content[0].text);
    assert.equal(p1.status, "completed");
    assert.equal(p1.challengeDetected, true);
    assert.equal(p1.stagePhase, "review");
    assert.equal(p1.stageTitle, "Review fixture");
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

test("时间线完整保留两轮作业、盲审与验收证据，并合并持久化阶段", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-timeline-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const task = createBoardTask(root, { id: "timeline-task", title: "Timeline stages" });
  const jobsDir = path.join(root, "jobs");
  const artifacts = path.join(root, ".duoship", "artifacts", task.id);
  const at = (minute) => new Date(Date.parse(task.createdAt) + minute * 60000).toISOString();
  const job = (jobId, phase, minute, rest = {}) => ({
    jobId, taskId: task.id, status: "completed", stagePhase: phase,
    startedAt: at(minute), finishedAt: at(minute + 1), tailEvents: ["first", "last"], ...rest,
  });
  writeJson(path.join(jobsDir, "z.json"), job("coding1", "coding", 1));
  writeJson(path.join(jobsDir, "a.json"), job("review1", "review", 3));
  writeJson(path.join(jobsDir, "b.json"), job("coding2", "coding", 6, { tailEventSeq: 121 }));
  writeJson(path.join(jobsDir, "b-copy.json"), job("coding2", "coding", 6, { tailEventSeq: 121 }));
  writeJson(path.join(jobsDir, "c.json"), job("review2", "review", 8));
  writeJson(path.join(jobsDir, "other.json"), job("other", "plan", 1, { taskId: "other-task" }));
  fs.writeFileSync(path.join(jobsDir, "partial.json"), "{", "utf8");
  const stage = appendTimelineStage(root, task.id, {
    id: "coding-two", jobId: "coding2", phase: "coding", status: "running", title: "Second pass",
  });
  appendTimelineEvent(root, task.id, { stageId: stage.id }, "Checked the fix");
  fs.mkdirSync(path.join(artifacts, "_preview"));
  fs.writeFileSync(path.join(artifacts, "_preview", "attached.png"), TINY_PNG);
  fs.writeFileSync(path.join(artifacts, "_preview", "gallery.png"), TINY_PNG);
  const media = `/api/artifacts/${task.id}/_preview/attached.png`;
  attachTimelineMedia(root, task.id, { stageId: stage.id }, media);
  assert.throws(() => attachTimelineMedia(root, task.id, { stageId: stage.id }, "javascript:alert(1)"), /artifacts|HTTP/);

  const run = {
    taskId: task.id, targetId: "local", startedAt: at(4), finishedAt: at(5),
    cases: [{ id: "flow", title: "User flow", status: "fail", screenshots: ["shot.png"] }],
  };
  fs.writeFileSync(path.join(root, "shot.png"), TINY_PNG);
  ingestQaRun(root, run, { sourceDir: root });
  fs.writeFileSync(path.join(root, "shot.png"), Buffer.concat([TINY_PNG, Buffer.from("round2")]));
  ingestQaRun(root, { ...run, startedAt: at(9), finishedAt: at(10),
    cases: [{ ...run.cases[0], status: "pass", assertions: ["Changes verified"] }],
  }, { sourceDir: root });
  appendTimelineStage(root, task.id, { phase: "review", status: "passed", verdict: "PASS", startedAt: at(8.5) });

  const { stages, previews, qa } = buildTaskTimeline(root, task.id, { jobsDir });
  assert.deepEqual(stages.map(({ phase }) => phase), ["plan", "coding", "review", "qa", "coding", "review", "review", "qa"]);
  assert.deepEqual(stages.filter(({ phase }) => phase === "coding").map(({ round }) => round), [1, 2]);
  assert.deepEqual(stages.filter(({ phase }) => phase === "qa").map(({ status }) => status), ["failed", "passed"]);
  const previousShot = stages.find(({ phase }) => phase === "qa").media[0].url.replace("/api/artifacts/", "");
  assert.deepEqual(fs.readFileSync(path.join(root, ".duoship", "artifacts", previousShot)), TINY_PNG);
  assert.equal(stages.filter(({ jobId }) => jobId === "coding2").length, 1);
  const second = stages.find(({ jobId }) => jobId === "coding2");
  assert.equal(second.title, "Second pass");
  assert.equal(second.status, "passed");
  assert.deepEqual(second.events.map(({ seq, source }) => [seq, source]), [[120, undefined], [121, undefined], [1, "notes"]]);
  assert.equal(second.media[0].url, media);
  assert.deepEqual(previews.map(({ name }) => name), ["gallery.png"]);
  assert.equal(qa.summary.pass, 1);
  assert.deepEqual(fs.readdirSync(artifacts).filter((name) => name.startsWith(".")), []);

  const cmd = spawnSync(process.execPath, [CLI_BIN, "timeline", "append", "--task", task.id,
    "--phase", "land", "--status", "passed", "--title", "Merged"], {
    env: { ...process.env, DUOSHIP_PROJECT_ROOT: root }, encoding: "utf8",
  });
  assert.equal(cmd.status, 0, cmd.stderr);
  assert.equal(JSON.parse(cmd.stdout).title, "Merged");
  assert.equal(buildTaskTimeline(root, task.id, { jobsDir }).stages.some(({ phase }) => phase === "land"), true);
});

test("立项固定在时间线开头，其余阶段按时间和阶段次序排列", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-timeline-plan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const task = createBoardTask(root, { id: "backfilled-stages", title: "补录交付历史" });
  const at = (minute) => new Date(Date.parse(task.createdAt) + minute * 60000).toISOString();
  for (const [id, phase, minute] of [
    ["review-one", "review", -2], ["coding-one", "coding", -2],
    ["older-plan", "plan", -1], ["coding-two", "coding", 1],
  ]) {
    appendTimelineStage(root, task.id, { id, phase, startedAt: at(minute) });
  }
  const { stages } = buildTaskTimeline(root, task.id, { jobsDir: path.join(root, "jobs") });
  assert.deepEqual(stages.map(({ id }) => id), ["plan", "older-plan", "coding-one", "review-one", "coding-two"]);
});

test("执行器留存 120 条日志，静默中的作业仍写出实时步骤", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-tail-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const runner = createJobRunner({
    stateDir: tmp, defaultAdapter: "fixture",
    customAdapters: { fixture: { command: process.execPath, args: ["-e",
      "for (let step = 1; step <= 125; step++) console.log('step ' + step); setTimeout(() => {}, 1800)",
    ] } },
  });
  const { jobId } = runner.start({ prompt: "Read contract", stagePhase: "review", stageTitle: "Independent check" });
  const file = path.join(tmp, `${jobId}.json`);
  await until(() => JSON.parse(fs.readFileSync(file, "utf8")).tailEventSeq === 125);
  const live = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(live.status, "running");
  assert.equal(live.stagePhase, "review");
  assert.equal(live.stageTitle, "Independent check");
  assert.equal(live.tailEvents.length, 120);
  assert.equal(live.tailEvents[0], "step 6");
  assert.equal(live.tailEvents.at(-1), "step 125");
  await until(() => runner.get(jobId).status === "completed");
});

test("工作台开发者模式有双语标签", () => {
  assert.equal(DICT["zh-CN"]["viewMode.dev"], "开发者");
  assert.equal(DICT["en-US"]["viewMode.dev"], "Dev");
});

test("开发者模式返工后只复制包含意见的继续指令", async (t) => {
  const dom = setupWorkbenchDom(t);
  const root = dom.node();
  const task = { id: "revision-task", status: "needs_human" };
  const actions = [];
  const prompt = "继续任务并修复键盘导航";
  const tZh = (key) => DICT["zh-CN"][key] || key;
  const sheet = createTaskSheet(root, {
    t: tZh, lang: () => "zh-CN", isDev: () => true, formatDate: () => "", taskTitle: () => "任务",
    stepper: dom.node(), title: dom.node(), meta: dom.node(),
    async onAction(action, _, text) {
      actions.push([action, text]);
      if (action !== "revision") return;
      sheet.patchTask({ ...task, status: "coding", challengeActive: false }, []);
      return { reworkPrompt: prompt };
    },
  });
  sheet.patchTask(task, []);
  sheet.patchTimeline({ stages: [] });
  const toolbar = dom.find(dom.find(root, "task-actions"), "action-bar");
  toolbar.children.find(({ textContent }) => textContent === tZh("workbench.revise")).dispatchEvent(new Event("click"));
  const form = dom.find(root, "revision-form");
  dom.find(form, "textarea").value = "修复键盘导航";
  form.dispatchEvent(new Event("submit"));
  await Promise.resolve();
  const buttons = toolbar.children.filter(({ textContent }) => textContent === tZh("workbench.copyResume"));
  assert.equal(buttons.length, 1);
  buttons[0].dispatchEvent(new Event("click"));
  await Promise.resolve();
  assert.deepEqual(actions, [["revision", "修复键盘导航"], ["copy", prompt]]);
});

test("阶段标题在两种语言中只显示一次轮次", (t) => {
  const dom = setupWorkbenchDom(t);
  const root = dom.node();
  let lang = "zh-CN";
  const view = createTimelineView(root, {
    t: (key) => DICT[lang][key] || key, lang: () => lang, formatStep: (text) => text,
  });
  const stages = [
    { id: "coding", phase: "coding", titleZh: "编码实现 · 第 1 轮", titleEn: "Coding · ROUND 1", round: 1 },
    { id: "review", phase: "review", title: "Review Round2 (independent)", round: 2 },
    { id: "qa", phase: "qa", titleZh: "实机验收", titleEn: "Device QA", round: 2 },
    { id: "land", phase: "land", title: "Merge" },
  ];
  const titles = () => root.querySelectorAll(".stage-title").map(({ textContent }) => textContent);
  view.patch({ stages });
  assert.deepEqual(titles(), ["编码实现 · 第 1 轮", "Review Round2 (independent)", "实机验收 · 第 2 轮", "Merge"]);
  lang = "en-US";
  view.patch({ stages }, true);
  assert.deepEqual(titles(), ["Coding · ROUND 1", "Review Round2 (independent)", "Device QA · Round 2", "Merge"]);
});

test("实时日志交互会中止平滑跟随，暂停阅读时完成阶段和新增阶段都保留展开", async (t) => {
  const dom = setupWorkbenchDom(t);
  const root = dom.node();
  const view = createTimelineView(root, { t: (key) => key, lang: () => "zh-CN", formatStep: (text) => text });
  const stage = { id: "coding", phase: "coding", status: "running", events: [{ seq: 1, text: "第一步" }] };
  view.patch({ stages: [stage] });
  await Promise.resolve();
  const details = dom.find(root, "timeline-stage");
  const log = dom.find(details, "stage-events");
  const jump = dom.find(details, "jump-latest");
  log.clientHeight = 220;
  log.scrollHeight = 220;
  stage.events.push({ seq: 2, text: "列表尚未溢出" });
  view.patch({ stages: [stage] });
  await Promise.resolve();
  assert.notEqual(log.lastScrollBehavior, "smooth");

  log.scrollHeight = 620;
  log.scrollTop = 200;
  log.dispatchEvent(new Event("scroll"));
  assert.equal(jump.hidden, false);
  for (const type of ["wheel", "touchstart", "pointerdown", "scrollend"]) {
    jump.dispatchEvent(new Event("click"));
    assert.equal(jump.hidden, true);
    assert.equal(log.lastScrollBehavior, "smooth");
    log.dispatchEvent(new Event(type));
    assert.equal(jump.hidden, false, type);
  }
  jump.dispatchEvent(new Event("click"));
  await until(() => !jump.hidden);
  stage.events.push({ seq: 3, text: "上滑时追加的新日志" });
  view.patch({ stages: [stage] });
  await Promise.resolve();
  assert.equal(log.scrollTop, 200);

  const later = { id: "review", phase: "review", status: "info" };
  view.patch({ stages: [stage, later] });
  assert.equal(details.open, true);
  assert.equal(log.scrollTop, 200);

  stage.status = "passed";
  view.patch({ stages: [stage, later] });
  await Promise.resolve();
  assert.equal(details.open, true);
  assert.equal(jump.hidden, false);
  assert.equal(log.scrollTop, 200);

  const next = { id: "qa", phase: "qa", status: "running" };
  view.patch({ stages: [stage, later, next] });
  assert.deepEqual(root.querySelectorAll(".timeline-stage").map(({ open }) => open), [true, false, true]);
  assert.equal(jump.hidden, false);
  assert.equal(log.scrollTop, 200);

  jump.dispatchEvent(new Event("click"));
  log.scrollTop = log.scrollHeight - log.clientHeight;
  log.dispatchEvent(new Event("scrollend"));
  assert.equal(jump.hidden, true);
  assert.equal(log.scrollTop, 400);
  assert.equal(details.open, true);

  next.status = "passed";
  const last = { id: "land", phase: "land", status: "info" };
  view.patch({ stages: [stage, later, next, last] });
  assert.deepEqual(root.querySelectorAll(".timeline-stage").map(({ open }) => open), [false, false, false, true]);

  // 手动收起暂停中的日志后，增量刷新仍尊重用户选择。
  const summary = dom.find(details, "stage-summary");
  summary.dispatchEvent(new Event("click"));
  details.open = true;
  await Promise.resolve();
  log.scrollTop = 200;
  log.dispatchEvent(new Event("scroll"));
  assert.equal(jump.hidden, false);
  summary.dispatchEvent(new Event("click"));
  details.open = false;
  view.patch({ stages: [stage, later, next, last] });
  assert.equal(details.open, false);
});

test("灯箱按阶段、验收截图和对比图分组，并跳过隐藏图片与重复来源", (t) => {
  const dom = setupWorkbenchDom(t);
  const root = dom.node();
  const galleries = [];
  const sheet = createTaskSheet(root, {
    t: (key) => DICT["zh-CN"][key] || key, lang: () => "zh-CN", isDev: () => false,
    resolveUrl: (url) => url, formatStep: (text) => text,
    lightbox: {
      open(items, current, trigger) {
        galleries.push({ sources: items.map(({ src }) => src), count: `${items.indexOf(current) + 1} / ${items.length}`, trigger });
      },
    },
  });
  const media = (url) => ({ url });
  const shot = (path) => ({ path, directUrl: true });
  sheet.patchTimeline({
    stages: [
      { id: "coding", phase: "coding", status: "passed", media: [media("/coding.png")] },
      { id: "qa", phase: "qa", status: "running", media: [media("/after.png"), media("/process.png")] },
    ],
    qa: {
      targets: [{ id: "mac" }], cases: [{ id: "flow" }],
      cells: { flow: { mac: {
        status: "pass", baselineUrl: "/before.png",
        screenshots: [shot("/after.png"), shot("/detail.png"), shot("/after.png"), shot("/hidden.png")],
      } } },
    },
  });
  const screenshots = root.querySelectorAll(".qa-media")[0];
  screenshots.children.at(-1).hidden = true;
  const thumbs = screenshots.querySelectorAll("[data-full-image]");
  const compare = dom.find(root, "compare-stage").querySelectorAll("[data-full-image]");
  const process = root.querySelectorAll(".stage-media")[1].querySelectorAll("[data-full-image]");

  for (const [trigger, sources, count] of [
    [thumbs[0], ["/after.png", "/detail.png"], "1 / 2"],
    [thumbs[2], ["/after.png", "/detail.png"], "1 / 2"],
    [compare[1], ["/after.png", "/before.png"], "2 / 2"],
    [process[1], ["/after.png", "/process.png"], "2 / 2"],
  ]) {
    trigger.dispatchEvent(new Event("click"));
    assert.deepEqual(galleries.pop(), { sources, count, trigger });
  }
});

test("空事件的旧阶段可读，陈旧时间线锁回收后并发写入完整保留", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-timeline-lock-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, ".duoship", "artifacts", "stale-lock");
  const lock = path.join(dir, ".timeline.lock");
  fs.mkdirSync(lock, { recursive: true });
  const old = new Date(Date.now() - 31000);
  fs.utimesSync(lock, old, old);
  writeJson(path.join(dir, "timeline.json"), { stages: [{ jobId: "old-job", phase: "coding", status: "passed" }] });
  assert.deepEqual(buildTaskTimeline(root, "stale-lock", { jobsDir: path.join(root, "jobs") }).stages[0].events, []);
  appendTimelineStage(root, "stale-lock", { phase: "qa", status: "passed" });
  assert.equal(fs.existsSync(lock), false);

  // 模拟新格式的锁在持有者退出后遗留。
  const owner = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(owner.status, 0);
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, `owner-${owner.pid}-abc123`), "");
  fs.utimesSync(lock, old, old);
  await Promise.all(Array.from({ length: 4 }, (_, index) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_BIN, "timeline", "append", "--task", "stale-lock",
      "--phase", "review", "--status", "running", "--title", `review-${index}`], {
      env: { ...process.env, DUOSHIP_PROJECT_ROOT: root },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `CLI exit ${code}`));
    });
  })));
  assert.equal(fs.existsSync(lock), false);
  const { stages } = buildTaskTimeline(root, "stale-lock", { jobsDir: path.join(root, "jobs") });
  assert.deepEqual(stages.filter(({ phase }) => phase === "review").map(({ title }) => title).sort(),
    ["review-0", "review-1", "review-2", "review-3"]);
});

test("时间线路由监听忽略 FSEvents 延迟送达的根目录通知，只发布实际改变的任务", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "duoship-watch-events-")));
  const task = createBoardTask(root, { id: "sse-task", title: "SSE" });
  const configDir = path.join(root, ".duoship");
  const artifacts = path.join(configDir, "artifacts");
  const board = path.join(configDir, "board");
  const jobsDir = path.join(root, "controller-jobs");
  fs.mkdirSync(jobsDir);
  const emitted = new Map();
  t.mock.method(fs, "watch", (dir, _options, onChange) => {
    const watcher = new EventEmitter();
    watcher.close = () => emitted.delete(dir);
    emitted.set(dir, { onChange, watcher });
    return watcher;
  });
  const ui = createUiServer({ projectRoot: root, jobsDir });
  const { socket, text } = openHttpStream(ui.server, "/api/events", { keepOpen: true });
  t.after(async () => {
    socket.destroy();
    await ui.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await until(() => text().includes('"type":"connected"'));

  // 连接后才送达，但这些通知指向服务启动前已存在的内容。
  const artifactWatcher = emitted.get(artifacts);
  artifactWatcher.onChange("rename", "artifacts");
  emitted.get(board).onChange("change", "tasks");
  artifactWatcher.onChange("change", `${task.id}/timeline.json`);
  for (const name of ["_baselines", " invalid ", "UPPERCASE"]) fs.mkdirSync(path.join(artifacts, name));
  writeJson(path.join(artifacts, "metadata.json"), { version: 1 });
  appendTimelineEvent(root, task.id, { stageId: "plan" }, "Changed after connection");
  artifactWatcher.onChange("change", null);

  await until(() => sseEvents(text()).some(({ type }) => type === "timeline_delta"));
  assert.deepEqual(sseEvents(text()).map(({ type, taskIds }) => [type, taskIds]), [["timeline_delta", [task.id]]]);

  artifactWatcher.watcher.emit("error", new Error("Directory watcher unavailable"));
  fs.rmSync(path.join(artifacts, task.id), { recursive: true });
  await until(() => sseEvents(text()).length >= 2);
  assert.deepEqual(sseEvents(text()).at(-1).taskIds, [task.id]);
});

test("时间线 GET/POST、返工记录及按目录拆分的 SSE", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "duoship-timeline-http-"));
  const task = createBoardTask(root, { id: "sse-task", title: "SSE", status: "needs_human" });
  const jobsDir = path.join(root, "controller-jobs");
  let ui;
  try {
    ui = await startUiServer({ projectRoot: root, jobsDir, port: 0 });
  } catch (error) {
    if (!["EPERM", "EACCES"].includes(error.code)) throw error;
    t.diagnostic(`回环端口受限（${error.code}），使用内存双工流验证 SSE。`);
    ui = createUiServer({ projectRoot: root, jobsDir });
  }
  let output = "";
  const base = ui.port && `http://127.0.0.1:${ui.port}`;
  const { socket, text } = base ? {
    socket: http.get(`${base}/api/events`, (response) => {
      assert.equal(response.statusCode, 200);
      response.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    }),
    text: () => output,
  } : openHttpStream(ui.server, "/api/events", { keepOpen: true });
  t.after(async () => {
    socket.destroy();
    await ui.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await until(() => text().includes('"type":"connected"'));
  const eventsSince = (index) => sseEvents(text()).slice(index);
  const endpoint = `/api/tasks/${task.id}/timeline`;
  const request = (url, method = "GET", body, headers) => {
    const options = { method, headers, body: body && JSON.stringify(body) };
    return base ? fetch(base + url, options) : memoryHttp(ui.server, url, options);
  };

  const jobFile = path.join(jobsDir, "job-a.json");
  const beforeJob = sseEvents(text()).length;
  writeJson(jobFile, { jobId: "job-a", taskId: task.id, status: "running", stagePhase: "coding",
    tailEvents: ["step 1"], createdAt: new Date().toISOString() });
  await until(() => eventsSince(beforeJob).some(({ type }) => type === "job_delta"));
  assert.deepEqual(eventsSince(beforeJob).map(({ type, taskIds }) => [type, taskIds]), [["job_delta", [task.id]]]);

  const beforeStage = sseEvents(text()).length;
  const stored = await request(`/api/tasks/${task.id.toUpperCase()}/timeline`, "POST", {
    phase: "review", status: "running", title: "Check the patch",
  });
  assert.equal(stored.status, 200);
  const stage = await stored.json();
  const event = await request(endpoint, "POST", { stageId: stage.id, event: "Read changed files" });
  assert.equal(event.status, 200);
  await until(() => eventsSince(beforeStage).some(({ type }) => type === "timeline_delta"));
  assert.ok(eventsSince(beforeStage).every(({ type, taskIds }) =>
    type === "timeline_delta" && taskIds?.length === 1 && taskIds[0] === task.id));

  const beforeArtifact = sseEvents(text()).length;
  const artifactPath = path.join(root, ".duoship", "artifacts");
  const otherTask = path.join(artifactPath, "separate-task");
  fs.mkdirSync(otherTask);
  fs.writeFileSync(path.join(otherTask, "sample.html"), "<h1>Fixture</h1>");
  await until(() => eventsSince(beforeArtifact).some(({ type, taskIds }) =>
    type === "timeline_delta" && taskIds?.includes("separate-task")));
  assert.ok(eventsSince(beforeArtifact).filter(({ type }) => type === "timeline_delta")
    .every(({ taskIds }) => taskIds?.every((id) => [task.id, "separate-task"].includes(id))));
  fs.writeFileSync(path.join(artifactPath, task.id, "sample.html"), "<h1>Fixture</h1>");
  const artifact = await request(`/api/artifacts/${task.id}/sample.html`);
  if (base) assert.match(artifact.headers.get("Content-Security-Policy"), /^sandbox/);
  else assert.match(artifact.raw, /Content-Security-Policy: sandbox/);
  const before = await request(endpoint);
  assert.equal(before.status, 200);
  assert.deepEqual((await before.json()).stages.map(({ phase }) => phase), ["plan", "coding", "review"]);

  const origin = await request(endpoint, "POST", { phase: "land" }, { Origin: "http://example.invalid" });
  assert.equal(origin.status, 403);
  // 使用可保留原始 Host 的连接测试拒绝规则，fetch 会替换该请求头。
  assert.equal((await memoryHttp(ui.server, endpoint, { headers: { Host: "example.invalid" } })).status, 403);
  assert.equal((await memoryHttp(ui.server, endpoint, { headers: { Host: "dev-mac.demo-tailnet.ts.net" } })).status, 200);
  assert.equal((await memoryHttp(ui.server, endpoint, {
    method: "POST",
    headers: { Host: "dev-mac.demo-tailnet.ts.net", Origin: "https://evil.invalid" },
    body: JSON.stringify({ phase: "land" }),
  })).status, 403);
  assert.equal((await request("/api/tasks/%2e%2e%2fescaped/timeline")).status, 400);

  const beforeRework = sseEvents(text()).length;
  const rework = await request(`/api/tasks/${task.id}/rework`, "POST", { note: "Check keyboard navigation", lang: "zh-CN" });
  assert.equal(rework.status, 200);
  assert.equal((await rework.json()).task.status, "coding");
  await until(() => eventsSince(beforeRework).some(({ type }) => type === "board_changed"));
  const persisted = await (await request(endpoint)).json();
  assert.equal(persisted.stages.at(-1).events[0].text, "Check keyboard navigation");
  assert.equal(persisted.stages.filter(({ phase }) => phase === "review").length, 2);

  const checkpoint = sseEvents(text()).length;
  writeJson(path.join(root, ".duoship", "qa-matrix.json"), { version: 1, targets: [] });
  await until(() => eventsSince(checkpoint).some(({ type }) => type === "board_changed"));
});

function artifactFixture(t) {
  const root = fs.mkdtempSync(path.join(testRoot, "artifact-"));
  const previous = process.env.DUOSHIP_HOME;
  process.env.DUOSHIP_HOME = path.join(root, "home");
  t.after(() => { process.env.DUOSHIP_HOME = previous; });
  const project = path.join(root, "project");
  fs.mkdirSync(project);
  return { root, project, home: process.env.DUOSHIP_HOME };
}

function jsonRequest(server, pathname, method, data, headers = {}) {
  return memoryHttp(server, pathname, {
    method, headers: { "Content-Type": "application/json", ...headers },
    body: data === undefined ? "" : JSON.stringify(data),
  });
}

test("项目注册表、CLI 与工作台热切换共用状态，SSE 保留连接并重建监听", async (t) => {
  const { root, project, home } = artifactFixture(t);
  const second = path.join(root, "second");
  fs.mkdirSync(second);
  const first = registerProject(project, { name: "First", activate: true });
  assert.equal(registerProject(path.join(project, "."), { name: "First" }).id, first.id);
  assert.equal(loadProjectRegistry().projects.length, 1);
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [CLI_BIN, "project", ...args], { encoding: "utf8", cwd: project });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const other = cli("add", second, "--name", "Second");
  assert.equal(cli("use", second).id, other.id);
  assert.equal(cli("list").activeId, other.id);
  assert.equal(useProject(first.id).path, project);
  assert.equal(fs.readdirSync(home).includes("projects.json"), true);
  assert.equal(fs.readdirSync(home).some((name) => name.endsWith(".tmp")), false);
  createBoardTask(project, { id: "same-id", title: "First workspace" });
  createBoardTask(second, { id: "same-id", title: "Second workspace" });
  const callbacks = new Map();
  t.mock.method(fs, "watch", (dir, _options, change) => {
    const watcher = new EventEmitter();
    callbacks.set(dir, change);
    watcher.close = () => callbacks.delete(dir);
    return watcher;
  });
  for (const [i, dir] of [project, second].entries()) {
    writeJson(path.join(home, "controller-jobs", `job-${i}.json`), {
      jobId: `job-${i}`, taskId: "same-id", projectRoot: dir, status: "running", lastMessage: `job ${i}`,
    });
  }
  const ui = createUiServer({ projectRoot: project });
  const sse = openHttpStream(ui.server, "/api/events", { keepOpen: true });
  t.after(async () => {
    sse.socket.destroy();
    await ui.stop();
  });
  await until(() => sse.text().includes('"type":"connected"'));
  assert.equal((await (await memoryHttp(ui.server, "/api/state?summary=1")).json()).tasks[0].title, "First workspace");
  const switched = await jsonRequest(ui.server, "/api/projects/active", "PUT", { id: other.id });
  assert.equal(switched.status, 200);
  assert.equal((await switched.json()).activeProjectRoot, second);
  assert.deepEqual(sseEvents(sse.text()).map(({ type, projectId }) => [type, projectId]), [["board_changed", other.id]]);
  assert.equal(callbacks.has(path.join(project, ".duoship", "board")), false);
  assert.equal(callbacks.has(path.join(second, ".duoship", "board")), true);
  const secondState = await (await memoryHttp(ui.server, "/api/state?summary=1")).json();
  assert.equal(secondState.tasks[0].title, "Second workspace");
  assert.deepEqual(secondState.liveJobs.map(({ jobId }) => jobId), ["job-1"]);
  const secondTimeline = await (await memoryHttp(ui.server, "/api/tasks/same-id/timeline")).json();
  assert.deepEqual(secondTimeline.stages.filter(({ jobId }) => jobId).map(({ jobId }) => jobId), ["job-1"]);
  const stale = await jsonRequest(ui.server, "/api/tasks/same-id", "PATCH", { title: "Stale request" }, { "X-DuoShip-Project": first.id });
  assert.equal(stale.status, 409);
  const cross = await jsonRequest(ui.server, "/api/projects", "POST", { path: project }, { Origin: "https://example.invalid" });
  assert.equal(cross.status, 403);
  const third = path.join(root, "third");
  fs.mkdirSync(third);
  const added = await jsonRequest(ui.server, "/api/projects", "POST", { path: third, autoInit: true, activate: true, name: "Third" });
  assert.equal(added.status, 201);
  assert.equal(loadProjectConfig(third).name, "Third");
  const thirdId = (await added.json()).activeId;
  assert.equal((await jsonRequest(ui.server, `/api/projects/${thirdId}`, "DELETE")).status, 200);
  assert.ok(fs.existsSync(path.join(third, ".duoship", "project.json")));
  assert.equal((await jsonRequest(ui.server, `/api/projects/${first.id}`, "DELETE")).status, 200);
  assert.equal((await jsonRequest(ui.server, `/api/projects/${other.id}`, "DELETE")).status, 400);
});

test("演示工作台打开时不注册文件夹，两个示例项目各有独立任务", async (t) => {
  const { project, home } = artifactFixture(t);
  const ui = createUiServer({ projectRoot: project, demo: true });
  t.after(() => ui.stop());
  assert.deepEqual(await (await memoryHttp(ui.server, "/api/state")).json(), { demo: true });
  assert.equal((await jsonRequest(ui.server, "/api/projects", "POST", { path: project, autoInit: true })).status, 404);
  assert.equal(fs.existsSync(home), false);
  assert.equal(fs.existsSync(path.join(project, ".duoship")), false);
  const { createDemoWorkspaces } = await import("../src/ui/public/demo-data.js");
  const { projects, bundles } = createDemoWorkspaces();
  assert.equal(projects.length, 2);
  const content = bundles.get("demo-content");
  assert.equal(content.tasks.filter((task) => task.taskKind === "artifact").length, 2);
  const { items } = content.deliverables["demo-desk-light"].manifest;
  assert.equal(Buffer.from(items[0].url.split(",")[1], "base64").toString("ascii", 4, 8), "ftyp");
  assert.equal(Buffer.from(items[1].url.split(",")[1], "base64").toString("ascii", 0, 4), "RIFF");
  assert.notEqual(items[1].url, items[2].url);
  assert.equal(content.deliverables["demo-desk-cards"].manifest.items.filter(({ kind }) => kind === "image").length, 4);
});

test("看板扩展字段排除原型属性，保留普通字段", () => {
  const root = fs.mkdtempSync(path.join(testRoot, "board-extension-"));
  const keys = ["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__defineGetter__"];
  const extensions = Object.fromEntries(keys.map((key) => [key, "invalid"]));
  const task = createBoardTask(root, { id: "extension-case", ...extensions, flowId: "fast-solo" });
  updateBoardTask(root, task.id, { ...extensions, flowId: "cross-review" });
  const saved = getBoardTask(root, task.id);
  assert.equal(saved.flowId, "cross-review");
  const exported = fs.readFileSync(task.filePath, "utf8").split("\n");
  const original = ["---", ...keys.map((key) => `${key}: "invalid"`), 'flowId: "imported"', "---", ""].join("\n");
  const imported = normalizeImportedTask(original, task.id).split("\n");
  assert.ok(imported.includes('flowId: "imported"'));
  for (const key of keys) {
    assert.equal(Object.hasOwn(saved, key), false, key);
    assert.equal(exported.some((line) => line.startsWith(key + ":")), false, key);
    assert.equal(imported.some((line) => line.startsWith(key + ":")), false, key);
  }
});

test("内容产物看板在无 Git 目录中创建、编辑、归档和恢复", (t) => {
  const { root, project } = artifactFixture(t);
  const task = createBoardTask(project, {
    id: "artifact-board", taskKind: "artifact", title: "Sample", repos: ["repo"], worktreeDir: "ignored", maxReviewRounds: 50,
  });
  assert.equal(task.taskKind, "artifact");
  assert.equal(task.artifactDir, ".duoship/artifacts/artifact-board/deliverables");
  assert.deepEqual(task.repos, []);
  assert.equal(task.worktreeDir, "");
  assert.equal(task.maxReviewRounds, 2);
  assert.throws(() => createTaskWorkspace(project, { taskId: task.id }), /artifact folder/);
  assert.throws(() => updateBoardTask(project, task.id, { status: "shipped" }), /delivery operation/);
  assert.throws(() => updateBoardTask(project, task.id, { taskKind: "code" }), /cannot be changed/);
  assert.throws(() => updateBoardTask(project, task.id, { artifactDir: root }), /project subfolder/);
  const link = path.join(project, "link");
  fs.symlinkSync(root, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => updateBoardTask(project, task.id, { artifactDir: "link/files" }), /symbolic link/);
  assert.throws(() => updateBoardTask(project, task.id, { deliveryHook: "no-such-hook" }), /not declared/);
  updateBoardTask(project, task.id, { artifactDir: "output/media" });
  assert.equal(listBoardTasks(project)[0].artifactDir, "output/media");
  archiveBoardTask(project, task.id);
  assert.equal(listArchivedTasks(project)[0].taskKind, "artifact");
  assert.equal(restoreBoardTask(project, task.id).artifactDir, "output/media");
  assert.equal(createBoardTask(project, { id: "old-code", title: "Code" }).taskKind, "code");
});

test("产物清单真实计算 SHA-256，顺序、文案或文件变更阻断旧盲审", async (t) => {
  const { root, project } = artifactFixture(t);
  const task = createBoardTask(project, { id: "hash-review", taskKind: "artifact" });
  const dir = resolveArtifactDir(project, task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "clip.mp4"), "sample-media");
  const items = [{ id: "clip", kind: "video", path: "clip.mp4", durationSec: 8 },
    { id: "copy", kind: "copy", title: "Sample", text: "Original copy", tags: ["topic"] }];
  const manifest = registerDeliverables(dir, task.id, items);
  assert.equal(manifest.items[0].sha256, createHash("sha256").update("sample-media").digest("hex"));
  assert.equal(manifest.items[0].bytes, 12);
  assert.equal(computeManifestDigest({ ...manifest, updatedAt: "elsewhere" }), manifest.manifestSha256);
  assert.notEqual(computeManifestDigest({ ...manifest, items: manifest.items.toReversed() }), manifest.manifestSha256);
  assert.deepEqual(verifyDeliverablesIntegrity(dir, task.id), loadDeliverables(dir, task.id));
  assert.throws(() => deliverArtifact(project, task.id), /Review-First/);
  assert.throws(() => recordReviewVerdict(project, task.id, { manifestSha256: "0".repeat(64) }), /changed during review/);
  assert.equal(recordReviewVerdict(project, task.id, { manifestSha256: manifest.manifestSha256 }).manifestSha256, manifest.manifestSha256);
  const symlink = path.join(dir, "link.mp4");
  fs.writeFileSync(path.join(root, "outside.mp4"), "outside");
  fs.symlinkSync(path.join(root, "outside.mp4"), symlink);
  assert.throws(() => registerDeliverables(dir, task.id, [{ id: "link", kind: "video", path: "link.mp4" }]), /symbolic link/);
  assert.throws(() => registerDeliverables(dir, task.id, [{ id: "bad", kind: "video", path: "../outside.mp4" }]), /unsafe/i);
  fs.writeFileSync(path.join(dir, "clip.mp4"), "tampered-med");
  assert.throws(() => deliverArtifact(project, task.id, { skipReviewGate: true }), /SHA-256 mismatch/);
  fs.writeFileSync(path.join(dir, "clip.mp4"), "sample-media");
  const altered = structuredClone(manifest);
  altered.items[1].text = "Modified without registration";
  writeJson(path.join(dir, "deliverables.json"), altered);
  assert.throws(() => loadDeliverables(dir, task.id), /manifest SHA-256 mismatch/);
  const newManifest = registerDeliverables(dir, task.id, [items[0], { ...items[1], text: "Registered revision" }]);
  assert.notEqual(manifest.manifestSha256, newManifest.manifestSha256);
  assert.throws(() => deliverArtifact(project, task.id), /Review-First/);
  recordReviewVerdict(project, task.id);
  assert.equal(deliverArtifact(project, task.id).task.status, "shipped");
  assert.equal(buildTaskTimeline(project, task.id).stages.at(-1).titleZh, "交付完成");
});

test("两条媒体路由流式响应 Range、HEAD、416 并拒绝越界和未登记文件", async (t) => {
  const { project } = artifactFixture(t);
  const task = createBoardTask(project, { id: "stream-media", taskKind: "artifact", artifactDir: "output/files" });
  const dir = resolveArtifactDir(project, task);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "clip.mp4"), "0123456789");
  fs.writeFileSync(path.join(dir, "notes.txt"), "private notes");
  const legacyDir = path.join(project, ".duoship", "artifacts", task.id);
  fs.writeFileSync(path.join(legacyDir, "clip.m4a"), "0123456789");
  fs.writeFileSync(path.join(project, "outside.txt"), "outside");
  fs.symlinkSync(path.join(project, "outside.txt"), path.join(legacyDir, "link.txt"));
  const ui = createUiServer({ projectRoot: project });
  t.after(() => ui.stop());
  const base = `/api/tasks/${task.id}/deliverables`;
  assert.equal((await jsonRequest(ui.server, base, "POST", { items: [{ id: "clip", kind: "video", path: "clip.mp4" }] })).status, 201);
  assert.equal((await (await memoryHttp(ui.server, `${base}?verify=1`)).json()).verified, true);
  for (const [url, mime] of [[`${base}/file/clip.mp4`, "video/mp4"], [`/api/artifacts/${task.id}/clip.m4a`, "audio/mp4"]]) {
    for (const [range, contentRange, body] of [
      ["bytes=2-4", "2-4", "234"], ["bytes=6-", "6-9", "6789"], ["bytes=-2", "8-9", "89"],
      ["bytes=8-999", "8-9", "89"], ["bytes=-999", "0-9", "0123456789"],
    ]) {
      const partial = await memoryHttp(ui.server, url, { headers: { Range: range } });
      assert.equal(partial.status, 206);
      assert.match(partial.raw, new RegExp(`Content-Range: bytes ${contentRange}/10`));
      assert.match(partial.raw, /Accept-Ranges: bytes/);
      assert.equal(partial.raw.split("\r\n\r\n")[1], body);
    }
    for (const range of ["bytes=90-", "bytes=-0", "bytes=9-2", "bytes=0-1,3-4", "invalid"]) {
      const response = await memoryHttp(ui.server, url, { headers: { Range: range } });
      assert.equal(response.status, 416);
      assert.match(response.raw, /Content-Range: bytes \*\/10/);
    }
    const head = await memoryHttp(ui.server, url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.ok(head.raw.includes(`Content-Type: ${mime}`));
    assert.match(head.raw, /Content-Length: 10/);
    assert.equal(head.raw.split("\r\n\r\n")[1], "");
    const rangeHead = await memoryHttp(ui.server, url, { method: "HEAD", headers: { Range: "bytes=2-4" } });
    assert.equal(rangeHead.status, 206);
    assert.match(rangeHead.raw, /Content-Length: 3/);
    assert.equal(rangeHead.raw.split("\r\n\r\n")[1], "");
  }
  assert.equal((await memoryHttp(ui.server, `${base}/file/notes.txt`)).status, 404);
  assert.equal((await memoryHttp(ui.server, `/api/artifacts/${task.id}/link.txt`)).status, 404);
  assert.equal((await memoryHttp(ui.server, "/api/artifacts/%2e%2e%2fproject.json")).status, 404);
});

test("声明式交付钩子保留字面参数并拒绝任意命令，失败可重试", async (t) => {
  const { project } = artifactFixture(t);
  const literal = "literal ; touch unwanted-file";
  writeJson(path.join(project, ".duoship", "project.json"), { deliveryHooks: {
    proof: {
      label: "Ship", labelZh: "交付", command: process.execPath,
      args: ["-e", "require('node:fs').writeFileSync('hook-output.json', JSON.stringify(process.argv.slice(1)))",
        "{artifactDir}", "{manifestPath}", "{taskId}", literal],
    },
    unavailable: { command: "duoship-test-nonexistent-executable", args: [] },
  } });
  const task = createBoardTask(project, { id: "hook-task", taskKind: "artifact", deliveryHook: "proof" });
  const dir = resolveArtifactDir(project, task);
  registerDeliverables(dir, task.id, [{ id: "copy", kind: "copy", text: "Ready" }]);
  recordReviewVerdict(project, task.id);
  const ui = createUiServer({ projectRoot: project });
  t.after(() => ui.stop());
  const url = `/api/tasks/${task.id}/deliver`;
  assert.equal((await jsonRequest(ui.server, url, "POST", { hookId: "proof; touch unwanted-file" })).status, 400);
  assert.equal((await jsonRequest(ui.server, url, "POST", { hookId: "unavailable" })).status, 400);
  assert.equal(getBoardTask(project, task.id).status, "needs_human");
  const shipped = await jsonRequest(ui.server, url, "POST", { command: "ignored", args: ["ignored"], lang: "zh-CN" });
  assert.equal(shipped.status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, "hook-output.json"), "utf8")),
    [dir, path.join(dir, "deliverables.json"), task.id, literal]);
  assert.equal(fs.existsSync(path.join(project, "unwanted-file")), false);
  assert.equal((await (await jsonRequest(ui.server, url, "POST", { mode: "hook" })).json()).alreadyShipped, true);
  const direct = createBoardTask(project, { id: "mark-task", taskKind: "artifact", deliveryHook: "unavailable" });
  registerDeliverables(resolveArtifactDir(project, direct), direct.id, [{ id: "text", kind: "markdown", text: "Ready" }]);
  recordReviewVerdict(project, direct.id);
  assert.equal((await jsonRequest(ui.server, `/api/tasks/${direct.id}/deliver`, "POST", { mode: "mark_shipped" })).status, 200);
});

test("时间点和产物 ID 进入返工事件与提示，第二轮失败进入人工处理", async (t) => {
  const { project } = artifactFixture(t);
  const task = createBoardTask(project, { id: "timecode-rework", taskKind: "artifact" });
  const dir = resolveArtifactDir(project, task);
  registerDeliverables(dir, task.id, [{ id: "notes", kind: "copy", text: "Script" }]);
  recordReviewVerdict(project, task.id);
  const ui = createUiServer({ projectRoot: project });
  t.after(() => ui.stop());
  const url = `/api/tasks/${task.id}/rework`;
  const note = { note: "停顿太长", timecode: "0:06", itemId: "notes", lang: "zh-CN" };
  assert.equal((await jsonRequest(ui.server, url, "POST", { ...note, timecode: "0:78" })).status, 400);
  assert.equal((await jsonRequest(ui.server, url, "POST", { ...note, itemId: "missing" })).status, 400);
  const requested = await jsonRequest(ui.server, url, "POST", note);
  assert.equal(requested.status, 200);
  assert.match((await requested.json()).reworkPrompt, /\[0:06\] \[notes\] 停顿太长/);
  const event = buildTaskTimeline(project, task.id).stages.find(({ id }) => id === "revision-1").events[0];
  assert.deepEqual([event.timecode, event.itemId], ["0:06", "notes"]);
  assert.throws(() => deliverArtifact(project, task.id), /Review-First/);
  assert.equal(recordReviewVerdict(project, task.id, { verdict: "FAIL" }).verdict, "FAIL");
  assert.equal((await jsonRequest(ui.server, url, "POST", note)).status, 200);
  assert.equal(recordReviewVerdict(project, task.id, { verdict: "FAIL" }).verdict, "ESCALATE");
  assert.equal(getBoardTask(project, task.id).status, "needs_human");
  assert.equal((await jsonRequest(ui.server, url, "POST", note)).status, 409);
});

test("Peer Mesh 通过认证拉取无 Git 远端采集，只安装整批哈希校验通过的文件", async (t) => {
  const { root, project, home } = artifactFixture(t);
  const remote = path.join(root, "remote");
  fs.mkdirSync(remote);
  const id = "remote-capture";
  const local = createBoardTask(project, { id, taskKind: "artifact" });
  const peerTask = createBoardTask(remote, { id, taskKind: "artifact" });
  const source = resolveArtifactDir(remote, peerTask);
  const dest = resolveArtifactDir(project, local);
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "take.wav"), "test-audio");
  fs.writeFileSync(path.join(source, "unlisted.wav"), "off limits");
  const sourceManifest = registerDeliverables(source, id, [{ id: "audio", kind: "audio", path: "take.wav" }]);
  const token = createHash("sha256").update(id).digest("hex");
  const peer = createPeerNodeServer({ projectRoot: remote, token, stateDir: path.join(root, "peer-state") });
  const fromPeer = (file, headers) => memoryHttp(peer.server, `/captures/${id}/${file}`, { headers });
  assert.equal((await fromPeer("deliverables.json", {})).status, 401);
  assert.equal((await fromPeer("unlisted.wav", { Authorization: `Bearer ${token}` })).status, 404);
  assert.equal((await fromPeer("%2e%2e%2ftake.wav", { Authorization: `Bearer ${token}` })).status, 400);
  writeJson(path.join(home, "mesh.json"), { peers: { capture: { url: "http://capture.example.invalid", token } } });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const response = await memoryHttp(peer.server, new URL(url).pathname, { headers: options.headers });
    return new Response(response.raw.split("\r\n\r\n")[1], { status: response.status });
  });
  const client = createMeshClient(project);
  await assert.rejects(() => client.pullRemoteCapture("capture", id, root), /task artifact folder/);
  const registered = await client.pullRemoteCapture("capture", id, dest);
  assert.equal(registered.items[0].sha256, sourceManifest.items[0].sha256);
  assert.equal(fs.readFileSync(path.join(dest, registered.items[0].path), "utf8"), "test-audio");
  assert.equal(verifyDeliverablesIntegrity(dest, id).manifestSha256, registered.manifestSha256);
  fs.writeFileSync(path.join(source, "take.wav"), "bad--audio");
  await assert.rejects(() => client.pullRemoteCapture("capture", id), /SHA-256 mismatch/);
  assert.equal(loadDeliverables(dest, id).manifestSha256, registered.manifestSha256);
  assert.equal(fs.readdirSync(dest).some((name) => name.startsWith(".capture-")), false);
});

test("node init 优先探测覆盖网络和局域网地址，在监听所有网卡时打印可访问地址", (t) => {
  const { root, project, home } = artifactFixture(t);
  const lan = [192, 168, 1, 2].join(".");
  const vpn = [100, 64, 0, 2].join(".");
  assert.equal(detectPeerAddress({ lan: [{ family: 4, address: lan }], vpn: [{ family: "IPv4", address: vpn }] }), vpn);
  assert.equal(detectPeerAddress({ lan: [{ family: 4, address: lan }] }), lan);
  assert.equal(detectPeerAddress({ loop: [{ family: 4, address: "127.0.0.1", internal: true }] }), "127.0.0.1");
  // 测试子进程自己的 LaunchAgent 路径，避免接触实际用户的启动项。
  const setup = `import os from 'node:os'; os.homedir = () => ${JSON.stringify(root)};`;
  const preload = `data:text/javascript;base64,${Buffer.from(setup).toString("base64")}`;
  const result = spawnSync(process.execPath, ["--import", preload, CLI_BIN, "node", "init", "--project-root", project,
    "--name", "fixture-node", "--bind-host", "0.0.0.0"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(home, "mesh.json"), "utf8"));
  const advertised = config.peers["fixture-node"].url;
  assert.equal(new URL(advertised).hostname, detectPeerAddress());
  assert.ok(result.stdout.includes(advertised));
  assert.doesNotMatch(result.stdout, /http:\/\/0\.0\.0\.0:/);
});

test("四种连接模式与旧配置分别使用独立的 peer 列表", async (t) => {
  const { project, home } = artifactFixture(t);
  const entries = {
    self: "controller",
    peers: { previous: { url: "http://legacy.example.invalid", token: "legacy-private-token" } },
    modes: {
      lan: { peers: { lanPeer: { url: "http://192.168.3.2:4590", token: "lan-private-token" } } },
      tailscale: { peers: { vpnPeer: { url: "http://100.64.1.9:4590", token: "vpn-private-token" } } },
    },
  };
  const meshFile = path.join(home, "mesh.json");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, { headers, method }) => {
    calls.push({ url, method, authorization: headers.Authorization });
    return Response.json(url.endsWith("/health") ? {
      busy: true, platform: "fixture", token: headers.Authorization, bridgeToken: "private",
    } : { jobId: "remote", status: "completed" });
  });
  const mesh = createMeshClient(project);
  for (const [mode, id, url, token] of [
    ["legacy", "previous", "http://legacy.example.invalid", "legacy-private-token"],
    ["lan", "lanPeer", "http://192.168.3.2:4590", "lan-private-token"],
    ["tailscale", "vpnPeer", "http://100.64.1.9:4590", "vpn-private-token"],
    ["local", undefined], ["relay", undefined],
  ]) {
    writeJson(meshFile, mode === "legacy" ? entries : { ...entries, mode });
    const result = await mesh.listNodes();
    assert.equal(result.mode, mode);
    assert.deepEqual(result.nodes.map(({ id }) => id), id ? ["controller", id] : ["controller"]);
    assert.equal(result.nodes[0].online, true);
    assert.deepEqual(calls.splice(0), id ? [{
      url: url + "/health", method: "GET", authorization: "Bearer " + token,
    }] : []);
    assert.doesNotMatch(JSON.stringify(result), /private-token|bridgeToken/);
    if (mode === "relay") assert.equal(result.transport.code, "relay_config");
  }

  writeJson(meshFile, { ...entries, mode: "lan" });
  const job = await mesh.startJob({ target: "lanPeer", prompt: "QA", waitSeconds: 0 });
  assert.deepEqual(calls.splice(0).map(({ url }) => url), ["http://192.168.3.2:4590/jobs"]);
  await assert.rejects(mesh.startJob({ target: "vpnPeer", prompt: "QA" }), /not configured/);
  writeJson(meshFile, { ...entries, mode: "tailscale" });
  await assert.rejects(mesh.getSnapshot(job.jobId), /different connection mode/);
  writeJson(meshFile, { ...entries, mode: "local" });
  await assert.rejects(mesh.startJob({ target: "lanPeer", prompt: "QA" }), /Local-only mode/);
  await assert.rejects(mesh.pullRemoteArtifacts("lanPeer", "sample-task", "remote"), /Local-only mode/);
  await assert.rejects(mesh.pullRemoteCapture("lanPeer", "sample-task"), /Local-only mode/);
  assert.deepEqual(calls, []);
  const originalMode = process.env.DUOSHIP_CONNECTION_MODE;
  process.env.DUOSHIP_CONNECTION_MODE = "lan";
  const currentUi = createUiServer({ projectRoot: project });
  const overrideUi = createUiServer({ projectRoot: project, mode: "local" });
  try {
    const discovered = await (await memoryHttp(currentUi.server, "/api/nodes")).json();
    assert.equal(discovered.mode, "lan");
    assert.deepEqual(discovered.nodes.map(({ id }) => id), ["controller", "lanPeer"]);
    assert.equal((await (await memoryHttp(overrideUi.server, "/api/nodes")).json()).mode, "local");
  } finally {
    await Promise.all([currentUi.stop(), overrideUi.stop()]);
    if (originalMode === undefined) delete process.env.DUOSHIP_CONNECTION_MODE;
    else process.env.DUOSHIP_CONNECTION_MODE = originalMode;
  }
});

test("mode show 和 set 保留其余模式设置，并支持环境覆盖", (t) => {
  const { project, home } = artifactFixture(t);
  const file = path.join(home, "mesh.json");
  const saved = { self: "controller", peers: { legacy: { url: "http://legacy.invalid" } },
    modes: { lan: { peers: { lan: { url: "http://lan.invalid" } } }, tailscale: { peers: {} } } };
  writeJson(file, saved);
  const cli = (args, env = {}) => spawnSync(process.execPath, [CLI_BIN, "mode", ...args], {
    cwd: project, encoding: "utf8", env: { ...process.env, ...env },
  });
  assert.equal(cli(["show"]).stdout.trim(), "legacy");
  for (const mode of ["local", "lan", "tailscale", "relay"]) {
    assert.equal(cli(["set", mode]).status, 0);
    assert.equal(cli([]).stdout.trim(), mode);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { ...saved, mode });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(cli(["show"], { DUOSHIP_CONNECTION_MODE: "lan" }).stdout.trim(), "lan");
  assert.equal(cli(["set", "auto"]).status, 1);
  assert.equal(cli(["show"]).stdout.trim(), "relay");
});

test("设备健康检查忽略非数组字段并过滤无效标签和虚拟机名称", async (t) => {
  const { project, home } = artifactFixture(t);
  writeJson(path.join(home, "mesh.json"), { modes: { lan: { peers: {
    peer: { url: "http://peer.invalid", tags: ["configured"] },
  } } } });
  let health = { tags: "bad-tags", vms: { name: "bad-vm" } };
  t.mock.method(globalThis, "fetch", async () => Response.json(health));
  const mesh = createMeshClient(project, { mode: "lan" });
  const lists = async () => {
    const { tags, vms, online } = (await mesh.listNodes()).nodes[1];
    assert.equal(online, true);
    return { tags, vms };
  };
  assert.deepEqual(await lists(), { tags: ["configured"], vms: [] });
  health = { tags: ["qa", true, { name: "bad-tag" }], vms: [null, "Windows", 42] };
  assert.deepEqual(await lists(), { tags: ["qa"], vms: ["Windows"] });
});

test("中继的作业与文件操作拒绝空 peer ID，不发送发现请求", async (t) => {
  const { project } = artifactFixture(t);
  createBoardTask(project, { id: "sample-capture", title: "Capture", taskKind: "artifact" });
  t.mock.method(http, "request", () => assert.fail("Invalid peer IDs must not reach the relay"));
  const relayConfig = { relay: "http://127.0.0.1:1", bridgeToken: "fixture-bridge-token-at-least-24" };
  const mesh = createMeshClient(project, { mode: "relay", relayConfig });
  const calls = [
    () => mesh.pullRemoteCapture(null, "sample-capture"),
    () => mesh.pullRemoteArtifacts(null, "sample-task", "target"),
    () => mesh.startJob({ target: null }),
  ];
  const results = await Promise.allSettled(calls.map((call) => call()));
  for (const result of results) {
    assert.equal(result.status, "rejected");
    assert.match(result.reason.message, /Invalid relay peer ID/);
  }
  assert.equal(http.request.mock.callCount(), 0);
});

test("peer 节点监听未带方括号的 IPv6 地址", async (t) => {
  const { project } = artifactFixture(t);
  const node = createPeerNodeServer({ host: "[fd00::10]", token: "fixture-node-token-at-least-24", projectRoot: project });
  t.mock.method(node.server, "listen", (_port, host, ready) => {
    assert.equal(host, "fd00::10");
    ready();
  });
  assert.deepEqual(await node.start(), { host: "fd00::10", port: 4590 });
});

test("node init 仅探测所选网段，中继初始化和启动只使用回环", (t) => {
  const { root, project, home } = artifactFixture(t);
  const lan = { family: 4, address: "172.31.0.10" };
  const vpn = { family: "IPv4", address: "100.127.0.2" };
  const pub = { family: "IPv4", address: "203.0.113.5" };
  const interfaces = { device: [pub, vpn, lan] };
  assert.equal(detectPeerAddress(interfaces, "lan"), lan.address);
  assert.equal(detectPeerAddress(interfaces, "tailscale"), vpn.address);
  assert.equal(detectPeerAddress(interfaces, "relay"), "127.0.0.1");
  assert.equal(detectPeerAddress(interfaces, "local"), "127.0.0.1");
  assert.throws(() => detectPeerAddress({ device: [pub, vpn] }, "lan"), /No private LAN/);
  assert.throws(() => detectPeerAddress({ device: [pub, lan] }, "tailscale"), /No Tailscale/);
  assert.throws(() => detectPeerAddress({ device: [{ family: 4, address: "172.32.0.2" }] }, "lan"), /No private LAN/);
  assert.throws(() => detectPeerAddress({ device: [{ family: 4, address: "100.128.0.2" }] }, "tailscale"), /No Tailscale/);
  const meshFile = path.join(home, "mesh.json");
  const readMesh = () => JSON.parse(fs.readFileSync(meshFile, "utf8"));
  const cli = (args, network, input) => {
    const probe = network ? `() => (${JSON.stringify(network)})` : '() => { throw new Error("unexpected network probe"); }';
    const setup = `import os from "node:os"; os.homedir = () => ${JSON.stringify(root)}; os.networkInterfaces = ${probe};`;
    const preload = `data:text/javascript;base64,${Buffer.from(setup).toString("base64")}`;
    return spawnSync(process.execPath, ["--import", preload, CLI_BIN, ...args, "--project-root", project], {
      input, encoding: "utf8",
    });
  };
  for (const [mode, ip] of [["lan", lan.address], ["tailscale", vpn.address]]) {
    const outcome = cli(["node", "init", "--mode", mode, "--name", mode + "-fixture"], interfaces);
    assert.equal(outcome.status, 0, outcome.stderr);
    assert.equal(readMesh().mode, mode);
    assert.equal(new URL(readMesh().modes[mode].peers[mode + "-fixture"].url).hostname, ip);
    assert.match(outcome.stdout, new RegExp("modes\\." + mode + "\\.peers"));
    const mismatch = cli(["node", "init", "--mode", mode], { device: [mode === "lan" ? vpn : lan] });
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, mode === "lan" ? /No private LAN/ : /No Tailscale/);
  }
  const explicit = cli(["node", "init", "--mode", "lan", "--bind-host", "192.168.100.25", "--name", "lan-explicit"]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(new URL(readMesh().modes.lan.peers["lan-explicit"].url).hostname, "192.168.100.25");

  const token = createHash("sha256").update(root).digest("hex");
  const relayOptions = ["--mode", "relay", "--relay", "https://relay.example.invalid/duoship", "--peer-id", "relay-fixture", "--peer-token-stdin"];
  const rejected = cli(["node", "init", ...relayOptions, "--bind-host", "0.0.0.0"], null, token + "\n");
  assert.match(rejected.stderr, /loopback/);
  const outcome = cli(["node", "init", ...relayOptions], null, token + "\n");
  assert.equal(outcome.status, 0, outcome.stderr);
  const file = path.join(home, "relay-peer.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    relay: "https://relay.example.invalid/duoship", peerId: "relay-fixture", peerToken: token,
  });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!(outcome.stdout + outcome.stderr).includes(token));
  assert.doesNotMatch(outcome.stdout + outcome.stderr, /Tailscale|LAN/i);
  assert.equal(readMesh().mode, "relay");
  assert.ok(readMesh().modes.lan.peers["lan-fixture"]);
  assert.ok(readMesh().modes.tailscale.peers["tailscale-fixture"]);

  const launchers = path.join(home, "launchers");
  const launcher = path.join(launchers, process.platform === "darwin"
    ? fs.readdirSync(launchers).find((name) => /^io\.duoship\.node-.*\.plist$/.test(name))
    : process.platform === "win32" ? "start-duoship-node.ps1" : "duoship-node.service");
  assert.equal(fs.existsSync(path.join(root, "Library", "LaunchAgents")), false);
  const script = fs.readFileSync(launcher, "utf8");
  assert.match(script, /--mode[\s\S]*relay/);
  assert.match(script, /--port[\s\S]*0/);
  assert.ok(!script.includes(token));
  assert.match(cli(["node", "start", "--mode", "relay", "--host", "192.168.100.25"]).stderr, /loopback/);
  assert.throws(() => createPeerNodeServer({ mode: "relay", host: "0.0.0.0", token }), /loopback/);
  for (const flags of [["--mode", "relay"], ["--relay", "https://relay.example.invalid"], ["--relay-config"]]) {
    const ui = cli(["ui", "--host", "0.0.0.0", ...flags]);
    assert.equal(ui.status, 1);
    assert.match(ui.stderr, /relay mode must listen on loopback/);
  }
});

test("Devices 在中英文和两种界面密度下显示独立模式及对应恢复提示", async () => {
  for (const locale of ["en-US", "zh-CN"]) {
    for (const dev of [false, true]) {
      for (const mode of ["local", "lan", "tailscale", "relay"]) {
        const badge = {};
        const grid = {};
        const self = { id: "controller", self: true, online: true };
        let payload = { mode, nodes: [self] };
        const labels = DICT[locale];
        const { renderNodesView } = createWorkbenchControls({
          state: {}, $: (id) => id === "nodes-grid" ? grid : id === "nodes-connection-mode" ? badge : new EventTarget(),
          t: (key) => labels[key] || key, isDevMode: () => dev, isZh: () => locale === "zh-CN",
          escapeHtml: String, apiJson: async (url) => {
            assert.equal(url, "/api/nodes");
            return payload;
          },
        });
        const render = async (guidance) => {
          await renderNodesView();
          assert.equal(badge.textContent, labels[`nodes.mode.${mode}`]);
          assert.ok(grid.innerHTML.includes(labels[guidance]));
          if (mode !== "tailscale") assert.doesNotMatch(badge.textContent + grid.innerHTML, /Tailscale/i);
        };
        await render(`nodes.empty.${mode}`);
        if (mode !== "local") {
          payload = { mode, nodes: [self, { id: "qa", online: false, error: "Tailscale is offline" }] };
          await render(`nodes.offline.${mode}`);
        }
        if (mode === "relay") {
          for (const [code, key] of [["relay_config", "relayConfig"], ["relay_unreachable", "relayUnreachable"]]) {
            payload = { mode, nodes: [self], transport: { code } };
            await render("nodes." + key);
          }
        }
      }
    }
  }
});

test("产物详情复用播放器，插入播放时间并按审查结果显示交付动作", async (t) => {
  const dom = setupWorkbenchDom(t);
  const root = dom.node();
  const labels = (key) => DICT["zh-CN"][key] || key;
  const task = { id: "ui-artifact", taskKind: "artifact", status: "needs_human", deliveryHook: "package" };
  const actions = [];
  const galleries = [];
  const sheet = createTaskSheet(root, {
    t: labels, lang: () => "zh-CN", isDev: () => true,
    formatDate: () => "", taskTitle: () => "产物任务",
    artifactMediaUrl: (_, item) => item.path,
    lightbox: { open: (items, current) => galleries.push([items, current]) },
    hooks: () => ({ package: { labelZh: "打包并交付" } }),
    stepper: dom.node(), title: dom.node(), meta: dom.node(),
    async onAction(action, _, value) { actions.push([action, value]); },
  });
  const manifest = { manifestSha256: "test-digest", items: [
    { id: "clip", kind: "video", path: "clip.mp4", durationSec: 8 },
    { id: "dry", kind: "audio", path: "dry.wav" },
    { id: "mix", kind: "audio", path: "mix.wav" },
    { id: "first", title: "第一页", kind: "image", path: "first.png" },
    { id: "second", title: "第二页", kind: "image", path: "second.png" },
    { id: "copy", kind: "copy", title: "标题", text: "正文", tags: ["#标签"] },
  ] };
  sheet.patchTask(task, []);
  sheet.patchTimeline({ stages: [] });
  const toolbar = dom.find(dom.find(root, "task-actions"), "action-bar");
  const action = (label) => toolbar.children.find(({ textContent }) => textContent === label);
  assert.equal(action("打包并交付"), undefined);
  sheet.patchDeliverables({ manifest, reviewPassed: true, verified: true });
  assert.ok(action("打包并交付"));
  assert.ok(action(labels("artifact.markShipped")));
  assert.equal(action(labels("action.land")), undefined);
  const player = dom.find(root, "artifact-player");
  assert.equal(player.controls, true);
  assert.equal(player.playsInline, true);
  assert.equal(player.preload, "metadata");
  player.currentTime = 6.73;
  player.dispatchEvent(new Event("seeking"));
  sheet.patchDeliverables({ manifest: structuredClone(manifest), reviewPassed: true });
  assert.equal(dom.find(root, "artifact-player"), player);
  action(labels("workbench.revise")).dispatchEvent(new Event("click"));
  const form = dom.find(root, "revision-form");
  const timing = dom.find(form, "revision-timing");
  timing.children[1].dispatchEvent(new Event("click"));
  assert.equal(dom.find(timing, "input").value, "0:06");
  dom.find(form, "textarea").value = "缩短停顿";
  form.dispatchEvent(new Event("submit"));
  await Promise.resolve();
  assert.deepEqual(actions, [["revision", { note: "缩短停顿", timecode: "0:06", itemId: "clip" }]]);
  dom.find(root, "artifact-deck").children[1].dispatchEvent(new Event("click"));
  assert.deepEqual(galleries[0][0].map(({ label }) => label), ["第一页", "第二页"]);
  assert.equal(galleries[0][1].label, "第二页");
  const copy = dom.find(dom.find(root, "artifact-copy"), "action-bar");
  copy.children.at(-1).dispatchEvent(new Event("click"));
  await Promise.resolve();
  assert.deepEqual(actions.at(-1), ["copy", "标题\n\n正文\n\n#标签"]);
  sheet.patchDeliverables({ manifest, reviewPassed: true, verified: false });
  assert.equal(action("打包并交付"), undefined);
  assert.equal(action(labels("artifact.markShipped")), undefined);
});

test("Hub 产物任务弹窗隐藏并禁用自定义文件夹，保留交付操作", (t) => {
  const dom = setupWorkbenchDom(t);
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, dom.node());
    return nodes.get(id);
  };
  const previousOption = Object.getOwnPropertyDescriptor(globalThis, "Option");
  globalThis.Option = class Option {
    constructor(text, value) { Object.assign(this, { text, value }); }
  };
  t.after(() => {
    if (previousOption) Object.defineProperty(globalThis, "Option", previousOption);
    else delete globalThis.Option;
  });
  const folder = { value: "local/output" };
  const form = $("new-task-form");
  form.elements = { taskKind: { value: "artifact" }, title: dom.node(), artifactDir: folder };
  const hook = $("modal-delivery-hook");
  Object.defineProperty(hook, "options", { get: () => hook.children });
  const state = { hub: true };
  const controls = createWorkbenchControls({ state, $, t: String, isZh: () => false });
  controls.updateTaskKind();
  assert.equal($("modal-artifact-options").hidden, false);
  assert.equal($("modal-artifact-dir-field").hidden, true);
  assert.equal(folder.disabled, true);
  assert.equal(hook.options[0].value, "");

  state.hub = false;
  controls.updateTaskKind();
  assert.equal($("modal-artifact-dir-field").hidden, false);
  assert.equal(folder.disabled, false);
  assert.equal(folder.value, "local/output");
  form.elements.taskKind.value = "code";
  controls.updateTaskKind();
  assert.equal($("modal-artifact-options").hidden, true);
});

test("共享工作台设备弹窗生成和复制邀请，渲染双语状态并即时移除设备", async (t) => {
  const dom = setupWorkbenchDom(t);
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, dom.node());
    return nodes.get(id);
  };
  const dialog = $("device-invite-modal");
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
  $("device-invite-form").reset = () => {};
  const code = "a".repeat(43);
  const clock = new Date(Date.now() - 180_000).toISOString();
  let peers = ["never_connected", "disconnected", "idle_timeout", "replaced"].map((reason, index) => ({
    id: "device-" + index, disconnectReason: reason, ...(index > 0 ? { lastSeenAt: clock } : {}), online: false,
  }));
  const copied = [];
  const toasts = [];
  const state = { lang: "en-US" };
  const controls = createWorkbenchControls({
    state, $, t: (key) => DICT[state.lang][key] || key, isZh: () => state.lang === "zh-CN",
    isDevMode: () => false, escapeHtml: String, showToast: (message) => toasts.push(message),
    copyText: async (text) => { copied.push(text); },
    async apiJson(url, options) {
      if (url === "/api/nodes") return { mode: "relay", hub: true, nodes: peers };
      if (url === "/api/nodes/invite") {
        assert.equal(options.method, "POST");
        assert.deepEqual(JSON.parse(options.body), { peerId: "new-device", tags: ["mac", "qa"], rotate: true });
        return { inviteCode: code, relay: "https://hub.example.invalid/duoship", expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      assert.equal(url, "/api/nodes/device-0");
      assert.equal(options.method, "DELETE");
      peers = peers.slice(1);
      return { deleted: true };
    },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const click = (id) => $(id).dispatchEvent(new Event("click"));
  const NativeFormData = globalThis.FormData;
  t.mock.method(globalThis, "FormData", class extends NativeFormData {
    constructor() {
      super();
      this.append("peerId", "new-device");
      this.append("tags", " mac , qa ");
      this.append("rotate", "on");
    }
  });
  controls.bindDeviceControls(() => "https://fallback.example.invalid/", () => true);
  for (const lang of ["en-US", "zh-CN"]) {
    state.lang = lang;
    await controls.renderNodesView();
    assert.equal($("nodes-connection-mode").textContent, DICT[lang]["devices.hub"]);
    const html = $("nodes-grid").innerHTML;
    assert.doesNotMatch(html, /\/ · codex|CONTROLLER|Tailscale/);
    for (const reason of peers.map((entry) => entry.disconnectReason)) assert.ok(html.includes(DICT[lang][`devices.${reason}`]));
    assert.match(html, lang === "en-US" ? /Last seen 3 minutes ago/ : /3\s*分钟前/);
    assert.equal($("btn-add-device").hidden, false);
  }
  click("btn-add-device");
  assert.equal(dialog.open, true);
  $("device-invite-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await settle();
  const command = `duoship join --relay "https://hub.example.invalid/duoship" --code ${code}`;
  assert.equal($("device-invite-result").hidden, false);
  assert.equal($("device-invite-command").textContent, command);
  assert.match($("device-invite-expiry").textContent, /一次性邀请/);
  click("btn-copy-device-command");
  click("btn-copy-device-prompt");
  assert.equal(copied[0], command);
  assert.ok(copied[1].includes(command));
  assert.match(copied[1], /检查设备是否在线/);
  click("btn-close-device-invite");
  assert.equal(dialog.open, false);
  assert.equal($("device-invite-command").textContent, "");
  const remove = new Event("click");
  Object.defineProperty(remove, "target", { value: { closest: () => ({ dataset: { removeDevice: "device-0" } }) } });
  $("nodes-grid").dispatchEvent(remove);
  await settle();
  assert.ok(!($("nodes-grid").innerHTML.includes("device-0")));
  assert.deepEqual(toasts, [DICT["zh-CN"]["devices.removed"]]);
});

test("loadProjectConfig 识别带根 .git 的多仓工作区为 polyrepo", () => {
  const root = fs.mkdtempSync(path.join(testRoot, "polyrepo-fallback-"));
  fs.mkdirSync(path.join(root, ".git"));
  fs.mkdirSync(path.join(root, "repo-b", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "repo-a", ".git"), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "ignored-pkg", ".git"), { recursive: true });
  const cfg = loadProjectConfig(root);
  assert.equal(cfg.mode, "polyrepo");
  assert.deepEqual(
    cfg.repos.map((r) => ({ id: r.id, path: r.path })),
    [
      { id: "repo-a", path: "repo-a" },
      { id: "repo-b", path: "repo-b" },
    ]
  );

  const singleRoot = fs.mkdtempSync(path.join(testRoot, "single-fallback-"));
  fs.mkdirSync(path.join(singleRoot, ".git"));
  const singleCfg = loadProjectConfig(singleRoot);
  assert.equal(singleCfg.mode, "single");
  assert.equal(singleCfg.repos.length, 1);
  assert.equal(singleCfg.repos[0].path, ".");
});

test("detectVmRuntimes 在 utmctl 报 -1743 权限错误时仍上报 UTM 并回退扫描 .utm 目录", () => {
  const fakeHome = fs.mkdtempSync(path.join(testRoot, "utm-home-"));
  const utmDocs = path.join(fakeHome, "Library", "Containers", "com.utmapp.UTM", "Data", "Documents");
  fs.mkdirSync(path.join(utmDocs, "Win11-ARM.utm"), { recursive: true });
  fs.mkdirSync(path.join(utmDocs, "Kylin-V10.utm"), { recursive: true });
  fs.writeFileSync(path.join(utmDocs, "notes.txt"), "ignore");

  const runtimes = detectVmRuntimes({
    homeDir: fakeHome,
    utmBins: ["utmctl", "/fake/utmctl"],
    resolveExecutableOnPath: (bin) => bin,
    existsSync: (p) => p === "/fake/utmctl" || fs.existsSync(p),
    spawn: (bin) => {
      if (bin === "/fake/utmctl") {
        return {
          status: 1,
          stdout: "",
          stderr: "Error from event: OSStatus错误-1743\nNOTE: utmctl does not work from SSH sessions",
        };
      }
      return { status: 1, error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) };
    },
  });
  const utm = runtimes.find((r) => r.type === "utm");
  assert.ok(utm, "即使 utmctl 受 TCC -1743 限制也应识别 UTM 运行时");
  assert.equal(utm.bin, "/fake/utmctl");
  assert.equal(utm.available, true);
  assert.deepEqual(utm.vms, ["Kylin-V10", "Win11-ARM"]);
  assert.match(utm.warning, /-1743|自动化权限/);

  const absent = detectVmRuntimes({
    homeDir: fakeHome,
    utmBins: ["utmctl", "/missing/utmctl"],
    resolveExecutableOnPath: (bin) => bin,
    existsSync: () => false,
    spawn: () => ({ status: 1, error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) }),
  });
  assert.equal(absent.some((r) => r.type === "utm"), false, "未安装 UTM 时不得误报");
});

test("codex exec resume 保留 sandbox_mode 与 worktree writable_roots", () => {
  const tmp = fs.mkdtempSync(path.join(testRoot, "resume-sandbox-"));
  const { root } = initMockPolyrepo(tmp);
  const wsRoot = path.join(tmp, "worktrees");
  const ws = createTaskWorkspace(root, { taskId: "resume-wt", repos: ["desktop"], workspacesRoot: wsRoot });

  const resumeWritable = resolveAdapterCommand({
    adapter: "codex",
    cwd: ws.taskDir,
    sandbox: "workspace-write",
    sessionId: "thr-resume-1",
    resume: true,
    outputFile: path.join(tmp, "out.md"),
  });
  assert.ok(resumeWritable.args.includes('sandbox_mode="workspace-write"'));
  const writableRootArg = resumeWritable.args.find((a) => a.startsWith("sandbox_workspace_write.writable_roots="));
  assert.ok(writableRootArg, "worktree 续跑应传入 sandbox_workspace_write.writable_roots");
  const roots = JSON.parse(writableRootArg.slice("sandbox_workspace_write.writable_roots=".length));
  assert.ok(Array.isArray(roots) && roots.length >= 1);

  const resumeReadOnly = resolveAdapterCommand({
    adapter: "codex",
    cwd: ws.taskDir,
    sandbox: "read-only",
    sessionId: "thr-resume-2",
    resume: true,
    outputFile: path.join(tmp, "out.md"),
  });
  assert.ok(resumeReadOnly.args.includes('sandbox_mode="read-only"'));
  assert.equal(
    resumeReadOnly.args.some((a) => a.startsWith("sandbox_workspace_write.writable_roots=")),
    false,
    "read-only 续跑不应附带 writable_roots"
  );

  cleanTaskWorkspace(root, "resume-wt", { force: true, workspacesRoot: wsRoot });
});

test("createTaskWorkspace 自动链接被忽略的依赖目录且清理时不删主仓依赖", () => {
  const tmp = fs.mkdtempSync(path.join(testRoot, "wt-deps-"));
  const { root } = initMockPolyrepo(tmp);
  const wsRoot = path.join(tmp, "worktrees");
  const desktopSrc = path.join(root, "app-desktop");

  // 配置忽略规则与主仓依赖目录，并放置一个未忽略目录作为反例。
  fs.writeFileSync(path.join(desktopSrc, ".gitignore"), "node_modules/\nruntime/node_modules/\n", "utf8");
  runGitChecked(desktopSrc, ["add", ".gitignore"]);
  runGitChecked(desktopSrc, ["commit", "-m", "ignore node_modules"]);
  fs.mkdirSync(path.join(desktopSrc, "node_modules", "demo-pkg"), { recursive: true });
  fs.writeFileSync(path.join(desktopSrc, "node_modules", "demo-pkg", "index.js"), "export const ok = 1;\n");
  fs.mkdirSync(path.join(desktopSrc, "runtime", "node_modules", "sub-pkg"), { recursive: true });
  fs.writeFileSync(path.join(desktopSrc, "runtime", "node_modules", "sub-pkg", "index.js"), "export const sub = 2;\n");
  fs.mkdirSync(path.join(desktopSrc, "unignored-dir"), { recursive: true });
  fs.writeFileSync(path.join(desktopSrc, "unignored-dir", "keep.txt"), "keep");

  const projectJsonPath = path.join(root, ".duoship", "project.json");
  const cfg = JSON.parse(fs.readFileSync(projectJsonPath, "utf8"));
  cfg.repos[0].worktreeLinks = ["node_modules", "runtime/node_modules", "unignored-dir"];
  writeJson(projectJsonPath, cfg);

  const ws = createTaskWorkspace(root, { taskId: "wt-deps-check", repos: ["desktop"], workspacesRoot: wsRoot });
  const wtDesktop = path.join(ws.taskDir, "app-desktop");
  assert.deepEqual(ws.repos["app-desktop"].linkedDeps, ["node_modules", "runtime/node_modules"]);
  assert.equal(fs.existsSync(path.join(wtDesktop, "node_modules", "demo-pkg", "index.js")), true);
  assert.equal(fs.existsSync(path.join(wtDesktop, "runtime", "node_modules", "sub-pkg", "index.js")), true);
  assert.equal(fs.existsSync(path.join(wtDesktop, "unignored-dir")), false, "未被 Git 忽略的目录不得自动链接");
  assert.equal(runGitChecked(wtDesktop, ["status", "--porcelain"]), "", "自动链接被忽略目录不应污染 git status");

  cleanTaskWorkspace(root, "wt-deps-check", { force: true, workspacesRoot: wsRoot });
  assert.equal(fs.existsSync(ws.taskDir), false);
  assert.equal(
    fs.existsSync(path.join(desktopSrc, "node_modules", "demo-pkg", "index.js")),
    true,
    "清理 worktree 后主仓 node_modules 必须完好"
  );
  assert.equal(
    fs.existsSync(path.join(desktopSrc, "runtime", "node_modules", "sub-pkg", "index.js")),
    true,
    "清理 worktree 后主仓 runtime/node_modules 必须完好"
  );
  const excludeText = fs.readFileSync(path.join(desktopSrc, ".git", "info", "exclude"), "utf8");
  assert.equal(excludeText.includes("duoship-worktree-links"), false, "清理最后工作树后应回收 info/exclude 托管段");
});

test("service install 支持校验并透传 --sandbox 参数", () => {
  const tmp = fs.mkdtempSync(path.join(testRoot, "service-sandbox-"));
  const home = path.join(tmp, "home");
  const project = path.join(tmp, "project");
  fs.mkdirSync(project, { recursive: true });

  // 非法 --sandbox 必须被拒绝
  const bad = spawnSync(
    process.execPath,
    [CLI_BIN, "service", "install", "--role", "node", "--mode", "local", "--sandbox", "invalid-mode", "--project-root", project],
    { env: { ...process.env, DUOSHIP_HOME: home }, encoding: "utf8" }
  );
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Invalid sandbox mode/);

  // 合法 --sandbox 在生成启动脚本时透传给 node start（mock spawnSync 避免改动本机 launchd/systemd）
  const preload = path.join(tmp, "mock-service.mjs");
  fs.writeFileSync(
    preload,
    `import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
childProcess.spawnSync = (file, args) => (file === "launchctl" && args?.[0] === "print" ? { status: 1 } : { status: 0, stdout: "" });
syncBuiltinESMExports();
`
  );
  const ok = spawnSync(
    process.execPath,
    ["--import", preload, CLI_BIN, "service", "install", "--role", "node", "--mode", "relay", "--sandbox", "danger-full-access", "--project-root", project],
    { env: { ...process.env, DUOSHIP_HOME: home }, encoding: "utf8" }
  );
  assert.equal(ok.status, 0, ok.stderr);
  const launcherDir = path.join(home, "launchers");
  const launchers = fs.readdirSync(launcherDir);
  assert.ok(launchers.length > 0);
  const launcherText = fs.readFileSync(path.join(launcherDir, launchers[0]), "utf8");
  assert.match(launcherText, /--sandbox[\s\S]{0,32}danger-full-access/);
});

test("findCodexBin 在 Windows 脱离交互 PATH 时自动发现 WindowsApps 商店版与 Appx 回退路径", () => {
  const winAppsDir = "C:\\Program Files\\WindowsApps";
  const pkgExe = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe";
  const foundDirect = findCodexBin({
    platform: "win32",
    env: { ProgramFiles: "C:\\Program Files" },
    resolveExecutableOnPath: (b) => b,
    existsSync: (p) => p === winAppsDir || p === pkgExe,
    readdirSync: (p) => (p === winAppsDir ? ["OpenAI.Codex_25.1000.0.0_x64__abc", "OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0"] : []),
    spawn: (bin) => (bin === pkgExe ? { status: 0, stdout: "codex-cli 0.171.0" } : { status: 1, stdout: "" }),
  });
  assert.equal(foundDirect, pkgExe);

  // 当非管理员账号读取 WindowsApps 目录遇 EPERM 时，回退到 Get-AppxPackage 定位安装路径。
  const appxExe = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe";
  const foundFallback = findCodexBin({
    platform: "win32",
    env: { ProgramFiles: "C:\\Program Files" },
    resolveExecutableOnPath: (b) => b,
    existsSync: (p) => p === winAppsDir || p === appxExe,
    readdirSync: () => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    },
    spawn: (bin) => {
      if (bin === "powershell.exe") {
        return { status: 0, stdout: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0\r\n" };
      }
      return bin === appxExe ? { status: 0, stdout: "codex-cli 0.171.0" } : { status: 1, stdout: "" };
    },
  });
  assert.equal(foundFallback, appxExe);
});

test("添加设备勾选 QA 沙箱时自动附带 --sandbox danger-full-access，在线设备卡片提示沙箱受限与版本差异", async (t) => {
  const dom = setupWorkbenchDom(t);
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, dom.node());
    return nodes.get(id);
  };
  const dialog = $("device-invite-modal");
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
  $("device-invite-form").reset = () => {};
  const code = "b".repeat(43);
  const copied = [];
  const state = { lang: "zh-CN" };
  const peers = [
    { id: "mac-mini", self: true, online: true, duoshipVersion: "0.1.0+aaaa111", defaultSandbox: "workspace-write" },
    { id: "win-qa", online: true, platform: "win32", arch: "x64", defaultSandbox: "workspace-write", duoshipVersion: "0.1.0+old0000" },
    { id: "legacy-node", online: true, platform: "darwin", arch: "arm64", defaultSandbox: "danger-full-access" },
    { id: "mbp-ok", online: true, platform: "darwin", arch: "arm64", defaultSandbox: "danger-full-access", duoshipVersion: "0.1.0+aaaa111" },
  ];
  const controls = createWorkbenchControls({
    state, $, t: (key) => DICT[state.lang][key] || key, isZh: () => state.lang === "zh-CN",
    isDevMode: () => false, escapeHtml: String, showToast() {},
    copyText: async (text) => { copied.push(text); },
    async apiJson(url) {
      if (url === "/api/nodes") return { mode: "relay", duoshipVersion: "0.1.0+aaaa111", nodes: peers };
      return { inviteCode: code, relay: "https://hub.example.invalid/duoship", expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
  });
  const NativeFormData = globalThis.FormData;
  t.mock.method(globalThis, "FormData", class extends NativeFormData {
    constructor() {
      super();
      this.append("peerId", "win-qa");
      this.append("qaFullAccess", "on");
    }
  });
  controls.bindDeviceControls(() => "https://fallback.example.invalid/");
  $("btn-add-device").dispatchEvent(new Event("click"));
  $("device-invite-form").dispatchEvent(new Event("submit", { cancelable: true }));
  await new Promise((resolve) => setImmediate(resolve));
  const expectedCmd = `duoship join --relay "https://hub.example.invalid/duoship" --code ${code} --sandbox danger-full-access`;
  assert.equal($("device-invite-command").textContent, expectedCmd);
  $("btn-copy-device-prompt").dispatchEvent(new Event("click"));
  assert.ok(copied[0].includes("--sandbox danger-full-access"));

  for (const lang of ["zh-CN", "en-US"]) {
    state.lang = lang;
    await controls.renderNodesView();
    const html = $("nodes-grid").innerHTML;
    assert.ok(html.includes(DICT[lang]["devices.sandboxRestricted"].replace("{sandbox}", "workspace-write")));
    assert.ok(html.includes(DICT[lang]["devices.versionMismatch"].replace("{version}", "0.1.0+old0000").replace("{expected}", "0.1.0+aaaa111")));
    assert.ok(html.includes(DICT[lang]["devices.versionUnknown"].replace("{expected}", "0.1.0+aaaa111")));
    // 健康且版本一致的 mbp-ok 卡片不应出现警告样式
    const mbpCard = html.split('<div class="node-card">').find((part) => part.includes("mbp-ok"));
    assert.ok(mbpCard && !mbpCard.includes("node-diagnostic warning"));
  }

  // 验证真实 /health 和 getDuoShipVersion 返回版本号
  assert.match(getDuoShipVersion(), /^\d+\.\d+\.\d+/);
  const indexHtml = fs.readFileSync(new URL("../src/ui/public/index.html", import.meta.url), "utf8");
  assert.match(indexHtml, /name="qaFullAccess"/);
  assert.match(indexHtml, /id="btn-toolbar-archive-shipped"/);
});

test("POST /api/tasks/:id/complete 可直接标为已上线，产物任务仍受交付门禁保护", async () => {
  const root = fs.mkdtempSync(path.join(testRoot, "complete-api-"));
  const codeTask = createBoardTask(root, {
    id: "chat-approved",
    title: "已在对话确认的任务",
    status: "needs_human",
    worktreeDir: "/tmp/stale-wt",
    worktreeNode: "mac-mini",
    lang: "zh-CN",
  });
  updateBoardTask(root, codeTask.id, { challengeActive: true });
  const artifactTask = createBoardTask(root, {
    id: "artifact-guarded",
    title: "产物任务",
    taskKind: "artifact",
    status: "needs_human",
  });
  const ui = createUiServer({ projectRoot: root, mode: "local" });
  try {
    const okRes = await memoryHttp(ui.server, `/api/tasks/${codeTask.id}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lang: "zh-CN" }),
    });
    assert.equal(okRes.status, 200);
    const updated = await okRes.json();
    assert.equal(updated.status, "shipped");
    assert.equal(updated.challengeActive, false);
    assert.equal(updated.worktreeDir, "");
    assert.equal(updated.worktreeNode, "");

    const timeline = await (await memoryHttp(ui.server, `/api/tasks/${codeTask.id}/timeline`)).json();
    assert.ok(timeline.stages.some((stage) => stage.phase === "land" && stage.status === "passed"));

    const blockedRes = await memoryHttp(ui.server, `/api/tasks/${artifactTask.id}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lang: "zh-CN" }),
    });
    assert.equal(blockedRes.status, 400);
    assert.equal(getBoardTask(root, artifactTask.id).status, "needs_human");

    const archiveRes = await memoryHttp(ui.server, "/api/tasks/archive-shipped", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lang: "zh-CN" }),
    });
    assert.equal(archiveRes.status, 200);
    const archived = await archiveRes.json();
    assert.equal(archived.count, 1);
    assert.deepEqual(archived.archivedIds, [codeTask.id]);
    assert.equal(listArchivedTasks(root).some((item) => item.id === codeTask.id), true);
  } finally {
    await ui.stop();
  }
});

test("内置多 Harness 适配器（claude / gemini）按沙箱与恢复参数生成正确命令", () => {
  const claudeRo = resolveAdapterCommand({ adapter: "claude", cwd: "/tmp/x", sandbox: "read-only", model: "claude-sonnet-4-6" });
  assert.equal(claudeRo.adapter, "claude");
  assert.ok(claudeRo.args.includes("-p"));
  assert.ok(claudeRo.args.includes("stream-json"));
  assert.ok(claudeRo.args.includes("--verbose"));
  assert.ok(claudeRo.args.includes("plan"));
  assert.ok(claudeRo.args.includes("claude-sonnet-4-6"));

  const claudeResume = resolveAdapterCommand({
    adapter: "claude", cwd: "/tmp/x", sandbox: "danger-full-access", sessionId: "sess-c1", resume: true,
  });
  assert.ok(claudeResume.args.includes("--resume"));
  assert.ok(claudeResume.args.includes("sess-c1"));
  assert.ok(claudeResume.args.includes("bypassPermissions"));

  const geminiWr = resolveAdapterCommand({ adapter: "gemini", cwd: "/tmp/x", sandbox: "workspace-write", model: "gemini-2.5-pro" });
  assert.equal(geminiWr.adapter, "gemini");
  assert.ok(geminiWr.args.includes("stream-json"));
  assert.ok(geminiWr.args.includes("auto_edit"));
  assert.ok(geminiWr.args.includes("gemini-2.5-pro"));

  const geminiResume = resolveAdapterCommand({
    adapter: "gemini", cwd: "/tmp/x", sandbox: "danger-full-access", sessionId: "sess-g1", resume: true,
  });
  assert.ok(geminiResume.args.includes("--resume"));
  assert.ok(geminiResume.args.includes("sess-g1"));
  assert.ok(geminiResume.args.includes("yolo"));

  assert.equal(extractAssistantTextFromEvent({ type: "message", role: "assistant", content: "hello gemini" }), "hello gemini");
  assert.equal(extractAssistantTextFromEvent({ type: "assistant", message: { content: [{ type: "text", text: "hello claude" }] } }), "hello claude");
});

test("JobRunner 支持幂等防重与跨节点重启的持久化会话续聊，以及免建卡 peerChat", async () => {
  const root = fs.mkdtempSync(path.join(testRoot, "peer-chat-"));
  const stateDir = path.join(root, "jobs");
  const script = path.join(root, "mock-harness.mjs");
  fs.writeFileSync(script, `
    import fs from "node:fs";
    const prompt = fs.readFileSync(0, "utf8").trim();
    const resume = process.argv.includes("--resume");
    const sid = resume ? process.argv[process.argv.indexOf("--resume") + 1] : "sess-persisted-42";
    console.log(JSON.stringify({ type: "init", session_id: sid }));
    console.log(JSON.stringify({ type: "message", role: "assistant", delta: true, content: resume ? "resumed:" : "started:" }));
    console.log(JSON.stringify({ type: "message", role: "assistant", delta: true, content: prompt }));
  `);
  const customAdapters = {
    "mock-harness": {
      command: process.execPath,
      args: [script],
      resumeArgs: [script, "--resume", "{session_id}"],
      stdin: true,
    },
  };
  const runner1 = createJobRunner({ stateDir, workspaceRoot: root, defaultAdapter: "mock-harness", customAdapters });
  const first = runner1.start({ prompt: "hello", idempotencyKey: "idem-001" });
  const dup = runner1.start({ prompt: "hello again", idempotencyKey: "idem-001" });
  assert.equal(dup.jobId, first.jobId);
  await until(() => runner1.get(first.jobId)?.status === "completed");
  assert.equal(runner1.get(first.jobId).lastMessage, "started:hello");
  assert.equal(runner1.get(first.jobId).sessionId, "sess-persisted-42");

  // 模拟节点进程完全重启后，用全新 runner 实例恢复同一会话继续对话
  const runner2 = createJobRunner({ stateDir, workspaceRoot: root, defaultAdapter: "mock-harness", customAdapters });
  const resumed = runner2.reply(first.jobId, { prompt: "follow-up" });
  assert.equal(resumed.jobId, first.jobId);
  await until(() => runner2.get(first.jobId)?.status === "completed");
  assert.equal(runner2.get(first.jobId).lastMessage, "resumed:follow-up");

  // 验证免建卡 peerChat 在本机多轮对话，不污染看板任务目录
  writeJson(path.join(root, ".duoship", "project.json"), { version: 1, name: "chat-proj", mode: "single", adapters: customAdapters });
  const client = createMeshClient(root, { mode: "local" });
  const t1 = await client.peerChat({ target: "local", message: "查一下环境", adapter: "mock-harness", sandbox: "read-only", waitSeconds: 10 });
  assert.equal(t1.status, "completed");
  assert.equal(t1.reply, "started:查一下环境");
  const t2 = await client.peerChat({ target: "local", message: "再看下日志", sessionId: t1.sessionId, waitSeconds: 10 });
  assert.equal(t2.status, "completed");
  assert.equal(t2.reply, "resumed:再看下日志");
  assert.deepEqual(listBoardTasks(root), []);
});

test("PeerNode /doctor、脱敏 /logs、安全快进 /ops/update 与工作台诊断弹窗端到端验证", async (t) => {
  const tmp = fs.mkdtempSync(path.join(testRoot, "node-ops-"));
  const homeDir = path.join(tmp, "home");
  const logsDir = path.join(homeDir, "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const fakeSecret = "super_secret_token_value_1234567890abcdef";
  fs.writeFileSync(path.join(logsDir, "node.out.log"), `started ok\nAuthorization: Bearer ${fakeSecret}\n?code=${fakeSecret}\n`);
  fs.writeFileSync(path.join(logsDir, "node.err.log"), `warn --peer-token ${fakeSecret}\n`);
  assert.ok(!redactLogText(`Bearer ${fakeSecret} token=${fakeSecret}`).includes(fakeSecret));

  // 构造真实的 origin + clone Git 仓库测试快进自更新与脏工作区拒更新
  const bare = path.join(tmp, "origin.git");
  const clone = path.join(tmp, "duoship-clone");
  const pusher = path.join(tmp, "pusher");
  spawnSync(GIT_BIN, ["init", "--bare", bare], { encoding: "utf8" });
  spawnSync(GIT_BIN, ["init", "-b", "main", pusher], { encoding: "utf8" });
  runGitChecked(pusher, ["config", "user.email", "t@duoship.dev"]);
  runGitChecked(pusher, ["config", "user.name", "Test"]);
  runGitChecked(pusher, ["remote", "add", "origin", bare]);
  fs.writeFileSync(path.join(pusher, "ver.txt"), "v1\n");
  runGitChecked(pusher, ["add", "."]);
  runGitChecked(pusher, ["commit", "-m", "v1"]);
  runGitChecked(pusher, ["push", "-u", "origin", "main"]);
  spawnSync(GIT_BIN, ["clone", bare, clone], { encoding: "utf8" });

  let restarted = 0;
  const token = "t".repeat(48);
  const peer = createPeerNodeServer({
    mode: "local",
    token,
    homeDir,
    pkgRoot: clone,
    stateDir: path.join(tmp, "node-jobs"),
    onRestart: () => { restarted++; return { scheduled: true }; },
  });
  const auth = { Authorization: `Bearer ${token}` };

  const doc = await (await memoryHttp(peer.server, "/doctor", { headers: auth })).json();
  assert.equal(doc.install.isGit, true);
  assert.equal(doc.install.canSelfUpdate, true);
  assert.ok(doc.aiClis && "claude" in doc.aiClis && "gemini" in doc.aiClis);

  const logs = await (await memoryHttp(peer.server, "/logs?lines=50", { headers: auth })).json();
  assert.ok(!JSON.stringify(logs).includes(fakeSecret));
  assert.ok(logs.outLog.some((l) => l.includes("[REDACTED]")));

  // 上游推进一个提交 -> 远端一键升级成功并触发重启
  fs.writeFileSync(path.join(pusher, "ver.txt"), "v2\n");
  runGitChecked(pusher, ["add", "."]);
  runGitChecked(pusher, ["commit", "-m", "v2"]);
  runGitChecked(pusher, ["push", "origin", "main"]);
  const updRes = await memoryHttp(peer.server, "/ops/update", {
    method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ restart: true }),
  });
  assert.equal(updRes.status, 200);
  const upd = await updRes.json();
  assert.equal(upd.updated, true);
  assert.equal(upd.restarting, true);
  assert.equal(restarted, 1);

  // 本地存在未提交改动时，安全拒绝自更新（409）
  fs.writeFileSync(path.join(clone, "ver.txt"), "dirty\n");
  const dirtyRes = await memoryHttp(peer.server, "/ops/update", {
    method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(dirtyRes.status, 409);

  // 验证工作台设备诊断弹窗渲染与一键升级触发
  const dom = setupWorkbenchDom(t);
  const uiNodes = new Map();
  const $ = (id) => { if (!uiNodes.has(id)) uiNodes.set(id, dom.node()); return uiNodes.get(id); };
  const opsDialog = $("device-ops-modal");
  opsDialog.showModal = () => { opsDialog.open = true; };
  opsDialog.close = () => { opsDialog.open = false; };
  const calls = [];
  const state = { lang: "zh-CN", demoMode: false };
  const controls = createWorkbenchControls({
    state, $, t: (k) => DICT["zh-CN"][k] || k, isZh: () => true, isDevMode: () => false,
    escapeHtml: String, showToast() {}, copyText: async () => {},
    async apiJson(url, opts) {
      calls.push([url, opts?.method || "GET"]);
      if (url === "/api/nodes") return { mode: "relay", nodes: [{ id: "win-qa", online: true }] };
      if (url.endsWith("/doctor")) return { duoshipVersion: "0.1.0+abc", defaultSandbox: "danger-full-access", aiClis: { codex: { available: true } }, install: { isGit: true, branch: "main", commit: "abc", canSelfUpdate: true }, issues: [] };
      if (url.endsWith("/logs?lines=120")) return { recentEvents: ["ready"], errLog: [], outLog: [] };
      if (url.endsWith("/ops/update")) return { ok: true, updated: true, afterCommit: "def1234", restarting: true };
      return {};
    },
  });
  controls.bindDeviceControls(() => "https://hub.example.invalid/");
  await controls.renderNodesView();
  assert.ok($("nodes-grid").innerHTML.includes('data-inspect-device="win-qa"'));
  const clickInspect = new Event("click");
  Object.defineProperty(clickInspect, "target", { value: { closest: (sel) => (sel === "[data-inspect-device]" ? { dataset: { inspectDevice: "win-qa" } } : null) } });
  $("nodes-grid").dispatchEvent(clickInspect);
  await new Promise((r) => setImmediate(r));
  assert.equal(opsDialog.open, true);
  assert.ok($("device-ops-summary").innerHTML.includes("0.1.0+abc"));
  assert.ok($("device-ops-logs").textContent.includes("ready"));
  $("btn-device-ops-update").dispatchEvent(new Event("click"));
  await new Promise((r) => setImmediate(r));
  assert.ok(calls.some(([u, m]) => u === "/api/nodes/win-qa/ops/update" && m === "POST"));
});
