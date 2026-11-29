import { MODEL_NAME_RE, REASONING_EFFORTS, validateModelName, validateReasoningEffort } from "../ui/public/identifiers.js";
import { AsyncLocalStorage } from "node:async_hooks";
/**
 * DuoShip configuration, path resolution, and security boundaries.
 *
 * Storage philosophy ("File-as-Database"):
 * - Project config & Kanban task cards live in `<projectRoot>/.duoship/` (Git-tracked, team/multi-PC friendly).
 * - Binary QA artifacts (screenshots, GIFs, logs) live in local artifact cache (never bloating Git).
 * - Peer Mesh credentials (`~/.duoship/mesh.json`) & node tokens live strictly in user home (mode 0600).
 */

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DUOSHIP_DIRNAME = ".duoship";
export const DEFAULT_SENSITIVE_PATTERNS = [
  "auth-state.json", ".env", "node-token", "mesh.json",
  "relay-server.json", "relay-client.json", "relay-peer.json",
];

export const AGENT_ROLES = ["orchestrator", "executor", "reviewer", "qaRunner"];
export const DEFAULT_MODEL_CATALOG = {
  codex: ["gpt-6.2-sol", "gpt-5.4", "gpt-5.3-codex"],
  claude: [],
  gemini: [],
  custom: [],
};

const ADAPTER_NAME_RE = /^[a-zA-Z0-9._-]{1,48}$/;

export { REASONING_EFFORTS, validateModelName, validateReasoningEffort };

export function normalizeRoleProfile(rawEntry, fallbackAdapter = "codex") {
  if (typeof rawEntry === "string") {
    return {
      adapter: rawEntry.trim() || fallbackAdapter,
      model: "",
      reasoningEffort: "",
    };
  }
  if (rawEntry && typeof rawEntry === "object") {
    const adapter = String(rawEntry.adapter || fallbackAdapter).trim() || fallbackAdapter;
    const model = String(rawEntry.model || "").trim();
    const effort = String(rawEntry.reasoningEffort || "").trim().toLowerCase();
    return {
      adapter,
      model: MODEL_NAME_RE.test(model) ? model : "",
      reasoningEffort: REASONING_EFFORTS.includes(effort) ? effort : "",
    };
  }
  return { adapter: fallbackAdapter, model: "", reasoningEffort: "" };
}

export function mergeModelCatalog(customCatalog = {}) {
  const out = {};
  const allKeys = new Set([
    ...Object.keys(DEFAULT_MODEL_CATALOG),
    ...Object.keys(customCatalog && typeof customCatalog === "object" ? customCatalog : {}),
  ]);
  for (const key of allKeys) {
    const defaults = Array.isArray(DEFAULT_MODEL_CATALOG[key]) ? DEFAULT_MODEL_CATALOG[key] : [];
    const custom = Array.isArray(customCatalog?.[key]) ? customCatalog[key] : [];
    const seen = new Set();
    const merged = [];
    for (const item of [...custom, ...defaults]) {
      const s = String(item || "").trim();
      if (!s || !MODEL_NAME_RE.test(s) || seen.has(s)) continue;
      seen.add(s);
      merged.push(s);
    }
    out[key] = merged;
  }
  return out;
}

export function getRoleAgentProfile(projectCfg, role = "executor") {
  const safeRole = AGENT_ROLES.includes(role) ? role : "executor";
  if (projectCfg?.agentProfiles?.[safeRole]) {
    return { ...projectCfg.agentProfiles[safeRole] };
  }
  const raw = projectCfg?.agents?.[safeRole];
  return normalizeRoleProfile(raw, safeRole === "orchestrator" ? "antigravity" : "codex");
}

export function nowIso() {
  return new Date().toISOString();
}

let cachedDuoShipVersion;

/**
 * 返回当前运行的 DuoShip 版本标识（package.json 版本号 + 7 位 Git 提交短哈希，按进程缓存）。
 */
