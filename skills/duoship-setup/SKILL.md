---
name: duoship-setup
description: >-
  Zero-manual-config Agent-First setup for DuoShip. Automatically inspects the
  current project (single-repo or polyrepo), detects installed AI CLIs (Codex,
  Claude Code, Gemini, OpenCode) and local VM runtimes (UTM, VMware Fusion,
  Parallels, Docker), asks only the essential user preferences, generates
  .duoship/ configs and tailored QA case cards, safely wires MCP, and generates
  peer-node bootstrap instructions for additional machines. Use when the user
  asks to "set up DuoShip", "configure DuoShip", or "add a test machine/VM to
  DuoShip".
---

# DuoShip Agent-First Setup Skill

Use this skill to configure **DuoShip** cleanly for any codebase—from a single laptop with one repo to a multi-machine, multi-VM polyrepo setup.

## Safety Guardrails (Mandatory)

- **Backup before editing global configs**: never overwrite `~/.gemini/config/mcp_config.json`, `~/.claude/`, or `~/.codex/` without a timestamped backup.
- **Keep secrets out of Git**: Bearer tokens and `~/.duoship/mesh.json` live ONLY in the user's home directory (`chmod 600` on Unix). Never write tokens, private IPs, or credentials into `.duoship/` or Markdown files.
- **Ask before side effects**: before installing missing CLIs, registering OS startup services, or modifying/cloning user VMs, show a crisp checklist and get confirmation.

## 5-Step Onboarding Procedure

### Step 1: Probe the Current Machine & Workspace
Run the detector (via MCP `duoship_env_detect` or CLI):
```bash
duoship doctor --json
```
Inspect:
- Whether the workspace is **single-repo** or **polyrepo** (list detected child Git repos and their tech stacks).
- Which **AI CLIs** are installed (`codex`, `claude`, `gemini`, `agy`, `opencode`).
- Which **VM runtimes** exist (`utm`, `vmware`, `parallels`, `docker`) and what VMs are registered.
- Existing build/test scripts in `package.json`, `pom.xml`, `pyproject.toml`, `Makefile`, etc.

### Step 2: Confirm Essential Choices (Keep It Short)
Present the discovered summary to the user and confirm only what cannot be guessed:
1. **Agent Pairing**: recommend a **cross-family adversarial pair** (e.g., Gemini/Antigravity orchestrating & reviewing ↔ Codex or Claude Code executing), while letting the user pick ANY installed adapter (`codex` / `claude` / `gemini` / `opencode` / `custom`).
2. **Optional VMs & Extra Machines**: if VMs were detected, ask which ones belong in `.duoship/qa-matrix.json` as optional targets (never force-enable all VMs by default). If the user has only 1 laptop, skip all multi-machine steps cleanly!

### Step 3: Generate `.duoship/` Project Config Pack
Run `duoship init --executor <chosen-adapter>` (or write clean declarative JSON directly):
1. `.duoship/project.json`:
   - Repos, aliases, per-repo verification commands, protected branches (`main`, `master`, plus any active trunk/version branches), `maxReviewRounds: 2`, and adapter defaults.
2. `.duoship/qa-matrix.json`:
   - Local target + selected optional VMs / remote peers.
   - Smart **risk-based routing rules** (`L0` docs/backend-only → no GUI QA; `L1` standard UI → local smoke; `L2` OS-sensitive modules → targeted cross-OS suites; `L3` release → full matrix).
3. `.duoship/qa-cases/*.md`:
   - Draft 2–6 concise, high-value QA case cards tailored to the actual project (each stating: Goal, Steps, Pass Evidence, Required Screenshots/GIFs).

### Step 4: Wire MCP & Skills on This Machine
```bash
duoship install-skills --target all --with-mcp
```
Verify that `duoship ui` launches cleanly and displays the project's board and QA matrix.

### Step 5: Optional Peer Machines (Symmetric Mesh)
Only if the user wants additional computers (Windows / macOS / Linux) to join as peer nodes (each able to act as QA worker OR switch to Controller anytime):
1. Run `duoship node init --name <node-id> --bind-host <lan-or-tailscale-ip>` on each machine (or hand the user a 1-sentence prompt for that machine's Agent to run `duoship-setup` in worker/peer mode).
2. Merge the printed peer entries into `~/.duoship/mesh.json` on each machine, setting `"self"` to that machine's own node ID.
3. Verify connectivity via `duoship_agent_nodes` (network-agnostic: works over LAN IP, Tailscale, EasyTier, ZeroTier, or SSH tunnel).
