# DuoShip

**A local-first dual-agent coding, adversarial review, and visual QA workbench built around Antigravity + Codex CLI.**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-brightgreen.svg)](./package.json)
[![Zero Runtime Deps](https://img.shields.io/badge/Runtime%20Dependencies-0-16a34a.svg)](./package.json)

<p align="center">
  <img src="./docs/images/board-en.png" alt="DuoShip Workbench v2 — Focused 4-Column Board" width="100%" />
</p>

---

## Why DuoShip?

Shipping real software with a single AI agent in a linear chat window quickly hits four practical limits:

- **Self-review blind spots**: asking the same model context that wrote a feature to grade its own work invites rubber-stamping and missed edge cases.
- **Lost visibility across parallel work**: once several tasks run at once, chat scrollback hides what is coding, what failed review, and what is waiting for your decision.
- **Unverified QA claims**: telling an agent to "test it" often produces scattered logs or superficial smoke checks without visual proof.
- **Single-repo / single-machine assumptions**: worktree wrappers often break down on multi-repo workspaces, Windows desktop hosts, or Linux VMs.

**DuoShip solves these with a zero-dependency, file-backed workbench**—plain enough for product owners to review screenshots and click **Approve & Ship**, with a one-click **Dev** switch for diffs, worktrees, and CLI commands.

---

## Why Antigravity + Codex?

DuoShip is designed primarily for pairing **Antigravity** and **OpenAI Codex CLI**, because the two tools have sharply complementary strengths—and each covers the other's weak spot.

| Role in DuoShip | Agent & Default Setup | Strengths | Limitations Alone |
| :--- | :--- | :--- | :--- |
| **Orchestrator & Independent Reviewer** | **Antigravity** (MCP host + clean Fresh-Eyes subagent) | Strong product & UX framing, broad multi-repo synthesis, crisp architectural scoping, and unbiased diff review in a clean subagent context. | Spending main host turns on long shell/build/test loops or repetitive multi-file edits burns context and slows down high-level steering. |
| **Coding Executor & Visual QA Runner** | **Codex CLI** (`xhigh` for coding, `high` for QA, tracking your latest CLI model) | Relentless local autonomy inside isolated Git worktrees, thorough multi-file refactors & unit tests, plus strong Playwright browser & native OS automation across macOS, Windows, and Linux VMs. | Without an outside spec boundary and a separate reviewer, a strong coder still suffers from self-confirmation bias—over-trusting its own tests or overlooking subtle UX friction. |

**Why the pairing works:**
1. **Strict role separation**: Antigravity defines the hard invariants and reviews real `git diff` commits; Codex executes freely inside the worktree and has explicit **`[CHALLENGE]`** rights when a spec conflicts with the codebase.
2. **Real visual verification**: instead of letting the coder self-certify UI work, a fresh Codex QA session launches the built app in Playwright/real hosts, asserts live behavior, and captures PNGs + 3–8s WebM/GIF recordings before human sign-off.
3. **Hard 2-round cap**: adversarial rework is capped at 2 rounds (`maxReviewRounds`) so two agents never burn tokens in an endless loop—anything still unresolved escalates cleanly to **Ready for Your Decision**.

Want to plug in another coding CLI? DuoShip includes a declarative `custom` CLI adapter and a programmatic `registerAdapter()` hook in [docs/adapters.md](./docs/adapters.md).

---

## Inside the Workbench

### 1. Unified Task Sheet — Multi-Stage Timeline & One-Click Approval (Zero Tab Hopping)

Every task opens in one unified split view: the **left column** preserves every stage chronologically (`Plan → Coding R1 → Review R1 → Coding R2 → Review R2 → Visual QA`) with zero-flicker incremental SSE streaming and sticky auto-scroll; the **right column** shows only the legal primary action for the current stage, an inline multi-line revision box, and live visual evidence.

<p align="center">
  <img src="./docs/images/unified-approval-en.png" alt="DuoShip Unified Task Sheet — Multi-Round Timeline, Approve & Ship, and Before/After Slider" width="100%" />
</p>

### 2. Catch Visual Regressions Before Merging

Switch between local or remote test devices in place, drag the **16:10 Before/After comparison slider**, play interactive recordings, or open the keyboard-friendly in-page lightbox (`←` / `→` / zoom / `Esc`)—then send concrete failures back for rework or export a standalone single-file `report.html`.

<p align="center">
  <img src="./docs/images/qa-issue-compare-en.png" alt="DuoShip In-Place Visual QA — Windows 11 Desktop Dark Mode PDF Regression Caught" width="100%" />
</p>

---

## Core Capabilities

- **Focused 4-Column Board + List & Archive Views**: `Ready to Start` · `AI in Progress` (with sub-stage badges, 3-dot progress, and live step ticker) · `Ready for Your Decision` · `Shipped`, plus date/priority search and one-click archiving.
- **Durable Multi-Stage Timeline (`timeline.json` + Split SSE)**: keeps R1/R2 coding jobs, independent review verdicts, preview snapshots, and QA runs intact instead of overwriting history; pushes typed `job_delta`, `timeline_delta`, and `board_changed` updates so reading logs or drafting rework feedback never flickers or resets scroll.
- **Simple View + Developer Mode**: ordinary users see plain-language progress and visual evidence; toggling **Dev** reveals real multi-repo Git diffs, commit hashes, worktree status, and ready-to-paste prompts.
- **Auto-Saving Model Pill**: Codex tracks your `~/.codex/config.toml` latest default model automatically (`xhigh` coding / `high` QA), with instant auto-saving overrides from the topbar pill or `duoship models set`.
- **Single-Repo & Polyrepo Git Worktree Engine**: isolates target repos on short-lived `task/<id>` branches, symlinks untouched sibling repos with HEAD drift detection, enforces Review-First commit-bound landing, and protects trunk/release branches.
- **Optional Symmetric Peer Mesh**: works out of the box on one laptop; add Windows, macOS, or Linux peers anytime over LAN or Tailscale—every machine runs the same binary and can act as Controller or FIFO-locked QA Worker.

---

### Switch Projects, Review Media, and Ship Deliverables

The top bar shows the active project. Choose another folder to switch the running workbench, or use **Add Project Folder** to register one. Each folder keeps its own board. Use `duoship project list`, `duoship project add <dir> [--name <label>]`, or `duoship project use <id-or-path>` from the CLI.

Choose **Artifact** when creating a task for a video, audio tracks, image cards, or copy. The task sheet plays media, shows cards in order, copies text, and lets you attach a playback time to feedback. An independent review is tied to the registered files and text. After approval, mark the task shipped or run a delivery action configured by the project. Open the **Content Studio** workspace in the demo to try both samples.

[Project setup and artifact workflow](./docs/configuration.md#4-project-folders-and-artifact-tasks)

![DuoShip Artifact Deliverables & Multi-Project Switcher](./docs/images/artifact-deliverables-en.png)

## Architecture

```mermaid
flowchart TB
    User["You (Any Peer Machine or Private Tailnet Browser)"]
    UI["DuoShip Local Web Workbench (4-Column Board · Multi-Stage Timeline · In-Place Visual QA · Devices)"]
    Store["File-as-Database (.duoship/board/tasks/*.md + artifacts/timeline.json)<br/>1 file per task — clean Git sync, zero database setup"]

    subgraph PeerA["Controller Machine (e.g. Primary Mac)"]
        Orch["Antigravity Orchestrator & Fresh-Eyes Subagent Reviewer"]
        MCP["DuoShip MCP Server (stdio)"]
        WT["Single-Repo / Polyrepo Worktree Engine"]
        ExecA["Codex CLI (Coding Executor & Local Playwright QA)"]
    end

    subgraph PeerB["Optional Remote Peer(s) (LAN / Tailscale / SSH)"]
        NodeB["DuoShip Peer Node Daemon (Bearer Token + FIFO Queue Lock)"]
        ExecB["Codex CLI + Real Host / VMs (macOS · Windows · Linux)"]
    end

    User --> Orch
    User --> UI
    UI <--> Store
    Orch --> MCP
    MCP --> Store
    MCP --> WT
    MCP --> ExecA
    MCP -.Git task branch + HTTP artifact pull.-> NodeB
    NodeB --> ExecB
```

---

## Quick Start (No Coding or Config Editing Needed)

**What you need**: `Git`, `Node.js 20+`, **Codex CLI**, and **Antigravity**.

You don't have to memorize commands or hand-edit config files—just send these plain-language messages to your AI assistant:

### 1. Set Up Your Main Computer (30 Seconds)

Open your project in **Antigravity** and send:

```text
Install https://github.com/LatoAndroid/duoship.git on my computer, follow its duoship-setup guide for this project, and open the local workbench link for me.
```

Click the local link it gives you (`http://127.0.0.1:4600`) and you're ready to go. **If you only use one computer, you're already done.**

### 2. Connect a Second Computer (Mac Mini, Windows PC, or Linux Machine)

When two computers are in different places (not on the same Wi-Fi), they cannot see each other by default. Connecting them works just like signing into the same cloud drive:

1. **Install free Tailscale on both computers** (`https://tailscale.com/download` or your OS App Store) and sign in with the **same account** (Apple, Google, or GitHub).
2. **Ask your main computer's Antigravity to pair**:
   ```text
   Help me connect my second computer to DuoShip and give me a short message I can paste to the AI on that computer.
   ```
3. **Pair your devices**: paste that message to the AI on your second computer. Exchange the pairing files between your devices using a private transfer such as Tailscale Taildrop. Keep the files out of the chat. Open **Devices** to confirm the second computer shows up **Online**.

### 3. Get One Unified Link for Your Phone & All Computers

Want one fixed bookmark to check progress, drag comparison sliders, and click **Approve & Ship** from your phone or any computer? Tell your main computer's Antigravity:

```text
Create a single private link for my DuoShip workbench that only my own devices can open from my phone or other computers.
```

It sets up a private encrypted link (accessible only to devices signed into your Tailscale account) so you can manage every task and paired machine from one URL.

If you have your own HTTPS server, you can host the DuoShip relay and sign in to the Workbench from any browser with a username and password. The setup guide covers Docker, systemd, Nginx and Caddy for both root and subpath deployments. [Self-hosting guide](docs/self-hosting.md)

<details>
<summary><strong>Developer Reference: Manual CLI & Zero-Config Demo</strong></summary>

#### Preview the Interactive Demo Immediately

```bash
git clone https://github.com/LatoAndroid/duoship.git
cd duoship
node bin/duoship.mjs ui --demo
```

Open `http://127.0.0.1:4600` to explore the 4-column board, multi-round timeline, 16:10 Before/After slider, and EN / 中文 toggle right away.

#### Manual Project Setup

```bash
node /path/to/duoship/bin/duoship.mjs install-skills --target all --with-mcp --project-root /path/to/your-project
cd /path/to/your-project
node /path/to/duoship/bin/duoship.mjs doctor
node /path/to/duoship/bin/duoship.mjs init --executor codex
node /path/to/duoship/bin/duoship.mjs ui --port 4600
```

#### Manual Peer Node & Private HTTPS Serve

```bash
# On the second machine (run inside a logged-in desktop session for GUI testing)
node /path/to/duoship/bin/duoship.mjs node init --name qa-peer --bind-host 0.0.0.0 --port 4590 --tags macos,qa
node /path/to/duoship/bin/duoship.mjs node start --host 0.0.0.0 --port 4590 --project-root /path/to/your-project

# On the main machine: private HTTPS link visible only to your Tailscale account (never use public funnel)
tailscale serve --bg http://127.0.0.1:4600
```

</details>

---

## How Multi-Device Sync Works Behind the Scenes

- **Code & task cards stay clean via Git**: every feature runs in an isolated branch/worktree and every task is a single Markdown file—zero main-branch clutter.
- **Background execution without window collisions**: remote computers queue tasks one at a time and automatically send screenshots and recordings back to your main computer—so reports remain viewable even after the other computer sleeps or shuts down.

---

## Built-in Skills

DuoShip keeps its skill footprint minimal and unopinionated—only the 3 workflow protocols needed for the dual-agent loop (your own coding/design skills continue working natively in Antigravity and Codex):

| Skill | Role | Purpose |
| :--- | :--- | :--- |
| [`duoship-setup`](./skills/duoship-setup/SKILL.md) | Orchestrator | Detects single/polyrepo layout, test scripts, Codex CLI, and local VMs (UTM / VMware / Parallels / Docker), then generates `.duoship/` configs safely. |
| [`duoship-orchestrator`](./skills/duoship-orchestrator/SKILL.md) | Orchestrator | Runs the full loop: Board Card → Hard Contract → Worktree → Codex Execution & `[CHALLENGE]` Arbitration → Independent Fresh-Eyes Diff Review (max 2 rounds) → Risk-Based QA → Commit-Bound Landing. |
| [`duoship-qa-runner`](./skills/duoship-qa-runner/SKILL.md) | QA Runner | Checks out `task/<id>`, drives Playwright or native hosts/VMs, enforces no-fake-pass assertions, captures PNG + 3–8s WebM/GIF evidence, and writes [`run-result.json` v1](./docs/schemas/run-result.schema.json). |

---

## Documentation & Runnable Demo

- [NoteCraft Studio Demo App](./examples/notecraft-demo/README.md) — standalone zero-dependency app with a reproducible Dark Mode PDF contrast bug to test DuoShip end-to-end
- [Configuration & Model Reference](./docs/configuration.md) ([简体中文](./docs/configuration.zh-CN.md))
- [Primary Stack & Custom CLI Adapter Guide](./docs/adapters.md)
- [QA `run-result.json` v1 Schema](./docs/schemas/run-result.schema.json)

## License

[MIT](./LICENSE)
