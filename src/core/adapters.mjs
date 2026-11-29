/**
 * AI Coding Agent Adapter Engine.
 *
 * Verified Tier-1 Stack:
 * - Orchestrator & Fresh-Eyes Reviewer: Antigravity (via standard MCP + Skills + independent subagent)
 * - Executor & QA Runner: OpenAI Codex CLI (`codex exec` / `codex exec resume`)
 *
 * Open Extension Interface:
 * - `custom`: User-defined CLI template from `.duoship/project.json -> adapters`
 * - `registerAdapter(name, resolver)`: Programmatic hook for verified community adapters
 *   (see `docs/adapters.md` for contributing Claude Code / Gemini CLI / OpenCode adapters).
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateModelName, validateReasoningEffort } from "./config.mjs";

export const CHALLENGE_RE = /(^|\n)\s*\[CHALLENGE\](?=\s|$|:|：)/i;

const REGISTERED_ADAPTERS = new Map();

export function registerAdapter(name, resolverFn) {
  const key = String(name || "").trim().toLowerCase();
  if (!key || typeof resolverFn !== "function") {
    throw new Error("registerAdapter requires a non-empty adapter name and resolver function.");
  }
  REGISTERED_ADAPTERS.set(key, resolverFn);
}

export function detectChallenge(text) {
  return CHALLENGE_RE.test(String(text || ""));
}

export function listBuiltinAdapters() {
  return ["codex", "claude", "gemini", "custom", ...REGISTERED_ADAPTERS.keys()];
}

let cachedCodexBin = null;

function discoverWindowsCodexCandidates({ env = process.env, existsSync = fs.existsSync, readdirSync = fs.readdirSync, spawn = spawnSync } = {}) {
  const candidates = [];
  if (env.APPDATA) candidates.push(path.win32.join(env.APPDATA, "npm", "codex.cmd"));
  if (env.LOCALAPPDATA) {
    candidates.push(path.win32.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "codex.exe"));
    candidates.push(path.win32.join(env.LOCALAPPDATA, "Programs", "codex", "codex.exe"));
  }
  const home = env.USERPROFILE || os.homedir();
  if (home) candidates.push(path.win32.join(home, ".codex", "bin", "codex.exe"));

  // 扫描微软商店版 Codex 应用自带 CLI（不同终端或计划任务里 PATH 可能不含版本化 WindowsApps 子目录）。
  const windowsApps = path.win32.join(env.ProgramFiles || "C:\\Program Files", "WindowsApps");
  let foundAppxDir = false;
  try {
    if (existsSync(windowsApps)) {
      const pkgs = readdirSync(windowsApps)
        .filter((name) => /^OpenAI\.Codex_/i.test(name))
        .sort()
        .reverse();
      for (const pkg of pkgs) {
        const exe = path.win32.join(windowsApps, pkg, "app", "resources", "codex.exe");
        candidates.push(exe);
        foundAppxDir = true;
      }
    }
  } catch {
    // 非管理员账号枚举 WindowsApps 目录可能遇 EPERM，回退到 Get-AppxPackage 查询。
  }
  if (!foundAppxDir) {
    try {
      const res = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "(Get-AppxPackage -Name 'OpenAI.Codex*' | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation)",
        ],
        { encoding: "utf8", timeout: 4000 }
      );
      const installDir = res.status === 0 ? String(res.stdout || "").trim() : "";
      if (installDir) {
        candidates.push(path.win32.join(installDir, "app", "resources", "codex.exe"));
      }
    } catch {
      // ignore
    }
  }
  return candidates;
}

export function findCodexBin(options = {}) {
  const customProbe = Object.keys(options).length > 0;
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const existsSync = options.existsSync || fs.existsSync;
  const readdirSync = options.readdirSync || fs.readdirSync;
  const spawn = options.spawn || spawnSync;
  const resolvePath = options.resolveExecutableOnPath || resolveExecutableOnPath;

  const explicit = env.DUOSHIP_CODEX_BIN || env.CODEX_BIN;
  if (explicit) return explicit;
  if (!customProbe && cachedCodexBin) return cachedCodexBin;

  const candidates = [
    "codex",
    ...(platform === "win32"
      ? discoverWindowsCodexCandidates({ env, existsSync, readdirSync, spawn })
      : [
          "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
          "/Applications/Codex.app/Contents/Resources/codex",
          "/opt/homebrew/bin/codex",
          "/usr/local/bin/codex",
          path.join(os.homedir(), ".local", "bin", "codex"),
        ]),
  ].filter(Boolean);
  if (platform !== "win32") {
    const nvmDir = path.join(os.homedir(), ".nvm", "versions", "node");
    if (existsSync(nvmDir)) {
      for (const ver of readdirSync(nvmDir).sort().reverse()) {
        candidates.push(path.join(nvmDir, ver, "bin", "codex"));
      }
    }
  }

  for (const bin of candidates) {
    const resolved = resolvePath(bin);
    if (resolved !== "codex" && !existsSync(resolved)) continue;
    const res =
      platform === "win32" && /\.(cmd|bat)$/i.test(resolved)
        ? spawn(
            env.ComSpec || "cmd.exe",
            ["/d", "/s", "/c", `"${buildWindowsCmdLine(resolved, ["--version"])}"`],
            { encoding: "utf8", timeout: 4000, windowsVerbatimArguments: true }
          )
        : spawn(resolved, ["--version"], { encoding: "utf8", timeout: 4000 });
    if (res.status === 0) {
      if (!customProbe) cachedCodexBin = resolved;
      return resolved;
    }
  }
  return "codex";
}

function findSimpleCliBin(name, { envKeys = [], extraCandidates = [], options = {} } = {}) {
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const existsSync = options.existsSync || fs.existsSync;
  const resolvePath = options.resolveExecutableOnPath || resolveExecutableOnPath;
  for (const key of envKeys) {
    if (env[key]) return env[key];
  }
  const home = env.USERPROFILE || os.homedir();
  const candidates = [
    name,
    ...(platform === "win32"
      ? [
          env.APPDATA && path.win32.join(env.APPDATA, "npm", `${name}.cmd`),
          env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Programs", name, `${name}.exe`),
          home && path.win32.join(home, ".local", "bin", `${name}.exe`),
        ]
      : [
          `/opt/homebrew/bin/${name}`,
          `/usr/local/bin/${name}`,
          home && path.join(home, ".local", "bin", name),
        ]),
    ...extraCandidates,
  ].filter(Boolean);
  for (const bin of candidates) {
    const resolved = resolvePath(bin);
    if (resolved !== name && existsSync(resolved)) return resolved;
  }
  return name;
}

export function findClaudeBin(options = {}) {
  return findSimpleCliBin("claude", {
    envKeys: ["DUOSHIP_CLAUDE_BIN", "CLAUDE_BIN"],
    options,
  });
}

export function findGeminiBin(options = {}) {
  return findSimpleCliBin("gemini", {
    envKeys: ["DUOSHIP_GEMINI_BIN", "GEMINI_BIN"],
    options,
  });
}

function splitExtraArgs(val) {
  if (!val) return [];
  if (Array.isArray(val)) return val.map(String).filter(Boolean);
  return String(val).split(/\s+/).filter(Boolean);
}

/**
 * Discovers external `.git` common/worktree metadata dirs referenced by Git worktree
 * `.git` pointer files (both single-repo cwd and polyrepo immediate children) so
 * Codex's `workspace-write` sandbox can safely run `git add` / `git commit` without
 * hitting `index.lock` permission denials.
 */
