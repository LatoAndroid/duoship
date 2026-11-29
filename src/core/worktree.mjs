/**
 * Unified Monorepo & Polyrepo Git Worktree Manager.
 *
 * - Single-repo projects: creates an isolated worktree outside the repo on `task/<taskId>`.
 * - Polyrepo projects: creates real worktrees for affected repos + symlinks/junctions for
 *   untouched sibling repos & shared files so relative cross-repo paths remain 100% functional.
 * - Allocates concurrent slot numbers & isolated runtime dirs (userData/tmp/portOffset).
 * - Hard-blocks deleting protected branches (`main`, `master`, semver branches, configured guards).
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  getDefaultWorkspacesRoot,
  isPathInside,
  loadProjectConfig,
  nowIso,
  readJsonIfExists,
  writeJson,
} from "./config.mjs";
import {
  getCurrentBranch,
  isProtectedBranch,
  localBranchExists,
  runGit,
} from "./git.mjs";
import { getBoardTask } from "./board.mjs";
import { recordArtifactReview } from "./deliverables.mjs";
import { appendTimelineStage, reviewTimelineStage } from "./timeline.mjs";

const TASK_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const TAG_RE = /^v\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9._-]+)?$/;

export function validateTaskId(taskId) {
  const cleaned = String(taskId || "").trim().toLowerCase();
  if (!TASK_ID_RE.test(cleaned)) {
    throw new Error(
      "Invalid taskId: use lowercase letters, digits, '.', '_' or '-' (2-64 chars)."
    );
  }
  return cleaned;
}

function linkPath(source, target) {
  if (fs.existsSync(target) || isSymlink(target)) return;
  const stat = fs.statSync(source);
  if (process.platform === "win32") {
    if (stat.isDirectory()) {
      const res = spawnSync("cmd", ["/c", "mklink", "/J", target, source], {
        encoding: "utf8",
      });
      if (res.status !== 0) {
        throw new Error(`mklink /J failed: ${res.stderr || res.stdout}`);
      }
    } else {
      try {
        fs.linkSync(source, target);
      } catch {
        fs.copyFileSync(source, target);
      }
    }
  } else {
    fs.symlinkSync(source, target, stat.isDirectory() ? "dir" : "file");
  }
}

function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function safeUnlinkOrRemove(target) {
  let lstat;
  try {
    lstat = fs.lstatSync(target);
  } catch {
    return;
  }
  if (lstat.isSymbolicLink() || lstat.isFile()) {
    fs.unlinkSync(target);
    return;
  }
  if (process.platform === "win32") {
    try {
      fs.rmdirSync(target);
      return;
    } catch {
      // not a junction; fall through
    }
  }
  fs.rmSync(target, { recursive: true, force: true });
}

const EXCLUDE_START = "# duoship-worktree-links:start";
const EXCLUDE_END = "# duoship-worktree-links:end";

function syncWorktreeExclude(sourceRepo, workspacesRoot, extraLinks = [], skipTaskDir = "") {
  const commonRes = runGit(sourceRepo, ["rev-parse", "--git-common-dir"], { check: false });
  if (commonRes.status !== 0) return;
  const commonDir = path.resolve(sourceRepo, commonRes.stdout.trim());
  const excludePath = path.join(commonDir, "info", "exclude");
  const patterns = new Set();
  const addLink = (rel) => {
    const cleaned = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
    if (cleaned) patterns.add(`/${cleaned}`);
  };
  for (const rel of extraLinks) addLink(rel);
  if (workspacesRoot && fs.existsSync(workspacesRoot)) {
    const resolvedSrc = path.resolve(sourceRepo);
    const resolvedSkip = skipTaskDir ? path.resolve(skipTaskDir) : "";
    for (const entry of fs.readdirSync(workspacesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(workspacesRoot, entry.name);
      if (resolvedSkip && path.resolve(dir) === resolvedSkip) continue;
      const manifest = readJsonIfExists(path.join(dir, ".task-meta", "manifest.json"), null);
      for (const info of Object.values(manifest?.repos || {})) {
        if (info?.sourceRepo && path.resolve(info.sourceRepo) === resolvedSrc) {
          for (const rel of info.excludedDepLinks || []) addLink(rel);
        }
      }
    }
  }
  const existed = fs.existsSync(excludePath);
  if (!existed && patterns.size === 0) return;
  const raw = existed ? fs.readFileSync(excludePath, "utf8") : "";
  const blockRe = new RegExp(`\\n?${EXCLUDE_START}[\\s\\S]*?${EXCLUDE_END}\\n?`, "g");
  const stripped = raw.replace(blockRe, "\n").replace(/\n+$/, "");
  const sorted = [...patterns].sort();
  const next =
    sorted.length > 0
      ? `${stripped ? `${stripped}\n` : ""}${EXCLUDE_START}\n${sorted.join("\n")}\n${EXCLUDE_END}\n`
      : stripped
        ? `${stripped}\n`
        : "";
  if (next !== raw) {
    fs.mkdirSync(path.dirname(excludePath), { recursive: true });
    fs.writeFileSync(excludePath, next, "utf8");
  }
}

export function resolveConfiguredRepos(projectRoot, projectConfig, requested = []) {
  const configured = projectConfig.repos || [];
  const byKey = new Map();
  for (const repo of configured) {
    byKey.set(repo.id, repo);
    byKey.set(repo.path, repo);
    for (const alias of repo.aliases || []) {
      byKey.set(alias, repo);
    }
  }

  const tokens = [];
  for (const item of requested) {
    for (const piece of String(item).split(",")) {
      const trimmed = piece.trim();
      if (trimmed) tokens.push(trimmed);
    }
  }

  // Single-repo convenience: default to the only repo when omitted.
  if (tokens.length === 0) {
    if (configured.length === 1) return [configured[0]];
    if (fs.existsSync(path.join(projectRoot, ".git"))) {
      return [{ id: projectConfig.name, path: ".", aliases: [] }];
    }
    throw new Error("Polyrepo workspace requires specifying at least one repo via --repos.");
  }

  const resolved = [];
  const seen = new Set();
  for (const token of tokens) {
    let entry = byKey.get(token);
    if (!entry) {
      const candidatePath = path.resolve(projectRoot, token);
      if (fs.existsSync(path.join(candidatePath, ".git"))) {
        entry = { id: path.basename(candidatePath), path: token, aliases: [] };
      } else {
        throw new Error(`Unknown or non-git repository: "${token}"`);
      }
    }
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      resolved.push(entry);
    }
  }
  return resolved;
}

function allocateSlot(workspacesRoot) {
  const used = new Set();
  if (fs.existsSync(workspacesRoot)) {
    for (const entry of fs.readdirSync(workspacesRoot)) {
      const manifestPath = path.join(workspacesRoot, entry, ".task-meta", "manifest.json");
      const m = readJsonIfExists(manifestPath, null);
      if (m && typeof m.slot === "number") used.add(m.slot);
    }
  }
  for (let i = 1; i < 100; i += 1) {
    if (!used.has(i)) return i;
  }
  throw new Error("All concurrent slots (1..99) are occupied. Clean old task workspaces first.");
}

function findSensitiveFiles(repoDir, patterns, baseCommit = "", targetRef = "HEAD") {
  const hits = new Set();
  const lowered = (patterns || []).map((p) => p.toLowerCase());
  const checkPath = (rel) => {
    const trimmed = String(rel || "").trim();
    if (!trimmed) return;
    const low = trimmed.toLowerCase();
    if (lowered.some((pat) => low.includes(pat))) {
      hits.add(trimmed);
    }
  };

  // 1. Check working tree (staged + unstaged + untracked).
  const status = runGit(repoDir, ["status", "--porcelain"]).stdout;
  for (const line of status.split(/\r?\n/)) {
    if (line.length < 4) continue;
    checkPath(line.slice(3));
  }

  // 2. Check EVERY file touched across the exact ref range baseCommit..targetRef (strict check: true).
  if (baseCommit) {
    const history = runGit(
      repoDir,
      ["log", "--name-only", "--pretty=format:", `${baseCommit}..${targetRef}`],
      { check: true }
    ).stdout;
    for (const line of history.split(/\r?\n/)) {
      checkPath(line);
    }
  }

  return [...hits];
}

export function createTaskWorkspace(projectRoot, options) {
  const projectConfig = loadProjectConfig(projectRoot);
  const taskId = validateTaskId(options.taskId);
  if (getBoardTask(projectRoot, taskId)?.taskKind === "artifact") throw new Error("Artifact tasks use an artifact folder.");
  const workspacesRoot = options.workspacesRoot
    ? path.resolve(options.workspacesRoot)
    : getDefaultWorkspacesRoot(projectConfig.name);
  const targetRepos = resolveConfiguredRepos(projectRoot, projectConfig, options.repos || []);
  const taskDir = path.join(workspacesRoot, taskId);

  if (fs.existsSync(taskDir)) {
    throw new Error(`Task workspace already exists: ${taskDir}`);
  }

  const taskBranch = `task/${taskId}`;
  const slot = allocateSlot(workspacesRoot);
  fs.mkdirSync(workspacesRoot, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });

  const runtimeDir = path.join(taskDir, ".runtime");
  fs.mkdirSync(path.join(runtimeDir, "user-data"), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, "tmp"), { recursive: true });

  const created = [];
  const repoMeta = {};

  try {
    const isSingleRootRepo =
      targetRepos.length === 1 && targetRepos[0].path === ".";

    for (const repo of targetRepos) {
      const sourceRepo = path.resolve(projectRoot, repo.path);
      if (localBranchExists(sourceRepo, taskBranch)) {
        throw new Error(
          `Branch "${taskBranch}" already exists in ${repo.id}. Choose another taskId or clean first.`
        );
      }
      const baseBranch = options.baseBranch || getCurrentBranch(sourceRepo);
      const baseCommit = runGit(sourceRepo, ["rev-parse", baseBranch]).stdout.trim();
      const targetDir = isSingleRootRepo
        ? path.join(taskDir, "repo")
        : path.join(taskDir, repo.path);

      fs.mkdirSync(path.dirname(targetDir), { recursive: true });
      runGit(sourceRepo, ["worktree", "add", "-b", taskBranch, targetDir, baseBranch]);
      const linkedDeps = [];
      const excludedDepLinks = [];
      const depCandidates = Array.isArray(repo.worktreeLinks) && repo.worktreeLinks.length > 0
        ? repo.worktreeLinks
        : ["node_modules"];
      for (const relLink of depCandidates) {
        if (typeof relLink !== "string" || !relLink || path.isAbsolute(relLink) || relLink.includes("..")) continue;
        const srcDep = path.join(sourceRepo, relLink);
        const dstDep = path.join(targetDir, relLink);
        if (!isPathInside(sourceRepo, srcDep) || !isPathInside(targetDir, dstDep)) continue;
        if (!fs.existsSync(srcDep) || fs.existsSync(dstDep) || isSymlink(dstDep)) continue;
        if (!fs.statSync(srcDep).isDirectory()) continue;
        // 仅链接被 Git 忽略的依赖目录，避免污染工作树状态或覆盖受跟踪文件。
        const ignored = runGit(sourceRepo, ["check-ignore", "-q", relLink], { check: false });
        if (ignored.status !== 0) continue;
        fs.mkdirSync(path.dirname(dstDep), { recursive: true });
        linkPath(srcDep, dstDep);
        linkedDeps.push(relLink);
        // 带尾部斜杠的 .gitignore 规则（如 node_modules/）只忽略目录而不忽略符号链接，需补充到 info/exclude。
        const linkIgnored = runGit(targetDir, ["check-ignore", "-q", relLink], { check: false });
        if (linkIgnored.status !== 0) excludedDepLinks.push(relLink);
      }
      if (excludedDepLinks.length > 0) {
        syncWorktreeExclude(sourceRepo, workspacesRoot, excludedDepLinks);
      }
      created.push({ sourceRepo, targetDir, taskBranch, linkedDeps, excludedDepLinks });
      repoMeta[repo.id] = {
        id: repo.id,
        relPath: repo.path,
        sourceRepo,
        worktreePath: targetDir,
        baseBranch,
        baseCommit,
        taskBranch,
        linkedDeps,
        excludedDepLinks,
        pushedRemoteBranch: false,
      };
    }

    // For polyrepo layouts, symlink untouched sibling repos and record their baseline HEAD SHAs.
    const siblingBaselines = {};
    if (!isSingleRootRepo) {
      const affectedPaths = new Set(targetRepos.map((r) => r.path));
      for (const repo of projectConfig.repos || []) {
        if (repo.path === "." || affectedPaths.has(repo.path)) continue;
        const src = path.resolve(projectRoot, repo.path);
        const dst = path.join(taskDir, repo.path);
        if (fs.existsSync(src)) {
          linkPath(src, dst);
          if (fs.existsSync(path.join(src, ".git"))) {
            const sha = runGit(src, ["rev-parse", "HEAD"], { check: false }).stdout.trim();
            if (sha) siblingBaselines[repo.id] = sha;
          }
        }
      }
      for (const shared of projectConfig.sharedLinks || []) {
        const src = path.resolve(projectRoot, shared);
        const dst = path.join(taskDir, shared);
        if (fs.existsSync(src) && !fs.existsSync(dst)) linkPath(src, dst);
      }
    }

    const manifest = {
      version: 1,
      taskId,
      title: options.title || "",
      projectName: projectConfig.name,
      projectRoot,
      workspacesRoot,
      taskDir,
      workDir: isSingleRootRepo ? path.join(taskDir, "repo") : taskDir,
      runtimeDir,
      slot,
      portOffset: slot * 100,
      repos: repoMeta,
      siblingBaselines,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };

    writeJson(path.join(taskDir, ".task-meta", "manifest.json"), manifest);
    return manifest;
  } catch (err) {
    for (const item of created.reverse()) {
      for (const relLink of item.linkedDeps || []) {
        safeUnlinkOrRemove(path.join(item.targetDir, relLink));
      }
      runGit(item.sourceRepo, ["worktree", "remove", "--force", item.targetDir], {
        check: false,
      });
      if ((item.excludedDepLinks || []).length > 0) {
        syncWorktreeExclude(item.sourceRepo, workspacesRoot, [], taskDir);
      }
      if (!isProtectedBranch(item.taskBranch, projectConfig.protectedBranches)) {
        runGit(item.sourceRepo, ["branch", "-D", item.taskBranch], { check: false });
      }
    }
    fs.rmSync(taskDir, { recursive: true, force: true });
    throw err;
  }
}

function matchesWorkspaceProject(manifest, projectRoot) {
  if (!manifest.projectRoot) return true;
  if (path.resolve(manifest.projectRoot) === path.resolve(projectRoot)) return true;
  return fs.existsSync(manifest.projectRoot) && fs.realpathSync(manifest.projectRoot) === fs.realpathSync(projectRoot);
}

export function loadTaskWorkspaceManifest(projectRoot, taskId, workspacesRootOverride) {
  const id = validateTaskId(taskId);
  if (getBoardTask(projectRoot, id)?.taskKind === "artifact") throw new Error("Artifact tasks use an artifact folder.");
  const projectConfig = loadProjectConfig(projectRoot);
  const workspacesRoot = workspacesRootOverride
    ? path.resolve(workspacesRootOverride)
    : getDefaultWorkspacesRoot(projectConfig.name);
  const taskDir = path.join(workspacesRoot, id);
  const manifestPath = path.join(taskDir, ".task-meta", "manifest.json");
  const manifest = readJsonIfExists(manifestPath, null);
  if (!manifest || !matchesWorkspaceProject(manifest, projectRoot)) {
    throw new Error(`Task workspace not found: ${manifestPath}`);
  }
  return { manifest, manifestPath, projectConfig };
}

export function listTaskWorkspaces(projectRoot, workspacesRootOverride) {
  const projectConfig = loadProjectConfig(projectRoot);
  const workspacesRoot = workspacesRootOverride
    ? path.resolve(workspacesRootOverride)
    : getDefaultWorkspacesRoot(projectConfig.name);
  if (!fs.existsSync(workspacesRoot)) return [];

  const results = [];
  for (const entry of fs.readdirSync(workspacesRoot).sort()) {
    const manifestPath = path.join(workspacesRoot, entry, ".task-meta", "manifest.json");
    const manifest = readJsonIfExists(manifestPath, null);
    if (!manifest || !matchesWorkspaceProject(manifest, projectRoot)) continue;
    const repos = {};
    for (const [repoId, info] of Object.entries(manifest.repos || {})) {
      if (!fs.existsSync(info.worktreePath)) {
        repos[repoId] = { ...info, exists: false };
        continue;
      }
      const dirtyFiles = runGit(info.worktreePath, ["status", "--porcelain"], {
        check: false,
      })
        .stdout.split(/\r?\n/)
        .filter(Boolean).length;
      const aheadStr = runGit(
        info.worktreePath,
        ["rev-list", "--count", `${info.baseCommit}..HEAD`],
        { check: false }
      ).stdout.trim();
      repos[repoId] = {
        ...info,
        exists: true,
        dirtyFiles,
        commitsAhead: /^\d+$/.test(aheadStr) ? Number(aheadStr) : 0,
      };
    }
    results.push({ ...manifest, repos });
  }
  return results;
}

export function getTaskWorkspaceDiff(projectRoot, taskId, { full = false, workspacesRoot } = {}) {
  const { manifest, projectConfig } = loadTaskWorkspaceManifest(projectRoot, taskId, workspacesRoot);
  const repos = [];
  for (const [repoId, info] of Object.entries(manifest.repos || {})) {
    const wt = info.worktreePath;
    const base = info.baseCommit;
    const status = runGit(wt, ["--no-optional-locks", "status", "--short"]).stdout.trim();
    const commits = runGit(wt, ["log", "--oneline", `${base}..HEAD`]).stdout.trim();
    const stat = runGit(wt, ["--no-optional-locks", "diff", "--stat", base]).stdout.trim();
    const headCommit = runGit(wt, ["rev-parse", "HEAD"]).stdout.trim();
    const changedFiles = runGit(wt, ["--no-optional-locks", "diff", "--name-only", base])
      .stdout.split(/\r?\n/)
      .filter(Boolean);
    const entry = {
      repoId,
      relPath: info.relPath,
      baseBranch: info.baseBranch,
      taskBranch: info.taskBranch,
      headCommit,
      status,
      commits,
      stat,
      changedFiles,
    };
    if (full) {
      entry.diff = runGit(wt, ["--no-optional-locks", "diff", base]).stdout;
    }
    repos.push(entry);
  }

  // Detect both uncommitted dirty state AND committed HEAD drift in symlinked sibling repos.
  const affectedIds = new Set(Object.keys(manifest.repos || {}));
  const siblingBaselines = manifest.siblingBaselines || {};
  const unexpectedSiblingChanges = [];
  for (const repo of projectConfig.repos || []) {
    if (affectedIds.has(repo.id) || repo.path === ".") continue;
    const siblingDir = path.resolve(projectRoot, repo.path);
    if (!fs.existsSync(path.join(siblingDir, ".git"))) continue;
    const dirty = runGit(siblingDir, ["status", "--short"], { check: false }).stdout.trim();
    const curHead = runGit(siblingDir, ["rev-parse", "HEAD"], { check: false }).stdout.trim();
    const headDrifted = siblingBaselines[repo.id] && curHead && siblingBaselines[repo.id] !== curHead;
    if (dirty || headDrifted) {
      unexpectedSiblingChanges.push({
        repoId: repo.id,
        status: dirty,
        headDrifted: Boolean(headDrifted),
      });
    }
  }

  const verdictPath = path.join(manifest.taskDir, ".task-meta", "review-verdict.json");
  const reviewVerdict = readJsonIfExists(verdictPath, null);
  return {
    taskId: manifest.taskId,
    taskDir: manifest.taskDir,
    repos,
    unexpectedSiblingChanges,
    reviewVerdict,
  };
}

export function recordReviewVerdict(
  projectRoot,
  taskId,
  { verdict = "PASS", reviewer = "independent-reviewer", summary = "", workspacesRoot, manifestSha256 } = {}
) {
  const normalizedVerdict = String(verdict || "").toUpperCase();
  const task = getBoardTask(projectRoot, taskId);
  if (task?.taskKind === "artifact" && ["PASS", "FAIL", "REWORK", "ESCALATE"].includes(normalizedVerdict)) {
    return recordArtifactReview(projectRoot, task, { verdict: normalizedVerdict, reviewer, summary, manifestSha256 });
  }
  if (!["PASS", "REWORK", "ESCALATE"].includes(normalizedVerdict)) {
    throw new Error(`Invalid review verdict "${verdict}". Expected PASS, REWORK, or ESCALATE.`);
  }
  const { manifest } = loadTaskWorkspaceManifest(projectRoot, taskId, workspacesRoot);
  const commits = {};
  for (const [repoId, info] of Object.entries(manifest.repos || {})) {
    const wtBranch = getCurrentBranch(info.worktreePath);
    if (wtBranch !== info.taskBranch) {
      throw new Error(
        `Worktree for ${repoId} is on "${wtBranch}", expected "${info.taskBranch}".`
      );
    }
    commits[repoId] = runGit(info.worktreePath, ["rev-parse", info.taskBranch]).stdout.trim();
  }
  const record = {
    taskId: manifest.taskId,
    verdict: normalizedVerdict,
    reviewer,
    summary,
    commits,
    recordedAt: nowIso(),
  };
  writeJson(path.join(manifest.taskDir, ".task-meta", "review-verdict.json"), record);
  appendTimelineStage(projectRoot, taskId, reviewTimelineStage(record));
  return record;
}

export function pushTaskTestBranches(projectRoot, taskId, { workspacesRoot } = {}) {
  const { manifest, manifestPath, projectConfig } = loadTaskWorkspaceManifest(
    projectRoot,
    taskId,
    workspacesRoot
  );
  const pushed = [];
  for (const [repoId, info] of Object.entries(manifest.repos || {})) {
    const wt = info.worktreePath;
    const wtBranch = getCurrentBranch(wt);
    if (wtBranch !== info.taskBranch) {
      throw new Error(
        `Worktree for ${repoId} is on "${wtBranch}", expected "${info.taskBranch}".`
      );
    }
    const sensitive = findSensitiveFiles(
      wt,
      projectConfig.sensitivePatterns,
      info.baseCommit,
      info.taskBranch
    );
    if (sensitive.length > 0) {
      throw new Error(
        `Blocked push in ${repoId}: sensitive files detected in working tree or commit history: ${sensitive.join(", ")}`
      );
    }
    const dirty = runGit(wt, ["status", "--porcelain"]).stdout.trim();
    if (dirty) {
      throw new Error(`Repository ${repoId} has uncommitted changes. Commit on ${info.taskBranch} first.`);
    }
    const ahead = runGit(wt, ["rev-list", "--count", `${info.baseCommit}..${info.taskBranch}`]).stdout.trim();
    if (ahead === "0") continue;
    runGit(wt, ["push", "-u", "origin", info.taskBranch]);
    const commit = runGit(wt, ["rev-parse", "--short", info.taskBranch]).stdout.trim();
    info.pushedRemoteBranch = true;
    pushed.push({ repoId, branch: info.taskBranch, commit });
  }
  if (pushed.length === 0) {
    throw new Error("No commits ahead of base branch to push.");
  }
  manifest.updatedAt = nowIso();
  writeJson(manifestPath, manifest);
  return {
    taskId: manifest.taskId,
    pushed,
    fallbackPrompt: `Fetch and checkout ${pushed
      .map((p) => `${p.repoId}@origin/${p.branch} (${p.commit})`)
      .join(", ")}, run the DuoShip QA checklist for task ${manifest.taskId}, save screenshots/GIFs and run-result.json, then restore previous branch.`,
  };
}

function teardownWorkspace(manifest, projectConfig, { force = false, deleteRemote = false } = {}) {
  for (const info of Object.values(manifest.repos || {})) {
    if (isProtectedBranch(info.taskBranch, projectConfig.protectedBranches)) {
      throw new Error(`Safety block: refusing to delete protected branch "${info.taskBranch}"`);
    }
    if (fs.existsSync(info.worktreePath)) {
      // 清理 worktree 前先解除依赖目录软链接，绝不跟随删除主仓库依赖。
      for (const relLink of info.linkedDeps || []) {
        safeUnlinkOrRemove(path.join(info.worktreePath, relLink));
      }
      const rmArgs = ["worktree", "remove"];
      if (force) rmArgs.push("--force");
      rmArgs.push(info.worktreePath);
      runGit(info.sourceRepo, rmArgs);
    }
    if ((info.excludedDepLinks || []).length > 0) {
      syncWorktreeExclude(
        info.sourceRepo,
        manifest.workspacesRoot || path.dirname(manifest.taskDir),
        [],
        manifest.taskDir
      );
    }
    runGit(info.sourceRepo, ["worktree", "prune"], { check: false });
    if (localBranchExists(info.sourceRepo, info.taskBranch)) {
      runGit(info.sourceRepo, ["branch", force ? "-D" : "-d", info.taskBranch]);
    }
    if (deleteRemote && info.pushedRemoteBranch) {
      runGit(info.sourceRepo, ["push", "origin", "--delete", info.taskBranch], { check: false });
    }
  }

  if (fs.existsSync(manifest.taskDir)) {
    for (const child of fs.readdirSync(manifest.taskDir)) {
      if (child === ".task-meta" || child === ".runtime") continue;
      safeUnlinkOrRemove(path.join(manifest.taskDir, child));
    }
    fs.rmSync(manifest.taskDir, { recursive: true, force: true });
  }
}

export function landTaskWorkspace(
  projectRoot,
  taskId,
  {
    push = false,
    ffOnly = false,
    keepRemoteBranch = false,
    skipReviewGate = false,
    requireReview = false,
    workspacesRoot,
  } = {}
) {
  const { manifest, projectConfig } = loadTaskWorkspaceManifest(
    projectRoot,
    taskId,
    workspacesRoot
  );

  // Enforce commit-bound independent review gate when defaultLandingMode === "review-first".
  if (requireReview || (projectConfig.defaultLandingMode === "review-first" && !skipReviewGate)) {
    const verdict = readJsonIfExists(
      path.join(manifest.taskDir, ".task-meta", "review-verdict.json"),
      null
    );
    if (!verdict || verdict.verdict !== "PASS") {
      throw new Error(
        `Review-First gate blocked landing "${manifest.taskId}": no passing review verdict recorded. Run independent review (duoship_review_record) or explicitly pass skipReviewGate.`
      );
    }
    for (const [repoId, info] of Object.entries(manifest.repos || {})) {
      const wtBranch = getCurrentBranch(info.worktreePath);
      if (wtBranch !== info.taskBranch) {
        throw new Error(
          `Review-First gate blocked landing "${manifest.taskId}": worktree for ${repoId} is on "${wtBranch}", expected "${info.taskBranch}".`
        );
      }
      const taskSha = runGit(info.worktreePath, ["rev-parse", info.taskBranch]).stdout.trim();
      const headSha = runGit(info.worktreePath, ["rev-parse", "HEAD"]).stdout.trim();
      if (taskSha !== headSha || verdict.commits?.[repoId] !== taskSha) {
        throw new Error(
          `Review-First gate blocked landing "${manifest.taskId}": commit in ${repoId} changed since review (${verdict.commits?.[repoId] || "none"} -> ${taskSha}). Re-run adversarial review.`
        );
      }
    }
  }

  // Preflight all repos atomically before mutating any repo.
  const plan = [];
  for (const [repoId, info] of Object.entries(manifest.repos || {})) {
    const wtBranch = getCurrentBranch(info.worktreePath);
    if (wtBranch !== info.taskBranch) {
      throw new Error(`Worktree for ${repoId} is on "${wtBranch}", expected "${info.taskBranch}".`);
    }
    const wtDirty = runGit(info.worktreePath, ["status", "--porcelain"]).stdout.trim();
    if (wtDirty) {
      throw new Error(`Worktree for ${repoId} has uncommitted changes.`);
    }
    const sensitive = findSensitiveFiles(
      info.worktreePath,
      projectConfig.sensitivePatterns,
      info.baseCommit,
      info.taskBranch
    );
    if (sensitive.length > 0) {
      throw new Error(
        `Blocked land in ${repoId}: sensitive files detected in commit history: ${sensitive.join(", ")}`
      );
    }
    // Exclude DuoShip's own `.duoship/` state (single-repo board cards & QA artifacts) so landing is never blocked by DuoShip metadata.
    const mainDirty = runGit(info.sourceRepo, [
      "status",
      "--porcelain",
      "--",
      ".",
      ":(exclude).duoship",
    ]).stdout.trim();
    if (mainDirty) {
      throw new Error(`Main checkout for ${repoId} has uncommitted changes. Clean or stash first.`);
    }
    const activeBranch = getCurrentBranch(info.sourceRepo);
    if (activeBranch !== info.baseBranch) {
      throw new Error(
        `Main checkout for ${repoId} is on "${activeBranch}", expected "${info.baseBranch}".`
      );
    }
    const preMergeHead = runGit(info.sourceRepo, ["rev-parse", "HEAD"]).stdout.trim();
    const aheadStr = runGit(
      info.worktreePath,
      ["rev-list", "--count", `${info.baseBranch}..${info.taskBranch}`]
    ).stdout.trim();
    const unpushedStr = runGit(
      info.sourceRepo,
      ["rev-list", "--count", `origin/${info.baseBranch}..HEAD`],
      { check: false }
    ).stdout.trim();
    plan.push({
      repoId,
      info,
      preMergeHead,
      ahead: /^\d+$/.test(aheadStr) ? Number(aheadStr) : 0,
      alreadyUnpushed: /^\d+$/.test(unpushedStr) ? Number(unpushedStr) : 0,
    });
  }

  // Phase 1: Merge all repos locally with automatic rollback if any subsequent repo fails.
  const merged = [];
  try {
    for (const item of plan) {
      if (item.ahead > 0) {
        const mergeArgs = ffOnly
          ? ["merge", "--ff-only", item.info.taskBranch]
          : ["merge", "--no-edit", item.info.taskBranch];
        runGit(item.info.sourceRepo, mergeArgs);
      }
      merged.push(item);
    }
  } catch (mergeErr) {
    // Abort any half-done merge on the failing repo and reset already-merged repos to preMergeHead.
    for (const item of plan) {
      runGit(item.info.sourceRepo, ["merge", "--abort"], { check: false });
    }
    for (const item of merged.reverse()) {
      if (item.ahead > 0) {
        runGit(item.info.sourceRepo, ["reset", "--hard", item.preMergeHead], { check: false });
      }
    }
    throw new Error(`Multi-repo merge aborted & rolled back cleanly: ${mergeErr.message}`);
  }

  // Phase 2: Push every repo that either merged new commits OR still has unpushed commits from an earlier retry.
  const landed = [];
  for (const item of merged) {
    const needsPush = push && (item.ahead > 0 || item.alreadyUnpushed > 0);
    if (needsPush) {
      runGit(item.info.sourceRepo, ["push", "origin", item.info.baseBranch]);
    }
    const commit = runGit(item.info.sourceRepo, ["rev-parse", "--short", "HEAD"]).stdout.trim();
    landed.push({
      repoId: item.repoId,
      baseBranch: item.info.baseBranch,
      commits: item.ahead,
      commit,
      pushed: needsPush,
    });
  }

  teardownWorkspace(manifest, projectConfig, {
    force: true,
    deleteRemote: !keepRemoteBranch,
  });

  return { taskId: manifest.taskId, landed };
}

export function cleanTaskWorkspace(
  projectRoot,
  taskId,
  { force = false, deleteRemote = false, workspacesRoot } = {}
) {
  const { manifest, projectConfig } = loadTaskWorkspaceManifest(
    projectRoot,
    taskId,
    workspacesRoot
  );
  teardownWorkspace(manifest, projectConfig, { force, deleteRemote });
  return { taskId: manifest.taskId, cleaned: true };
}

export function tagReleaseAcrossRepos(projectRoot, version, { repos = [], message = "", push = false } = {}) {
  const tag = String(version || "").trim();
  if (!TAG_RE.test(tag)) {
    throw new Error(`Invalid release tag "${tag}". Expected SemVer format like v1.2.3.`);
  }
  const projectConfig = loadProjectConfig(projectRoot);
  const targets = resolveConfiguredRepos(projectRoot, projectConfig, repos);

  for (const repo of targets) {
    const dir = path.resolve(projectRoot, repo.path);
    if (runGit(dir, ["status", "--porcelain"]).stdout.trim()) {
      throw new Error(`Repository ${repo.id} is dirty; refusing to tag.`);
    }
    if (runGit(dir, ["tag", "-l", tag]).stdout.trim()) {
      throw new Error(`Repository ${repo.id} already has tag ${tag}.`);
    }
  }

  const results = [];
  for (const repo of targets) {
    const dir = path.resolve(projectRoot, repo.path);
    runGit(dir, ["tag", "-a", tag, "-m", message || `Release ${tag}`]);
    if (push) runGit(dir, ["push", "origin", tag]);
    const commit = runGit(dir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
    results.push({ repoId: repo.id, tag, commit, pushed: push });
  }
  return results;
}
