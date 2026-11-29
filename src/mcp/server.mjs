/**
 * Provider-Agnostic DuoShip MCP Stdio Server (JSON-RPC 2.0, newline-delimited).
 *
 * Exposes Board, Worktree, Multi-Agent Mesh Dispatch, and QA Matrix tools to
 * Antigravity, Claude Code, Cursor, or any MCP-compatible orchestrator.
 *
 * Strict protocol invariant: stdout carries ONLY JSON-RPC frames; all logs go to stderr.
 */

import { advanceTaskFlow, deleteFlow, listFlows, saveFlow } from "../core/flows.mjs";
import path from "node:path";
import readline from "node:readline";
import {
  createBoardTask,
  getBoardTask,
  listBoardTasks,
  updateBoardTask,
} from "../core/board.mjs";
import {
  connectionMode, findProjectRoot,
  loadMeshConfig,
  loadProjectConfig,
  loadProjectRegistry,
  saveAgentSettings,
} from "../core/config.mjs";
import { detectCliDefaultModels, detectEnvironment } from "../core/detect.mjs";
import {
  exportStaticHtmlReport,
  ingestQaRun,
  recommendQaPlan,
} from "../core/qa.mjs";
import {
  cleanTaskWorkspace,
  createTaskWorkspace,
  getTaskWorkspaceDiff,
  landTaskWorkspace,
  loadTaskWorkspaceManifest,
  pushTaskTestBranches,
  recordReviewVerdict,
} from "../core/worktree.mjs";
import { deliverArtifact, registerTaskDeliverables } from "../core/deliverables.mjs";
import { createMeshClient } from "../mesh/mesh-client.mjs";

import { mutateTaskTimeline, TIMELINE_PHASES, TIMELINE_STATUSES } from "../core/timeline.mjs";

