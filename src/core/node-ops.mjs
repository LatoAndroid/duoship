/**
 * Peer Node 远程诊断、脱敏日志采集与安全自更新/重启辅助模块。
 *
 * 安全边界：
 * - 日志返回前统一执行敏感凭据脱敏与字节上限裁剪，不暴露 Bearer token、邀请码或密钥。
 * - 自更新仅限 DuoShip 自身 Git 仓库目录且强制工作区干净 + `git pull --ff-only`，不接受任意命令或路径。
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDuoShipVersion, getHomeStateDir } from "./config.mjs";
import { detectAiClis, detectVmRuntimes } from "./detect.mjs";
import { findGitBin, getGitVersion } from "./git.mjs";
import { createServiceManager } from "./service.mjs";

const DEFAULT_PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_LOG_LINES = 400;
const MAX_LOG_BYTES = 64 * 1024;

export function getDuoShipPackageRoot() {
  return DEFAULT_PKG_ROOT;
}

export function redactLogText(raw) {
  let text = String(raw ?? "");
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
  text = text.replace(/((?:authorization|token|peerToken|bridgeToken|inviteCode|password|secret)\s*[:=]\s*["']?)([^\s"',&;]{6,})/gi, "$1[REDACTED]");
  text = text.replace(/([?&](?:token|code)=)([^&\s]+)/gi, "$1[REDACTED]");
  text = text.replace(/(--(?:code|peer-token|bridge-token|password)\s+["']?)([^\s"']{6,})/gi, "$1[REDACTED]");
  return text;
}

function readTailLines(filePath, maxLines) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) return [];
    const readSize = Math.min(stat.size, MAX_LOG_BYTES * 2);
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(readSize);
      fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
      const lines = buf.toString("utf8").split(/\r?\n/);
      // 从文件中段截取时丢弃第一条残缺行
      if (stat.size > readSize && lines.length > 1) lines.shift();
      return lines.filter((line) => line !== "").slice(-maxLines);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

function clipRedactedLines(lines, maxLines, maxBytes = MAX_LOG_BYTES) {
  const safe = lines.slice(-maxLines).map((line) => redactLogText(line));
  let total = 0;
  const kept = [];
  let truncated = lines.length > maxLines;
  for (let i = safe.length - 1; i >= 0; i--) {
    const line = safe[i];
    const bytes = Buffer.byteLength(line, "utf8") + 1;
    if (total + bytes > maxBytes && kept.length > 0) {
      truncated = true;
      break;
    }
    kept.push(line);
    total += bytes;
  }
  kept.reverse();
  return { lines: kept, truncated };
}

export function collectNodeLogs({
  homeDir = getHomeStateDir(),
  lines = 120,
  extraLines = [],
  recentJobs = [],
} = {}) {
  const limit = Math.max(1, Math.min(MAX_LOG_LINES, Number.parseInt(String(lines || 120), 10) || 120));
  const logsDir = path.join(homeDir, "logs");
  const outRaw = readTailLines(path.join(logsDir, "node.out.log"), limit);
  const errRaw = readTailLines(path.join(logsDir, "node.err.log"), limit);
  const jobLines = [];
  for (const job of recentJobs.slice(0, 8)) {
    const summary = `[job ${job.jobId}] adapter=${job.adapter} status=${job.status}${job.error ? ` error=${job.error}` : ""}`;
    jobLines.push(summary);
    for (const line of (job.stderrTail || []).slice(-6)) {
      jobLines.push(`  stderr: ${line}`);
    }
  }
  const out = clipRedactedLines(outRaw, limit);
  const err = clipRedactedLines(errRaw, limit);
  const events = clipRedactedLines([...extraLines, ...jobLines], limit);
  return {
    lines: limit,
    outLog: out.lines,
    errLog: err.lines,
    recentEvents: events.lines,
    truncated: out.truncated || err.truncated || events.truncated,
  };
}

export function inspectGitInstall(pkgRoot = DEFAULT_PKG_ROOT, { run = spawnSync } = {}) {
  const resolved = path.resolve(pkgRoot);
  if (!fs.existsSync(path.join(resolved, ".git"))) {
    return { isGit: false, branch: "", commit: "", dirty: false, hasOrigin: false, canSelfUpdate: false };
  }
  const gitBin = findGitBin();
  const git = (...args) => run(gitBin, ["-C", resolved, ...args], { encoding: "utf8", timeout: 5000, windowsHide: true });
  const branchRes = git("rev-parse", "--abbrev-ref", "HEAD");
  const commitRes = git("rev-parse", "--short=7", "HEAD");
  const statusRes = git("status", "--porcelain");
  const remoteRes = git("remote", "get-url", "origin");
  const branch = branchRes.status === 0 ? String(branchRes.stdout || "").trim() : "";
  const commit = commitRes.status === 0 ? String(commitRes.stdout || "").trim() : "";
  const dirty = statusRes.status === 0 ? String(statusRes.stdout || "").trim().length > 0 : true;
  const hasOrigin = remoteRes.status === 0 && String(remoteRes.stdout || "").trim().length > 0;
  return {
    isGit: true,
    branch,
    commit,
    dirty,
    hasOrigin,
    canSelfUpdate: Boolean(branch && branch !== "HEAD" && !dirty && hasOrigin),
  };
}

export function buildDoctorIssues({ defaultAdapter, defaultSandbox, aiClis, vmRuntimes, install }) {
  const issues = [];
  const primary = aiClis?.[defaultAdapter || "codex"];
  const anyCli = Object.entries(aiClis || {}).some(([, info]) => info?.available);
  if (!anyCli) {
    issues.push({
      level: "error",
      code: "no_ai_cli",
      message: "No AI CLI (codex/claude/gemini/agy) was detected in the node service environment.",
      messageZh: "节点后台服务环境中未检测到任何可用 AI CLI（codex / claude / gemini / agy）。",
    });
  } else if (primary && !primary.available) {
    issues.push({
      level: "warn",
      code: "default_cli_missing",
      message: `Default adapter "${defaultAdapter}" was not found; pass another available adapter or install it.`,
      messageZh: `默认适配器「${defaultAdapter}」不可用，可安装对应 CLI 或改用已检测到的其他适配器。`,
    });
  }
  if (defaultSandbox && defaultSandbox !== "danger-full-access") {
    issues.push({
      level: "info",
      code: "sandbox_restricted",
      message: `Sandbox is "${defaultSandbox}"; cross-folder or VM QA requires "--sandbox danger-full-access".`,
      messageZh: `当前沙箱为 ${defaultSandbox}；跨目录或虚拟机验收需以 --sandbox danger-full-access 重启节点。`,
    });
  }
  for (const vm of vmRuntimes || []) {
    if (vm?.warning) {
      issues.push({
        level: "warn",
        code: `vm_${vm.type || "runtime"}_warning`,
        message: vm.warning,
        messageZh: vm.warning,
      });
    }
  }
  if (install?.isGit && install.dirty) {
    issues.push({
      level: "warn",
      code: "dirty_install",
      message: "DuoShip repo has uncommitted local changes; remote self-update is paused to protect them.",
      messageZh: "DuoShip 代码目录存在未提交改动，为避免覆盖已暂停远程自更新。",
    });
  }
  return issues;
}

export function runNodeDoctor({
  projectRoot = "",
  homeDir = getHomeStateDir(),
  defaultAdapter = "codex",
  defaultSandbox = "workspace-write",
  runnerHealth = {},
  pkgRoot = DEFAULT_PKG_ROOT,
  probeAiClis = detectAiClis,
  probeVmRuntimes = detectVmRuntimes,
  inspectInstall = inspectGitInstall,
} = {}) {
  const aiClis = probeAiClis();
  const vmRuntimes = probeVmRuntimes();
  const install = inspectInstall(pkgRoot);
  let service = { installed: false, running: false };
  try {
    service = createServiceManager({ role: "node", homeDir }).status();
  } catch {
    // 某些极简测试环境或非桌面会话可能无服务管理器
  }
  const issues = buildDoctorIssues({ defaultAdapter, defaultSandbox, aiClis, vmRuntimes, install });
  return {
    ok: !issues.some((item) => item.level === "error"),
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    nodeVersion: process.version,
    gitVersion: getGitVersion(),
    duoshipVersion: getDuoShipVersion(),
    defaultAdapter,
    defaultSandbox,
    workspaceRoot: projectRoot,
    busy: Boolean(runnerHealth.busy),
    queueLength: Number(runnerHealth.queueLength || 0),
    runningJobs: Number(runnerHealth.runningJobs || 0),
    aiClis,
    vmRuntimes,
    vms: vmRuntimes.flatMap((rt) => rt.vms || []),
    install,
    service,
    issues,
  };
}

export function performNodeSelfUpdate({
  pkgRoot = DEFAULT_PKG_ROOT,
  run = spawnSync,
} = {}) {
  const resolved = path.resolve(pkgRoot);
  const install = inspectGitInstall(resolved, { run });
  if (!install.isGit) {
    const err = new Error("Self-update requires a Git checkout of DuoShip. Update via your package manager instead.");
    err.status = 409;
    err.code = "NOT_GIT_CHECKOUT";
    throw err;
  }
  if (install.dirty) {
    const err = new Error("DuoShip repo has uncommitted local changes. Commit or stash them before updating.");
    err.status = 409;
    err.code = "DIRTY_WORKING_TREE";
    throw err;
  }
  if (!install.hasOrigin || !install.branch || install.branch === "HEAD") {
    const err = new Error("DuoShip repo is detached or missing origin remote; cannot fast-forward update safely.");
    err.status = 409;
    err.code = "NO_TRACKING_BRANCH";
    throw err;
  }

  const gitBin = findGitBin();
  const execGit = (args) => run(gitBin, ["-C", resolved, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
  });
  const fetchRes = execGit(["fetch", "origin", install.branch]);
  if (fetchRes.status !== 0) {
    const err = new Error(`git fetch failed: ${(fetchRes.stderr || fetchRes.stdout || "").trim() || `exit ${fetchRes.status}`}`);
    err.status = 502;
    throw err;
  }
  const pullRes = execGit(["pull", "--ff-only", "origin", install.branch]);
  if (pullRes.status !== 0) {
    const err = new Error(`git pull --ff-only failed: ${(pullRes.stderr || pullRes.stdout || "").trim() || `exit ${pullRes.status}`}`);
    err.status = 409;
    throw err;
  }
  const after = inspectGitInstall(resolved, { run });
  return {
    ok: true,
    branch: install.branch,
    beforeCommit: install.commit,
    afterCommit: after.commit,
    updated: Boolean(after.commit && after.commit !== install.commit),
    summary: String(pullRes.stdout || "").trim().slice(0, 400),
  };
}

export function scheduleNodeRestart({
  pkgRoot = DEFAULT_PKG_ROOT,
  homeDir = getHomeStateDir(),
  delayMs = 350,
} = {}) {
  let installed = false;
  try {
    installed = createServiceManager({ role: "node", homeDir }).status().installed;
  } catch {
    installed = false;
  }
  if (!installed) {
    return { scheduled: false, reason: "service_not_installed" };
  }
  const cliBin = path.join(path.resolve(pkgRoot), "bin", "duoship.mjs");
  const timer = setTimeout(() => {
    try {
      const child = spawn(process.execPath, [cliBin, "service", "restart", "--role", "node"], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, DUOSHIP_HOME: homeDir },
        windowsHide: true,
      });
      child.unref();
    } catch {
      // 忽略分离重启触发异常，保持原进程稳定
    }
  }, delayMs);
  timer.unref();
  return { scheduled: true };
}
