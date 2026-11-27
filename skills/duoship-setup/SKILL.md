---
name: duoship-setup
description: >-
  Zero-code Agent-First setup for DuoShip. Automatically inspects the current
  project (single-repo or polyrepo), detects Node, Git, Codex CLI and local VM
  runtimes (UTM, VMware Fusion, Parallels, Docker), configures .duoship/ and
  MCP, guides one-paste multi-device pairing between Antigravity/Codex agents,
  and sets up a single private unified HTTPS workbench link via Tailscale Serve.
  Use when the user asks to "set up DuoShip", "configure DuoShip", "connect
  another computer/Mac Mini/Windows PC", or "create a unified DuoShip link".
---

# DuoShip Zero-Code Agent-First Setup Skill

Use this skill so **both developers and non-technical users** can set up DuoShip on one computer, connect additional machines (Mac Mini, Windows PC, Linux VM), and get **one unified private management URL** without manually editing JSON files.

## Plain-Language Rule (Critical for Ordinary Users)

- **Never overwhelm the user with networking or config jargon.** Do NOT dump subnet masks, routing tables, `utun` interfaces, HTTP 401 codes, `mesh.json` paths, or Bearer token internals in user-facing explanations unless the user explicitly asks to debug them.
- **Do all detection and config writes silently yourself.** If the two computers are on different networks and Tailscale is not installed/signed in yet, simply say: *"Install Tailscale on both computers and sign in with the same account—tell me once you're signed in and I'll handle the rest."*
- **On macOS/Windows/Linux, offer to install Tailscale for the user** (`brew install --cask tailscale` on macOS, `winget install Tailscale.Tailscale` on Windows) so they only have to click **Sign in**.

## Safety Guardrails (Mandatory)

- **Backup before editing global configs**: never overwrite `~/.gemini/config/mcp_config.json` or `~/.codex/` without a timestamped backup.
- **Keep secrets out of Git**: Bearer tokens and `~/.duoship/mesh.json` live ONLY in the user's home directory (`chmod 600` on Unix). Never write tokens, private IPs, or credentials into `.duoship/`, code, or Markdown files.
- **Private links only**: when setting up a unified remote URL via Tailscale, ALWAYS use private tailnet **`tailscale serve`**—NEVER expose the workbench to the public internet with `tailscale funnel`.
- **Ask before system-wide side effects**: confirm before installing missing runtimes, registering OS startup services, or modifying user VMs.

---

## Mode A: Single-Machine Quick Setup (Default)

When the user asks to set up DuoShip on their current machine:

1. **Detect environment**:
   - Locate Node `>= 20` (prefer `22+`/`24+` via nvm/fnm if default `PATH` is older), Git, Codex CLI, and any local VMs (`duoship doctor --json`).
   - Detect whether the target workspace is **single-repo** or **polyrepo**, plus its existing build/test scripts.
2. **Generate project config**:
   - Run `node <duoship>/bin/duoship.mjs init --executor codex` (or create `.duoship/project.json`, `.duoship/qa-matrix.json`, and 2–4 concise `.duoship/qa-cases/*.md` cards tailored to the repo).
   - Protect `main`, `master`, and any active release/trunk branch in `protectedBranches`; keep `maxReviewRounds: 2` and Codex defaults (`xhigh` coding / `high` QA, blank `model` tracking latest CLI default).
3. **Wire Skills & MCP automatically**:
   - Run `node <duoship>/bin/duoship.mjs install-skills --target all --with-mcp --project-root <projectRoot>`.
4. **Start the Workbench & verify**:
   - Start `node <duoship>/bin/duoship.mjs ui --port 4600 --project-root <projectRoot>` and give the user the clickable local link `http://127.0.0.1:4600`.
   - Ask in one short line whether they also want to **connect a second computer** or **create a unified cross-device HTTPS link**.

---

## Mode B: Zero-Code Multi-Device Pairing (Agent-to-Agent Handoff)

When a user wants to connect another computer (e.g. Mac Mini, Windows desktop, Linux VM) without manually editing `~/.duoship/mesh.json`:

### On the Primary Machine (Controller)
1. Detect the best reachable private address: prefer `tailscale ip -4` if Tailscale is active, otherwise local LAN IP (`ipconfig getifaddr en0` on macOS, `ipconfig` on Windows, `hostname -I` on Linux).
2. Reuse an existing Peer Node when available. Otherwise, initialize and start it on the private address that the other device can reach:
   - `node <duoship>/bin/duoship.mjs node init --name <self-name> --bind-host <private-ip> --port 4590`
   - `node <duoship>/bin/duoship.mjs node start --host <private-ip> --port 4590 --project-root <projectRoot>`
   - Suppress `node init` output when running it through an agent tool because it prints the node credential.
3. Give the user **ONE copy-paste paragraph** to send to the second machine's Agent (Antigravity / Codex). That prompt MUST instruct the peer Agent to:
   - Clone/pull `https://github.com/LatoAndroid/duoship.git` into `~/duoship`
   - Verify Node `>= 20`, Git, Codex CLI, and run `install-skills --target all --with-mcp`
   - Reuse its running Peer Node, or initialize and start it on its own private address with the commands above.
   - Probe `curl -s -o /dev/null -w "%{http_code}" http://<primary-ip>:4590/health` (expecting `401` to confirm network & firewall reachability)
   - Exchange only the two devices' own peer entries using an existing private transfer such as Taildrop or SCP. Report the device name and connection status in chat. Keep the token and the peer JSON out of chat, command output, and Git.
4. When the transferred peer entry arrives:
   - Merge it into `~/.duoship/mesh.json` (`chmod 600`), preserve all other entries, and remove the temporary transfer copy after import.
   - Verify connectivity via `duoship_agent_nodes` (or `/api/nodes`) and confirm the new device shows **Online** in the Workbench's **Devices** tab.

---

## Mode C: One Unified Private Management Link (Phone, Tablet & All Computers)

When a user wants **one single fixed URL** to view all tasks, timelines, screenshots, and connected devices from their laptop, Mac Mini, Windows PC, or phone:

1. Ensure the local DuoShip Workbench is running on loopback (`127.0.0.1:4600` — never bind the unauthenticated workbench directly to `0.0.0.0` on an untrusted network).
2. Check if Tailscale is installed and signed in (`tailscale status`):
   - If not installed/logged in, give the user a 2-step plain-language link (`https://tailscale.com/download`, sign in with the same account on your devices) and wait for confirmation.
   - If active, run:
     ```bash
     tailscale serve --bg http://127.0.0.1:4600
     ```
3. Read the generated private HTTPS URL (`https://<hostname>.<tailnet>.ts.net`) from `tailscale serve status`, verify it returns HTTP 200, and hand the user that **single bookmarkable unified URL**.
   - Remind them in plain language: only devices signed into their own Tailscale account can open it, and it manages all paired DuoShip devices in one place.
