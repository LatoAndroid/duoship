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
  connectionMode,
  DEFAULT_SENSITIVE_PATTERNS,
  DUOSHIP_DIRNAME,
  findProjectRoot,
  getHomeStateDir,
  getNodeTokenPath,
  loadMeshConfig,
  meshPeers,
  loadProjectConfig,
  loadProjectRegistry, registerProject, useProject,
  readJsonIfExists,
  saveAgentSettings,
  updateMeshConfig,
  validateConnectionMode,
  writeJson,
} from "../src/core/config.mjs";
import { detectCliDefaultModels, detectEnvironment, detectPeerAddress, detectRepositories, detectVmRuntimes } from "../src/core/detect.mjs";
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
import { deleteFlow, getFlow, listFlows, saveFlow } from "../src/core/flows.mjs";
import { mutateTaskTimeline } from "../src/core/timeline.mjs";
import { startMcpServer } from "../src/mcp/server.mjs";
import { createPeerNodeServer, ensureNodeToken } from "../src/mesh/node-server.mjs";
import { createMeshClient } from "../src/mesh/mesh-client.mjs";
import { startBridge, startPeerBridge } from "../src/relay/bridge-client.mjs";
import { bridgeOptions, editRelayPeer, initRelayConfig, isLoopback, listRelayPeers, relayOptions, relayPeerOptions, setRelayAccount, relayCredentials, relayEndpoint, checkBridgeToken, saveJoinedPeer } from "../src/relay/config.mjs";
import { createServiceManager } from "../src/core/service.mjs";
import { createHubClient, importHubBoard, relayRequest } from "../src/relay/hub-client.mjs";
import { hubProjectSlug } from "../src/relay/hub-project.mjs";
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
  duoship ui [--port 4600] [--host 127.0.0.1] [--demo] [--mode <mode>] [--relay <url> | --relay-config [<file>]]
                                              Start bilingual local Web Workbench
  duoship mode [show | set <local|lan|tailscale|relay>]
  duoship relay init [--username <name>] [--password <pass> | --password-stdin] [--force]
                                              Create private relay credentials
  duoship relay set-account [--username <name>] [--password <pass> | --password-stdin]
                                              Change the browser account and password
  duoship relay peer add <peerId> [--tags <a,b>] [--token <tok> | --token-stdin]
  duoship relay peer list
  duoship relay peer rotate <peerId> [--token <tok> | --token-stdin]
  duoship relay peer remove <peerId>
  duoship relay start [--host 127.0.0.1] [--port 4620] [--base-path <path>] [--trust-proxy] [--proxy-bridge]
                      [--username <name>] [--password <pass> | --password-hash <hash>] [--bridge-token <token>]
                                              Run the shared Relay Hub
  duoship relay invite <id> [--tags <a,b>] [--ttl <seconds>] [--rotate] [--relay <url>] [--json]
  duoship join --relay <url> (--code <code> | --code-stdin) [--project-root <dir>] [--adapter <name>] [--sandbox <mode>] [--no-service]
  duoship service <install|restart|stop|status> [--role node|ui] [--mode <mode>] [--port <port>] [--sandbox <mode>] [--project-root <dir>]
  duoship hub import [<dir>] [--project <slug>]
                                              Account settings also read DUOSHIP_USERNAME,
                                              DUOSHIP_PASSWORD and DUOSHIP_PASSWORD_HASH
  duoship bridge start [--relay <url>] [--bridge-token <token>] [--target http://127.0.0.1:4610] [--name <label>]
                                              Connect a local Workbench to the relay
  duoship mcp                                 Run MCP stdio server (for Antigravity/Claude/Cursor)
  duoship project list|add|use               List, register or select a project folder
  duoship node init|start [...]               Configure or run symmetric Peer Node daemon
  duoship node init --mode <lan|tailscale> [--bind-host <ip>] [--name <name>]
  duoship node init --mode relay [--relay <url>] [--peer-id <id>] [--peer-token <tok> | --peer-token-stdin]
  duoship node start --mode relay
  duoship deliverables pull --peer <peer> --task <id>
                                              Pull a remote capture package
  duoship task list|create|update|delete      Manage file-based Kanban task cards
  duoship task create --flow <id>            Choose a task flow
  duoship flow list|show <id>|save <file>|delete <id>
  duoship timeline append --task <id> --phase <phase> --status <status> --title <text>
                                              Record a stage, progress event or media attachment
  duoship models list|set [...]               View or configure exact AI models per role
  duoship worktree create|status|diff|push-test|land|clean|tag-release
                                              Manage isolated single/polyrepo Git worktrees
  duoship qa recommend|ingest|export          Risk-route QA matrix, ingest results, export HTML
`);
}

async function cmdInit(projectRoot, flags) {
  const duoshipDir = path.join(projectRoot, DUOSHIP_DIRNAME);
  const projectFile = path.join(duoshipDir, "project.json");
  const matrixFile = path.join(duoshipDir, "qa-matrix.json");

  if (fs.existsSync(projectFile) && !flags.force) {
    console.log(`.duoship/project.json already exists at ${projectFile} (pass --force to overwrite).`);
    return;
  }

  const executor = String(flags.executor || "codex");
  const workspace = detectRepositories(projectRoot);
  const repos = workspace.repos.map((r) => ({
    id: r.id,
    path: r.path,
    aliases: r.path === "." ? ["root", "app"] : [r.id.replace(/^[^-]+-/, "")],
    verifyCommands: [],
  }));

  const projectCfg = {
    version: 1,
    name: path.basename(projectRoot),
    mode: workspace.mode,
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
    sensitivePatterns: DEFAULT_SENSITIVE_PATTERNS,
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
  for (const rt of detectVmRuntimes()) {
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

function serviceCommand(role, args) {
  return [process.execPath, path.join(PKG_ROOT, "bin", "duoship.mjs"), role, ...(role === "node" ? ["start"] : []), ...args];
}

function writeNodeLauncher(args) {
  const file = createServiceManager().writeLauncher(serviceCommand("node", args));
  console.log("Generated the startup configuration at " + file);
}

function serviceArgs(role, projectRoot, flags, forcedMode) {
  const mesh = loadMeshConfig();
  const mode = forcedMode ?? connectionMode(mesh, flags.mode);
  validateConnectionMode(mode);
  const args = ["--mode", mode, "--project-root", fs.realpathSync(projectRoot)];
  const defaultPort = role === "ui" ? 4600 : mode === "relay" ? 0 : 4590;
  const port = Number(flags.port ?? defaultPort);
  if (flags.port === true || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid service port.");
  if (flags.adapter !== undefined && (typeof flags.adapter !== "string" || !/^[\w.-]{1,48}$/.test(flags.adapter))) {
    throw new Error("Invalid adapter name.");
  }
  if (flags.sandbox !== undefined && (typeof flags.sandbox !== "string" || !["read-only", "workspace-write", "danger-full-access"].includes(flags.sandbox))) {
    throw new Error("Invalid sandbox mode. Expected read-only, workspace-write, or danger-full-access.");
  }
  if (role === "ui" || flags.port !== undefined || !["lan", "tailscale"].includes(mode)) args.push("--port", String(port));
  if (role === "node" && flags.adapter) args.push("--adapter", flags.adapter);
  if (role === "node" && flags.sandbox) args.push("--sandbox", flags.sandbox);
  return args;
}

async function cmdJoin(projectRoot, flags) {
  relayEndpoint(flags.relay);
  if (flags["no-service"] !== undefined && flags["no-service"] !== true) throw new Error("Use --no-service as a flag without a value.");
  const args = serviceArgs("node", projectRoot, flags, "relay");
  const code = await readSecretOption(flags, "code", 43);
  if (typeof code !== "string" || !/^[\w-]{43}$/.test(code)) throw new Error("Enter a valid invite code.");
  let peer;
  try {
    peer = await relayRequest(flags.relay, "/_peer/join", { method: "POST", body: { code } });
  } catch (error) {
    if (error.status === 401) throw new Error("The invite expired or was already used. Generate a new invite.");
    if (error.status === 429) throw new Error("Too many join attempts. Wait before trying again.");
    throw new Error("Could not redeem the invite. Check the relay URL and try again.");
  }
  saveJoinedPeer(flags.relay, peer);
  updateMeshConfig((mesh) => { mesh.self = peer.peerId; mesh.mode = "relay"; });
  ensureNodeToken();
  if (flags["no-service"] === true) {
    console.log("Joined the relay. Run duoship node start --mode relay to go online.");
    return;
  }
  try {
    createServiceManager().install(serviceCommand("node", args), { replaceUi: true });
  } catch (error) {
    throw new Error(`Device joined, but automatic startup could not be configured. Run duoship service install --mode relay to retry. ${error.message}`);
  }
  for (let attempt = 0; attempt < 12; attempt++) {
    const health = await relayRequest(flags.relay, `/_hub/peers/${peer.peerId}/health`, { token: peer.peerToken, timeoutMs: 1500 }).catch(() => null);
    if (health?.ok === true) {
      console.log("Joined the relay. Device is online and will start automatically at sign-in.");
      // 在后台服务真实运行环境下直接输出自检摘要，避免装完看似成功、跑任务时才报错。
      const availableClis = Object.entries(health.aiClis || {})
        .filter(([, info]) => info?.available)
        .map(([name, info]) => `${name}${info.output ? ` (${info.output})` : ""}`);
      if (availableClis.length > 0) {
        console.log(`  Service check: AI CLI OK — ${availableClis.join(", ")}`);
      } else if (health.aiClis) {
        console.log("  Warning: no AI CLI (codex/claude/gemini) was detected in the background service environment. Install one or check PATH, then run `duoship service restart`.");
      }
      if (health.defaultSandbox) {
        const hint = health.defaultSandbox !== "danger-full-access"
          ? " (for cross-folder/VM QA, re-run with --sandbox danger-full-access)"
          : "";
        console.log(`  Sandbox: ${health.defaultSandbox}${hint}`);
      }
      for (const vm of health.vmRuntimes || []) {
        if (vm?.warning) console.log(`  Warning (${vm.type || "vm"}): ${vm.warning}`);
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Device joined, but is still offline. Check duoship service status and the node logs, then restart the service.");
}

function cmdService(action, projectRoot, flags) {
  const role = flags.role ?? "node";
  const service = createServiceManager({ role });
  if (action === "install") {
    const args = serviceArgs(role, projectRoot, flags, flags.mode === undefined && connectionMode(loadMeshConfig()) === "legacy" ? "local" : undefined);
    if (role === "ui" && args[1] === "relay") {
      try { bridgeOptions({}, true); } catch {
        throw new Error("The shared Workbench runs on the Relay Hub. Install the node service to connect this device.");
      }
    }
    if (role === "node") ensureNodeToken();
    service.install(serviceCommand(role, args));
    console.log(`Installed and started the DuoShip ${role} service.`);
  } else if (action === "restart" || action === "stop") {
    service[action]();
    console.log(action === "restart" ? "Service restarted." : "Service stopped.");
  } else if (action !== "status") {
    throw new Error("Use service install, restart, stop, or status.");
  }
  if (action === "status") {
    const { installed, running } = service.status();
    if (flags.json) console.log(JSON.stringify({ installed, running }));
    else console.log(running ? "Running" : installed ? "Installed, stopped" : "Service is not installed");
  }
}

async function cmdRelayInvite(peerId, flags) {
  let credentials;
  try { credentials = relayCredentials(); } catch (error) {
    // 中继主机可直接使用其私有配置访问正在运行的服务。
    if (error.code !== "ENOENT" && !/Bridge token/.test(error.message)) throw error;
  }
  let relay;
  let advertised;
  let token;
  let scope;
  if (credentials) {
    relay = credentials.relay;
    advertised = flags.relay ?? relay;
    token = credentials.token;
    scope = credentials.bridge ? "/_bridge" : "/_hub";
  } else {
    const config = relayOptions(flags);
    checkBridgeToken(config.bridgeToken);
    const host = isLoopback(config.host) ? config.host : config.host === "::" ? "::1" : "127.0.0.1";
    relay = `http://${urlHost(host)}:${config.port}${config.basePath}`;
    advertised = flags.relay ?? config.publicUrl ?? relay;
    token = config.bridgeToken;
    scope = "/_bridge";
  }
  relayEndpoint(advertised);
  const result = await relayRequest(relay, scope + "/invites", { method: "POST", token, body: {
    peerId, ...(flags.tags === undefined ? {} : { tags: asArray(flags.tags) }),
    ttlSec: flags.ttl === undefined ? undefined : flags.ttl === true ? null : Number(flags.ttl), rotate: flags.rotate === true,
  } });
  const { inviteCode, expiresAt } = result;
  if (typeof inviteCode !== "string" || !/^[\w-]{43}$/.test(inviteCode)) throw new Error("The relay did not return an invite.");
  const command = `duoship join --relay "${advertised}" --code ${inviteCode}`;
  if (flags.json) console.log(JSON.stringify({ peerId, expiresAt, inviteCode, relay: advertised, command }));
  else console.log(`Invite expires at ${expiresAt}\n${command}`);
}

