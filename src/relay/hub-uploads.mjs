import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { assertSafeBasename, readJsonIfExists, writeJsonAtomic } from "../core/config.mjs";
import { normalizeImportedTask, validateImportedTaskId } from "../core/board.mjs";
import { customFlowFiles, flowFile, MAX_CUSTOM_FLOWS, parseFlowFile, validateFlowId, withFlowStoreLock } from "../core/flows.mjs";
import { resolveContainedPath } from "../core/deliverables.mjs";
import { limitBytes, FileLimitError } from "../mesh/file-transfer.mjs";
import { tokenMatches } from "./config.mjs";
import { RelayRequestError } from "./protocol.mjs";
import { sanitizeHubConfig } from "./hub-project.mjs";

const MAX_FILE = 512 * 1024 * 1024;
const MAX_BATCH = 4 * 1024 * 1024 * 1024;
const MAX_FILES = 20_000;
const METADATA_LIMIT = 8 * 1024 * 1024;

function importPath(relative) {
  const parts = relative.split("/");
  if (parts.length > 24 || parts.some((part) => part.startsWith(".") || part !== assertSafeBasename(part))) {
    throw new RelayRequestError(400, "Unsafe upload path.");
  }
  const task = relative.match(/^board\/(?:tasks|archive)\/([^/]+)\.md$/);
  if (task) {
    try {
      validateImportedTaskId(task[1]);
    } catch (error) {
      throw new RelayRequestError(400, error.message);
    }
    return relative;
  }
  const flow = relative.match(/^flows\/([^/]+)\.json$/);
  if (flow) {
    validateFlowId(flow[1], true);
    return relative;
  }
  if (/^(project|qa-matrix)\.json$/.test(relative) || /^qa-cases\/[^/]+\.md$/.test(relative) ||
      (parts[0] === "artifacts" && parts.length >= 3)) return relative;
  throw new RelayRequestError(400, "File is outside the Hub import area.");
}

function sameFile(first, second) {
  if (!fs.lstatSync(second).isFile() || fs.statSync(first).size !== fs.statSync(second).size) return false;
  const a = fs.openSync(first, "r");
  try {
    const b = fs.openSync(second, "r");
    try {
      const left = Buffer.alloc(64 * 1024);
      const right = Buffer.alloc(64 * 1024);
      let count;
      while ((count = fs.readSync(a, left)) > 0) {
        if (fs.readSync(b, right) !== count || !left.subarray(0, count).equals(right.subarray(0, count))) return false;
      }
      return true;
    } finally {
      fs.closeSync(b);
    }
  } finally {
    fs.closeSync(a);
  }
}

export function commitImport(staging, files, projectRoot) {
  const flows = new Map();
  for (const relative of files.keys()) {
    if (!relative.startsWith("flows/")) continue;
    try {
      importPath(relative);
      const id = path.basename(relative, ".json");
      const from = resolveContainedPath(staging, relative);
      flows.set(relative, parseFlowFile(from, id));
    } catch (error) {
      throw new RelayRequestError(400, error.message);
    }
  }
  const install = () => installImport(staging, files, projectRoot, flows);
  return flows.size ? withFlowStoreLock(projectRoot, install) : install();
}

