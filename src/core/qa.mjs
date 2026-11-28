import { resolveContainedPath } from "./deliverables.mjs";
/**
 * QA Matrix Risk Router, Evidence Protocol (`run-result.json` v1),
 * Visual Baseline Tracker, and Self-Contained Static HTML Report Exporter.
 */

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertSafeBasename,
  DUOSHIP_DIRNAME,
  getDefaultArtifactsRoot,
  isPathInside,
  loadQaMatrixConfig,
  nowIso,
  readJsonIfExists,
  writeJson,
} from "./config.mjs";
import { getBoardTask } from "./board.mjs";
import { validateTaskId } from "./worktree.mjs";

const VALID_CASE_STATUS = new Set(["pass", "fail", "skipped", "blocked"]);
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,80}$/;
const INLINE_MEDIA_MAX_BYTES = 4 * 1024 * 1024;
const RESERVED_TARGET_NAMES = new Set(["deliverables", "timeline.json"]);
const RESERVED_MEDIA_NAMES = new Set(["run-result.json", "deliverables.json", "review-verdict.json", "timeline.json"]);

export function assertSafeIdentifier(val, label = "id") {
  const s = String(val || "").trim();
  if (!SAFE_ID_RE.test(s) || s === "." || s === ".." || s.startsWith(".")) {
    throw new Error(`Invalid ${label}: "${val}". Use 1-80 alphanumeric, '.', '_' or '-' characters.`);
  }
  return s;
}

function matchesPattern(filePath, pattern) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const pat = String(pattern || "").replace(/\\/g, "/");
  if (!pat) return false;
  if (pat === "*" || pat === "**") return true;
  if (!pat.includes("*")) {
    return normalized.includes(pat);
  }
  const escaped = pat
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*");
  return new RegExp(`(^|/)${escaped}($|/)`, "i").test(normalized);
}

export function recommendQaPlan(projectRoot, changedFiles = [], overrideLevel = "") {
  const matrix = loadQaMatrixConfig(projectRoot);
  const files = (changedFiles || []).map((f) => String(f).replace(/\\/g, "/"));

  if (overrideLevel === "L3") {
    return {
      level: "L3",
      targets: matrix.targets.map((t) => t.id),
      suites: matrix.suites.map((s) => s.id),
      reasons: ["Explicit L3 full release matrix requested."],
    };
  }
  if (overrideLevel === "L0") {
    return {
      level: "L0",
      targets: [],
      suites: [],
      reasons: ["Explicit L0 (unit/contract checks only, no real-host QA)."],
    };
  }

  const matchedTargets = new Set();
  const matchedSuites = new Set();
  const reasons = [];
  let highestLevel = "L0";
  const levelOrder = { L0: 0, L1: 1, L2: 2, L3: 3 };

  for (const rule of matrix.routingRules || []) {
    const patterns = Array.isArray(rule.match) ? rule.match : [rule.match];
    const hit = files.find((f) => patterns.some((p) => matchesPattern(f, p)));
    if (!hit) continue;
    const lvl = rule.level || "L2";
    if ((levelOrder[lvl] ?? 0) > (levelOrder[highestLevel] ?? 0)) {
      highestLevel = lvl;
    }
    for (const t of rule.targets || []) matchedTargets.add(t);
    for (const s of rule.suites || []) matchedSuites.add(s);
    reasons.push(`${rule.reason || rule.id || "Rule matched"} (${hit})`);
  }

  if (reasons.length === 0 && matchedTargets.size === 0 && files.length > 0 && overrideLevel !== "L0") {
    const defaults = matrix.targets.filter((t) => t.defaultEnabled).map((t) => t.id);
    if (defaults.length > 0) {
      highestLevel = "L1";
      defaults.forEach((id) => matchedTargets.add(id));
      reasons.push("Default L1 local smoke target selected.");
    }
  }

  if (overrideLevel && levelOrder[overrideLevel] !== undefined) {
    highestLevel = overrideLevel;
  }

  return {
    level: highestLevel,
    targets: [...matchedTargets],
    suites: [...matchedSuites],
    reasons,
  };
}

