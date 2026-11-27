/**
 * Cross-platform Git helper with strict protected-branch guards.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";

const SEMVER_BRANCH_RE = /^v?\d+\.\d+\.\d+(?:[-.].+)?$/;
const TASK_BRANCH_PREFIX = "task/";

let cachedGitBin = null;

export function findGitBin() {
  if (cachedGitBin) return cachedGitBin;
  const candidates = [
    process.env.DUOSHIP_GIT_BIN,
    "git",
    ...(process.platform === "win32"
      ? [
          "C:\\Program Files\\Git\\cmd\\git.exe",
          "C:\\Program Files\\Git\\bin\\git.exe",
          "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
        ]
      : [
          "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
          "/Library/Developer/CommandLineTools/usr/bin/git",
          "/opt/homebrew/bin/git",
          "/usr/local/bin/git",
        ]),
  ].filter(Boolean);

  for (const bin of candidates) {
    if (bin !== "git" && !fs.existsSync(bin)) continue;
    const res = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (res.status === 0) {
      cachedGitBin = bin;
      return bin;
    }
  }
  throw new Error("Unable to locate a working git executable.");
}

export function runGit(repoDir, args, { check = true } = {}) {
  const gitBin = findGitBin();
  const res = spawnSync(gitBin, ["-C", repoDir, ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (check && res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed in ${repoDir}: ${detail}`);
  }
  return {
    status: res.status ?? -1,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
  };
}

export function isProtectedBranch(branch, extraProtected = []) {
  const name = String(branch || "").trim();
  if (!name) return true;
  const exact = new Set([
    "main",
    "master",
    "develop",
    "release",
    "refactor/architecture",
    ...extraProtected,
  ]);
  if (exact.has(name)) return true;
  if (SEMVER_BRANCH_RE.test(name)) return true;
  return !name.startsWith(TASK_BRANCH_PREFIX);
}

export function getCurrentBranch(repoDir) {
  const sym = runGit(repoDir, ["symbolic-ref", "--short", "HEAD"], { check: false });
  if (sym.status === 0 && sym.stdout.trim()) return sym.stdout.trim();
  return runGit(repoDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
}

export function localBranchExists(repoDir, branch) {
  const res = runGit(repoDir, ["show-ref", "--verify", `refs/heads/${branch}`], {
    check: false,
  });
  return res.status === 0;
}

export function getGitVersion() {
  try {
    return execFileSync(findGitBin(), ["--version"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