export function getDuoShipVersion() {
  if (cachedDuoShipVersion) return cachedDuoShipVersion;
  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  let version = "0.0.0";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
    if (typeof pkg?.version === "string" && pkg.version.trim()) version = pkg.version.trim();
  } catch {
    // 忽略读取异常，回退默认版本号
  }
  let sha = "";
  if (fs.existsSync(path.join(pkgRoot, ".git"))) {
    try {
      const out = execFileSync("git", ["-C", pkgRoot, "rev-parse", "--short=7", "HEAD"], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (/^[0-9a-f]{7,12}$/i.test(out)) sha = out.toLowerCase();
    } catch {
      // 非 Git 检出或 git 不可用时仅返回包版本号
    }
  }
  cachedDuoShipVersion = sha ? `${version}+${sha}` : version;
  return cachedDuoShipVersion;
}

/**
 * Cross-platform path containment check (Windows drive-letter/root/backslash safe).
 * Returns true strictly when `candidatePath` resides inside `rootDir` (and is not `rootDir` itself).
 */
export function isPathInside(rootDir, candidatePath) {
  const root = path.resolve(rootDir);
  const target = path.resolve(candidatePath);
  const rel = path.relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Extracts a safe single-segment filename across both POSIX `/` and Windows `\` separators.
 */
export function assertSafeBasename(rawName, label = "filename") {
  const name = String(rawName || "");
  if (
    !name ||
    name === "." ||
    name === ".." ||
    name.startsWith(".") ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    path.posix.basename(name) !== name ||
    path.win32.basename(name) !== name
  ) {
    throw new Error(`Unsafe ${label} rejected: "${rawName}"`);
  }
  return name;
}

export function getHomeStateDir() {
  return path.resolve(
    process.env.DUOSHIP_HOME || path.join(os.homedir(), ".duoship")
  );
}

export function getMeshConfigPath() {
  return path.resolve(
    process.env.DUOSHIP_MESH_FILE || path.join(getHomeStateDir(), "mesh.json")
  );
}

export function getNodeTokenPath() {
  return path.resolve(
    process.env.DUOSHIP_NODE_TOKEN_FILE ||
      path.join(getHomeStateDir(), "node-token")
  );
}

export function getDefaultWorkspacesRoot(projectName = "workspace") {
  if (process.env.DUOSHIP_WORKSPACES_ROOT) {
    return path.resolve(process.env.DUOSHIP_WORKSPACES_ROOT);
  }
  const safeName = projectName.replace(/[^a-zA-Z0-9._-]+/g, "-").toLowerCase() || "workspace";
  if (process.platform === "win32" && fs.existsSync("D:\\")) {
    return path.join("D:\\duoship-workspaces", safeName);
  }
  return path.join(os.homedir(), ".duoship", "workspaces", safeName);
}

const artifactScope = new AsyncLocalStorage();

export function withProjectArtifacts(projectRoot, operation) {
  return artifactScope.run(projectRoot, operation);
}

export function getDefaultArtifactsRoot(projectRoot) {
  if (artifactScope.getStore() !== projectRoot && process.env.DUOSHIP_ARTIFACTS_ROOT) {
    return path.resolve(process.env.DUOSHIP_ARTIFACTS_ROOT);
  }
  return path.join(projectRoot, DUOSHIP_DIRNAME, "artifacts");
}

export function findProjectRoot(startDir = process.cwd()) {
  if (process.env.DUOSHIP_PROJECT_ROOT) {
    return path.resolve(process.env.DUOSHIP_PROJECT_ROOT);
  }
  let dir = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(dir, DUOSHIP_DIRNAME, "project.json"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir);
}

export function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // ignore on restrictive filesystems
    }
  }
}

export function writePrivateFile(filePath, content) {
  ensurePrivateDir(path.dirname(filePath));
  const temp = path.join(path.dirname(filePath), `.${randomUUID()}.tmp`);
  try {
    writePrivateTemp(temp, content);
    fs.renameSync(temp, filePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function writePrivateTemp(filePath, content) {
  const fd = fs.openSync(filePath, "wx", 0o600);
  try {
    if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, content, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export function readJsonIfExists(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

export function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = path.join(path.dirname(filePath), `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temp, filePath);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function reclaimStaleDirectoryLock(lock) {
  const stat = fs.lstatSync(lock, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || Date.now() - stat.mtimeMs < 30000) return;
  try {
    const entries = fs.readdirSync(lock);
    if (entries.length) {
      const owner = entries.length === 1 && /^owner-(\d+)-[a-f0-9-]+$/.exec(entries[0]);
      if (!owner) return;
      try {
        process.kill(Number(owner[1]), 0);
        return;
      } catch (error) {
        if (error.code !== "ESRCH") return;
      }
      fs.unlinkSync(path.join(lock, entries[0]));
    }
    // 新锁始终带独有的标记，另一进程抢到新锁时无法被这次 rmdir 删除。
    fs.rmdirSync(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

// 多个进程共享文件时，锁覆盖完整的读取、修改和写入。
export function withDirectoryLock(dir, name, operation) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = path.join(dir, `.${name}.lock`);
  const nonce = randomUUID();
  const candidate = path.join(dir, `.${name}-${nonce}.lock`);
  fs.mkdirSync(candidate);
  let acquired = false;
  try {
    fs.writeFileSync(path.join(candidate, `owner-${process.pid}-${nonce}`), "");
    const deadline = Date.now() + 2000;
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      reclaimStaleDirectoryLock(lock);
      if (!fs.existsSync(lock)) {
        try {
          fs.renameSync(candidate, lock);
          acquired = true;
          break;
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY"].includes(error.code) && !fs.existsSync(lock)) throw error;
        }
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for the ${name} lock.`);
      Atomics.wait(wait, 0, 0, 20);
    }
    return operation();
  } finally {
    if (acquired) fs.renameSync(lock, candidate);
    fs.rmSync(candidate, { recursive: true, force: true });
  }
}

function projectsFile() {
  return path.join(getHomeStateDir(), "projects.json");
}

export function loadProjectRegistry() {
  return readJsonIfExists(projectsFile(), { activeId: null, projects: [] });
}

function editRegistry(edit) {
  return withDirectoryLock(getHomeStateDir(), "projects", () => {
    const registry = loadProjectRegistry();
    const result = edit(registry);
    writeJsonAtomic(projectsFile(), registry);
    return result;
  });
}

function upsertProject(registry, dir, { name = "", autoInit = false, activate = false } = {}) {
  if (typeof dir !== "string" || !dir.trim()) throw new Error("Enter an existing project folder.");
  const root = fs.realpathSync(path.resolve(dir.trim().replace(/^~(?=$|[\\/])/, () => os.homedir())));
  if (!fs.statSync(root).isDirectory()) throw new Error("Project path must be a directory.");
  let config = loadProjectConfig(root);
  if (!config._loadedFrom && autoInit) {
    const { _loadedFrom, ...initial } = config;
    const configDir = path.join(root, DUOSHIP_DIRNAME);
    if (fs.lstatSync(configDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("Project configuration directory cannot be a symbolic link.");
    }
    writeJsonAtomic(path.join(configDir, "project.json"), { ...initial, name: String(name).trim() || config.name });
    config = loadProjectConfig(root);
  }
  const existing = registry.projects.find((project) => project.path === root);
  const project = {
    id: existing?.id || createHash("sha256").update(root).digest("hex").slice(0, 24),
    name: String(name).trim() || existing?.name || config.name,
    path: root,
    mode: config.mode,
    lastUsedAt: activate ? nowIso() : existing?.lastUsedAt || null,
  };
  if (existing) registry.projects[registry.projects.indexOf(existing)] = project;
  else registry.projects.push(project);
  if (activate) registry.activeId = project.id;
  return project;
}

export function registerProject(dir, options) {
  return editRegistry((registry) => upsertProject(registry, dir, options));
}

export function useProject(idOrPath) {
  return editRegistry((registry) => {
    const selector = String(idOrPath || "").trim();
    let project = registry.projects.find(({ id }) => id === selector);
    if (!project && selector) {
      const absolute = fs.realpathSync(path.resolve(selector.replace(/^~(?=$|[\\/])/, () => os.homedir())));
      project = registry.projects.find(({ path: root }) => root === absolute);
    }
    if (!project) throw new Error("Project is not registered.");
    return upsertProject(registry, project.path, { activate: true });
  });
}

export function removeProject(id, activeId) {
  return editRegistry((registry) => {
    if (!registry.projects.some((project) => project.id === id)) throw new Error("Project is not registered.");
    const projects = registry.projects.filter((project) => project.id !== id);
    if ((activeId || registry.activeId) === id) {
      if (!projects.length) throw new Error("Keep at least one active project.");
      const replacement = projects
        .filter((project) => fs.statSync(project.path, { throwIfNoEntry: false })?.isDirectory())
        .sort((a, b) => (b.lastUsedAt || "").localeCompare(a.lastUsedAt || ""))[0];
      if (!replacement) throw new Error("No other project folder is available.");
      registry.activeId = replacement.id;
      replacement.lastUsedAt = nowIso();
    } else if (registry.activeId === id) {
      registry.activeId = activeId;
    }
    registry.projects = projects;
    return registry;
  });
}

function loadDeliveryHooks(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid deliveryHooks.");
  return Object.fromEntries(Object.entries(value).map(([id, hook]) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) || typeof hook?.command !== "string" ||
        !hook.command.trim() || hook.command.includes("\0") || !Array.isArray(hook.args) ||
        !hook.args.every((arg) => typeof arg === "string" && !arg.includes("\0"))) {
      throw new Error(`Invalid delivery hook "${id}". Declare an executable and an args array.`);
    }
    return [id, { label: String(hook.label || id), labelZh: String(hook.labelZh || ""), command: hook.command, args: hook.args }];
  }));
}

function detectFallbackWorkspace(projectRoot, fallbackName) {
  const childRepos = [];
  try {
    for (const entry of fs.readdirSync(projectRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules") continue;
      if (fs.existsSync(path.join(projectRoot, entry.name, ".git"))) {
        childRepos.push({ id: entry.name, path: entry.name, aliases: [] });
      }
    }
  } catch {
    // 忽略不可读目录
  }
  childRepos.sort((a, b) => a.id.localeCompare(b.id));
  if (childRepos.length > 0) {
    return { mode: "polyrepo", repos: childRepos };
  }
  if (fs.existsSync(path.join(projectRoot, ".git"))) {
    return {
      mode: "single",
      repos: [{ id: fallbackName, path: ".", aliases: ["root", "app"] }],
    };
  }
  return { mode: "polyrepo", repos: [] };
}

export function loadProjectConfig(projectRoot) {
  const cfgPath = path.join(projectRoot, DUOSHIP_DIRNAME, "project.json");
  const raw = readJsonIfExists(cfgPath, null);
  if (!raw) {
    const fallbackName = path.basename(projectRoot) || "project";
    const detected = detectFallbackWorkspace(projectRoot, fallbackName);
    const defaultProfiles = {
      orchestrator: normalizeRoleProfile({ adapter: "antigravity", model: "", reasoningEffort: "" }, "antigravity"),
      executor: normalizeRoleProfile({ adapter: "codex", model: "", reasoningEffort: "xhigh" }, "codex"),
      reviewer: normalizeRoleProfile({ adapter: "antigravity-subagent", model: "", reasoningEffort: "" }, "antigravity-subagent"),
      qaRunner: normalizeRoleProfile({ adapter: "codex", model: "", reasoningEffort: "high" }, "codex"),
    };
    return {
      version: 1,
      name: fallbackName,
      mode: detected.mode,
      branchStrategy: "trunk-tag",
      protectedBranches: ["main", "master", "develop", "release"],
      maxReviewRounds: 2,
      defaultLandingMode: "review-first",
      agents: {
        orchestrator: defaultProfiles.orchestrator.adapter,
        executor: defaultProfiles.executor.adapter,
        reviewer: defaultProfiles.reviewer.adapter,
        qaRunner: defaultProfiles.qaRunner.adapter,
      },
      agentProfiles: defaultProfiles,
      modelCatalog: mergeModelCatalog(),
      adapters: {},
      deliveryHooks: {},
      repos: detected.repos,
      sharedLinks: [],
      sensitivePatterns: [...DEFAULT_SENSITIVE_PATTERNS, "id_rsa", "id_ed25519"],
      _loadedFrom: null,
    };
  }
  const rawProfiles = raw.agentProfiles && typeof raw.agentProfiles === "object" ? raw.agentProfiles : {};
  const executorProfile = normalizeRoleProfile(
    rawProfiles.executor ?? raw.agents?.executor ?? { adapter: "codex", model: "", reasoningEffort: "xhigh" },
    "codex"
  );
  const agentProfiles = {
    orchestrator: normalizeRoleProfile(
      rawProfiles.orchestrator ?? raw.agents?.orchestrator,
      "antigravity"
    ),
    executor: executorProfile,
    reviewer: normalizeRoleProfile(
      rawProfiles.reviewer ?? raw.agents?.reviewer,
      "antigravity-subagent"
    ),
    qaRunner: normalizeRoleProfile(
      rawProfiles.qaRunner ?? raw.agents?.qaRunner ?? { adapter: executorProfile.adapter, model: "", reasoningEffort: "high" },
      executorProfile.adapter
    ),
  };
  return {
    version: raw.version ?? 1,
    name: raw.name || path.basename(projectRoot),
    mode: raw.mode || (Array.isArray(raw.repos) && raw.repos.length > 1 ? "polyrepo" : "single"),
    branchStrategy: raw.branchStrategy || "trunk-tag",
    protectedBranches: Array.isArray(raw.protectedBranches)
      ? raw.protectedBranches
      : ["main", "master", "develop", "release"],
    maxReviewRounds: Number(raw.maxReviewRounds ?? 2),
    defaultLandingMode: raw.defaultLandingMode || "review-first",
    agents: {
      orchestrator: agentProfiles.orchestrator.adapter,
      executor: agentProfiles.executor.adapter,
      reviewer: agentProfiles.reviewer.adapter,
      qaRunner: agentProfiles.qaRunner.adapter,
    },
    agentProfiles,
    modelCatalog: mergeModelCatalog(raw.modelCatalog),
    adapters: raw.adapters || {},
    deliveryHooks: loadDeliveryHooks(raw.deliveryHooks),
    repos: Array.isArray(raw.repos) ? raw.repos : [],
    sharedLinks: Array.isArray(raw.sharedLinks) ? raw.sharedLinks : [],
    sensitivePatterns: Array.isArray(raw.sensitivePatterns)
      ? raw.sensitivePatterns
      : DEFAULT_SENSITIVE_PATTERNS,
    _loadedFrom: cfgPath,
  };
}

export function saveAgentSettings(projectRoot, patch = {}) {
  const cfgPath = path.join(projectRoot, DUOSHIP_DIRNAME, "project.json");
  const current = loadProjectConfig(projectRoot);
  const raw = readJsonIfExists(cfgPath, null) || {
    version: current.version,
    name: current.name,
    mode: current.mode,
    branchStrategy: current.branchStrategy,
    protectedBranches: current.protectedBranches,
    maxReviewRounds: current.maxReviewRounds,
    defaultLandingMode: current.defaultLandingMode,
    repos: current.repos,
    sharedLinks: current.sharedLinks,
    sensitivePatterns: current.sensitivePatterns,
  };

  const nextProfiles = {
    orchestrator: { ...current.agentProfiles.orchestrator },
    executor: { ...current.agentProfiles.executor },
    reviewer: { ...current.agentProfiles.reviewer },
    qaRunner: { ...current.agentProfiles.qaRunner },
  };

  const applyRolePatch = (roleKey, entry) => {
    if (!AGENT_ROLES.includes(roleKey)) {
      throw new Error(`Unknown agent role "${roleKey}". Allowed: ${AGENT_ROLES.join(", ")}`);
    }
    if (!entry || typeof entry !== "object") {
      throw new Error(`Role "${roleKey}" configuration must be an object.`);
    }
    const prev = nextProfiles[roleKey];
    const adapter =
      entry.adapter !== undefined ? String(entry.adapter).trim() : prev.adapter;
    if (!ADAPTER_NAME_RE.test(adapter)) {
      throw new Error(`Invalid adapter name "${adapter}" for role "${roleKey}".`);
    }
    const model =
      entry.model !== undefined ? validateModelName(entry.model) : prev.model;
    const reasoningEffort =
      entry.reasoningEffort !== undefined
        ? validateReasoningEffort(entry.reasoningEffort)
        : prev.reasoningEffort;
    nextProfiles[roleKey] = { adapter, model, reasoningEffort };
  };

  if (patch.role) {
    applyRolePatch(patch.role, patch);
  }
  if (patch.roles && typeof patch.roles === "object") {
    for (const [roleKey, entry] of Object.entries(patch.roles)) {
      applyRolePatch(roleKey, entry);
    }
  }

  let nextCatalog = current.modelCatalog;
  if (patch.modelCatalog && typeof patch.modelCatalog === "object") {
    const sanitized = {};
    for (const [adapterKey, list] of Object.entries(patch.modelCatalog)) {
      if (!ADAPTER_NAME_RE.test(adapterKey) || !Array.isArray(list)) continue;
      sanitized[adapterKey] = list
        .map((m) => validateModelName(m))
        .filter(Boolean);
    }
    nextCatalog = mergeModelCatalog(sanitized);
  }

  // Also ensure any explicitly configured custom model appears in its adapter's catalog.
  for (const profile of Object.values(nextProfiles)) {
    if (profile.model) {
      const list = Array.isArray(nextCatalog[profile.adapter]) ? nextCatalog[profile.adapter] : [];
      if (!list.includes(profile.model)) {
        nextCatalog[profile.adapter] = [profile.model, ...list];
      }
    }
  }

  raw.agents = {
    orchestrator: nextProfiles.orchestrator.adapter,
    executor: nextProfiles.executor.adapter,
    reviewer: nextProfiles.reviewer.adapter,
    qaRunner: nextProfiles.qaRunner.adapter,
  };
  raw.agentProfiles = nextProfiles;
  raw.modelCatalog = nextCatalog;

  writeJson(cfgPath, raw);
  const reloaded = loadProjectConfig(projectRoot);
  return {
    projectFile: cfgPath,
    agents: reloaded.agents,
    roles: reloaded.agentProfiles,
    modelCatalog: reloaded.modelCatalog,
  };
}

export function loadQaMatrixConfig(projectRoot) {
  const cfgPath = path.join(projectRoot, DUOSHIP_DIRNAME, "qa-matrix.json");
  const raw = readJsonIfExists(cfgPath, null);
  if (!raw) {
    return {
      version: 1,
      targets: [
        {
          id: "local",
          label: "Local Machine",
          labelZh: "本机环境",
          peer: "self",
          kind: "host",
          os: process.platform,
          arch: process.arch,
          defaultEnabled: true,
        },
      ],
      suites: [],
      routingRules: [],
      _loadedFrom: null,
    };
  }
  return {
    version: raw.version ?? 1,
    targets: Array.isArray(raw.targets) ? raw.targets : [],
    suites: Array.isArray(raw.suites) ? raw.suites : [],
    routingRules: Array.isArray(raw.routingRules) ? raw.routingRules : [],
    _loadedFrom: cfgPath,
  };
}

const CONNECTION_MODES = ["local", "lan", "tailscale", "relay"];

export function validateConnectionMode(mode) {
  if (!CONNECTION_MODES.includes(mode)) {
    throw new Error("Connection mode must be local, lan, tailscale, or relay.");
  }
  return mode;
}

export function connectionMode(mesh, override) {
  const mode = override ?? process.env.DUOSHIP_CONNECTION_MODE ?? mesh.mode;
  return mode === undefined ? "legacy" : validateConnectionMode(mode);
}

export function meshPeers(mesh, mode) {
  if (mode === "local" || mode === "relay") return {};
  const peers = mode === "legacy" ? mesh.peers : mesh.modes?.[mode]?.peers;
  return peers && typeof peers === "object" && !Array.isArray(peers) ? peers : {};
}

export function loadMeshConfig() {
  const meshPath = getMeshConfigPath();
  let raw;
  try {
    raw = readJsonIfExists(meshPath, null);
  } catch {
    throw new Error(`Could not read the mesh configuration at ${meshPath}. Check the file and its JSON syntax.`);
  }
  if (raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
    throw new Error("Mesh configuration must be a JSON object.");
  }
  return {
    ...raw,
    self: raw?.self || os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
    _loadedFrom: raw ? meshPath : null,
  };
}

export function updateMeshConfig(update) {
  const file = getMeshConfigPath();
  return withDirectoryLock(path.dirname(file), "mesh", () => {
    const { _loadedFrom, ...mesh } = loadMeshConfig();
    update(mesh);
    writePrivateFile(file, JSON.stringify(mesh, null, 2) + "\n");
  });
}