async function cmdNode(projectRoot, subArgs, flags) {
  const action = subArgs[0];
  const attach = action === "start" && ["relay", "relay-config", "peer-token", "peer-token-stdin"]
    .some((flag) => flags[flag] !== undefined);
  if (attach && flags.mode !== undefined && flags.mode !== "relay") throw new Error("Relay flags require --mode relay.");
  const mesh = loadMeshConfig();
  const mode = connectionMode(mesh, attach ? "relay" : flags.mode);
  const loopbackOnly = mode === "relay" || mode === "local";
  const adapter = String(flags.adapter || "codex");
  const port = Number(flags.port ?? (mode === "relay" ? 0 : 4590));
  if (flags.port === true || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("Invalid node port.");
  }
  if (action === "init") {
    if (flags["bind-host"] !== undefined && typeof flags["bind-host"] !== "string") {
      throw new Error("Pass one address to --bind-host.");
    }
    const bindHost = flags["bind-host"] || (["lan", "tailscale"].includes(mode) ? detectPeerAddress(undefined, mode) : "127.0.0.1");
    if (loopbackOnly && !isLoopback(bindHost)) throw new Error("This connection mode requires a loopback node address.");

    const relayPeer = mode === "relay" ? relayPeerOptions(flags, {
      token: await readSecretOption(flags, "peer-token", 4096), initialize: true,
    }) : null;
    const nodeName = relayPeer?.peerId || String(flags.name || os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-"));
    const peerHost = mode === "legacy" && bindHost === "0.0.0.0" ? detectPeerAddress() : bindHost;
    const tokenFile = getNodeTokenPath();
    const token = ensureNodeToken(tokenFile, { rotate: Boolean(flags["rotate-token"]) });
    let peer;
    updateMeshConfig((config) => {
      config.self = nodeName;
      if (mode !== "legacy") config.mode = mode;
      if (loopbackOnly) return;
      peer = {
        url: "http://" + urlHost(peerHost) + ":" + port,
        token, defaultAdapter: adapter,
        tags: asArray(flags.tags).length ? asArray(flags.tags) : [process.platform, process.arch],
      };
      const peers = { ...meshPeers(config, mode), [nodeName]: peer };
      if (mode === "legacy") config.peers = peers;
      else {
        config.modes ??= {};
        config.modes[mode] = { ...config.modes[mode], peers };
      }
    });

    writeNodeLauncher([
      ...(mode === "legacy" ? [] : ["--mode", mode]),
      "--host", bindHost, "--port", String(port), "--adapter", adapter, "--project-root", projectRoot,
      "--token-file", tokenFile,
    ]);
    if (peer) {
      if (mode === "legacy" && bindHost === "0.0.0.0" && peerHost === "127.0.0.1") {
        console.warn("No Tailscale or LAN address found. Replace the loopback address before sharing this snippet.");
      }
      const location = mode === "legacy" ? "peers" : "modes." + mode + ".peers";
      console.log("\nPeer snippet for the controller's private mesh.json (" + location + "):");
      console.log(JSON.stringify({ [nodeName]: peer }, null, 2));
    } else if (relayPeer) {
      console.log("Saved private relay peer settings. Run duoship node start --mode relay to connect.");
    }
    return;
  }

  if (action === "start") {
    const fromMode = meshPeers(mesh, mode);
    const saved = Object.hasOwn(fromMode, mesh.self) && fromMode[mesh.self]?.url;
    const host = String(flags.host ?? (mode !== "legacy" && saved
      ? new URL(saved).hostname.replace(/^\[(.+)\]$/, "$1") : "127.0.0.1"));
    const boundPort = flags.port === undefined && mode !== "legacy" && saved ? Number(new URL(saved).port || 80) : port;
    const sandbox = String(flags.sandbox || "workspace-write");
    if (loopbackOnly && !isLoopback(host)) throw new Error("This connection mode requires a loopback node address.");
    if (!isLoopback(host)) {
      console.warn("[duoship-node] The node listens on a network interface. Use it on a trusted network and keep its token private.");
    }
    const tokenFile = typeof flags["token-file"] === "string" ? flags["token-file"] : getNodeTokenPath();
    const relayPeer = mode === "relay" ? relayPeerOptions(flags, {
      token: await readSecretOption(flags, "peer-token", 4096),
    }) : null;
    const nodeToken = relayPeer ? process.env.DUOSHIP_NODE_TOKEN?.trim() || ensureNodeToken(tokenFile) : undefined;
    const srv = createPeerNodeServer({
      mode, host, port: boundPort, token: nodeToken, tokenFile, projectRoot, defaultAdapter: adapter, defaultSandbox: sandbox,
    });
    const addr = await srv.start();
    console.log("[duoship-node] Listening on http://" + urlHost(addr.host) + ":" + addr.port +
      " (adapter=" + adapter + ", sandbox=" + sandbox + ", projectRoot=" + projectRoot + ")");
    if (relayPeer) {
      let bridge;
      try {
        bridge = startPeerBridge({
          ...relayPeer, nodeToken, target: "http://" + urlHost(addr.host) + ":" + addr.port,
          onStatus: (status) => logBridgeStatus("duoship-peer", status),
        });
      } catch (error) {
        await srv.stop();
        throw error;
      }
      stopOnSignal(async () => {
        await bridge.stop();
        await srv.stop();
        for (const { jobId, status } of srv.runner.list()) {
          if (status === "queued" || status === "running") srv.runner.cancel(jobId);
        }
      });
    }
    return;
  }

  throw new Error('Use node init or node start.');
}

function urlHost(host) {
  return host.includes(":") && !host.startsWith("[") ? "[" + host + "]" : host;
}

async function readSecretOption(flags, key, maxLength) {
  const fromStdin = flags[key + "-stdin"];
  if (fromStdin === undefined) return flags[key];
  if (fromStdin !== true || flags[key] !== undefined) {
    throw new Error("Use either --" + key + " <value> or --" + key + "-stdin.");
  }

  let secret = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    const end = chunk.indexOf("\n");
    secret += end === -1 ? chunk : chunk.slice(0, end);
    if (secret.length > maxLength + 1) throw new Error("Credential is too long.");
    if (end !== -1) return secret.replace(/\r$/, "");
  }
  return secret;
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
    if (action === "invite") return cmdRelayInvite(positionals[2], flags);
    if (action === "peer") {
      const [, , operation, id, ...extra] = positionals;
      if (operation === "list" && !id) {
        console.log(JSON.stringify(listRelayPeers(), null, 2));
        return;
      }
      if (!["add", "rotate", "remove"].includes(operation) || !id || extra.length ||
          (operation === "remove" && (flags.token !== undefined || flags["token-stdin"] !== undefined))) {
        throw new Error("Use relay peer add <id>, list, rotate <id>, or remove <id>.");
      }
      const token = await readSecretOption(flags, "token", 4096);
      editRelayPeer(operation, id, { token, tags: asArray(flags.tags) });
      console.log("Updated the private relay peer registry. Restart the relay to apply the change.");
      return;
    }
    if (action === "init" || action === "set-account") {
      const password = await readSecretOption(flags, "password", 1024);
      const options = { username: flags.username, password };
      if (action === "init") {
        const file = initRelayConfig({ ...options, force: flags.force === true });
        console.log(`Created private relay config at ${file}.`);
        console.log("Use the account and password to sign in and add devices.");
        console.log("Run duoship relay start behind an HTTPS reverse proxy. See docs/self-hosting.md for setup.");
      } else {
        const file = setRelayAccount(options);
        console.log(`Updated the relay account in ${file}. Restart the relay to apply it.`);
      }
      return;
    }
    if (action !== "start") throw new Error("Use relay init, set-account, invite, peer, or start.");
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

  if (cmd === "mode") {
    const [, action = "show", value, ...extra] = positionals;
    if (action === "set" && !extra.length) {
      const mode = validateConnectionMode(value);
      updateMeshConfig((mesh) => { mesh.mode = mode; });
      console.log(mode);
      return;
    }
    if (action === "show" && value === undefined) {
      console.log(connectionMode(loadMeshConfig()));
      return;
    }
    throw new Error("Use mode show or mode set <local|lan|tailscale|relay>.");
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

  if (cmd === "join") return cmdJoin(flags["project-root"] ? projectRoot : discoveredRoot, flags);
  if (cmd === "service") return cmdService(positionals[1], projectRoot, flags);
  if (cmd === "peer") {
    const [, action, target, ...rest] = positionals;
    if (!["doctor", "logs", "update", "restart", "chat"].includes(action) || !target) {
      throw new Error("Use: duoship peer <doctor|logs|update|restart|chat> <peer-id> [message]");
    }
    const client = createMeshClient(projectRoot, { mode: flags.mode });
    if (action === "doctor") {
      const report = await client.doctorNode(target);
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (action === "logs") {
      const out = await client.getNodeLogs(target, { lines: flags.lines ?? 120 });
      if (flags.json) console.log(JSON.stringify(out, null, 2));
      else {
        const blocks = [
          ...(out.recentEvents?.length ? ["=== Recent Events ===", ...out.recentEvents] : []),
          ...(out.errLog?.length ? ["=== Stderr Log ===", ...out.errLog] : []),
          ...(out.outLog?.length ? ["=== Stdout Log ===", ...out.outLog] : []),
        ];
        console.log(blocks.length ? blocks.join("\n") : "(no logs yet)");
      }
      return;
    }
    if (action === "update" || action === "restart") {
      const out = await client.opsNode(target, action, {
        restart: flags["no-restart"] !== true,
        forceRestart: flags["force-restart"] === true,
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    const message = flags.message || rest.join(" ").trim();
    if (!message) throw new Error("Provide a message: duoship peer chat <peer-id> \"<message>\"");
    const out = await client.peerChat({
      target,
      message,
      sessionId: flags.session || "",
      adapter: flags.adapter || "auto",
      sandbox: flags.sandbox || "read-only",
      cwd: flags.cwd || "",
      model: flags.model || "",
      waitSeconds: Number(flags.wait ?? 60),
      idempotencyKey: flags["idempotency-key"] || "",
    });
    if (flags.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(out.reply || out.error || `[${out.status}]`);
      console.log(`\n(session: ${out.sessionId}, adapter: ${out.adapter}, status: ${out.status})`);
    }
    return;
  }
  if (cmd === "hub" && positionals[1] === "import") {
    const root = path.resolve(positionals[2] || (flags["project-root"] ? projectRoot : discoveredRoot));
    const project = hubProjectSlug(root, flags.project ?? process.env.DUOSHIP_HUB_PROJECT);
    const result = await importHubBoard(root, createHubClient(root, { project }));
    console.log(JSON.stringify({ project, ...result }, null, 2));
    return;
  }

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
      for (const runtime of report.vmRuntimes) {
        if (runtime.warning) console.log(`  VM Note:   [${runtime.type}] ${runtime.warning}`);
      }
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
    const host = String(flags.host || "127.0.0.1").replace(/^\[::1\]$/, "::1");
    const port = Number(flags.port ?? 4600);
    const demo = Boolean(flags.demo);
    const token = typeof flags.token === "string" ? flags.token : "";
    const attach = flags.relay !== undefined || flags["relay-config"] !== undefined || flags["bridge-token"] !== undefined;
    if (demo && (attach || flags.mode === "relay")) throw new Error("--demo cannot be combined with relay options.");
    if (attach && flags.mode !== undefined && flags.mode !== "relay") throw new Error("Relay flags require --mode relay.");
    if (demo && flags.mode !== undefined) validateConnectionMode(flags.mode);
    const mode = demo ? "local" : attach ? "relay" : connectionMode(loadMeshConfig(), flags.mode);
    let relayConfig;
    if (mode === "relay") {
      if (!isLoopback(host)) throw new Error("A Workbench in relay mode must listen on loopback.");
      try {
        relayConfig = { ...bridgeOptions(flags, true), proxyMode: true };
      } catch (error) {
        if (attach) throw error;
        if (error.code === "ENOENT" && fs.existsSync(path.join(getHomeStateDir(), "relay-peer.json"))) {
          console.log("Open the shared Workbench at " + relayPeerOptions().relay);
          return;
        }
        const details = error.code === "ENOENT" ? "" : ` ${error.message}`;
        console.warn("[duoship-ui] Join a relay to open its shared Workbench, or configure relay-client.json for legacy proxy mode." + details);
      }
    }
    const srv = await startUiServer({ projectRoot, host, port, demo, token, mode, relayConfig });
    const bridge = relayConfig && launchBridge({ ...relayConfig, target: `http://${urlHost(host)}:${srv.port}` });
    stopOnSignal(async () => {
      await bridge?.stop();
      await srv.stop();
    });
    console.log(`[duoship-ui] Workbench running at http://${urlHost(srv.host)}:${srv.port} (project: ${projectRoot}${demo ? ", DEMO mode" : ""})`);
    return;
  }

  if (cmd === "node") return await cmdNode(projectRoot, positionals.slice(1), flags);
  if (cmd === "deliverables" && positionals[1] === "pull") {
    if (typeof flags.peer !== "string" || typeof flags.task !== "string") throw new Error("Use deliverables pull --peer <peer> --task <id>.");
    const manifest = await createMeshClient(projectRoot).pullRemoteCapture(flags.peer, flags.task);
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  const sharedBoard = () => {
    if (connectionMode(loadMeshConfig(), flags.mode) !== "relay") return null;
    const credentials = relayCredentials();
    return credentials.proxyMode ? null : createHubClient(projectRoot, {
      credentials, project: hubProjectSlug(projectRoot, flags.project ?? process.env.DUOSHIP_HUB_PROJECT),
    });
  };

  if (cmd === "timeline" && positionals[1] === "append") {
    const input = {
      stageId: flags["stage-id"],
      stepId: flags["step-id"],
      phase: flags.phase,
      status: flags.status,
      title: flags.title,
      summary: flags.summary,
      event: flags.event,
      media: flags.media,
    };
    const hub = sharedBoard();
    const stage = hub ? await hub.appendTimeline(flags.task, input) : mutateTaskTimeline(projectRoot, flags.task, input);
    console.log(JSON.stringify(stage, null, 2));
    return;
  }

  if (cmd === "flow") {
    const [, sub, operand] = positionals;
    const hub = sharedBoard();
    let result;
    if (sub === "list") result = hub ? (await hub.listFlows()).flows : listFlows(projectRoot);
    else if (sub === "show" && operand) {
      result = hub ? (await hub.listFlows()).flows.find(({ id }) => id === operand) : getFlow(projectRoot, operand);
      if (!result) throw new Error(`Flow not found: ${operand}`);
    } else if (sub === "save" && operand) {
      const flow = JSON.parse(fs.readFileSync(operand, "utf8"));
      result = hub ? await hub.saveFlow(flow) : saveFlow(projectRoot, flow);
    } else if (sub === "delete" && operand) {
      result = hub ? await hub.deleteFlow(operand) : deleteFlow(projectRoot, operand);
    } else throw new Error("Usage: duoship flow list | show <id> | save <file> | delete <id>.");
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (cmd === "task") {
    const sub = positionals[1];
    const hub = sharedBoard();
    if (sub === "list") {
      const tasks = hub ? (await hub.call("/api/tasks")).tasks : listBoardTasks(projectRoot);
      if (flags.json) console.log(JSON.stringify(tasks, null, 2));
      else {
        for (const t of tasks) {
          console.log(`[${t.status}] ${t.id} (${t.priority}) — ${t.title}`);
        }
      }
      return;
    }
    if (sub === "create") {
      const input = {
        id: typeof flags.id === "string" ? flags.id : undefined,
        title: String(flags.title || positionals[2] || "New Task"),
        description: String(flags.description || ""),
        taskKind: flags["task-kind"],
        flowId: flags.flow,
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
      };
      const created = hub ? await hub.createTask(input) : createBoardTask(projectRoot, input);
      console.log(JSON.stringify(created, null, 2));
      return;
    }
    if (sub === "update") {
      const input = {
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
      };
      const updated = hub ? await hub.updateTask(positionals[2], input) : updateBoardTask(projectRoot, positionals[2], input);
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    if (sub === "delete") {
      const ok = hub ? (await hub.call(`/api/tasks/${encodeURIComponent(positionals[2])}`, "DELETE")
        .catch((error) => { if (error.status === 404) return { deleted: false }; throw error; })).deleted
        : deleteBoardTask(projectRoot, positionals[2]);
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
      const hub = sharedBoard();
      const res = hub ? await hub.ingestQa(data, path.dirname(filePath)) : ingestQaRun(projectRoot, data, { sourceDir: path.dirname(filePath) });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (sub === "export") {
      const hub = sharedBoard();
      const output = typeof flags.out === "string" ? flags.out : "";
      const res = hub ? await hub.exportQa(positionals[2], output) : exportStaticHtmlReport(projectRoot, positionals[2], output);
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
      logBridgeStatus("duoship-bridge", status, label);
    },
  });
}

function logBridgeStatus(prefix, status, label = "") {
  const messages = {
    connected: "Connected to relay",
    reconnecting: "Relay unavailable. Retrying automatically",
    replaced: "Another instance took over. Restart this instance to connect again",
  };
  console.log(`[${prefix}]${label} ${messages[status]}.`);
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
