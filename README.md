# DuoShip

**Local-first dual-agent coding, adversarial code review, and visual cross-device QA workbench — battle-tested on Antigravity + Codex CLI, with an open adapter interface.**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-brightgreen.svg)](./package.json)
[![Zero Runtime Deps](https://img.shields.io/badge/Runtime%20Dependencies-0-16a34a.svg)](./package.json)

---

## Why DuoShip?

Running a single AI coding agent in a chat window breaks down fast when you ship real software:

- **Self-review blind spots**: letting the same model judge its own changes leads to rubber-stamping and missed edge cases.
- **Chat amnesia**: once 5–15 features/bugs run in parallel, linear chat tabs cannot tell you what is coding, what is waiting for your decision, or what passed QA.
- **Noisy, ad-hoc QA**: prompting an agent to "go test it" produces scattered logs, random PNGs, and fake passes with zero visual evidence.
- **Single-repo / single-OS lock-in**: most worktree dashboards assume one Git repo on one Mac and fall apart on polyrepos, Windows COM/GUI apps, or Linux VMs.

**DuoShip solves all four with a lightweight, file-backed architecture:**

1. **Verified Antigravity + Codex Adversarial Pairing (with Open Extension Interface)**: officially dogfooded end-to-end with **Antigravity** (Orchestrator & Independent Fresh-Eyes Subagent Reviewer via standard MCP) + **Codex CLI** (Coding Executor & Playwright QA Runner). Codex roles automatically track your latest CLI default model (`xhigh` reasoning for coding, `high` for QA) and support instant auto-saving overrides via the topbar model pill or `duoship models set`. Want to plug in another CLI? Use the built-in `custom` CLI interface or see [Adapter Extension Guide](./docs/adapters.md).
2. **Unified Calm Workbench (Simple View + Developer Mode)**: a focused 4-column board (plus list & archive views) with a zero-flicker collapsible **multi-stage live timeline** (`Plan → Coding R1/R2 → Independent Review → Visual QA → Shipped`), sticky auto-scroll, state-machine-driven primary CTAs, inline rework notes, and in-place Before/After comparison + lightbox without jumping across tabs. Flip on **Developer Mode** anytime for multi-repo diffs, worktrees, and CLI prompts.
3. **30-Second Agent-First Setup (`duoship-setup` Skill)**: install DuoShip's built-in Skills and tell your agent *"Set up DuoShip for this project"*—it inspects your single/polyrepo layout, installed AI CLIs, and local VM runtimes (UTM, VMware, Parallels, Docker), then generates clean configs automatically. Manual CLI & JSON setup is fully supported too.
4. **In-Place Visual QA + Interactive WebM/GIF + Baseline Diff Slider**: single laptop or multi-OS matrix—switch devices, drag a 16:10 before/after baseline screenshot slider, watch real interaction recordings, inspect full-res images in a keyboard-friendly lightbox, or export a standalone single-file `report.html`.
5. **Symmetric Peer Mesh (Optional)**: starts in **zero-config single-machine mode**. When you add extra machines (Windows / macOS / Linux), every machine runs the same `duoship` binary and can act as **Controller OR QA Worker anytime**—over LAN IP, Tailscale, EasyTier, ZeroTier, or SSH tunnels.

> **Polyrepo Isolation Boundary**: in multi-repo workspaces, target repositories for a task receive isolated `git worktree` checkouts while untouched sibling repositories are symlinked read-through so cross-repo imports and shared builds keep working without duplicating gigabytes of code. DuoShip records baseline HEAD SHAs for every sibling repo at worktree creation time and flags any unexpected sibling dirty files or HEAD drift during `duoship worktree diff`.

---

## Architecture

```mermaid
flowchart TB
    Dev["Developer (Any Peer Machine / Mobile via Private Mesh)"]
    UI["DuoShip Local Web UI (Board · QA Matrix & GIFs · Peer Mesh)"]
    Board["File-as-Database (.duoship/board/tasks/*.md + project.json)<br/>Synced cleanly via Git — 1 file per task, zero merge conflicts"]

    subgraph PeerA["Current Controller Peer (e.g. Mac / Linux / Win)"]
        Orch["Orchestrator & Fresh-Eyes Reviewer<br/>(Antigravity / Claude Code / Cursor)"]
        MCP["DuoShip MCP Server"]
        WT["Monorepo / Polyrepo Worktree Engine"]
        ExecA["Local Executor Adapter<br/>(Codex / Claude / Gemini / OpenCode / Custom)"]
    end

    subgraph PeerB["Optional Remote Peer(s) (LAN / Tailscale / EasyTier / SSH)"]
        NodeB["DuoShip Peer Node Daemon (Bearer Token + FIFO Lock)"]
        ExecB["Peer Executor + Real Host / VMs<br/>(Windows GUI/COM · UTM · VMware · Parallels · Docker)"]
    end

    Dev --> Orch
    Dev --> UI
    UI <--> Board
    Orch --> MCP
    MCP --> Board
    MCP --> WT
    MCP --> ExecA
    MCP -.Git task branch + HTTP pull.-> NodeB
    NodeB --> ExecB
```

---

## ⚡ Quick Start (Single Laptop — 30 Seconds)

**Prerequisites**: `Git`, `Node.js 20+` (`22+` recommended), and **Codex CLI** (plus **Antigravity** or any MCP host; custom CLIs are supported via `docs/adapters.md`). No database, no Docker, no Python required.

### Option A: Agent-First Setup (Recommended)

```bash
# 1. Link DuoShip CLI & install its 3 built-in Skills + MCP config
node /path/to/duoship/bin/duoship.mjs install-skills --target all --with-mcp

# 2. Open Antigravity / Claude Code / Cursor in your repository and say:
#    "Use duoship-setup to configure DuoShip for this project."

# 3. Launch the bilingual visual workbench
node /path/to/duoship/bin/duoship.mjs ui
```

### Option B: Manual CLI Setup

```bash
cd /path/to/your-project
duoship doctor                        # Check Git, Node, AI CLIs, and local VMs
duoship init --executor codex         # Generate .duoship/project.json, qa-matrix.json, qa-cases/
duoship ui --port 4600                # Open http://127.0.0.1:4600 (supports EN / 中文 toggle)
```

Want to preview the UI immediately without configuring a repo?
```bash
duoship ui --demo
```
*(You can also deploy `src/ui/public/` directly to **GitHub Pages** as a zero-backend Interactive Live Demo!)*

---

## Built-in Skills

| Skill | Audience | What It Does |
| --- | --- | --- |
| [`duoship-setup`](./skills/duoship-setup/SKILL.md) | Orchestrator Agent | Auto-detects single/polyrepo layout, test commands, AI CLIs & VMs (UTM / VMware / Parallels / Docker), writes `.duoship/` configs safely, and prepares peer-node bootstrap instructions. |
| [`duoship-orchestrator`](./skills/duoship-orchestrator/SKILL.md) | Orchestrator Agent | Runs the full dual-agent loop: Board Card → Hard Contract (`TASK_CONTRACT.md`) → Worktree → Executor Autonomy & `[CHALLENGE]` Arbitration → Independent Adversarial Review (max 2 rounds) → Risk-Based QA → Review-First Landing. |
| [`duoship-qa-runner`](./skills/duoship-qa-runner/SKILL.md) | Executor / QA Agent | Enforces Git branch checkout, VM/host hygiene, interactive 3–8s GIF/WebM + PNG evidence capture, strict no-fake-pass assertions, and standard [`run-result.json` v1](./docs/schemas/run-result.schema.json) reporting. |

---

## Scaling Up: Multi-Machine Symmetric Peer Mesh (Optional)

Need to test on Windows, Intel Mac, or Linux VMs overnight without copying prompts across machines?

1. **Initialize each peer machine** (run inside its logged-in interactive desktop session so native GUI/COM apps work without Windows Session 0 blocks):
   ```bash
   duoship node init --name win-pc --bind-host <lan-or-tailscale-ip> --adapter codex
   duoship node start --host <lan-or-tailscale-ip> --port 4590
   ```
2. **Share `~/.duoship/mesh.json`** across your machines (kept strictly in user home, `chmod 600`, **never committed to Git**), setting `"self"` to each machine's own ID.
3. **Switch Controller anytime**: sit down at any machine, run `git pull` + `duoship ui`, and that machine immediately becomes the Controller while all other online peers serve as FIFO-locked QA workers.

> **Privacy & Sync**: Keep private commercial screenshots/GIFs off public GitHub Pages. Access your live workbench across home, office, and mobile privately via **Tailscale Serve** (private encrypted tailnet—never `funnel`), EasyTier, ZeroTier, or SSH tunnels. Use `duoship qa export <task-id>` to generate self-contained `report.html` files for offline archiving or public open-source repos.

---

## Documentation & Open-Source Demo

- [Runnable Open-Source Demo: NoteCraft Studio](./examples/notecraft-demo/README.md) — real minimal app with a reproducible Dark Mode PDF bug to try DuoShip end-to-end
- [Manual Configuration & Model Reference](./docs/configuration.md) ([中文版](./docs/configuration.zh-CN.md))
- [Adapter Support Policy & Extension Guide](./docs/adapters.md)
- [QA `run-result.json` v1 Schema](./docs/schemas/run-result.schema.json)

## License

[MIT](./LICENSE)