export function listQaCases(projectRoot) {
  const dir = path.join(projectRoot, DUOSHIP_DIRNAME, "qa-cases");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((file) => {
      const fullPath = path.join(dir, file);
      const content = fs.readFileSync(fullPath, "utf8");
      const titleMatch = content.match(/^#\s+(.+)$/m);
      return {
        id: file.replace(/\.md$/, ""),
        title: titleMatch ? titleMatch[1].trim() : file.replace(/\.md$/, ""),
        filePath: fullPath,
        content,
      };
    });
}

function reservedNameKey(name) {
  // Windows 会将末尾带空格或点的路径分量解析为同名文件或目录。
  return name.toLowerCase().replace(/[. ]+$/, "");
}

function rejectReservedMediaName(name) {
  if (RESERVED_MEDIA_NAMES.has(reservedNameKey(name))) {
    throw new Error(`Reserved QA media filename: "${name}". Rename the media file and retry.`);
  }
}

export function validateRunResult(result) {
  if (!result || typeof result !== "object") {
    throw new Error("run-result.json must be a JSON object.");
  }
  if (!result.taskId) throw new Error("run-result.json missing required field: taskId");
  const targetId = assertSafeIdentifier(result.targetId, "targetId");
  if (targetId.startsWith("_") || RESERVED_TARGET_NAMES.has(reservedNameKey(targetId))) {
    throw new Error(`Reserved QA targetId: "${targetId}". Choose a different target ID.`);
  }
  if (!Array.isArray(result.cases)) {
    throw new Error("run-result.json missing required array: cases");
  }
  for (const c of result.cases) {
    if (!c || typeof c !== "object" || !c.id || !c.title) {
      throw new Error("Each QA case in run-result.json must include id and title.");
    }
    assertSafeIdentifier(c.id, "case.id");
    if (!VALID_CASE_STATUS.has(c.status)) {
      throw new Error(`Invalid status "${c.status}" in case "${c.id}". Expected pass|fail|skipped|blocked.`);
    }
    for (const media of [...(c.screenshots || []), ...(c.gifs || c.videos || [])]) {
      const rel = typeof media === "string" ? media : media?.path;
      if (rel) rejectReservedMediaName(path.posix.basename(String(rel).replaceAll("\\", "/")));
    }
  }
  return true;
}

function copyMediaList(mediaList, sourceDir, destDir) {
  const saved = [];
  for (const item of mediaList || []) {
    const rel = typeof item === "string" ? item : item?.path;
    const label =
      typeof item === "object" && item?.label
        ? item.label
        : path.posix.basename(String(rel || "").replace(/\\/g, "/"));
    if (!rel) continue;
    const normalizedRel = String(rel).replace(/\\/g, "/");
    const src = path.isAbsolute(rel)
      ? path.resolve(rel)
      : path.resolve(sourceDir, normalizedRel);
    if (!fs.existsSync(src)) {
      saved.push({ path: normalizedRel, label, missing: true });
      continue;
    }
    const safeName = assertSafeBasename(path.basename(src), "media filename");
    rejectReservedMediaName(safeName);
    const dst = path.resolve(destDir, safeName);
    if (!isPathInside(destDir, dst)) {
      throw new Error(`Media destination escaped target dir: "${safeName}"`);
    }
    if (path.resolve(src) !== dst) {
      if (fs.lstatSync(dst, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("QA media destination cannot be a symbolic link.");
      }
      fs.copyFileSync(src, dst);
    }
    saved.push({ path: safeName, label });
  }
  return saved;
}

function ensureEvidenceDirectory(root, ...names) {
  fs.mkdirSync(root, { recursive: true });
  let directory = root;
  for (const name of names) {
    directory = path.join(directory, name);
    if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error("QA evidence directory cannot be a symbolic link.");
    }
    fs.mkdirSync(directory, { recursive: true });
  }
  return directory;
}

function archivePreviousQaRun(artifactsRoot, taskId, targetId, source) {
  const record = readJsonIfExists(path.join(source, "run-result.json"), null);
  if (!record) return;
  const key = createHash("sha256").update(JSON.stringify(record)).digest("hex").slice(0, 20);
  const root = ensureEvidenceDirectory(artifactsRoot, taskId, "_history", targetId);
  const destination = path.join(root, key);
  if (fs.existsSync(destination)) return;
  const temporary = path.join(root, `.qa-${randomUUID()}`);
  fs.mkdirSync(temporary);
  try {
    for (const cell of record.cases || []) {
      for (const item of [...(cell.screenshots || []), ...(cell.gifs || [])]) {
        if (item.missing) continue;
        const file = assertSafeBasename(item.path, "previous QA media");
        const original = path.join(source, file);
        if (fs.lstatSync(original, { throwIfNoEntry: false })?.isFile()) {
          fs.copyFileSync(original, path.join(temporary, file));
        }
      }
    }
    writeJson(path.join(temporary, "run-result.json"), record);
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, { force: true, recursive: true });
  }
}

