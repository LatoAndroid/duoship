---
name: duoship-orchestrator
description: >-
  Orchestrate provider-agnostic dual-agent development with DuoShip: capture
  requirements on the file-based Kanban board, scope hard invariants while
  preserving executor autonomy and CHALLENGE rights, isolate work in Git
  worktrees, perform independent Fresh-Eyes adversarial code review against real
  git diffs or SHA-256-bound artifact manifests (2 rework rounds by default), route risk-based multi-device
  or VM QA with GIF/screenshot evidence, and land cleanly upon approval.
---

# DuoShip Dual-Agent Orchestrator Skill

Use this skill whenever the user wants you to plan, delegate, review, test, and ship a feature or bugfix through **DuoShip** (including unattended / overnight runs and parallel tasks).

## Core Principles

1. **Cross-Model Adversarial Integrity**: never let the same model instance self-approve its own code. The orchestrator scopes hard invariants and runs an independent, clean-context reviewer against **real Git diffs** for code or **the current manifest and media** for artifacts.
2. **Respect Executor Autonomy**: write **Hard Invariants** (contracts, data safety, forbidden scopes), NOT rigid line-by-line micromanagement. Explicitly grant a **Freedom Zone** and the **`[CHALLENGE]`** right so the executor agent can optimize implementation or push back on flawed specs.
3. **Zero Infinite Loops**: cap P0/P1 adversarial rework at **2 rounds** for the standard workflow and artifact review. For custom code flows, honor each step’s retry limit. Escalate to `needs_human` when a limit is reached or the same error repeats twice.
4. **Graceful Multi-Machine Degradation**: if an optional remote peer or VM is offline, never abort the whole task—complete local dev + adversarial review, push `task/<id>`, and include a ready-to-paste fallback prompt in the final report.

## Choose the Project and Task Type

Call `duoship_projects_list` and pass the chosen `project_root` on calls that target a specific workspace. Read the task card. A missing `taskKind` means `code`. Use the Git workflow below for code.

## Follow the Task Flow

Call `duoship_flows_list` for the selected project. Read the card’s `taskKind`, `flowId`, and `currentStepId` before dispatch. A missing or unavailable flow uses `duoship-standard` for code or `artifact-standard` for artifacts, with progress inferred from the board status. Set `flowId` on `duoship_board_create` when the user chooses a preset or custom sequence.

For a flow-governed task, follow the ordered steps and use their actor, target, model, reasoning effort, sandbox, and instructions when preparing each dispatch. Resolve `auto` or `tag:<label>` against available devices and project policy. Use the existing dispatch tools with the approved device and sandbox.

- Start a step with `duoship_flow_step(task_id, action="start", step_id=<current>)`. Attach notes, artifacts and evidence to the timeline with `duoship_timeline_append` and `step_id`.
- Verify each step’s evidence before calling `duoship_flow_step` with `action="pass"`. Record independent review with `duoship_review_record` and QA with `duoship_qa_ingest`.
- On failure, call `duoship_flow_step` with `action="fail"`. Follow `loopedTo` when present. When `circuitBreakerTripped` is true, report the failed step and evidence to the user and await a decision. Pass the current `step_id` to catch stale state.
- Obtain the human’s approval at a human gate. Use `duoship_worktree_land` for `git_land` and `duoship_artifact_deliver` for `artifact_deliver`. A flow transition does not supply Review-First evidence or authorize shipping.

Custom definitions can be edited in the Workbench or via `duoship_flow_save`. Use `duoship_flow_delete` to remove a custom definition when authorized. Flow definitions hold orchestration metadata and prompt text. Command and hook keys are rejected. See the [flow schema and interfaces](../../docs/flows.md).

## Artifact Tasks

1. Create a card with `taskKind: "artifact"`. Keep the contract in the card and place output in its `artifactDir` (default `.duoship/artifacts/<taskId>/deliverables`). Give the executor the requirements, acceptance checks, output folder, and `[CHALLENGE]` rights. Work from the project folder with the configured adapter.
2. Register the ordered outputs through `duoship_deliverables_register`. For optional peer capture, dispatch capture instructions with the same task ID. Register capture files on the peer using single-segment filenames, then run `duoship_capture_pull`. This path needs no Git worktree, commit, or test branch.
3. Give a fresh read-only reviewer the task contract and the registered files. Ask them to check the rendered media and text against the brief and cite evidence using an item ID, image order, or playback time. Record the result through `duoship_review_record`, passing the inspected `manifestSha256` with `PASS`, `FAIL`, `REWORK`, or `ESCALATE`.
4. For actionable feedback, record a revision in the workbench, optionally with `timecode` and `itemId`. Register the revised outputs and review the new manifest. At two rework rounds, escalate continuing failures to `needs_human`.
5. After approval, use the workbench delivery button or `duoship_artifact_deliver`. Use a declared hook for a requested delivery action or `mode: "mark_shipped"` to record completion directly. Confirm the timeline records delivery and the task is `shipped`.

