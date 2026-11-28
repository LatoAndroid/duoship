import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { listArchivedTasks, listBoardTasks } from "../core/board.mjs";
import { getDefaultArtifactsRoot, readJsonIfExists } from "../core/config.mjs";
import { resolveArtifactDir, resolveContainedPath } from "../core/deliverables.mjs";
import { validateRunResult } from "../core/qa.mjs";
import { validateFlowId } from "../ui/public/flow-schema.js";
import { relayCredentials, relayEndpoint } from "./config.mjs";
import { exchange } from "./http.mjs";
import { hubProjectSlug, sanitizeHubConfig } from "./hub-project.mjs";

export async function relayRequest(relay, endpoint, {
  token, method = "GET", body, file, content, timeoutMs = 15_000, format = "json",
} = {}) {
  const { url, basePath } = relayEndpoint(relay);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let input;
  if (file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error("Only regular files can be uploaded.");
    headers["Content-Length"] = stat.size;
    input = fs.createReadStream(file, { flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) });
  } else if (content) {
    headers["Content-Length"] = content.length;
    input = Readable.from([content]);
  } else if (body !== undefined) {
    const payload = Buffer.from(JSON.stringify(body));
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = payload.length;
    input = Readable.from([payload]);
  }
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await exchange(new URL(basePath + endpoint, url), { method, headers, signal }, input);
  } catch {
    input?.destroy();
    throw new Error("Could not reach the relay. Check the relay URL and your connection.");
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response) {
    bytes += chunk.length;
    if (bytes > (format === "buffer" ? 256 : 32) * 1024 * 1024) {
      response.destroy();
      throw new Error("Relay response exceeds its byte limit.");
    }
    chunks.push(chunk);
  }
  const received = Buffer.concat(chunks);
  if (format === "buffer" && response.statusCode === 200) return received;
  let data;
  try { data = JSON.parse(received.toString("utf8")); } catch { data = {}; }
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw Object.assign(new Error(data.error || `Relay HTTP ${response.statusCode}`), { status: response.statusCode });
  }
  return data;
}

const taskRoute = (taskId) => `/api/tasks/${encodeURIComponent(taskId)}`;