export function listHistoricalQaRuns(projectRoot, taskId) {
  const id = validateTaskId(taskId);
  const root = path.join(getDefaultArtifactsRoot(projectRoot), id, "_history");
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  const runs = [];
  for (const target of fs.readdirSync(root, { withFileTypes: true })) {
    if (!target.isDirectory()) continue;
    const directory = path.join(root, target.name);
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith(".")) continue;
      const record = readJsonIfExists(path.join(directory, item.name, "run-result.json"), null);
      if (!record) continue;
      const artifactBaseUrl = [id, "_history", target.name, item.name].map(encodeURIComponent).join("/");
      const cases = (record.cases || []).map((cell) => ({ ...cell, artifactBaseUrl: `/api/artifacts/${artifactBaseUrl}` }));
      runs.push({ ...record, label: record.targetLabel, cases });
    }
  }
  return runs;
}

export function ingestQaRun(projectRoot, resultInput, { sourceDir = "" } = {}) {
  validateRunResult(resultInput);
  const taskId = validateTaskId(resultInput.taskId);
  const targetId = assertSafeIdentifier(resultInput.targetId, "targetId");
  const artifactsRoot = path.resolve(getDefaultArtifactsRoot(projectRoot));
  const destDir = path.resolve(artifactsRoot, taskId, targetId);
  const baselinesDir = path.resolve(artifactsRoot, "_baselines", targetId);
  if (!isPathInside(artifactsRoot, destDir) || !isPathInside(artifactsRoot, baselinesDir)) {
    throw new Error("Artifact destination escaped artifacts root.");
  }
  ensureEvidenceDirectory(artifactsRoot, taskId, targetId);
  ensureEvidenceDirectory(artifactsRoot, "_baselines", targetId);

  if (!isPathInside(fs.realpathSync(artifactsRoot), fs.realpathSync(destDir)) ||
      !isPathInside(fs.realpathSync(artifactsRoot), fs.realpathSync(baselinesDir))) {
    throw new Error("QA evidence directory escaped artifacts root.");
  }
  const resultFile = path.join(destDir, "run-result.json");
  if (fs.lstatSync(resultFile, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("QA result file cannot be a symbolic link.");
  }
  archivePreviousQaRun(artifactsRoot, taskId, targetId, destDir);
  const mediaBaseDir = sourceDir ? path.resolve(sourceDir) : destDir;
  const normalizedCases = resultInput.cases.map((c) => {
    const safeCaseId = assertSafeIdentifier(c.id, "case.id");
    const screenshots = copyMediaList(c.screenshots, mediaBaseDir, destDir);
    const gifs = copyMediaList(c.gifs || c.videos, mediaBaseDir, destDir);

    const baselineFile = path.resolve(baselinesDir, `${safeCaseId}.png`);
    if (!isPathInside(baselinesDir, baselineFile)) {
      throw new Error(`Unsafe baseline path for case "${c.id}".`);
    }
    const hadBaseline = fs.existsSync(baselineFile);
    let baselinePath = hadBaseline ? `_baselines/${targetId}/${safeCaseId}.png` : "";

    // Record baseline automatically when a case passes and has a real screenshot.
    const firstShot = screenshots.find((s) => !s.missing && /\.(png|jpe?g|webp)$/i.test(s.path));
    if (c.status === "pass" && firstShot) {
      const shotAbs = path.resolve(destDir, firstShot.path);
      if (isPathInside(destDir, shotAbs) && fs.existsSync(shotAbs) && !hadBaseline) {
        fs.copyFileSync(shotAbs, baselineFile);
        baselinePath = `_baselines/${targetId}/${safeCaseId}.png`;
      }
    }

    return {
      id: safeCaseId,
      title: c.title,
      status: c.status,
      durationMs: Number(c.durationMs || 0),
      assertions: Array.isArray(c.assertions) ? c.assertions : [],
      error: c.error || "",
      logExcerpt: c.logExcerpt || "",
      screenshots,
      gifs,
      baselineScreenshot: baselinePath,
    };
  });

  const hasFail = normalizedCases.some((c) => c.status === "fail");
  const hasBlocked = normalizedCases.some((c) => c.status === "blocked");
  const hasPass = normalizedCases.some((c) => c.status === "pass");
  const overallStatus = hasFail
    ? "fail"
    : hasBlocked
      ? "blocked"
      : hasPass
        ? "pass"
        : "skipped";

  const record = {
    schemaVersion: 1,
    taskId,
    targetId,
    targetLabel: resultInput.targetLabel || targetId,
    os: resultInput.os || "",
    arch: resultInput.arch || "",
    hostApp: resultInput.hostApp || "",
    commit: resultInput.commit || "",
    branch: resultInput.branch || "",
    runnerAdapter: resultInput.runnerAdapter || "",
    status: resultInput.status || overallStatus,
    summary: resultInput.summary || "",
    startedAt: resultInput.startedAt || nowIso(),
    finishedAt: resultInput.finishedAt || nowIso(),
    cases: normalizedCases,
  };

  writeJson(resultFile, record);
  return record;
}

export function getTaskQaMatrix(projectRoot, taskId) {
  const id = validateTaskId(taskId);
  const matrixCfg = loadQaMatrixConfig(projectRoot);
  const artifactsRoot = getDefaultArtifactsRoot(projectRoot);
  const taskArtifactsDir = path.join(artifactsRoot, id);

  const runsByTarget = new Map();
  if (fs.existsSync(taskArtifactsDir)) {
    for (const entry of fs.readdirSync(taskArtifactsDir).sort()) {
      const resFile = path.join(taskArtifactsDir, entry, "run-result.json");
      const parsed = readJsonIfExists(resFile, null);
      if (parsed && parsed.targetId) {
        runsByTarget.set(parsed.targetId, parsed);
      }
    }
  }

  const targetMetaById = new Map((matrixCfg.targets || []).map((t) => [t.id, t]));
  const targetIds = [...runsByTarget.keys()];
  const targets = targetIds.map((tid) => {
    const cfg = targetMetaById.get(tid);
    const run = runsByTarget.get(tid);
    return {
      id: tid,
      label: cfg?.label || run.targetLabel || tid,
      labelZh: cfg?.labelZh || cfg?.label || run.targetLabel || tid,
      os: run.os || cfg?.os || "",
      arch: run.arch || cfg?.arch || "",
      status: run.status,
      commit: run.commit || "",
      startedAt: run.startedAt || "",
      finishedAt: run.finishedAt || "",
      summary: run.summary || "",
    };
  });

  const casesMap = new Map();
  const cells = {};
  for (const run of runsByTarget.values()) {
    for (const c of run.cases || []) {
      if (!casesMap.has(c.id)) {
        casesMap.set(c.id, { id: c.id, title: c.title });
      }
      if (!Object.hasOwn(cells, c.id)) Object.defineProperty(cells, c.id, { value: Object.create(null), enumerable: true });
      cells[c.id][run.targetId] = {
        ...c,
        targetId: run.targetId,
        artifactBaseUrl: `/api/artifacts/${encodeURIComponent(id)}/${encodeURIComponent(run.targetId)}`,
        baselineUrl: c.baselineScreenshot
          ? `/api/artifacts/${c.baselineScreenshot}`
          : "",
      };
    }
  }

  let pass = 0;
  let fail = 0;
  let skipped = 0;
  let blocked = 0;
  for (const row of Object.values(cells)) {
    for (const cell of Object.values(row)) {
      if (cell.status === "pass") pass += 1;
      else if (cell.status === "fail") fail += 1;
      else if (cell.status === "blocked") blocked += 1;
      else skipped += 1;
    }
  }

  return {
    taskId: id,
    targets,
    cases: [...casesMap.values()],
    cells,
    summary: {
      totalTargets: targets.length,
      totalCells: pass + fail + skipped + blocked,
      pass,
      fail,
      blocked,
      skipped,
    },
  };
}

function containedMediaDataUrl(root, relative) {
  try {
    return fileToDataUrl(resolveContainedPath(root, relative));
  } catch {
    return "";
  }
}

function fileToDataUrl(absPath) {
  if (!fs.existsSync(absPath)) return "";
  const stat = fs.statSync(absPath);
  if (stat.size > INLINE_MEDIA_MAX_BYTES) return "";
  const ext = path.extname(absPath).toLowerCase();
  const mime =
    ext === ".png"
      ? "image/png"
      : ext === ".jpg" || ext === ".jpeg"
        ? "image/jpeg"
        : ext === ".gif"
          ? "image/gif"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".webm"
              ? "video/webm"
              : ext === ".mp4"
                ? "video/mp4"
                : "";
  if (!mime) return "";
  const b64 = fs.readFileSync(absPath).toString("base64");
  return `data:${mime};base64,${b64}`;
}

export function exportStaticHtmlReport(projectRoot, taskId, outputFile) {
  const id = validateTaskId(taskId);
  const task = getBoardTask(projectRoot, id);
  const matrix = getTaskQaMatrix(projectRoot, id);
  const artifactsRoot = getDefaultArtifactsRoot(projectRoot);

  // Embed media inline so the exported report.html is 100% standalone & shareable.
  const embeddedCells = Object.create(null);
  for (const [caseId, row] of Object.entries(matrix.cells)) {
    embeddedCells[caseId] = Object.create(null);
    for (const [targetId, cell] of Object.entries(row)) {
      const mediaBase = `${id}/${targetId}`;
      const screenshots = (cell.screenshots || []).map((s) => ({
        ...s,
        dataUrl: s.missing ? "" : containedMediaDataUrl(artifactsRoot, `${mediaBase}/${s.path}`),
      }));
      const gifs = (cell.gifs || []).map((g) => ({
        ...g,
        dataUrl: g.missing ? "" : containedMediaDataUrl(artifactsRoot, `${mediaBase}/${g.path}`),
      }));
      const baselineDataUrl = cell.baselineScreenshot
        ? containedMediaDataUrl(artifactsRoot, cell.baselineScreenshot)
        : "";
      embeddedCells[caseId][targetId] = {
        ...cell,
        screenshots,
        gifs,
        baselineDataUrl,
      };
    }
  }

  const payload = {
    exportedAt: nowIso(),
    task: task || { id, title: id, status: "testing", priority: "medium" },
    matrix: { ...matrix, cells: embeddedCells },
  };

  const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
<title>DuoShip QA Report — ${id}</title>
<style>
  :root { --bg:#f7f8fa; --card:#fff; --ink:#111827; --muted:#6b7280; --border:#e5e7eb; --accent:#2563eb; --ok:#16a34a; --fail:#dc2626; --warn:#d97706; }
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif; background:var(--bg); color:var(--ink); }
  header { background:var(--card); border-bottom:1px solid var(--border); padding:18px 24px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px; }
  h1 { margin:0; font-size:20px; }
  .meta { color:var(--muted); font-size:13px; }
  main { max-width:1280px; margin:20px auto; padding:0 20px 40px; display:grid; grid-template-columns:1.2fr 1fr; gap:20px; }
  @media (max-width: 960px) { main { grid-template-columns:1fr; } }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { border-bottom:1px solid var(--border); padding:10px 8px; text-align:left; }
  th { color:var(--muted); font-weight:600; }
  .pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-weight:600; font-size:12px; cursor:pointer; border:1px solid transparent; }
  .pill.pass { background:#dcfce7; color:#166534; }
  .pill.fail { background:#fee2e2; color:#991b1b; }
  .pill.blocked, .pill.skipped { background:#fef3c7; color:#92400e; }
  .pill.active { border-color:var(--accent); box-shadow:0 0 0 2px rgba(37,99,235,.2); }
  .media-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:12px; margin-top:12px; }
  .media-box { border:1px solid var(--border); border-radius:8px; overflow:hidden; background:#0f172a; }
  .media-box img, .media-box video { width:100%; display:block; max-height:260px; object-fit:contain; }
  .media-cap { background:#fff; padding:6px 8px; font-size:12px; color:var(--muted); }
  .slider-wrap { position:relative; overflow:hidden; border:1px solid var(--border); border-radius:8px; margin-top:12px; user-select:none; aspect-ratio:16/10; background:#0f172a; }
  .slider-wrap img { position:absolute; inset:0; width:100%; height:100%; object-fit:contain; display:block; }
  .slider-overlay { clip-path:inset(0 50% 0 0); }
  .slider-line { position:absolute; top:0; bottom:0; left:50%; width:2px; background:#fff; pointer-events:none; }
  pre { background:#0f172a; color:#e2e8f0; padding:12px; border-radius:8px; overflow:auto; font-size:12px; }
  .stats { display:flex; gap:12px; flex-wrap:wrap; }
  .stat { background:#f3f4f6; padding:6px 12px; border-radius:8px; font-size:13px; font-weight:600; }
</style>
</head>
<body>
<header>
  <div>
    <h1>DuoShip QA Matrix — <span id="title"></span></h1>
    <div class="meta" id="meta"></div>
  </div>
  <div class="stats" id="stats"></div>
</header>
<main>
  <section class="card">
    <h2 style="margin-top:0;font-size:15px;">Platform × Case Matrix</h2>
    <div id="matrix"></div>
  </section>
  <section class="card">
    <h2 style="margin-top:0;font-size:15px;">Evidence Inspector (GIF / Screenshot / Baseline Diff)</h2>
    <div id="detail" class="meta">Click any matrix cell to inspect screenshots, GIFs, and assertions.</div>
  </section>
</main>
<script>
const REPORT = ${safeJson};
function esc(v) {
  return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function safeDataUrl(url) {
  return new RegExp("^data:(image/(png|jpeg|gif|webp)|video/(webm|mp4));base64,[A-Za-z0-9+/=]+$").test(String(url || "")) ? url : "";
}
function safeStatus(st) {
  return ['pass','fail','blocked','skipped'].includes(st) ? st : 'skipped';
}
document.getElementById('title').textContent = REPORT.task.title || REPORT.task.id;
document.getElementById('meta').textContent = 'Task: ' + REPORT.task.id + ' · Exported: ' + REPORT.exportedAt;
const s = REPORT.matrix.summary;
document.getElementById('stats').innerHTML =
  '<span class="stat" style="color:var(--ok)">PASS ' + Number(s.pass || 0) + '</span>' +
  '<span class="stat" style="color:var(--fail)">FAIL ' + Number(s.fail || 0) + '</span>' +
  '<span class="stat" style="color:var(--warn)">SKIP/BLOCK ' + (Number(s.skipped || 0) + Number(s.blocked || 0)) + '</span>';

const matrixEl = document.getElementById('matrix');
if (!REPORT.matrix.targets.length) {
  matrixEl.innerHTML = '<p class="meta">No QA runs recorded yet.</p>';
} else {
  let html = '<table><thead><tr><th>Case</th>';
  for (const t of REPORT.matrix.targets) {
    html += '<th>' + esc(t.label) + '<br><span class="meta">' + esc(t.os || '') + ' ' + esc(t.arch || '') + '</span></th>';
  }
  html += '</tr></thead><tbody>';
  for (const c of REPORT.matrix.cases) {
    html += '<tr><td><strong>' + esc(c.title) + '</strong><br><span class="meta">' + esc(c.id) + '</span></td>';
    for (const t of REPORT.matrix.targets) {
      const cell = REPORT.matrix.cells[c.id]?.[t.id];
      if (!cell) { html += '<td class="meta">—</td>'; continue; }
      const sec = cell.durationMs ? (Number(cell.durationMs) / 1000).toFixed(1) + 's' : '';
      const st = safeStatus(cell.status);
      html += '<td><button class="pill ' + st + '" data-c="' + esc(c.id) + '" data-t="' + esc(t.id) + '">' + st.toUpperCase() + ' ' + esc(sec) + '</button></td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  matrixEl.innerHTML = html;
}

function showCell(caseId, targetId, btn) {
  document.querySelectorAll('.pill.active').forEach(el => el.classList.remove('active'));
  if (btn) btn.classList.add('active');
  const cell = REPORT.matrix.cells[caseId]?.[targetId];
  if (!cell) return;
  const st = safeStatus(cell.status);
  let out = '<div><span class="pill ' + st + '">' + st.toUpperCase() + '</span> <strong>' + esc(cell.title) + '</strong> (' + esc(targetId) + ')</div>';
  if (cell.error) out += '<pre>' + esc(cell.error) + '</pre>';
  if (cell.assertions?.length) {
    out += '<ul>' + cell.assertions.map(a => '<li>' + esc(a) + '</li>').join('') + '</ul>';
  }
  if (cell.gifs?.length) {
    out += '<h3 style="font-size:13px;margin:14px 0 6px;">Interactive GIF / Video</h3><div class="media-grid">';
    for (const g of cell.gifs) {
      const url = safeDataUrl(g.dataUrl);
      if (!url) continue;
      const tag = url.startsWith('data:video/')
        ? '<video controls autoplay loop muted src="' + url + '"></video>'
        : '<img src="' + url + '" alt="' + esc(g.label) + '" />';
      out += '<div class="media-box">' + tag + '<div class="media-cap">' + esc(g.label) + '</div></div>';
    }
    out += '</div>';
  }
  const actualShot = cell.screenshots?.find(x => safeDataUrl(x.dataUrl));
  const baseUrl = safeDataUrl(cell.baselineDataUrl);
  if (baseUrl && actualShot) {
    out += '<h3 style="font-size:13px;margin:14px 0 6px;">Baseline vs Actual</h3>' +
      '<input id="slider-rng" type="range" min="0" max="100" value="50" style="width:100%" />' +
      '<div class="slider-wrap"><img src="' + safeDataUrl(actualShot.dataUrl) + '" /><img id="ov" class="slider-overlay" src="' + baseUrl + '" /><div id="ovl" class="slider-line"></div></div>';
  }
  if (cell.screenshots?.length) {
    out += '<h3 style="font-size:13px;margin:14px 0 6px;">Screenshots</h3><div class="media-grid">';
    for (const s of cell.screenshots) {
      const url = safeDataUrl(s.dataUrl);
      if (!url) continue;
      out += '<div class="media-box"><img src="' + url + '" alt="' + esc(s.label) + '" /><div class="media-cap">' + esc(s.label) + '</div></div>';
    }
    out += '</div>';
  }
  if (cell.logExcerpt) out += '<h3 style="font-size:13px;margin:14px 0 6px;">Log Excerpt</h3><pre>' + esc(cell.logExcerpt) + '</pre>';
  document.getElementById('detail').innerHTML = out;
  const rng = document.getElementById('slider-rng');
  if (rng) {
    rng.addEventListener('input', () => {
      const p = Number(rng.value);
      document.getElementById('ov').style.clipPath = 'inset(0 ' + (100 - p) + '% 0 0)';
      document.getElementById('ovl').style.left = p + '%';
    });
  }
}

matrixEl.addEventListener('click', (e) => {
  const btn = e.target.closest('button.pill');
  if (btn) showCell(btn.dataset.c, btn.dataset.t, btn);
});
const firstBtn = matrixEl.querySelector('button.pill');
if (firstBtn) showCell(firstBtn.dataset.c, firstBtn.dataset.t, firstBtn);
</script>
</body>
</html>`;

  const outPath = path.resolve(
    outputFile || path.join(artifactsRoot, id, "report.html")
  );
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, "utf8");
  return { taskId: id, outputPath: outPath, summary: matrix.summary };
}