const taskInput = { project_root: { type: "string" }, task_id: { type: "string" } };
const TOOLS = [
  {
    name: "duoship_projects_list",
    description: "List registered project folders and the selected project.",
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "duoship_deliverables_register",
    description: "Compute file hashes and register the ordered deliverables for an artifact task.",
    inputSchema: {
      type: "object", required: ["task_id", "items"], additionalProperties: false,
      properties: {
        ...taskInput,
        items: {
          type: "array",
          items: {
            type: "object", required: ["id", "kind"], additionalProperties: false,
            properties: {
              id: { type: "string" }, kind: { type: "string", enum: ["video", "audio", "image", "copy", "markdown"] },
              role: { type: "string" }, title: { type: "string" }, titleEn: { type: "string" },
              path: { type: "string" }, url: { type: "string" }, mime: { type: "string" },
              durationSec: { type: "number" }, width: { type: "integer" }, height: { type: "integer" },
              provenance: { anyOf: [{ type: "string" }, { type: "object" }] }, text: { type: "string" },
              tags: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
  },
  {
    name: "duoship_artifact_deliver",
    description: "Ship reviewed deliverables, optionally invoking a configured delivery hook after approval.",
    inputSchema: {
      type: "object", required: ["task_id"], additionalProperties: false,
      properties: {
        ...taskInput, hookId: { type: "string" }, mode: { type: "string", enum: ["hook", "mark_shipped"] },
        skipReviewGate: { type: "boolean" }, lang: { type: "string" },
      },
    },
  },
  {
    name: "duoship_capture_pull",
    description: "Pull a peer's verified capture manifest and media into an artifact task folder.",
    inputSchema: {
      type: "object", required: ["task_id", "peer"], additionalProperties: false,
      properties: { ...taskInput, peer: { type: "string" } },
    },
  },
  {
    name: "duoship_env_detect",
    description: "Inspect current project structure (single/polyrepo), installed AI CLIs, and local VM runtimes (UTM/VMware/Parallels/Docker).",
    inputSchema: { type: "object", properties: { project_root: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "duoship_flows_list",
    description: "List built-in and project flow definitions.",
    inputSchema: { type: "object", properties: { project_root: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "duoship_flow_save",
    description: "Create or update a custom declarative flow.",
    inputSchema: {
      type: "object", required: ["flow"], additionalProperties: false,
      properties: { project_root: { type: "string" }, flow: { type: "object" } },
    },
  },
  {
    name: "duoship_flow_delete",
    description: "Delete a custom flow. Tasks using it fall back to their default preset.",
    inputSchema: {
      type: "object", required: ["flow_id"], additionalProperties: false,
      properties: { project_root: { type: "string" }, flow_id: { type: "string" } },
    },
  },
  {
    name: "duoship_flow_step",
    description: "Start, pass, fail, or go to a task flow step. Land or deliver through their dedicated tools.",
    inputSchema: {
      type: "object", required: ["task_id", "action"], additionalProperties: false,
      properties: {
        ...taskInput, action: { type: "string", enum: ["start", "pass", "fail", "goto"] },
        step_id: { type: "string", description: "Destination for goto. Otherwise, optionally verify the current step." },
      },
    },
  },
  {
    name: "duoship_board_list",
    description: "List all Kanban task cards in `.duoship/board/tasks/`.",
    inputSchema: { type: "object", properties: { project_root: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "duoship_board_create",
    description: "Create a new Markdown task card on the DuoShip Kanban board (1 file per task, Git-sync friendly).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        id: { type: "string" },
        title: { type: "string" },
        taskKind: { type: "string", enum: ["code", "artifact"] },
        flowId: { type: "string" },
        artifactDir: { type: "string" },
        deliveryHook: { type: "string" },
        description: { type: "string" },
        status: { type: "string", enum: ["backlog", "coding", "review", "needs_human", "testing", "shipped"] },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        repos: { type: "array", items: { type: "string" } },
        qaLevel: { type: "string", enum: ["L0", "L1", "L2", "L3"] },
        qaTargets: { type: "array", items: { type: "string" } },
        qaSuites: { type: "array", items: { type: "string" } },
        executorAdapter: { type: "string" },
        executorModel: { type: "string" },
        reviewerAdapter: { type: "string" },
        reviewerModel: { type: "string" },
        qaAdapter: { type: "string" },
        qaModel: { type: "string" },
        body: { type: "string" },
      },
      required: ["title"],
      additionalProperties: true,
    },
  },
  {
    name: "duoship_board_update",
    description: "Update a Kanban task card's status, QA targets, review round, challenge flag, or append an activity log line.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        flowId: { type: "string" },
        currentStepId: { type: "string" },
        status: { type: "string", enum: ["backlog", "coding", "review", "needs_human", "testing", "shipped"] },
        priority: { type: "string" },
        artifactDir: { type: "string" },
        deliveryHook: { type: "string" },
        repos: { type: "array", items: { type: "string" } },
        qaLevel: { type: "string" },
        qaTargets: { type: "array", items: { type: "string" } },
        qaSuites: { type: "array", items: { type: "string" } },
        executorAdapter: { type: "string" },
        executorModel: { type: "string" },
        reviewerAdapter: { type: "string" },
        reviewerModel: { type: "string" },
        qaAdapter: { type: "string" },
        qaModel: { type: "string" },
        reviewRound: { type: "number" },
        challengeActive: { type: "boolean" },
        worktreeDir: { type: "string" },
        body: { type: "string" },
        appendLog: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: true,
    },
  },
  {
    name: "duoship_timeline_append",
    description: "Record a task stage, a progress event, or a media attachment. Supply stage_id to update an existing stage.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        stage_id: { type: "string" },
        step_id: { type: "string" },
        phase: { type: "string", enum: TIMELINE_PHASES },
        status: { type: "string", enum: TIMELINE_STATUSES },
        title: { type: "string" },
        summary: { type: "string" },
        event: { type: "string" },
        media: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_worktree_create",
    description: "Create an isolated Git worktree workspace (supports both single-repo and polyrepo hybrid symlinks) on branch `task/<task_id>`.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        repos: { type: "array", items: { type: "string" } },
        title: { type: "string" },
        base_branch: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_worktree_diff",
    description: "Inspect real Git status, commits, and diff for all repositories in a task worktree (used for independent adversarial review).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        full: { type: "boolean", default: false },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_worktree_push_test",
    description: "Push clean committed `task/<task_id>` branches to origin for remote peer QA nodes, blocking any sensitive files.",
    inputSchema: {
      type: "object",
      properties: { project_root: { type: "string" }, task_id: { type: "string" } },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_worktree_land",
    description: "Merge an approved task branch back into its base branch and clean up the worktree and temporary branch. Enforces commit-bound review verdict unless skip_review_gate is true.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        push: { type: "boolean", default: false },
        ff_only: { type: "boolean", default: false },
        skip_review_gate: { type: "boolean", default: false },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_review_record",
    description: "Record independent review bound to the current worktree commits or artifact manifest SHA-256.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        manifestSha256: { type: "string", description: "Manifest SHA-256 inspected by the artifact reviewer." },
        verdict: { type: "string", enum: ["PASS", "FAIL", "REWORK", "ESCALATE"] },
        reviewer: { type: "string" },
        summary: { type: "string" },
      },
      required: ["task_id", "verdict"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_worktree_clean",
    description: "Discard and clean up an isolated task worktree and its `task/<task_id>` temporary branch (protected branches are never deleted).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        force: { type: "boolean", default: false },
        delete_remote: { type: "boolean", default: false },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_agent_nodes",
    description: "Check live online status, busy state, queue length, and VM runtimes of the local machine and all configured peer nodes.",
    inputSchema: { type: "object", properties: { project_root: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "duoship_agent_start",
    description: "Start an asynchronous AI agent job on the local machine or a remote peer node (built-in adapters: codex, claude, gemini, auto; plus any custom CLI in project.json -> adapters).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        target: { type: "string", default: "local" },
        adapter: { type: "string", description: "codex | claude | gemini | auto | custom adapter name from project.json" },
        cwd: { type: "string" },
        prompt: { type: "string" },
        sandbox: { type: "string", enum: ["read-only", "workspace-write", "danger-full-access"] },
        model: { type: "string" },
        reasoning_effort: { type: "string", enum: ["low", "medium", "high", "xhigh"] },
        role: { type: "string", enum: ["executor", "reviewer", "qaRunner"] },
        task_id: { type: "string" },
        stage_phase: { type: "string", enum: TIMELINE_PHASES },
        stage_title: { type: "string" },
        wait_seconds: { type: "number", default: 20 },
        idempotency_key: { type: "string", description: "Optional idempotency key to avoid duplicate execution on retry." },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_peer_doctor",
    description: "Run live diagnostics inside a local or remote DuoShip peer node's actual service environment (AI CLIs, VM warnings, sandbox, version, Git self-update readiness, issues).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        target: { type: "string", default: "local", description: "Peer ID (e.g. desktop-4s9cu1e, macbook-pro) or local." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "duoship_peer_logs",
    description: "Fetch secret-redacted service logs and recent job stderr tails from a local or remote DuoShip peer node without needing SSH or remote desktop.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        target: { type: "string", default: "local" },
        lines: { type: "integer", default: 120 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "duoship_peer_ops",
    description: "Safely restart or fast-forward self-update (`git pull --ff-only` + restart) a DuoShip peer node remotely.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        target: { type: "string", description: "Peer ID to update or restart." },
        action: { type: "string", enum: ["update", "restart"] },
        restart: { type: "boolean", default: true, description: "For update: restart service automatically when updated." },
        force_restart: { type: "boolean", default: false },
      },
      required: ["target", "action"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_peer_chat",
    description: "Have a lightweight, zero-ceremony multi-turn conversation with an AI harness (Codex/Claude/Gemini/auto) on any remote peer device without creating a Kanban task or worktree.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        target: { type: "string", description: "Remote peer ID (e.g. macbook-pro, desktop-4s9cu1e) or local." },
        message: { type: "string", description: "Question, diagnostic request, or task for the remote AI harness." },
        session_id: { type: "string", description: "Optional sessionId returned by a previous duoship_peer_chat call to resume the same conversation." },
        adapter: { type: "string", default: "auto", description: "auto | codex | claude | gemini | custom" },
        sandbox: { type: "string", enum: ["read-only", "workspace-write", "danger-full-access"], default: "read-only" },
        cwd: { type: "string" },
        model: { type: "string" },
        reasoning_effort: { type: "string", enum: ["low", "medium", "high", "xhigh"] },
        wait_seconds: { type: "number", default: 60 },
        idempotency_key: { type: "string" },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_agent_wait",
    description: "Wait up to wait_seconds (max 180) for an async agent job to finish or report live progress and CHALLENGE detection.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        job_id: { type: "string" },
        wait_seconds: { type: "number", default: 90 },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_agent_reply",
    description: "Resume the same agent session to respond to a [CHALLENGE] objection or deliver P0/P1 adversarial review rework instructions.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        job_id: { type: "string" },
        prompt: { type: "string" },
        wait_seconds: { type: "number", default: 60 },
      },
      required: ["job_id", "prompt"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_agent_status",
    description: "Non-blocking peek at an async agent job's current state and tail events.",
    inputSchema: {
      type: "object",
      properties: { project_root: { type: "string" }, job_id: { type: "string" } },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_agent_cancel",
    description: "Cancel a running or queued agent job.",
    inputSchema: {
      type: "object",
      properties: { project_root: { type: "string" }, job_id: { type: "string" } },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_qa_recommend",
    description: "Recommend optimal QA level (L0-L3), targets, and suites based on changed file paths in `.duoship/qa-matrix.json`.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        changed_files: { type: "array", items: { type: "string" } },
        override_level: { type: "string" },
      },
      required: ["changed_files"],
      additionalProperties: false,
    },
  },
  {
    name: "duoship_qa_ingest",
    description: "Ingest a QA run-result.json (local payload or pull from a remote peer) into the visual matrix & baseline store.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        peer: { type: "string", description: "If set, pull run-result.json and media from this remote peer." },
        task_id: { type: "string" },
        target_id: { type: "string" },
        result: { type: "object" },
        source_dir: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "duoship_models_config",
    description: "Inspect or update which AI adapter, exact model ID, and reasoning effort each DuoShip role (orchestrator, executor, reviewer, qaRunner) uses.",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        action: { type: "string", enum: ["get", "set"], default: "get" },
        role: { type: "string", enum: ["orchestrator", "executor", "reviewer", "qaRunner"] },
        adapter: { type: "string" },
        model: { type: "string" },
        reasoningEffort: { type: "string", enum: ["", "low", "medium", "high", "xhigh"] },
        roles: { type: "object" },
        modelCatalog: { type: "object" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "duoship_qa_export",
    description: "Export a standalone single-file HTML QA Matrix report (with embedded GIFs & baseline comparisons).",
    inputSchema: {
      type: "object",
      properties: {
        project_root: { type: "string" },
        task_id: { type: "string" },
        output_file: { type: "string" },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
  },
];

export function startMcpServer({ defaultProjectRoot = findProjectRoot() } = {}) {
  const meshClients = new Map();
  function getClient(projectRoot) {
    const key = projectRoot ? path.resolve(projectRoot) : defaultProjectRoot;
    if (!meshClients.has(key)) {
      meshClients.set(key, createMeshClient(key));
    }
    return { root: key, client: meshClients.get(key) };
  }

  async function callTool(name, args = {}) {
    if (name === "duoship_projects_list") {
      if (connectionMode(loadMeshConfig()) !== "relay") return loadProjectRegistry();
      const { client } = getClient();
      return client.hub()?.projects() ?? loadProjectRegistry();
    }
    const { root, client } = getClient(args.project_root);
    const hubBoard = () => client.hub();
    switch (name) {
      case "duoship_env_detect":
        return detectEnvironment(root);
      case "duoship_flows_list":
        return hubBoard()?.listFlows() ?? { flows: listFlows(root) };
      case "duoship_flow_save":
        return hubBoard()?.saveFlow(args.flow) ?? saveFlow(root, args.flow);
      case "duoship_flow_delete":
        return hubBoard()?.deleteFlow(args.flow_id) ?? deleteFlow(root, args.flow_id);
      case "duoship_flow_step": {
        const input = { action: args.action, stepId: args.step_id };
        return hubBoard()?.stepFlow(args.task_id, input) ?? advanceTaskFlow(root, args.task_id, input);
      }
      case "duoship_board_list":
        return hubBoard()?.call("/api/tasks") ?? { projectRoot: root, tasks: listBoardTasks(root) };
      case "duoship_board_create": {
        return hubBoard()?.createTask(args) ?? createBoardTask(root, { ...args, createdByNode: loadMeshConfig().self });
      }
      case "duoship_board_update":
        return hubBoard()?.updateTask(args.task_id, args) ?? updateBoardTask(root, args.task_id, args);
      case "duoship_deliverables_register":
        return hubBoard()?.registerDeliverables(args.task_id, args.items) ?? registerTaskDeliverables(root, args.task_id, args.items);
      case "duoship_artifact_deliver":
        return hubBoard()?.deliverArtifact(args.task_id, args) ?? deliverArtifact(root, args.task_id, args);
      case "duoship_capture_pull":
        return await client.pullRemoteCapture(args.peer, args.task_id);
      case "duoship_timeline_append": {
        const input = { ...args, stageId: args.stage_id, stepId: args.step_id };
        return hubBoard()?.appendTimeline(args.task_id, input) ?? mutateTaskTimeline(root, args.task_id, input);
      }
      case "duoship_worktree_create": {
        const hub = hubBoard();
        const task = hub ? await hub.getTask(args.task_id) : getBoardTask(root, args.task_id);
        const self = loadMeshConfig().self;
        if (hub && task?.taskKind === "artifact") throw new Error("Artifact tasks use a shared deliverables folder.");
        if (hub && task?.worktreeNode && task.worktreeNode !== self) throw new Error("The worktree belongs to another device.");
        let manifest;
        if (hub && task) {
          try { manifest = loadTaskWorkspaceManifest(root, args.task_id).manifest; } catch {}
        }
        manifest ??= createTaskWorkspace(root, {
          taskId: args.task_id,
          repos: args.repos,
          title: args.title,
          baseBranch: args.base_branch,
        });
        if (task) {
          const patch = {
            worktreeDir: manifest.workDir,
            appendLog: `Created isolated worktree at ${manifest.taskDir} (slot ${manifest.slot}).`,
          };
          if (hub) {
            if (task.worktreeNode !== self || task.worktreeDir !== manifest.workDir) {
              await hub.updateTask(manifest.taskId, { ...patch, worktreeNode: self });
            }
          } else updateBoardTask(root, manifest.taskId, patch);
        }
        return manifest;
      }
      case "duoship_worktree_diff":
        return getTaskWorkspaceDiff(root, args.task_id, { full: Boolean(args.full) });
      case "duoship_worktree_push_test":
        return pushTaskTestBranches(root, args.task_id);
      case "duoship_worktree_land": {
        const hub = hubBoard();
        const task = hub ? await hub.getTask(args.task_id) : getBoardTask(root, args.task_id);
        if (hub && task?.worktreeNode && task.worktreeNode !== loadMeshConfig().self) throw new Error("Land on the device that owns this worktree.");
        const landed = landTaskWorkspace(root, args.task_id, {
          push: Boolean(args.push),
          ffOnly: Boolean(args.ff_only),
          skipReviewGate: Boolean(args.skip_review_gate),
          requireReview: Boolean(hub),
        });
        if (task) {
          const patch = {
            status: "shipped", challengeActive: false, worktreeDir: "",
            appendLog: `Landed to base branch (${landed.landed.map((l) => `${l.repoId}@${l.baseBranch}`).join(", ")}).`,
          };
          if (hub) {
            await hub.updateTask(args.task_id, patch);
            await hub.appendTimeline(args.task_id, { phase: "land", status: "passed",
              summary: patch.appendLog, commits: Object.fromEntries(landed.landed.map((entry) => [entry.repoId, entry.commit])) });
          } else updateBoardTask(root, args.task_id, patch);
        }
        return landed;
      }
      case "duoship_review_record": {
        const hub = hubBoard();
        if (hub) return hub.recordReview(args.task_id, args);
        const rec = recordReviewVerdict(root, args.task_id, {
          verdict: args.verdict,
          reviewer: args.reviewer || "independent-reviewer",
          summary: args.summary || "",
          manifestSha256: args.manifestSha256,
        });
        if (!rec.manifestSha256 && getBoardTask(root, args.task_id)) {
          updateBoardTask(root, args.task_id, {
            status: rec.verdict === "ESCALATE" ? "needs_human" : undefined,
            appendLog: `Adversarial review verdict: ${rec.verdict} (${rec.reviewer}) ${rec.summary}`.trim(),
          });
        }
        return rec;
      }
      case "duoship_worktree_clean": {
        const hub = hubBoard();
        const task = hub && await hub.getTask(args.task_id);
        if (task?.worktreeNode && task.worktreeNode !== loadMeshConfig().self) throw new Error("Clean on the device that owns this worktree.");
        const cleaned = cleanTaskWorkspace(root, args.task_id, {
          force: Boolean(args.force),
          deleteRemote: Boolean(args.delete_remote),
        });
        if (task) await hub.updateTask(args.task_id, { worktreeDir: "", worktreeNode: "" });
        return cleaned;
      }
      case "duoship_agent_nodes":
        return await client.listNodes();
      case "duoship_agent_start":
        return await client.startJob({
          target: args.target || "local",
          adapter: args.adapter || "",
          cwd: args.cwd || "",
          prompt: args.prompt,
          sandbox: args.sandbox || "",
          model: args.model || "",
          reasoningEffort: args.reasoning_effort || "",
          role: args.role || "",
          taskId: args.task_id || "",
          stagePhase: args.stage_phase,
          stageTitle: args.stage_title,
          waitSeconds: args.wait_seconds ?? 20,
          idempotencyKey: args.idempotency_key || "",
        });
      case "duoship_peer_doctor":
        return await client.doctorNode(args.target || "local");
      case "duoship_peer_logs":
        return await client.getNodeLogs(args.target || "local", { lines: args.lines ?? 120 });
      case "duoship_peer_ops":
        return await client.opsNode(args.target, args.action, {
          restart: args.restart,
          forceRestart: args.force_restart === true,
        });
      case "duoship_peer_chat":
        return await client.peerChat({
          target: args.target || "local",
          message: args.message,
          sessionId: args.session_id || "",
          adapter: args.adapter || "auto",
          sandbox: args.sandbox || "read-only",
          cwd: args.cwd || "",
          model: args.model || "",
          reasoningEffort: args.reasoning_effort || "",
          waitSeconds: args.wait_seconds ?? 60,
          idempotencyKey: args.idempotency_key || "",
        });
      case "duoship_models_config": {
        if (args.action === "set" || args.role || args.roles || args.modelCatalog) {
          const saved = saveAgentSettings(root, {
            role: args.role,
            adapter: args.adapter,
            model: args.model,
            reasoningEffort: args.reasoningEffort,
            roles: args.roles,
            modelCatalog: args.modelCatalog,
          });
          return { ...saved, detectedDefaults: detectCliDefaultModels() };
        }
        const cfg = loadProjectConfig(root);
        return {
          roles: cfg.agentProfiles,
          modelCatalog: cfg.modelCatalog,
          detectedDefaults: detectCliDefaultModels(),
        };
      }
      case "duoship_agent_wait":
        return await client.waitJob(args.job_id, args.wait_seconds ?? 90);
      case "duoship_agent_reply":
        return await client.replyJob(args.job_id, {
          prompt: args.prompt,
          waitSeconds: args.wait_seconds ?? 60,
        });
      case "duoship_agent_status":
        return await client.getSnapshot(args.job_id);
      case "duoship_agent_cancel":
        return await client.cancelJob(args.job_id);
      case "duoship_qa_recommend":
        return recommendQaPlan(root, args.changed_files || [], args.override_level || "");
      case "duoship_qa_ingest":
        if (args.peer) {
          return await client.pullRemoteArtifacts(args.peer, args.task_id, args.target_id);
        }
        return hubBoard()?.ingestQa(args.result, args.source_dir) ?? ingestQaRun(root, args.result, { sourceDir: args.source_dir || "" });
      case "duoship_qa_export":
        return hubBoard()?.exportQa(args.task_id, args.output_file) ?? exportStaticHtmlReport(root, args.task_id, args.output_file || "");
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  }

  const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
  const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

  function validateToolArgs(schema, args) {
    if (args === null || typeof args !== "object" || Array.isArray(args)) {
      return "Tool arguments must be a JSON object.";
    }
    const props = schema.properties || {};
    for (const reqKey of schema.required || []) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === "") {
        return `Missing required argument: ${reqKey}`;
      }
    }
    for (const [key, val] of Object.entries(args)) {
      if (schema.additionalProperties === false && !(key in props)) {
        return `Unexpected argument: ${key}`;
      }
      const spec = props[key];
      if (!spec || val === undefined) continue;
      if (spec.type === "string" && typeof val !== "string") return `Argument "${key}" must be a string.`;
      if (spec.type === "number" && (typeof val !== "number" || Number.isNaN(val))) {
        return `Argument "${key}" must be a number.`;
      }
      if (spec.type === "boolean" && typeof val !== "boolean") return `Argument "${key}" must be a boolean.`;
      if (spec.type === "array" && !Array.isArray(val)) return `Argument "${key}" must be an array.`;
      if (spec.type === "object" && (val === null || typeof val !== "object" || Array.isArray(val))) {
        return `Argument "${key}" must be an object.`;
      }
      if (Array.isArray(spec.enum) && !spec.enum.includes(val)) {
        return `Argument "${key}" must be one of: ${spec.enum.join(", ")}`;
      }
    }
    return "";
  }

  function send(msg) {
    process.stdout.write(JSON.stringify(msg) + "\n");
  }

  async function processSingleRequest(req) {
    if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: req && typeof req === "object" && !Array.isArray(req) ? (req.id ?? null) : null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    // Notifications omit `id` and must not receive a response.
    if (req.id === undefined || req.id === null) return null;

    try {
      if (req.method === "initialize") {
        const requested = req.params?.protocolVersion;
        const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : "2025-03-26";
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            protocolVersion: negotiated,
            capabilities: { tools: {} },
            serverInfo: { name: "duoship", version: "0.1.0" },
          },
        };
      }
      if (req.method === "ping") {
        return { jsonrpc: "2.0", id: req.id, result: {} };
      }
      if (req.method === "tools/list") {
        return { jsonrpc: "2.0", id: req.id, result: { tools: TOOLS } };
      }
      if (req.method === "tools/call") {
        const toolName = req.params?.name;
        const toolDef = TOOLS_BY_NAME.get(toolName);
        if (!toolDef) {
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          };
        }
        const toolArgs = req.params?.arguments ?? {};
        const validationErr = validateToolArgs(toolDef.inputSchema, toolArgs);
        if (validationErr) {
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32602, message: validationErr },
          };
        }
        try {
          const data = await callTool(toolName, toolArgs);
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
              isError: false,
            },
          };
        } catch (err) {
          return {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ error: err.message || String(err) }) }],
              isError: true,
            },
          };
        }
      }
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: `Method not found: ${req.method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32603, message: err.message || String(err) },
      };
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let payload;
    try {
      payload = JSON.parse(trimmed);
    } catch (err) {
      console.error(`[duoship-mcp] Invalid JSON: ${err.message}`);
      return send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }

    // JSON-RPC 2.0 / MCP 2025-03-26 batch request array support.
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return send({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
      }
      const responses = (await Promise.all(payload.map(processSingleRequest))).filter(Boolean);
      if (responses.length > 0) send(responses);
      return;
    }

    const res = await processSingleRequest(payload);
    if (res) send(res);
  });
}