function installImport(staging, files, projectRoot, flows) {
  const destRoot = resolveContainedPath(projectRoot, ".duoship");
  if (flows.size) {
    const all = new Set([...customFlowFiles(projectRoot), ...[...flows.values()].map(({ id }) => `${id}.json`)]);
    if (all.size > MAX_CUSTOM_FLOWS) throw new RelayRequestError(400, `A project can store up to ${MAX_CUSTOM_FLOWS} custom flows.`);
  }
  fs.mkdirSync(destRoot, { recursive: true });
  const pending = [];
  for (const relative of files.keys()) {
    const from = resolveContainedPath(staging, relative);
    if (relative === "project.json") {
      fs.writeFileSync(from, JSON.stringify(sanitizeHubConfig(readJsonIfExists(from)), null, 2) + "\n");
    }
    if (relative === "qa-matrix.json") {
      let matrix;
      try {
        matrix = JSON.parse(fs.readFileSync(from, "utf8"));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      if (!matrix || typeof matrix !== "object" || Array.isArray(matrix)) {
        throw new RelayRequestError(400, "qa-matrix.json must contain a JSON object.");
      }
    }
    if (relative.startsWith("board/")) {
      const id = path.basename(relative, ".md");
      fs.writeFileSync(from, normalizeImportedTask(fs.readFileSync(from, "utf8"), id));
      const opposite = relative.startsWith("board/tasks/") ? `board/archive/${id}.md` : `board/tasks/${id}.md`;
      if (files.has(opposite) || fs.existsSync(resolveContainedPath(destRoot, opposite))) {
        throw new RelayRequestError(409, `Task ${id} is already in the other board column (active or archived).`);
      }
    }
    const flow = flows.get(relative);
    const to = flow ? flowFile(projectRoot, flow.id) : resolveContainedPath(destRoot, relative);
    if (!fs.existsSync(to)) pending.push([from, to, flow]);
    else if (flow ? JSON.stringify(flow) !== JSON.stringify(parseFlowFile(to, flow.id)) : !sameFile(from, to)) throw new RelayRequestError(409, `Hub already contains a different ${relative}. Import into a different project or reconcile the files.`);
  }
  const installed = [];
  try {
    for (const [from, to, flow] of pending) {
      if (flow) writeJsonAtomic(flowFile(projectRoot, flow.id), flow);
      else {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.linkSync(from, to);
      }
      installed.push(to);
    }
  } catch (error) {
    for (const file of installed) fs.rmSync(file, { force: true });
    throw error;
  }
  return { imported: installed.length, unchanged: files.size - installed.length };
}

export function createHubUploads(root) {
  const batches = new Map();
  const uploadParent = path.join(root, ".uploads");
  const uploadRoot = path.join(uploadParent, randomUUID());
  if (fs.existsSync(uploadParent)) {
    for (const entry of fs.readdirSync(uploadParent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const previous = path.join(uploadParent, entry.name);
      if (Date.now() - fs.statSync(previous).mtimeMs > 60 * 60_000) fs.rmSync(previous, { recursive: true, force: true });
    }
  }

  function discard(id, batch) {
    batches.delete(id);
    fs.rmSync(batch.dir, { recursive: true, force: true });
  }

  const sweep = setInterval(() => {
    for (const [id, batch] of batches) if (!batch.pending && Date.now() - batch.touched > 30 * 60_000) discard(id, batch);
  }, 60_000);
  sweep.unref();

  return {
    create(owner, project, kind) {
      if (!["import", "qa", "deliverables"].includes(kind)) throw new RelayRequestError(400, "Invalid upload purpose.");
      if (batches.size >= 16) throw new RelayRequestError(429, "Too many uploads. Retry when an upload finishes.");
      const id = randomUUID();
      const dir = path.join(uploadRoot, id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      batches.set(id, { owner, project, kind, dir, files: new Map(), bytes: 0, pending: false, touched: Date.now() });
      return { id };
    },
    async receive({ id, owner, project, req, relative }) {
      const batch = getBatch(id, owner, project);
      const safe = batch.kind === "import" ? importPath(relative) : relative.split("/").map((part) => {
        if (part.startsWith(".")) throw new Error("Unsafe upload filename.");
        return assertSafeBasename(part);
      }).join("/");
      if (batch.files.has(safe) || batch.files.size >= MAX_FILES) throw new RelayRequestError(409, "Duplicate file or too many upload files.");
      const limit = Math.min(batch.kind === "import" && !safe.startsWith("artifacts/") ? METADATA_LIMIT : MAX_FILE, MAX_BATCH - batch.bytes);
      const expected = Number(req.headers["content-length"]);
      if (!Number.isSafeInteger(expected) || expected < 0) throw new RelayRequestError(411, "A file upload requires Content-Length.");
      if (expected > limit) throw new RelayRequestError(413, "File or upload exceeds its byte limit.");
      const destination = resolveContainedPath(batch.dir, safe);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      batch.pending = true;
      try {
        // 保留 HTTP 连接，流式校验失败时仍能返回响应。
        await pipeline(req.iterator({ destroyOnReturn: false }), limitBytes(limit, "File exceeds its byte limit."),
          fs.createWriteStream(destination, { flags: "wx", mode: 0o600 }));
        const size = fs.statSync(destination).size;
        if (size !== expected) throw new Error("Incomplete file upload.");
        batch.files.set(safe, size);
        batch.bytes += size;
      } catch (error) {
        fs.rmSync(destination, { force: true });
        if (error instanceof FileLimitError) throw new RelayRequestError(413, error.message);
        throw error;
      } finally {
        batch.touched = Date.now();
        batch.pending = false;
      }
      return { uploaded: true };
    },
    commit(id, owner, project, consume) {
      const batch = getBatch(id, owner, project);
      try {
        return consume(batch);
      } finally {
        discard(id, batch);
      }
    },
    cancel(id, owner, project) {
      discard(id, getBatch(id, owner, project));
      return { deleted: true };
    },
    stop() {
      clearInterval(sweep);
      for (const [id, batch] of batches) discard(id, batch);
      fs.rmSync(uploadRoot, { recursive: true, force: true });
    },
  };

  function getBatch(id, owner, project) {
    const batch = batches.get(id);
    if (!batch || !tokenMatches(owner, batch.owner) || batch.project !== project) throw new RelayRequestError(404, "Upload not found.");
    if (batch.pending) throw new RelayRequestError(409, "A file upload is in progress.");
    return batch;
  }
}
