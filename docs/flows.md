# Task flows

A flow is the ordered set of steps for one task. Use **Flows** in the Workbench to create a flow or duplicate a preset. The Visual and JSON views edit the same draft. Save to share the definition with the project. In **New task**, pick **Code** or **Artifact**, then choose a flow and check its step preview. The board stays four lanes wide. Active cards show the current step, and the task drawer shows the full sequence.

| Preset | Task type | Steps |
| --- | --- | --- |
| `duoship-standard` | Code | Plan → Implement → Review → Verify → Land |
| `fast-solo` | Code | Implement → Land |
| `cross-review` | Code | Claude implements → Codex reviews → Land |
| `artifact-standard` | Artifact | Plan → Produce → Review → Deliver |

Approval and challenge handling also occur within and between steps. Review-First projects still require an independent verdict bound to the Git commits being landed. Artifact delivery still checks the registered files against the reviewed manifest SHA-256. A flow status alone cannot supply either type of evidence.

## Define a flow

Custom flows live in `.duoship/flows/<id>.json`. Each project has room for 64 custom flows. Built-in presets are read-only. File edits appear in connected Workbenches through live updates once the JSON is valid. The Relay Hub stores definitions per shared project. Use `duoship hub import` to copy local definitions along with the board. An invalid flow, filename mismatch, or built-in ID collision rejects the import batch.

```json
{
  "id": "backend-review",
  "name": "Backend review",
  "nameZh": "后端审查",
  "taskKind": "code",
  "steps": [
    { "id": "build", "title": "Implement", "kind": "agent", "actor": "codex", "sandbox": "workspace-write" },
    { "id": "verify", "title": "Review", "kind": "review_gate", "actor": "claude", "onFail": "build", "maxLoops": 2 },
    { "id": "land", "title": "Land", "kind": "human_gate", "action": "git_land" }
  ]
}
```

| Field | Rules |
| --- | --- |
| Flow metadata | `id` uses lowercase letters, digits, underscores or hyphens, starts with a letter or digit, and is at most 48 characters. Provide `name` and optionally `nameZh` (80 characters each), `description` and `descriptionZh` (240 each), and `taskKind` (`code` by default or `artifact`). |
| Steps | Supply 1–12 steps with unique lowercase `id` values (same character rules, 32 characters max), `title`, and optional `titleZh` (80 characters each). |
| Kind and phase | `agent` defaults to `coding`. `review_gate`, `qa_gate`, and `human_gate` default to `review`, `qa`, and `land` respectively. An explicit phase can also be `plan`. |
| Agent settings | Optional `actor` identifies an adapter or agent. Provide `model`, `reasoningEffort` (`low`, `medium`, `high`, or `xhigh`), `target` (`any`, `local`, `auto`, a peer ID, or `tag:<label>`), and `sandbox` (`read-only`, `workspace-write`, or `danger-full-access`) as needed. |
| Instructions | Optional `instructions` and `instructionsZh` are prompt text, up to 2,000 characters each. Optional `allowChallenge` is a boolean. Command, hook, and other unknown fields are rejected. |
| Approval and loops | A human gate may set `action` to `approve`, `git_land`, or `artifact_deliver`. `onFail` points to a strictly earlier step. `maxLoops` is 1–5 and defaults to 2 when `onFail` is set. |

Flow and step IDs exclude reserved names such as `constructor` and `prototype`. In the visual editor, renaming a step updates its incoming failure links. Removing the target or moving it after a step that points to it clears that step’s link and loop limit.

Use the flow to guide the orchestrator’s existing agent dispatch. Actor and device selections, model, sandbox, and instructions are declarative. Applying a flow has no execution side effect. Devices and project settings still determine which agents and permissions are available.

## Track a task

Cards can store `flowId`, `currentStepId`, and `stepLoops`. When the flow is missing or deleted, DuoShip uses the task kind’s default preset and infers the active step from the board status. Choose matching task and flow types when setting both. A task created with just a flow ID inherits that flow’s type.

- `start` activates the current or first step and records its start in the timeline.
- `pass` records completion and advances. Use land for a Git worktree or land gate. All artifact tasks use the delivery operation to ship.
- `fail` records failure and follows `onFail` while retries remain. Review loops increment `reviewRound`. Without a destination or after the limit, the task pauses in **Needs you** with a challenge. The existing artifact review limit still applies.
- `goto` selects a step in the current flow. Use it when recovering or correcting a task. It records progress without supplying approval evidence.

Resolve an active challenge before using `start` or `pass`. At an intermediate approval gate, the task drawer offers step approval and, when available, a revision request. An artifact task can pause for outline approval before production begins.

Supply the current step ID with `pass` or `fail` if advancing from cached state. The request is rejected if the cursor has already moved.

## Commands and APIs

```sh
duoship flow list
duoship flow show duoship-standard
duoship flow save ./backend-review.json
duoship task create --title "Review backend changes" --flow backend-review
duoship flow delete backend-review
```

The commands target the active connection mode. In Relay mode, pass `--project <slug>` when choosing a specific shared project.

| MCP tool | Arguments |
| --- | --- |
| `duoship_flows_list` | Optional `project_root` |
| `duoship_flow_save` | `flow` object, optional `project_root` |
| `duoship_flow_delete` | `flow_id`, optional `project_root` |
| `duoship_flow_step` | `task_id`, `action`, optional `step_id` and `project_root`; `goto` needs `step_id` |

Use `flowId` on `duoship_board_create` and `duoship_board_update`, and `currentStepId` on updates. Pass `step_id` to `duoship_timeline_append` to associate a timeline entry with a step.

REST returns `{ "flows": [...] }` from `GET /api/flows` and adds `flows` to `GET /api/state`. Use `POST /api/flows` to create, `PUT /api/flows/:id` to replace an existing custom definition, and `DELETE /api/flows/:id` to delete it. Send `{ "action": "pass", "stepId": "build" }` to `POST /api/tasks/:id/flow` to advance; the response contains `task` and `stage`, plus loop or circuit-breaker details when applicable. Mutations emit `board_changed`. Step actions also emit `timeline_delta`. Device-authenticated Hub requests use the same routes under `/_hub/projects/:slug`.

[简体中文](./flows.zh-CN.md)