function flowRoute(id) {
  try {
    validateFlowId(id, true);
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
  return `/api/flows/${encodeURIComponent(id)}`;
}

export function createHubClient(projectRoot, { project = hubProjectSlug(projectRoot), credentials = relayCredentials() } = {}) {
  const prefix = `/_hub/projects/${encodeURIComponent(project)}`;
  const request = (endpoint, options) => relayRequest(credentials.relay, endpoint, { ...options, token: credentials.token });
  const call = (endpoint, method, body, timeoutMs = method === "POST" ? 125_000 : 15_000) =>
    request(prefix + endpoint, { method, body, timeoutMs });

  const getTask = (id) => call(taskRoute(id)).catch((error) => {
    if (error.status === 404) return null;
    throw error;
  });

  async function upload(kind, files, body) {
    const { id } = await call("/uploads", "POST", { kind });
    const endpoint = prefix + `/uploads/${id}`;
    try {
      for (const [relative, file] of files) {
        const encoded = relative.split("/").map(encodeURIComponent).join("/");
        await request(endpoint + "/file/" + encoded, { method: "PUT", ...(Buffer.isBuffer(file) ? { content: file } : { file }), timeoutMs: 180_000 });
      }
      return await request(endpoint + "/commit", { method: "POST", body, timeoutMs: 180_000 });
    } catch (error) {
      await request(endpoint, { method: "DELETE", timeoutMs: 3500 }).catch(() => {});
      throw error;
    }
  }

  return {
    project, credentials, call,
    projects: () => request("/_hub/projects?project=" + encodeURIComponent(project)),
    getTask,
    listFlows: () => call("/api/flows"),
    async saveFlow(flow, { mode = "upsert" } = {}) {
      if (mode === "create") return call("/api/flows", "POST", flow);
      const endpoint = flowRoute(flow?.id);
      try {
        return await call(endpoint, "PUT", flow);
      } catch (error) {
        if (mode !== "upsert" || error.status !== 404) throw error;
        return call("/api/flows", "POST", flow);
      }
    },
    async deleteFlow(id) {
      return call(flowRoute(id), "DELETE");
    },
    stepFlow: (id, body) => call(taskRoute(id) + "/flow", "POST", body),
    createTask: (body) => call("/api/tasks", "POST", body),
    updateTask: (id, body) => call(taskRoute(id), "PATCH", body),
    recordReview: (id, body) => call(taskRoute(id) + "/review", "POST", body),
    appendTimeline: (id, body) => call(taskRoute(id) + "/timeline", "POST", body),
    deliverArtifact: (id, body) => call(taskRoute(id) + "/deliver", "POST", body),
    async ingestQa(result, sourceDir) {
      validateRunResult(result);
      const source = path.resolve(sourceDir || path.join(getDefaultArtifactsRoot(projectRoot), result.taskId, result.targetId));
      const files = new Map();
      let mediaIndex = 0;
      const cases = result.cases.map((cell) => {
        const normalized = { ...cell };
        for (const key of ["screenshots", "gifs", "videos"]) {
          if (!cell[key]) continue;
          normalized[key] = cell[key].map((media) => {
            const raw = typeof media === "string" ? media : media?.path;
            if (!raw) return media;
            const file = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(source, raw.replaceAll("\\", "/"));
            const name = path.basename(file);
            // 分目录暂存，保留现有 QA 导入的文件名，同时避免上传路径包含本机绝对路径。
            const relative = `media-${mediaIndex++}/${name}`;
            if (fs.existsSync(file) && !media.missing) files.set(relative, file);
            return { ...(typeof media === "object" ? media : {}), path: relative };
          });
        }
        return normalized;
      });
      return upload("qa", files, { result: { ...result, cases } });
    },
    async registerDeliverables(id, items, sourceDir) {
      const task = await getTask(id);
      if (task?.taskKind !== "artifact") throw new Error("Artifact task not found on the Hub.");
      const localTask = listBoardTasks(projectRoot).find(({ id: localId }) => id === localId);
      const source = sourceDir || resolveArtifactDir(projectRoot, localTask?.taskKind === "artifact" ? localTask : id);
      const files = new Map(items.filter((item) => item.path)
        .map((item) => [item.path, resolveContainedPath(source, item.path)]));
      return upload("deliverables", files, { taskId: id, items });
    },
    async exportQa(id, outputFile) {
      const { downloadUrl, summary } = await call(taskRoute(id) + "/export", "POST", {});
      const file = path.resolve(outputFile || path.join(getDefaultArtifactsRoot(projectRoot), id, "report.html"));
      const content = await request(prefix + downloadUrl, { format: "buffer", timeoutMs: 120_000 });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, { mode: 0o600 });
      return { taskId: id, outputPath: file, summary };
    },
    importFiles: (files) => upload("import", files, {}),
  };
}

function collectFiles(files, source, prefix) {
  const stat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error(`Cannot import symbolic link: ${prefix}`);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(source)) {
      if (!entry.startsWith(".")) collectFiles(files, path.join(source, entry), `${prefix}/${entry}`);
    }
  } else if (stat.isFile()) {
    files.set(prefix, source);
  }
}

export function importHubBoard(projectRoot, client) {
  const source = path.join(projectRoot, ".duoship");
  if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) throw new Error("No local .duoship board found.");
  const files = new Map();
  for (const relative of ["project.json", "qa-matrix.json", "qa-cases", "board/tasks", "board/archive"]) {
    collectFiles(files, path.join(source, relative), relative);
  }
  const flowDir = resolveContainedPath(projectRoot, ".duoship/flows");
  if (fs.lstatSync(flowDir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const name of fs.readdirSync(flowDir)) {
      if (!name.startsWith(".") && name.endsWith(".json")) {
        const file = path.join(flowDir, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) throw new Error(`Expected a regular flow file: ${name}`);
        files.set(`flows/${name}`, file);
      }
    }
  }
  collectFiles(files, getDefaultArtifactsRoot(projectRoot), "artifacts");
  for (const task of [...listBoardTasks(projectRoot), ...listArchivedTasks(projectRoot)]) {
    if (task.taskKind === "artifact") {
      collectFiles(files, resolveArtifactDir(projectRoot, task), `artifacts/${task.id}/deliverables`);
    }
  }
  if (files.has("project.json")) {
    const safe = sanitizeHubConfig(readJsonIfExists(files.get("project.json")));
    files.set("project.json", Buffer.from(JSON.stringify(safe, null, 2) + "\n"));
  }
  return client.importFiles(files);
}
