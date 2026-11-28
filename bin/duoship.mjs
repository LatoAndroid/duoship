#!/usr/bin/env node
/**
 * DuoShip Unified CLI.
 *
 * Usage:
 *   duoship doctor [--json]
 *   duoship init [--executor codex] [--force]
 *   duoship install-skills [--target all|antigravity|codex|claude] [--with-mcp]
 *   duoship ui [--port 4600] [--host 127.0.0.1] [--demo] [--relay <url>]
 *   duoship relay init|set-account|start [...]
 *   duoship bridge start [...]
 *   duoship mcp [--project-root <dir>]
 *   duoship node init|start [...]
 *   duoship task list|create|update|delete [...]
 *   duoship worktree create|status|diff|push-test|land|clean|tag-release [...]
 *   duoship qa recommend|ingest|export [...]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createBoardTask,
  deleteBoardTask,
  listBoardTasks,
  updateBoardTask,
} from "../src/core/board.mjs";
import {
  AGENT_ROLES,
  DUOSHIP_DIRNAME,
  ensurePrivateDir,
  findProjectRoot,
  getHomeStateDir,
  getNodeTokenPath,
  loadMeshConfig,
  loadProjectConfig,
  loadProjectRegistry, registerProject, useProject,
  readJsonIfExists,
  saveAgentSettings,
  saveMeshConfig,
  writeJson,
} from "../src/core/config.mjs";
import { detectCliDefaultModels, detectEnvironment, detectPeerAddress } from "../src/core/detect.mjs";
import {
  exportStaticHtmlReport,
  ingestQaRun,
  recommendQaPlan,
} from "../src/core/qa.mjs";
import {
  cleanTaskWorkspace,
  createTaskWorkspace,
  getTaskWorkspaceDiff,
  landTaskWorkspace,
  listTaskWorkspaces,
  pushTaskTestBranches,
  tagReleaseAcrossRepos,
} from "../src/core/worktree.mjs";
import { mutateTaskTimeline } from "../src/core/timeline.mjs";
import { startMcpServer } from "../src/mcp/server.mjs";
import { createPeerNodeServer, ensureNodeToken } from "../src/mesh/node-server.mjs";
import { createMeshClient } from "../src/mesh/mesh-client.mjs";
import { startBridge } from "../src/relay/bridge-client.mjs";
import { bridgeOptions, initRelayConfig, isLoopback, relayOptions, setRelayAccount } from "../src/relay/config.mjs";
import { startRelayServer } from "../src/relay/relay-server.mjs";
import { startUiServer } from "../src/ui/server.mjs";

const nodeMajor = Number((process.versions?.node || "0").split(".")[0]);
if (nodeMajor < 20) {
  console.error(
    `[duoship] Node.js >= 22 is recommended (minimum 20). Current runtime: ${process.version}. Please switch Node (e.g. nvm/fnm) and retry.`
  );
  process.exit(1);
}

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          if (flags[key] !== undefined) {
            flags[key] = Array.isArray(flags[key]) ? [...flags[key], next] : [flags[key], next];
          } else {
            flags[key] = next;
          }
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function asArray(val) {
  if (val === undefined || val === false || val === true) return [];
  const raw = Array.isArray(val) ? val : [val];
  return raw
    .flatMap((v) => String(v).split(","))
    .map((s) => s.trim())
    .filter(Boolean);
}

function linkSkillDir(sourceDir, targetDir) {
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  try {
    const stat = fs.lstatSync(targetDir);
    if (stat.isSymbolicLink() && fs.realpathSync(targetDir) === fs.realpathSync(sourceDir)) {
      return "already-linked";
    }
    const backup = `${targetDir}.bak.${Date.now()}`;
    fs.renameSync(targetDir, backup);
  } catch {
    // target does not exist
  }

  if (process.platform === "win32") {
    const res = spawnSync("cmd", ["/c", "mklink", "/J", targetDir, sourceDir], {
      encoding: "utf8",
    });
    if (res.status !== 0) {
      throw new Error(`mklink /J failed for ${targetDir}: ${res.stderr || res.stdout}`);
    }
  } else {
    fs.symlinkSync(sourceDir, targetDir, "dir");
  }
  return "linked";
}

function registerAntigravityMcp(mcpConfigPath, projectRoot) {
  fs.mkdirSync(path.dirname(mcpConfigPath), { recursive: true });
  let cfg = {};
  if (fs.existsSync(mcpConfigPath)) {
    const raw = fs.readFileSync(mcpConfigPath, "utf8").trim();
    if (raw) {
      cfg = JSON.parse(raw);
      const backup = `${mcpConfigPath}.bak.${Date.now()}`;
      fs.copyFileSync(mcpConfigPath, backup);
      console.log(`Backed up MCP config: ${backup}`);
    }
  }
  cfg.mcpServers = cfg.mcpServers || {};
  cfg.mcpServers.duoship = {
    command: process.execPath,
    args: [path.join(PKG_ROOT, "bin", "duoship.mjs"), "mcp"],
    env: {
      DUOSHIP_PROJECT_ROOT: projectRoot,
    },
  };
  fs.writeFileSync(mcpConfigPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  console.log(`Registered DuoShip MCP in: ${mcpConfigPath}`);
}

function printHelp() {
  console.log(`DuoShip v0.1.0 — Dual-Agent Coding, Adversarial Review & Visual QA Matrix Workbench

Commands:
  duoship doctor [--json]                     Inspect Git, Node, AI CLIs, VMs & repos
  duoship init [--executor codex] [--force]   Generate .duoship/ configs for current repo/polyrepo
  duoship install-skills [--target all] [--with-mcp]
                                              Install built-in Skills (and optional MCP config)
  duoship ui [--port 4600] [--host 127.0.0.1] [--demo] [--relay <url> | --relay-config [<file>]]
                                              Start bilingual local Web Workbench
  duoship relay init [--username <name>] [--password <pass> | --password-stdin] [--force]
                                              Create private relay credentials
  duoship relay set-account [--username <name>] [--password <pass> | --password-stdin]
                                              Change the browser account and password
  duoship relay start [--host 127.0.0.1] [--port 4620] [--base-path <path>] [--trust-proxy]
                      [--username <name>] [--password <pass> | --password-hash <hash>] [--bridge-token <token>]
                                              Run the self-hosted relay
                                              Account settings also read DUOSHIP_USERNAME,
                                              DUOSHIP_PASSWORD and DUOSHIP_PASSWORD_HASH
  duoship bridge start [--relay <url>] [--bridge-token <token>] [--target http://127.0.0.1:4610] [--name <label>]
                                              Connect a local Workbench to the relay
  duoship mcp                                 Run MCP stdio server (for Antigravity/Claude/Cursor)
  duoship project list|add|use               List, register or select a project folder
  duoship node init|start [...]               Configure or run symmetric Peer Node daemon
  duoship deliverables pull --peer <peer> --task <id>
                                              Pull a remote capture package
  duoship task list|create|update|delete      Manage file-based Kanban task cards
  duoship timeline append --task <id> --phase <phase> --status <status> --title <text>
                                              Record a stage, progress event or media attachment
  duoship models list|set [...]               View or configure exact AI models per role
  duoship worktree create|status|diff|push-test|land|clean|tag-release
                                              Manage isolated single/polyrepo Git worktrees
  duoship qa recommend|ingest|export          Risk-route QA matrix, ingest results, export HTML
`);
}

async function cmdInit(projectRoot, flags) {
  const env = detectEnvironment(projectRoot);
  const duoshipDir = path.join(projectRoot, DUOSHIP_DIRNAME);
  const projectFile = path.join(duoshipDir, "project.json");
  const matrixFile = path.join(duoshipDir, "qa-matrix.json");

  if (fs.existsSync(projectFile) && !flags.force) {
    console.log(`.duoship/project.json already exists at ${projectFile} (pass --force to overwrite).`);
    return;
  }

  const executor = String(flags.executor || "codex");
  const repos = env.workspace.repos.map((r) => ({
    id: r.id,
    path: r.path,
    aliases: r.path === "." ? ["root", "app"] : [r.id.replace(/^[^-]+-/, "")],
    verifyCommands: [],
  }));

  const projectCfg = {
    version: 1,
    name: path.basename(projectRoot),
    mode: env.workspace.mode,
    branchStrategy: "trunk-tag",
    protectedBranches: ["main", "master", "develop", "release"],
    maxReviewRounds: 2,
    defaultLandingMode: "review-first",
    agents: {
      orchestrator: "antigravity",
      executor,
      reviewer: "antigravity-subagent",
      qaRunner: executor,
    },
    agentProfiles: {
      orchestrator: { adapter: "antigravity", model: "", reasoningEffort: "" },
      executor: { adapter: executor, model: String(flags.model || ""), reasoningEffort: "xhigh" },
      reviewer: { adapter: "antigravity-subagent", model: "", reasoningEffort: "" },
      qaRunner: { adapter: executor, model: String(flags.model || ""), reasoningEffort: "high" },
    },
    adapters: {},
    repos,
    sharedLinks: ["AGENTS.md", "README.md", "docs"].filter((p) =>
      fs.existsSync(path.join(projectRoot, p))
    ),
    sensitivePatterns: ["auth-state.json", ".env", "node-token", "mesh.json"],
  };

  const targets = [
    {
      id: "local",
      label: `${os.hostname()} (${process.platform}/${process.arch})`,
      labelZh: `本机（${process.platform}/${process.arch}）`,
      peer: "self",
      kind: "host",
      os: process.platform,
      arch: process.arch,
      defaultEnabled: true,
    },
  ];
  for (const rt of env.vmRuntimes) {
    for (const vmLine of rt.vms.slice(0, 6)) {
      const vmId = `${rt.type}-${vmLine.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}`;
      targets.push({
        id: vmId,
        label: `${rt.type.toUpperCase()} VM: ${vmLine}`,
        labelZh: `${rt.type.toUpperCase()} 虚拟机：${vmLine}`,
        peer: "self",
        kind: "vm",
        vmRuntime: rt.type,
        vmName: vmLine,
        defaultEnabled: false,
      });
    }
  }

  const matrixCfg = {
    version: 1,
    targets,
    suites: [
      {
        id: "smoke",
        title: "Core Smoke Verification",
        titleZh: "核心冒烟验收",
        caseFile: "qa-cases/smoke.md",
      },
    ],
    routingRules: [
      {
        id: "default-smoke",
        match: ["src/", "app/", "packages/"],
        level: "L1",
        targets: ["local"],
        suites: ["smoke"],
        reason: "Core application source changed",
      },
    ],
  };

  fs.mkdirSync(path.join(duoshipDir, "board", "tasks"), { recursive: true });
  fs.mkdirSync(path.join(duoshipDir, "qa-cases"), { recursive: true });
  writeJson(projectFile, projectCfg);
  writeJson(matrixFile, matrixCfg);

  const gitignorePath = path.join(projectRoot, ".gitignore");
  try {
    const existingIgnore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : "";
    if (!existingIgnore.includes(".duoship/artifacts")) {
      const prefix = existingIgnore && !existingIgnore.endsWith("\n") ? "\n" : "";
      fs.appendFileSync(gitignorePath, `${prefix}.duoship/artifacts/\n`, "utf8");
    }
  } catch {
    // ignore read-only repo root
  }

  const smokePath = path.join(duoshipDir, "qa-cases", "smoke.md");
  if (!fs.existsSync(smokePath)) {
    fs.writeFileSync(
      smokePath,
      `# Core Smoke Verification\n\n## Goal\nVerify the application builds, launches cleanly, and completes the primary user journey.\n\n## Steps\n1. Start the application from the checked-out \`task/<id>\` branch.\n2. Exercise the changed flow and verify zero uncaught errors.\n3. Capture a clean PNG screenshot and a 3-8s GIF/WebM recording for any key UI interaction.\n\n## Pass Evidence\n- Exit code 0 on automated checks.\n- Screenshot saved and referenced in \`run-result.json\`.\n`,
      "utf8"
    );
  }

  console.log(`Initialized DuoShip in ${duoshipDir}`);
  console.log(`  - Mode: ${projectCfg.mode} (${repos.length} repo(s))`);
  console.log(`  - Executor adapter: ${executor}`);
  console.log(`  - Detected QA targets: ${targets.map((t) => t.id).join(", ")}`);
  console.log(`Next: run \`duoship ui\` to open the workbench, or \`duoship install-skills --with-mcp\`.`);
}

function cmdInstallSkills(projectRoot, flags) {
  const target = String(flags.target || "all").toLowerCase();
  const skillsSrcRoot = path.join(PKG_ROOT, "skills");
  const skillNames = fs
    .readdirSync(skillsSrcRoot)
    .filter((d) => fs.existsSync(path.join(skillsSrcRoot, d, "SKILL.md")));

  const targetDirs = [];
  if (target === "all" || target === "antigravity") {
    targetDirs.push(path.join(os.homedir(), ".gemini", "config", "skills"));
  }
  if (target === "all" || target === "codex") {
    targetDirs.push(path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "skills"));
  }
  if (target === "all" || target === "claude") {
    targetDirs.push(path.join(os.homedir(), ".claude", "skills"));
  }

  for (const destRoot of targetDirs) {
    for (const name of skillNames) {
      const status = linkSkillDir(path.join(skillsSrcRoot, name), path.join(destRoot, name));
      console.log(`[${status}] ${name} -> ${path.join(destRoot, name)}`);
    }
  }

  if (flags["with-mcp"]) {
    const mcpPath =
      typeof flags["mcp-config"] === "string"
        ? path.resolve(flags["mcp-config"])
        : path.join(os.homedir(), ".gemini", "config", "mcp_config.json");
    registerAntigravityMcp(mcpPath, projectRoot);
  }
}

async function cmdNode(projectRoot, subArgs, flags) {
  const action = subArgs[0];
  if (action === "init") {
    const nodeName =
      String(flags.name || os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-"));
    const bindHost = String(flags["bind-host"] || "127.0.0.1");
    const port = Number(flags.port || 4590);
    const peerHost = bindHost === "0.0.0.0" ? detectPeerAddress() : bindHost;
    const adapter = String(flags.adapter || "codex");
    const tokenFile = getNodeTokenPath();
    const token = ensureNodeToken(tokenFile, { rotate: Boolean(flags["rotate-token"]) });

    const mesh = loadMeshConfig();
    mesh.self = nodeName;
    mesh.peers[nodeName] = {
      url: `http://${peerHost.includes(":") ? `[${peerHost}]` : peerHost}:${port}`,
      token,
      defaultAdapter: adapter,
      tags: asArray(flags.tags).length
        ? asArray(flags.tags)
        : [process.platform, process.arch],
    };
    saveMeshConfig(mesh);

    const homeDir = getHomeStateDir();
    ensurePrivateDir(path.join(homeDir, "launchers"));
    const entryBin = path.join(PKG_ROOT, "bin", "duoship.mjs");

    if (process.platform === "win32") {
      const runPs1 = path.join(homeDir, "launchers", "start-duoship-node.ps1");
      fs.writeFileSync(
        runPs1,
        `& "${process.execPath}" "${entryBin}" node start --host "${bindHost}" --port ${port} --adapter "${adapter}" --project-root "${projectRoot}"\n`,
        "utf8"
      );
      const regPs1 = path.join(homeDir, "launchers", "register-windows-session1.ps1");
      fs.writeFileSync(
        regPs1,
        `$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File \`"${runPs1}\`""\n` +
          `$Trigger = New-ScheduledTaskTrigger -AtLogOn\n` +
          `$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest\n` +
          `$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)\n` +
          `Register-ScheduledTask -TaskName "DuoShipPeerNode" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force\n` +
          `Start-ScheduledTask -TaskName "DuoShipPeerNode"\n`,
        "utf8"
      );
      console.log(`Generated Windows Session 1 startup scripts:\n  ${runPs1}\n  ${regPs1}`);
    } else if (process.platform === "darwin") {
      const plistDir = path.join(os.homedir(), "Library", "LaunchAgents");
      fs.mkdirSync(plistDir, { recursive: true });
      const plistPath = path.join(plistDir, "io.duoship.node.plist");
      const logsDir = path.join(homeDir, "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      fs.writeFileSync(
        plistPath,
        `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n  <key>Label</key><string>io.duoship.node</string>\n  <key>ProgramArguments</key><array>\n    <string>${process.execPath}</string>\n    <string>${entryBin}</string>\n    <string>node</string><string>start</string>\n    <string>--host</string><string>${bindHost}</string>\n    <string>--port</string><string>${port}</string>\n    <string>--adapter</string><string>${adapter}</string>\n    <string>--project-root</string><string>${projectRoot}</string>\n  </array>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>StandardOutPath</key><string>${path.join(logsDir, "node.out.log")}</string>\n  <key>StandardErrorPath</key><string>${path.join(logsDir, "node.err.log")}</string>\n</dict></plist>\n`,
        "utf8"
      );
      console.log(`Generated macOS LaunchAgent: ${plistPath}`);
      console.log(`Activate with: launchctl load -w "${plistPath}"`);
    }

    if (bindHost === "0.0.0.0" && peerHost === "127.0.0.1") {
      console.warn("No Tailscale or LAN address found. Replace the loopback address before sharing this snippet.");
    }
    console.log(`\nPeer snippet to add to other machines' ~/.duoship/mesh.json -> peers:`);
    console.log(JSON.stringify({ [nodeName]: mesh.peers[nodeName] }, null, 2));
    return;
  }

  if (action === "start") {
    const host = String(flags.host || "127.0.0.1");
    const port = Number(flags.port || 4590);
    const adapter = String(flags.adapter || "codex");
    const sandbox = String(flags.sandbox || "workspace-write");
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      console.warn(
        `[duoship-node] Security notice: listening on http://${host}:${port}. Use an encrypted overlay (Tailscale / EasyTier / ZeroTier / SSH tunnel) or HTTPS reverse proxy so Bearer tokens are never sent in plaintext over untrusted LANs.`
      );
    }
    const srv = createPeerNodeServer({
      host,
      port,
      projectRoot,
      defaultAdapter: adapter,
      defaultSandbox: sandbox,
      tokenFile: typeof flags["token-file"] === "string" ? flags["token-file"] : getNodeTokenPath(),
    });
    const addr = await srv.start();
    console.log(`[duoship-node] Listening on http://${addr.host}:${addr.port} (adapter=${adapter}, sandbox=${sandbox}, projectRoot=${projectRoot})`);
    return;
  }

  throw new Error(`Unknown node subcommand "${action || ""}". Use "init" or "start".`);
}

async function readRelayPassword(flags) {
  const fromStdin = flags["password-stdin"];
  if (fromStdin === undefined) return flags.password;
  if (fromStdin !== true || flags.password !== undefined) {
    throw new Error("Use either --password <pass> or --password-stdin.");
  }

  let password = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    const end = chunk.indexOf("\n");
    password += end === -1 ? chunk : chunk.slice(0, end);
    if (end !== -1) return password.replace(/\r$/, "");
    if (password.length > 1025) throw new Error("Password must be at most 1024 characters.");
  }
  return password;
}

async function main() {
  const { positionals, flags } = parseFlags(process.argv.slice(2));
  const cmd = positionals[0];
  if (!cmd || cmd === "help" || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "relay") {
    const action = positionals[1];
    if (action === "init" || action === "set-account") {
      const password = await readRelayPassword(flags);
      const options = { username: flags.username, password };
      if (action === "init") {
        const file = initRelayConfig({ ...options, force: flags.force === true });
        console.log(`Created private relay config at ${file}.`);
        console.log("Use the account and password to sign in. Copy only bridgeToken to the Workbench host's private relay-client.json.");
        console.log("Run duoship relay start behind an HTTPS reverse proxy. See docs/self-hosting.md for setup.");
      } else {
        const file = setRelayAccount(options);
        console.log(`Updated the relay account in ${file}. Restart the relay to apply it.`);
      }
      return;
    }
    if (action !== "start") throw new Error("Use relay init, relay set-account or relay start.");
    const options = relayOptions(flags);
    const relay = await startRelayServer(options);
    console.log(`[duoship-relay] Listening on port ${relay.port} at ${options.basePath || "/"}`);
    stopOnSignal(() => relay.stop());
    return;
  }

  if (cmd === "bridge") {
    if (positionals[1] !== "start") throw new Error("Use bridge start.");
    const bridge = launchBridge(bridgeOptions(flags));
    stopOnSignal(() => bridge.stop());
    return;
  }

  if (cmd === "project") {
    const [action, target] = positionals.slice(1);
    if (!["list", "add", "use"].includes(action)) throw new Error("Use project list, add <dir>, or use <id-or-path>.");
    const result = action === "list" ? loadProjectRegistry()
      : action === "add" ? registerProject(target, { name: flags.name || "" }) : useProject(target);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const discoveredRoot = findProjectRoot();
  const registry = !flags["project-root"] && !flags.demo && !process.env.DUOSHIP_PROJECT_ROOT &&
    (cmd === "ui" || !fs.existsSync(path.join(discoveredRoot, DUOSHIP_DIRNAME, "project.json")))
    ? loadProjectRegistry() : null;
  const selectedRoot = registry?.projects.find((project) => project.id === registry.activeId)?.path;
  const projectRoot = flags["project-root"]
    ? path.resolve(String(flags["project-root"]))
    : selectedRoot || discoveredRoot;

  if (cmd === "doctor") {
    const report = detectEnvironment(projectRoot);
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`DuoShip Doctor (${report.hostname} — ${report.platform}/${report.arch})`);
      console.log(`  Node:      ${report.nodeVersion}`);
      console.log(`  Git:       ${report.gitVersion || "NOT FOUND"}`);
      console.log(`  ffmpeg:    ${report.ffmpeg.available ? "installed" : "not found (optional for GIFs)"}`);
      console.log(`  Tailscale: ${report.tailscale.available ? report.tailscale.output : "not found (optional for cross-network mesh)"}`);
      console.log(`  AI CLIs:   ${Object.entries(report.aiClis).map(([k, v]) => `${k}:${v.available ? "OK" : "-"}`).join("  ")}`);
      const detectedModels = Object.entries(report.cliDefaultModels || {})
        .filter(([, v]) => v?.model)
        .map(([k, v]) => `${k}=${v.model}`)
        .join("  ");
      console.log(`  Models:    ${detectedModels || "using CLI defaults (configure via `duoship models set`)"}`);
      console.log(`  VMs:       ${report.vmRuntimes.length ? report.vmRuntimes.map((r) => `${r.type}(${r.vms.length})`).join(", ") : "none detected"}`);
      console.log(`  Workspace: ${report.workspace.mode} (${report.workspace.repos.length} git repo(s))`);
    }
    return;
  }

  if (cmd === "init") return await cmdInit(projectRoot, flags);
  if (cmd === "install-skills") return cmdInstallSkills(projectRoot, flags);

  if (cmd === "mcp") {
    startMcpServer({ defaultProjectRoot: projectRoot });
    return;
  }

  if (cmd === "ui") {
    const host = String(flags.host || "127.0.0.1");
    const port = Number(flags.port || 4600);
    const demo = Boolean(flags.demo);
    const token = typeof flags.token === "string" ? flags.token : "";
    const attach = flags.relay !== undefined || flags["relay-config"] !== undefined || flags["bridge-token"] !== undefined;
    if (attach && !isLoopback(host)) throw new Error("A Workbench attached to a relay must listen on loopback.");
    const options = attach ? bridgeOptions(flags, true) : null;
    const srv = await startUiServer({ projectRoot, host, port, demo, token });
    if (options) {
      const targetHost = host === "::1" ? "[::1]" : host;
      const bridge = launchBridge({ ...options, target: `http://${targetHost}:${srv.port}` });
      stopOnSignal(async () => {
        await bridge.stop();
        await srv.stop();
      });
    }
    console.log(`[duoship-ui] Workbench running at http://${srv.host}:${srv.port} (project: ${projectRoot}${demo ? ", DEMO mode" : ""})`);
    return;
  }

  if (cmd === "node") return await cmdNode(projectRoot, positionals.slice(1), flags);
  if (cmd === "deliverables" && positionals[1] === "pull") {
    if (typeof flags.peer !== "string" || typeof flags.task !== "string") throw new Error("Use deliverables pull --peer <peer> --task <id>.");
    const manifest = await createMeshClient(projectRoot).pullRemoteCapture(flags.peer, flags.task);
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  if (cmd === "timeline" && positionals[1] === "append") {
    const stage = mutateTaskTimeline(projectRoot, flags.task, {
      stageId: flags["stage-id"],
      phase: flags.phase,
      status: flags.status,
      title: flags.title,
      summary: flags.summary,
      event: flags.event,
      media: flags.media,
    });
    console.log(JSON.stringify(stage, null, 2));
    return;
  }

  if (cmd === "task") {
    const sub = positionals[1];
    if (sub === "list") {
      const tasks = listBoardTasks(projectRoot);
      if (flags.json) console.log(JSON.stringify(tasks, null, 2));
      else {
        for (const t of tasks) {
          console.log(`[${t.status}] ${t.id} (${t.priority}) — ${t.title}`);
        }
      }
      return;
    }
    if (sub === "create") {
      const created = createBoardTask(projectRoot, {
        id: typeof flags.id === "string" ? flags.id : undefined,
        title: String(flags.title || positionals[2] || "New Task"),
        description: String(flags.description || ""),
        taskKind: flags["task-kind"] || "code",
        artifactDir: flags["artifact-dir"],
        deliveryHook: flags["delivery-hook"],
        priority: String(flags.priority || "medium"),
        repos: asArray(flags.repos),
        qaLevel: String(flags["qa-level"] || "L1"),
        qaTargets: asArray(flags["qa-targets"]),
        qaSuites: asArray(flags["qa-suites"]),
        executorAdapter: typeof flags["executor-adapter"] === "string" ? flags["executor-adapter"] : "",
        executorModel: typeof flags["executor-model"] === "string" ? flags["executor-model"] : "",
        reviewerAdapter: typeof flags["reviewer-adapter"] === "string" ? flags["reviewer-adapter"] : "",
        reviewerModel: typeof flags["reviewer-model"] === "string" ? flags["reviewer-model"] : "",
        qaAdapter: typeof flags["qa-adapter"] === "string" ? flags["qa-adapter"] : "",
        qaModel: typeof flags["qa-model"] === "string" ? flags["qa-model"] : "",
      });
      console.log(JSON.stringify(created, null, 2));
      return;
    }
    if (sub === "update") {
      const updated = updateBoardTask(projectRoot, positionals[2], {
        status: typeof flags.status === "string" ? flags.status : undefined,
        priority: typeof flags.priority === "string" ? flags.priority : undefined,
        qaLevel: typeof flags["qa-level"] === "string" ? flags["qa-level"] : undefined,
        qaTargets: flags["qa-targets"] ? asArray(flags["qa-targets"]) : undefined,
        qaSuites: flags["qa-suites"] ? asArray(flags["qa-suites"]) : undefined,
        executorAdapter: typeof flags["executor-adapter"] === "string" ? flags["executor-adapter"] : undefined,
        executorModel: typeof flags["executor-model"] === "string" ? flags["executor-model"] : undefined,
        reviewerAdapter: typeof flags["reviewer-adapter"] === "string" ? flags["reviewer-adapter"] : undefined,
        reviewerModel: typeof flags["reviewer-model"] === "string" ? flags["reviewer-model"] : undefined,
        qaAdapter: typeof flags["qa-adapter"] === "string" ? flags["qa-adapter"] : undefined,
        qaModel: typeof flags["qa-model"] === "string" ? flags["qa-model"] : undefined,
        appendLog: typeof flags.log === "string" ? flags.log : undefined,
      });
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    if (sub === "delete") {
      const ok = deleteBoardTask(projectRoot, positionals[2]);
      console.log(ok ? `Deleted task ${positionals[2]}` : `Task not found: ${positionals[2]}`);
      return;
    }
    throw new Error(`Unknown task subcommand: ${sub}`);
  }

  if (cmd === "models") {
    const sub = positionals[1] || "list";
    if (sub === "list") {
      const cfg = loadProjectConfig(projectRoot);
      const defaults = detectCliDefaultModels();
      if (flags.json) {
        console.log(JSON.stringify({ roles: cfg.agentProfiles, modelCatalog: cfg.modelCatalog, detectedDefaults: defaults }, null, 2));
      } else {
        console.log(`DuoShip Agent & Model Bindings (${projectRoot}):`);
        for (const role of AGENT_ROLES) {
          const p = cfg.agentProfiles[role];
          const detected = defaults[p.adapter]?.model ? ` (CLI default: ${defaults[p.adapter].model})` : "";
          const modelLabel = p.model || `CLI default${detected}`;
          const effortLabel = p.reasoningEffort ? ` [effort=${p.reasoningEffort}]` : "";
          console.log(`  ${role.padEnd(13)} -> adapter=${p.adapter}  model=${modelLabel}${effortLabel}`);
        }
      }
      return;
    }
    if (sub === "set") {
      const role = positionals[2];
      if (!role) throw new Error(`Usage: duoship models set <${AGENT_ROLES.join("|")}> [--adapter ...] [--model ...] [--effort ...]`);
      const saved = saveAgentSettings(projectRoot, {
        role,
        adapter: typeof flags.adapter === "string" ? flags.adapter : undefined,
        model: flags.model !== undefined ? String(flags.model === true ? "" : flags.model) : undefined,
        reasoningEffort: flags.effort !== undefined ? String(flags.effort === true ? "" : flags.effort) : undefined,
      });
      console.log(JSON.stringify(saved.roles[role], null, 2));
      return;
    }
    throw new Error(`Unknown models subcommand: ${sub}. Use "list" or "set".`);
  }

  if (cmd === "worktree") {
    const sub = positionals[1];
    const wsRoot = typeof flags["workspaces-root"] === "string" ? flags["workspaces-root"] : undefined;
    if (sub === "create") {
      const m = createTaskWorkspace(projectRoot, {
        taskId: positionals[2],
        repos: asArray(flags.repos),
        title: String(flags.title || ""),
        baseBranch: typeof flags["base-branch"] === "string" ? flags["base-branch"] : "",
        workspacesRoot: wsRoot,
      });
      console.log(JSON.stringify(m, null, 2));
      return;
    }
    if (sub === "status") {
      console.log(JSON.stringify(listTaskWorkspaces(projectRoot, wsRoot), null, 2));
      return;
    }
    if (sub === "diff") {
      const d = getTaskWorkspaceDiff(projectRoot, positionals[2], {
        full: Boolean(flags.full),
        workspacesRoot: wsRoot,
      });
      console.log(JSON.stringify(d, null, 2));
      return;
    }
    if (sub === "push-test") {
      console.log(JSON.stringify(pushTaskTestBranches(projectRoot, positionals[2], { workspacesRoot: wsRoot }), null, 2));
      return;
    }
    if (sub === "land") {
      console.log(
        JSON.stringify(
          landTaskWorkspace(projectRoot, positionals[2], {
            push: Boolean(flags.push),
            ffOnly: Boolean(flags["ff-only"]),
            keepRemoteBranch: Boolean(flags["keep-remote-branch"]),
            skipReviewGate: Boolean(flags["skip-review-gate"]),
            workspacesRoot: wsRoot,
          }),
          null,
          2
        )
      );
      return;
    }
    if (sub === "clean") {
      console.log(
        JSON.stringify(
          cleanTaskWorkspace(projectRoot, positionals[2], {
            force: Boolean(flags.force),
            deleteRemote: Boolean(flags["delete-remote"]),
            workspacesRoot: wsRoot,
          }),
          null,
          2
        )
      );
      return;
    }
    if (sub === "tag-release") {
      console.log(
        JSON.stringify(
          tagReleaseAcrossRepos(projectRoot, positionals[2], {
            repos: asArray(flags.repos),
            message: String(flags.message || ""),
            push: Boolean(flags.push),
          }),
          null,
          2
        )
      );
      return;
    }
    throw new Error(`Unknown worktree subcommand: ${sub}`);
  }

  if (cmd === "qa") {
    const sub = positionals[1];
    if (sub === "recommend") {
      const plan = recommendQaPlan(
        projectRoot,
        asArray(flags.files),
        typeof flags.level === "string" ? flags.level : ""
      );
      console.log(JSON.stringify(plan, null, 2));
      return;
    }
    if (sub === "ingest") {
      const filePath = path.resolve(positionals[2]);
      const data = readJsonIfExists(filePath, null);
      if (!data) throw new Error(`Cannot read ${filePath}`);
      const res = ingestQaRun(projectRoot, data, { sourceDir: path.dirname(filePath) });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (sub === "export") {
      const res = exportStaticHtmlReport(
        projectRoot,
        positionals[2],
        typeof flags.out === "string" ? flags.out : ""
      );
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    throw new Error(`Unknown qa subcommand: ${sub}`);
  }

  throw new Error(`Unknown command "${cmd}". Run \`duoship --help\`.`);
}

function launchBridge(options) {
  const label = options.name ? ` (${options.name})` : "";
  return startBridge({
    ...options,
    onStatus(status) {
      const messages = {
        connected: "Connected to relay",
        reconnecting: "Relay unavailable. Retrying automatically",
        replaced: "Another bridge took over. Restart this bridge to connect again",
      };
      console.log(`[duoship-bridge]${label} ${messages[status]}.`);
    },
  });
}

function stopOnSignal(stop) {
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    stop().catch(() => { process.exitCode = 1; });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(`[duoship] Error: ${err.message || err}`);
  process.exit(1);
});
