/**
 * Environment, Repository, AI CLI, and VM Runtime Auto-Detector.
 * Powers both `duoship doctor`, `duoship init`, and the `duoship-setup` Agent-First Skill.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWindowsCmdLine, findClaudeBin, findCodexBin, findGeminiBin, resolveExecutableOnPath } from "./adapters.mjs";
import { getCurrentBranch, getGitVersion } from "./git.mjs";

function probeCommand(cmd, args = ["--version"]) {
  const resolved = resolveExecutableOnPath(cmd);
  let res;
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(resolved)) {
    const comspec = process.env.ComSpec || "cmd.exe";
    const cmdLine = `"${buildWindowsCmdLine(resolved, args)}"`;
    res = spawnSync(comspec, ["/d", "/s", "/c", cmdLine], {
      encoding: "utf8",
      timeout: 4000,
      windowsVerbatimArguments: true,
    });
  } else {
    res = spawnSync(resolved, args, { encoding: "utf8", timeout: 4000 });
  }
  if (res.status === 0) {
    const lines = `${res.stdout || ""}\n${res.stderr || ""}`
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("WARNING:"));
    return {
      available: true,
      bin: resolved,
      output: lines[0] || "",
    };
  }
  return { available: false, bin: resolved, output: "" };
}

export function detectRepositories(rootDir) {
  const resolved = path.resolve(rootDir);
  const repos = [];
  const rootHasGit = fs.existsSync(path.join(resolved, ".git"));

  const childRepos = [];
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const childDir = path.join(resolved, entry.name);
    if (fs.existsSync(path.join(childDir, ".git"))) {
      childRepos.push({
        id: entry.name,
        path: entry.name,
        branch: safeBranch(childDir),
        stack: detectStack(childDir),
      });
    }
  }

  if (childRepos.length > 0) {
    return { mode: "polyrepo", rootHasGit, repos: childRepos };
  }
  if (rootHasGit) {
    repos.push({
      id: path.basename(resolved),
      path: ".",
      branch: safeBranch(resolved),
      stack: detectStack(resolved),
    });
    return { mode: "single", rootHasGit: true, repos };
  }
  return { mode: "single", rootHasGit: false, repos: [] };
}

function safeBranch(dir) {
  try {
    return getCurrentBranch(dir);
  } catch {
    return "unknown";
  }
}

function detectStack(dir) {
  const tags = [];
  if (fs.existsSync(path.join(dir, "package.json"))) {
    tags.push("node");
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.electron) tags.push("electron");
      if (deps.next) tags.push("nextjs");
      if (deps.vue) tags.push("vue");
      if (deps.react) tags.push("react");
      if (deps.playwright || deps["@playwright/test"]) tags.push("playwright");
    } catch {
      // ignore
    }
  }
  if (fs.existsSync(path.join(dir, "pom.xml"))) tags.push("java-maven");
  if (fs.existsSync(path.join(dir, "pyproject.toml")) || fs.existsSync(path.join(dir, "requirements.txt"))) {
    tags.push("python");
  }
  if (fs.existsSync(path.join(dir, "Cargo.toml"))) tags.push("rust");
  if (fs.existsSync(path.join(dir, "go.mod"))) tags.push("go");
  if (fs.readdirSync(dir).some((f) => f.endsWith(".csproj") || f.endsWith(".sln"))) {
    tags.push("dotnet");
  }
  return tags;
}

export function detectAiClis() {
  const codexBin = findCodexBin();
  const claudeBin = findClaudeBin();
  const geminiBin = findGeminiBin();
  return {
    codex: probeCommand(codexBin, ["--version"]),
    claude: probeCommand(claudeBin, ["--version"]),
    gemini: probeCommand(geminiBin, ["--version"]),
    agy: probeCommand("agy", ["--version"]),
  };
}

export function detectVmRuntimes(options = {}) {
  const spawn = options.spawn || spawnSync;
  const exists = options.existsSync || fs.existsSync;
  const readdir = options.readdirSync || fs.readdirSync;
  const homeDir = options.homeDir || os.homedir();
  const runtimes = [];

  // 1. UTM (macOS Apple Silicon / QEMU)
  const resolveBin = options.resolveExecutableOnPath || resolveExecutableOnPath;
  const utmBins = options.utmBins || ["utmctl", "/Applications/UTM.app/Contents/MacOS/utmctl"];
  for (const rawBin of utmBins) {
    const bin = path.isAbsolute(rawBin) ? rawBin : resolveBin(rawBin);
    if (!path.isAbsolute(bin) || !exists(bin)) continue;
    const res = spawn(bin, ["list"], { encoding: "utf8", timeout: 4000 });
    if (res.error?.code === "ENOENT") continue;
    if (res.status === 0) {
      const vms = (res.stdout || "")
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean);
      runtimes.push({ type: "utm", bin, available: true, vms });
      break;
    }
    // UTM 已安装但 utmctl 受 macOS 自动化权限（-1743）或非图形会话限制时，
    // 仍标记已安装、尽力扫描标准 .utm 目录，并返回明确诊断提示。
    const bundleVms = [];
    const utmDocsDir = path.join(homeDir, "Library", "Containers", "com.utmapp.UTM", "Data", "Documents");
    try {
      if (exists(utmDocsDir)) {
        for (const entry of readdir(utmDocsDir, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.endsWith(".utm")) {
            bundleVms.push(entry.name.replace(/\.utm$/, ""));
          }
        }
      }
    } catch {
      // 忽略沙箱或系统目录权限限制
    }
    const detail = `${res.stderr || ""}\n${res.stdout || ""}`.trim();
    const warning = /-1743|SSH sessions|before logging in/i.test(detail)
      ? "UTM 已安装，但 utmctl 缺少 macOS 自动化权限（OSStatus -1743）或处于非图形会话；请在“系统设置 → 隐私与安全性 → 自动化”授权，或在桌面会话中运行。"
      : (detail.split(/\r?\n/).find(Boolean)
        || (res.signal ? `utmctl list terminated by signal ${res.signal}` : `utmctl list exited with status ${res.status ?? "unknown"}`));
    runtimes.push({ type: "utm", bin, available: true, vms: bundleVms.sort(), warning });
    break;
  }

  // 2. VMware Fusion / Workstation (vmrun)
  const vmrunBins = [
    "vmrun",
    "/Applications/VMware Fusion.app/Contents/Public/vmrun",
    "C:\\Program Files (x86)\\VMware\\VMware Workstation\\vmrun.exe",
  ];
  for (const bin of vmrunBins) {
    if ((bin.startsWith("/") || bin.includes(":\\")) && !fs.existsSync(bin)) continue;
    const res = spawnSync(bin, ["list"], { encoding: "utf8", timeout: 4000 });
    if (res.status === 0) {
      const runningVms = (res.stdout || "")
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean);
      const discovered = new Set(runningVms.map((p) => path.basename(p, ".vmx")));
      // Also scan standard VMware Fusion bundle directory so stopped VMs are discovered too.
      const fusionDir = path.join(os.homedir(), "Virtual Machines.localized");
      try {
        if (fs.existsSync(fusionDir)) {
          for (const entry of fs.readdirSync(fusionDir, { withFileTypes: true })) {
            if (entry.isDirectory() && entry.name.endsWith(".vmwarevm")) {
              discovered.add(entry.name.replace(/\.vmwarevm$/, ""));
            }
          }
        }
      } catch {
        // ignore sandbox / permission restriction
      }
      runtimes.push({ type: "vmware", bin, available: true, vms: [...discovered] });
      break;
    }
  }

  // 3. Parallels Desktop (prlctl)
  const prl = probeCommand("prlctl", ["list", "--all"]);
  if (prl.available) {
    runtimes.push({ type: "parallels", bin: "prlctl", available: true, vms: [] });
  }

  // 4. Docker
  const docker = probeCommand("docker", ["--version"]);
  if (docker.available) {
    runtimes.push({ type: "docker", bin: "docker", available: true, vms: [] });
  }

  return runtimes;
}

export function detectCliDefaultModels() {
  const defaults = {
    codex: { model: "", reasoningEffort: "", source: "" },
  };

  // Codex CLI default from env or ~/.codex/config.toml (read-only best effort)
  if (process.env.CODEX_MODEL) {
    defaults.codex.model = process.env.CODEX_MODEL.trim();
    defaults.codex.source = "env:CODEX_MODEL";
  } else {
    try {
      const codexCfg = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
      if (fs.existsSync(codexCfg)) {
        const text = fs.readFileSync(codexCfg, "utf8");
        const m = text.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
        const e = text.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m);
        if (m) {
          defaults.codex.model = m[1].trim();
          defaults.codex.source = "~/.codex/config.toml";
        }
        if (e) defaults.codex.reasoningEffort = e[1].trim();
      }
    } catch {
      // sandbox or unreadable home config
    }
  }

  return defaults;
}

export function detectEnvironment(rootDir) {
  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    gitVersion: getGitVersion(),
    ffmpeg: probeCommand("ffmpeg", ["-version"]),
    tailscale: probeCommand("tailscale", ["version"]),
    aiClis: detectAiClis(),
    cliDefaultModels: detectCliDefaultModels(),
    vmRuntimes: detectVmRuntimes(),
    workspace: detectRepositories(rootDir),
  };
}

export function detectPeerAddress(interfaces, mode = "legacy") {
  if (mode === "local" || mode === "relay") return "127.0.0.1";
  interfaces ??= os.networkInterfaces();
  const addresses = Object.values(interfaces).flat().filter((entry) => entry &&
    (entry.family === "IPv4" || entry.family === 4) && !entry.internal).map((entry) => entry.address);
  const overlay = addresses.find((ip) => {
    const [first, second] = ip.split(".").map(Number);
    return first === 100 && second >= 64 && second <= 127;
  });
  const lan = addresses.find((ip) => {
    const [first, second] = ip.split(".").map(Number);
    return first === 10 || (first === 192 && second === 168) || (first === 172 && second >= 16 && second <= 31);
  });
  if (mode === "lan") {
    if (!lan) throw new Error("No private LAN IPv4 address found. Connect to your LAN or pass --bind-host.");
    return lan;
  }
  if (mode === "tailscale") {
    if (!overlay) throw new Error("No Tailscale IPv4 address found. Connect to Tailscale or pass --bind-host.");
    return overlay;
  }
  return overlay || lan || addresses.find((ip) => !/^(?:0\.|169\.254\.)/.test(ip)) || "127.0.0.1";
}