export function discoverWorktreeGitDirs(cwd) {
  const dirs = new Set();
  if (!cwd || !fs.existsSync(cwd)) return [];

  const inspectDir = (dir) => {
    const dotGit = path.join(dir, ".git");
    try {
      const stat = fs.lstatSync(dotGit);
      if (!stat.isFile()) return;
      const content = fs.readFileSync(dotGit, "utf8");
      const m = content.match(/^gitdir:\s*(.+)$/m);
      if (!m) return;
      const gitDir = path.resolve(dir, m[1].trim());
      if (fs.existsSync(gitDir)) dirs.add(gitDir);
      const commonFile = path.join(gitDir, "commondir");
      if (fs.existsSync(commonFile)) {
        const commonRel = fs.readFileSync(commonFile, "utf8").trim();
        if (commonRel) {
          const commonDir = path.resolve(gitDir, commonRel);
          if (fs.existsSync(commonDir)) dirs.add(commonDir);
        }
      }
    } catch {
      // ignore unreadable entries
    }
  };

  inspectDir(cwd);
  try {
    for (const entry of fs.readdirSync(cwd, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      inspectDir(path.join(cwd, entry.name));
    }
  } catch {
    // ignore
  }
  return [...dirs];
}

export function resolveAdapterCommand({
  adapter = "codex",
  cwd,
  sandbox = "workspace-write",
  model = "",
  reasoningEffort = "",
  sessionId = "",
  resume = false,
  promptFile,
  outputFile,
  customAdapters = {},
}) {
  const name = String(adapter || "codex").toLowerCase();
  const safeModel = validateModelName(model);
  const safeEffort = validateReasoningEffort(reasoningEffort);
  const customCfg = customAdapters?.[name];

  if (customCfg && customCfg.command) {
    const templateArgs =
      resume && Array.isArray(customCfg.resumeArgs)
        ? customCfg.resumeArgs
        : Array.isArray(customCfg.args)
          ? customCfg.args
          : [];
    const vars = {
      cwd,
      sandbox,
      model: safeModel,
      reasoning_effort: safeEffort,
      session_id: sessionId,
      prompt_file: promptFile,
      output_file: outputFile,
    };
    const resolvedArgs = templateArgs.map((arg) =>
      String(arg).replace(/\{([a-z_]+)\}/g, (_, k) => vars[k] ?? "")
    );
    return {
      adapter: name,
      bin: customCfg.command,
      args: resolvedArgs,
      useStdin: customCfg.stdin !== false,
      readsOutputFile: Boolean(customCfg.readsOutputFile),
      env: customCfg.env || {},
    };
  }

  if (name === "codex") {
    const bin = findCodexBin();
    const extra = splitExtraArgs(process.env.DUOSHIP_CODEX_EXTRA_ARGS || process.env.CODEX_EXTRA_ARGS);
    if (resume && sessionId) {
      const effectiveSandbox = sandbox || "workspace-write";
      const resumeArgs = [
        "exec",
        "resume",
        sessionId,
        "--skip-git-repo-check",
        "--json",
        "--output-last-message",
        outputFile,
        "-c",
        'approval_policy="never"',
        "-c",
        `sandbox_mode="${effectiveSandbox}"`,
      ];
      if (effectiveSandbox === "workspace-write") {
        const gitDirs = discoverWorktreeGitDirs(cwd);
        if (gitDirs.length > 0) {
          resumeArgs.push("-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(gitDirs)}`);
        }
      }
      if (safeModel) resumeArgs.push("-c", `model="${safeModel}"`);
      if (safeEffort) resumeArgs.push("-c", `model_reasoning_effort="${safeEffort}"`);
      resumeArgs.push(...extra, "-");
      return {
        adapter: "codex",
        bin,
        args: resumeArgs,
        useStdin: true,
        readsOutputFile: true,
        env: {},
      };
    }
    const args = [
      "exec",
      "--cd",
      cwd,
      "--sandbox",
      sandbox || "workspace-write",
      "--skip-git-repo-check",
      "-c",
      'approval_policy="never"',
      "--json",
      "--output-last-message",
      outputFile,
    ];
    if ((sandbox || "workspace-write") === "workspace-write") {
      for (const gitMetaDir of discoverWorktreeGitDirs(cwd)) {
        args.push("--add-dir", gitMetaDir);
      }
    }
    if (safeModel) args.push("--model", safeModel);
    if (safeEffort) args.push("-c", `model_reasoning_effort="${safeEffort}"`);
    args.push(...extra, "-");
    return {
      adapter: "codex",
      bin,
      args,
      useStdin: true,
      readsOutputFile: true,
      env: {},
    };
  }

  if (name === "claude") {
    const bin = findClaudeBin();
    const extra = splitExtraArgs(process.env.DUOSHIP_CLAUDE_EXTRA_ARGS || process.env.CLAUDE_EXTRA_ARGS);
    const permissionMode = sandbox === "danger-full-access"
      ? "bypassPermissions"
      : sandbox === "read-only"
        ? "plan"
        : "acceptEdits";
    const args = ["-p"];
    if (resume && sessionId) args.push("--resume", sessionId);
    args.push("--output-format", "stream-json", "--verbose", "--permission-mode", permissionMode);
    if (safeModel) args.push("--model", safeModel);
    args.push(...extra);
    return {
      adapter: "claude",
      bin,
      args,
      useStdin: true,
      readsOutputFile: false,
      env: {},
    };
  }

  if (name === "gemini") {
    const bin = findGeminiBin();
    const extra = splitExtraArgs(process.env.DUOSHIP_GEMINI_EXTRA_ARGS || process.env.GEMINI_EXTRA_ARGS);
    const approvalMode = sandbox === "danger-full-access"
      ? "yolo"
      : sandbox === "read-only"
        ? "plan"
        : "auto_edit";
    const args = [];
    if (resume && sessionId) args.push("--resume", sessionId);
    args.push("--output-format", "stream-json", "--approval-mode", approvalMode);
    if (safeModel) args.push("--model", safeModel);
    args.push(...extra);
    return {
      adapter: "gemini",
      bin,
      args,
      useStdin: true,
      readsOutputFile: false,
      env: {},
    };
  }

  if (REGISTERED_ADAPTERS.has(name)) {
    return REGISTERED_ADAPTERS.get(name)({
      adapter: name,
      cwd,
      sandbox,
      model: safeModel,
      reasoningEffort: safeEffort,
      sessionId,
      resume,
      promptFile,
      outputFile,
    });
  }

  throw new Error(
    `Unknown or unverified agent adapter "${adapter}". Built-in adapters: "codex", "claude", "gemini". For other CLIs, define a custom template under .duoship/project.json -> adapters or see docs/adapters.md.`
  );
}

export function extractSessionIdFromEvent(ev) {
  if (!ev || typeof ev !== "object") return "";
  return (
    (typeof ev.thread_id === "string" && ev.thread_id) ||
    (typeof ev.session_id === "string" && ev.session_id) ||
    (typeof ev.sessionId === "string" && ev.sessionId) ||
    (ev.thread && typeof ev.thread.id === "string" && ev.thread.id) ||
    ""
  );
}

export function extractAssistantTextFromEvent(ev) {
  if (!ev || typeof ev !== "object") return "";
  if (typeof ev.result === "string" && ev.result.trim()) return ev.result.trim();
  if (ev.type === "turn.completed" && typeof ev.message === "string" && ev.message.trim()) {
    return ev.message.trim();
  }
  if (ev.type === "assistant" && ev.message && Array.isArray(ev.message.content)) {
    const texts = ev.message.content
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text);
    if (texts.length > 0) return texts.join("\n").trim();
  }
  if (ev.type === "message" && ev.role === "assistant" && typeof ev.content === "string" && ev.content.trim()) {
    return ev.content;
  }
  if (ev.item && typeof ev.item.text === "string" && ev.item.text.trim()) {
    return ev.item.text.trim();
  }
  return "";
}

export function summarizeStreamEvent(ev) {
  if (!ev || typeof ev !== "object") return null;
  const type = String(ev.type || "event");
  const item = ev.item && typeof ev.item === "object" ? ev.item : null;

  if (item) {
    const itemType = String(item.type || "");
    if (itemType === "command_execution") {
      const rawCmd = String(item.command || item.cmd || "").replace(/\s+/g, " ").trim();
      const shortCmd = rawCmd.slice(0, 120);
      if (type === "item.started") return shortCmd ? `cmd.start: ${shortCmd}` : null;
      const exit = typeof item.exit_code === "number" ? ` (exit ${item.exit_code})` : "";
      return shortCmd ? `cmd.done${exit}: ${shortCmd}` : null;
    }
    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes)
        ? item.changes.map((c) => path.basename(String(c.path || ""))).filter(Boolean)
        : [];
      const files = changes.length ? changes.slice(0, 4).join(", ") : String(item.path || "");
      return files ? `file.change: ${files}` : null;
    }
    if (itemType === "mcp_tool_call") {
      const tool = item.tool || item.name || "tool";
      return `tool.${type === "item.started" ? "start" : "done"}: ${tool}`;
    }
    if (itemType === "reasoning") {
      const rText = String(item.text || "").replace(/\s+/g, " ").trim();
      return rText ? `thinking: ${rText.slice(0, 140)}` : null;
    }
    if (itemType === "agent_message") {
      const aText = String(item.text || "").replace(/\s+/g, " ").trim();
      return aText ? `agent: ${aText.slice(0, 180)}` : null;
    }
  }

  const text = extractAssistantTextFromEvent(ev);
  if (text) return `${type}: ${text.replace(/\s+/g, " ").slice(0, 180)}`;
  if (typeof ev.message === "string" && ev.message.trim()) {
    return `${type}: ${ev.message.trim().slice(0, 180)}`;
  }
  if (type === "thread.started" || type === "turn.started" || type === "turn.completed") {
    return type;
  }
  return null;
}

