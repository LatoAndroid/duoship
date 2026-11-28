import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getBoardTask, updateBoardTask } from "../core/board.mjs";
import { getHomeStateDir, readJsonIfExists, withProjectArtifacts, writeJsonAtomic } from "../core/config.mjs";
import { recordArtifactReview, registerTaskDeliverables, resolveArtifactDir, resolveContainedPath } from "../core/deliverables.mjs";
import { ingestQaRun, validateRunResult } from "../core/qa.mjs";
import { appendTimelineStage, reviewTimelineStage } from "../core/timeline.mjs";
import { validateTaskId } from "../core/worktree.mjs";
import { createUiServer } from "../ui/server.mjs";
import { validateHubProject } from "./hub-project.mjs";
import { commitImport, createHubUploads } from "./hub-uploads.mjs";
import { RelayRequestError, peerRequestPath, readRelayJson } from "./protocol.mjs";

export function createHub({ hubDir = path.join(getHomeStateDir(), "hub"), sendJson, devices, peerCall }) {
  const root = path.resolve(hubDir);
  const registryFile = path.join(root, "projects.json");
  const uploads = createHubUploads(root);
  const ui = createUiServer({ hub: { projects, browserProject, review, peerCall, devices } });

  function registry() {
    return readJsonIfExists(registryFile, { projects: [], activeId: null });
  }

  function shell(project) {
    const digest = createHash("sha256").update(project.id).digest("hex").slice(0, 12);
    const projectRoot = path.join(root, "projects", `${project.id}-${digest}`);
    return { ...project, path: projectRoot };
  }

  function ensureProject(id, name) {
    validateHubProject(id);
    const value = registry();
    let project = value.projects.find((item) => item.id === id);
    if (!project) {
      project = { id, name: typeof name === "string" && name.trim() ? name.trim().slice(0, 120) : id };
      fs.mkdirSync(shell(project).path, { recursive: true, mode: 0o700 });
      value.projects.push(project);
      value.activeId ||= id;
      writeJsonAtomic(registryFile, value);
    }
    return shell(project);
  }

  function browserProject() {
    const value = registry();
    return ensureProject(value.activeId || "default");
  }

  function projects({ action, input = {}, current }) {
    if (action === "add") {
      const project = ensureProject(input.id || input.path, input.name);
      if (input.activate === true) activate(project.id);
    }
    if (action === "activate") activate(input.id || input.path);
    if (action === "remove") {
      const value = registry();
      const remaining = value.projects.filter((project) => project.id !== input.id);
      if (!remaining.length) throw new Error("Keep at least one Hub project in the Workbench.");
      value.projects = remaining;
      if (value.activeId === input.id) value.activeId = remaining[0].id;
      writeJsonAtomic(registryFile, value);
    }
    const value = registry();
    return {
      activeId: current?.id || value.activeId,
      activeProjectRoot: current?.id || value.activeId,
      projects: value.projects.map((entry) => ({ ...entry, path: entry.id })),
    };
  }

  function activate(id) {
    const value = registry();
    if (!value.projects.some((entry) => entry.id === id)) throw new Error("Hub project not found.");
    value.activeId = id;
    writeJsonAtomic(registryFile, value);
  }

  async function review(project, taskId, body) {
    const task = getBoardTask(project.path, taskId);
    if (!task) throw new RelayRequestError(404, "Task not found.");
    const verdict = String(body.verdict || "").toUpperCase();
    const reviewer = typeof body.reviewer === "string" && body.reviewer ? body.reviewer : "independent-reviewer";
    const summary = typeof body.summary === "string" ? body.summary : "";
    if (task.taskKind === "artifact") {
      if (!["PASS", "FAIL", "REWORK", "ESCALATE"].includes(verdict)) throw new Error("Invalid artifact review verdict.");
      return recordArtifactReview(project.path, task, { verdict, reviewer, summary, manifestSha256: body.manifestSha256 });
    }
    if (!["PASS", "REWORK", "ESCALATE"].includes(verdict)) throw new Error("Invalid code review verdict.");
    if (!task.worktreeNode) throw new Error("Assign a device to this task's worktree first.");
    const record = await peerCall(task.worktreeNode, "POST", `/worktrees/${taskId}/review`, {
      project: project.id, body: { verdict, reviewer, summary },
    });
    if (getBoardTask(project.path, taskId)?.worktreeNode !== task.worktreeNode) {
      throw new RelayRequestError(409, "The worktree device changed during review. Retry on the current worktree.");
    }
    appendTimelineStage(project.path, taskId, reviewTimelineStage(record));
    updateBoardTask(project.path, taskId, {
      status: verdict === "ESCALATE" ? "needs_human" : undefined,
      appendLog: `Adversarial review verdict: ${verdict} (${reviewer}) ${summary}`.trim(),
    });
    return record;
  }

  function commitUpload(project, batch, body) {
    const { kind, dir, files } = batch;
    if (kind === "import") return commitImport(dir, files, project.path);
    if (kind === "qa") {
      const result = body.result;
      validateRunResult(result);
      for (const cell of result.cases) {
        for (const media of [...(cell.screenshots || []), ...(cell.gifs || []), ...(cell.videos || [])]) {
          const relative = typeof media === "string" ? media : media?.path;
          if (relative) resolveContainedPath(dir, relative);
        }
      }
      return ingestQaRun(project.path, result, { sourceDir: dir });
    }
    const taskId = validateTaskId(body.taskId);
    const task = getBoardTask(project.path, taskId);
    if (task?.taskKind !== "artifact" || task.status === "shipped") throw new Error("An active artifact task is required.");
    const generation = `upload-${randomUUID()}`;
    const artifactDir = resolveArtifactDir(project.path, task);
    fs.mkdirSync(artifactDir, { recursive: true });
    const destination = resolveContainedPath(artifactDir, generation);
    const items = body.items.map((item) => {
      if (!item.path) return item;
      if (!files.has(item.path)) throw new Error("Upload every file referenced by the manifest.");
      return { ...item, path: `${generation}/${item.path}` };
    });
    if (files.size) fs.renameSync(dir, destination);
    try {
      return registerTaskDeliverables(project.path, taskId, items);
    } catch (error) {
      fs.rmSync(destination, { force: true, recursive: true });
      throw error;
    }
  }

  async function handle(req, res, { pathname, url, owner, session, actor }) {
    const device = owner !== undefined;
    try {
      if (device && pathname === "/_hub/projects" && req.method === "GET") {
        const wanted = req.headers["x-duoship-project"] || url.searchParams.get("project");
        const project = wanted ? ensureProject(wanted) : browserProject();
        return sendJson(res, 200, projects({ current: project }));
      }
      const match = device && pathname.match(/^\/_hub\/projects\/([^/]+)(\/.*)?$/);
      if (device && !match) return sendJson(res, 404, { error: "Hub operation not found." });
      const project = device ? ensureProject(decodeURIComponent(match[1])) : browserProject();
      const subpath = device ? match[2] || "/" : pathname;
      return await withProjectArtifacts(project.path, async () => {
        if (device && subpath === "/uploads" && req.method === "POST") {
          return sendJson(res, 201, uploads.create(owner, project.id, (await readRelayJson(req)).kind));
        }
        const upload = device && subpath.match(/^\/uploads\/([a-f\d-]{36})(?:\/(file\/(.+)|commit))?$/);
        if (upload) {
          const [, id, action, file] = upload;
          if (req.method === "PUT" && file) {
            return sendJson(res, 200, await uploads.receive({ id, owner, project: project.id, req, relative: decodeURIComponent(file) }));
          }
          if (req.method === "DELETE" && !action) return sendJson(res, 200, uploads.cancel(id, owner, project.id));
          if (req.method === "POST" && action === "commit") {
            const body = await readRelayJson(req);
            const result = uploads.commit(id, owner, project.id, (batch) => commitUpload(project, batch, body));
            ui.broadcast("board_changed", project.id);
            return sendJson(res, 200, result);
          }
          return sendJson(res, 405, { error: "Method not allowed." });
        }
        if (device && !subpath.startsWith("/api/")) return sendJson(res, 404, { error: "Hub operation not found." });
        const apiUrl = new URL(subpath + url.search, "http://localhost");
        return ui.handle(req, res, { project, url: apiUrl, session, actor, device });
      });
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      return sendJson(res, error.status || 400, { error: error.message || "Hub request failed." });
    }
  }

  return {
    handle,
    nodesChanged: () => ui.broadcast("nodes_changed"),
    endSession: ui.endSession,
    async stop() {
      await ui.stop();
      uploads.stop();
    },
  };
}

export function callHubPeer(devices, id, method, endpoint, options) {
  const peer = devices.get(id);
  if (!peer || !peerRequestPath(method, endpoint)) {
    throw new RelayRequestError(404, "Worktree device or operation not found.");
  }
  return peer.tunnel.requestJson(method, endpoint, options);
}