## 6-Phase Code Workflow

### Phase 1: Board Card & Hard Contract
1. Inspect the codebase truth first (source files, contracts, existing tests).
2. Create or update the task card via `duoship_board_create` / `duoship_board_update` (status: `coding`), setting affected `repos` and initial `qaLevel`.
3. Create an isolated worktree via `duoship_worktree_create(task_id, repos, title)`.
4. Write `<taskDir>/.task-meta/TASK_CONTRACT.md` containing:
   - **Hard Invariants** (interfaces, invariants, repo rules, forbidden areas);
   - **Freedom Zone** (explicit freedom to optimize + `[CHALLENGE]` format);
   - **Definition of Done** (exact local verification commands + QA targets).

### Phase 2: Async Executor Dispatch (Any Adapter)
1. Call `duoship_agent_start(target="local", adapter=<configured>, cwd=<workDir>, task_id=<id>, prompt=...)`.
2. Direct the executor to read `TASK_CONTRACT.md`, implement freely within invariants, commit cleanly on `task/<id>`, run local verification commands, and write `<taskDir>/.task-meta/HANDOFF.md`.
3. Poll with `duoship_agent_wait(job_id, wait_seconds=90)` until completion.

### Phase 3: `[CHALLENGE]` Arbitration (Max 1 Architecture Round)
If `challengeDetected === true`:
1. Set board `challengeActive: true` and **verify the cited source lines yourself**.
2. If valid: update `TASK_CONTRACT.md`, log the amendment, set `challengeActive: false`, and call `duoship_agent_reply` with `ACCEPT_AMENDMENT`.
3. If mistaken: call `duoship_agent_reply` with `OVERRULE_WITH_REASON` citing concrete code evidence.
4. If a fundamental disagreement remains after 1 round, set board status to `needs_human` and pause for the human.

### Phase 4: Independent Fresh-Eyes Adversarial Review (Max 2 Rounds)
1. Update board status to `review`.
2. Fetch ground truth via `duoship_worktree_diff(task_id, full=true)` — **never trust `HANDOFF.md` summaries alone**.
3. Launch a fresh read-only reviewer subagent (or independent cross-family adapter in `read-only` mode) given ONLY `TASK_CONTRACT.md`, repo rules, real git diff, and actual test outputs.
4. Classify findings:
   - **P0 / P1 (blocking)**: bugs, broken invariants, contract drift, resource/lifecycle leaks, missing/faked tests, sensitive file edits.
   - **P2 (advisory)**: minor style/polish — **do NOT trigger rework**; record in the final report.
5. Decision:
   - Zero P0/P1 → proceed to Phase 5.
   - P0/P1 found and `reviewRound < 2` → increment `reviewRound`, call `duoship_agent_reply` with exact `file:line + evidence + invariant`, re-verify.
   - `reviewRound >= 2` or repeated identical error → **circuit-break**: set board status `needs_human`, preserve worktree, notify human.

### Phase 5: Risk-Based QA Matrix & Remote Peer Execution
1. Call `duoship_qa_recommend(changed_files)` and combine with any manual overrides the user checked on the DuoShip board card (`qaTargets`, `qaSuites`).
2. If `qaLevel === "L0"`: skip real-host QA.
3. Otherwise set board status to `testing`:
   - If remote peers are selected, run `duoship_worktree_push_test(task_id)` (Git is the sole cross-machine code source of truth).
   - Check `duoship_agent_nodes`. For each online target, call `duoship_agent_start(target=<peer>, adapter=<qaRunner>, prompt=...)` instructing it to follow the `duoship-qa-runner` skill for the selected `qaSuites`.
   - Upon completion, pull artifacts via `duoship_qa_ingest(peer=<peer>, task_id=<id>, target_id=<targetId>)` so screenshots & GIFs are cached locally even if the peer shuts down later.
   - If any target fails on a real product bug and total rework rounds remain under cap, send the failure log + screenshot evidence back to the executor to fix and re-verify; otherwise escalate to `needs_human`.
   - For any offline peer, record a graceful warning and preserve the fallback prompt from `duoship_worktree_push_test`.

### Phase 6: Visual Acceptance & Safe Landing
1. Run `duoship_qa_export(task_id)` if QA runs exist, update board status to `needs_human` (awaiting final sign-off), and present a concise acceptance summary pointing the user to the DuoShip Web Workbench (`QA Matrix` + `Diff`).
2. Only after approval (or explicit user pre-authorization), run `duoship_worktree_land(task_id, push=<bool>)` to merge into the trunk branch and clean up the temporary worktree and `task/<id>` branch.