export function resolveExecutableOnPath(cmd) {
  if (!cmd) return cmd;
  if (path.isAbsolute(cmd) || cmd.includes(path.sep)) return cmd;
  if (process.platform !== "win32") return cmd;

  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const exts = (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM")
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);
  const hasExt = Boolean(path.extname(cmd));

  for (const dir of pathDirs) {
    const candidates = hasExt ? [path.join(dir, cmd)] : exts.map((ext) => path.join(dir, cmd + ext));
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return cmd;
}

export function quoteWindowsCmdArg(arg) {
  const s = String(arg ?? "");
  if (!s) return '""';
  if (!/[\s"&|<>^()%]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function buildWindowsCmdLine(bin, args) {
  return [bin, ...args].map(quoteWindowsCmdArg).join(" ");
}

export function spawnAdapterProcess(cmdSpec, cwd, extraEnv = {}) {
  const env = { ...process.env, ...(cmdSpec.env || {}), ...(extraEnv || {}) };
  const resolvedBin = resolveExecutableOnPath(cmdSpec.bin);
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(resolvedBin)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    const cmdLine = `"${buildWindowsCmdLine(resolvedBin, cmdSpec.args)}"`;
    return spawn(comspec, ["/d", "/s", "/c", cmdLine], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: true,
      windowsHide: false,
    });
  }
  return spawn(resolvedBin, cmdSpec.args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    // Separate process group on Unix so canceling kills child + all descendant GUI/VM helpers.
    detached: process.platform !== "win32",
    windowsHide: false,
  });
}

export function killProcessTree(child, { graceMs = 5000 } = {}) {
  if (!child || child.killed || !child.pid) return;
  const pid = child.pid;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    const signalGroup = (sig) => {
      try {
        process.kill(-pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      }
    };
    signalGroup("SIGTERM");
    const killer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        signalGroup("SIGKILL");
      }
    }, graceMs);
    killer.unref();
  }
}

export function readOutputFileIfPresent(outputFile) {
  if (outputFile && fs.existsSync(outputFile)) {
    return fs.readFileSync(outputFile, "utf8").trim();
  }
  return "";
}

export function writePromptFile(stateDir, jobId, turnCount, prompt) {
  const promptFile = path.join(stateDir, `${jobId}.turn${turnCount}.prompt.md`);
  fs.writeFileSync(promptFile, prompt, "utf8");
  return promptFile;
}
