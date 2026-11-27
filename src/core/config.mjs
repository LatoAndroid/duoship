/**
 * DuoShip configuration, path resolution, and security boundaries.
 *
 * Storage philosophy ("File-as-Database"):
 * - Project config & Kanban task cards live in `<projectRoot>/.duoship/` (Git-tracked, team/multi-PC friendly).
 * - Binary QA artifacts (screenshots, GIFs, logs) live in local artifact cache (never bloating Git).
 * - Peer Mesh credentials (`~/.duoship/mesh.json`) & node tokens live strictly in user home (mode 0600).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DUOSHIP_DIRNAME = ".duoship";

export const AGENT_ROLES = ["orchestrator", "executor", "reviewer", "qaRunner"];
export const REASONING_EFFORTS = ["", "low", "medium", "high", "xhigh"];
export const DEFAULT_MODEL_CATALOG = {
  codex: ["gpt-6.2-sol", "gpt-5.4", "gpt-5.3-codex"],
  custom: [],
};

const MODEL_NAME_RE = /^[a-zA-Z0-9._:/@-]{1,128}$/;
const ADAPTER_NAME_RE = /^[a-zA-Z0-9._-]{1,48}$/;

export function validateModelName(model) {
  const s = String(model ?? "").trim();
  if (!s) return "";
  if (!MODEL_NAME_RE.test(s)) {
    throw new Error(`Invalid model identifier "${model}". Allowed characters: letters, digits, . _ : / @ -`);
  }
  return s;
}

export function validateReasoningEffort(effort) {
  const s = String(effort ?? "").trim().toLowerCase();
  if (!REASONING_EFFORTS.includes(s)) {
    throw new Error(`Invalid reasoningEffort "${effort}". Allowed: ${REASONING_EFFORTS.filter(Boolean).join(", ")} (or empty).`);
  }
  return s;
}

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

export function getDefaultArtifactsRoot(projectRoot) {
  if (process.env.DUOSHIP_ARTIFACTS_ROOT) {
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
  fs.writeFileSync(filePath, content, "utf8");
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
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

export function loadProjectConfig(projectRoot) {
  const cfgPath = path.join(projectRoot, DUOSHIP_DIRNAME, "project.json");
  const raw = readJsonIfExists(cfgPath, null);
  if (!raw) {
    const fallbackName = path.basename(projectRoot) || "project";
    const defaultProfiles = {
      orchestrator: normalizeRoleProfile({ adapter: "antigravity", model: "", reasoningEffort: "" }, "antigravity"),
      executor: normalizeRoleProfile({ adapter: "codex", model: "", reasoningEffort: "xhigh" }, "codex"),
      reviewer: normalizeRoleProfile({ adapter: "antigravity-subagent", model: "", reasoningEffort: "" }, "antigravity-subagent"),
      qaRunner: normalizeRoleProfile({ adapter: "codex", model: "", reasoningEffort: "high" }, "codex"),
    };
    return {
      version: 1,
      name: fallbackName,
      mode: fs.existsSync(path.join(projectRoot, ".git")) ? "single" : "polyrepo",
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
      repos: fs.existsSync(path.join(projectRoot, ".git"))
        ? [{ id: fallbackName, path: ".", aliases: ["root", "app"] }]
        : [],
      sharedLinks: [],
      sensitivePatterns: [
        "auth-state.json",
        ".env",
        "node-token",
        "mesh.json",
        "id_rsa",
        "id_ed25519",
      ],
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
    repos: Array.isArray(raw.repos) ? raw.repos : [],
    sharedLinks: Array.isArray(raw.sharedLinks) ? raw.sharedLinks : [],
    sensitivePatterns: Array.isArray(raw.sensitivePatterns)
      ? raw.sensitivePatterns
      : ["auth-state.json", ".env", "node-token", "mesh.json"],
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

export function loadMeshConfig() {
  const meshPath = getMeshConfigPath();
  const raw = readJsonIfExists(meshPath, null);
  if (!raw) {
    return {
      self: os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
      peers: {},
      _loadedFrom: null,
    };
  }
  return {
    self: raw.self || os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-"),
    peers: raw.peers && typeof raw.peers === "object" ? raw.peers : {},
    _loadedFrom: meshPath,
  };
}

export function saveMeshConfig(mesh) {
  const clean = {
    self: mesh.self,
    peers: mesh.peers || {},
  };
  writePrivateFile(getMeshConfigPath(), JSON.stringify(clean, null, 2) + "\n");
}
