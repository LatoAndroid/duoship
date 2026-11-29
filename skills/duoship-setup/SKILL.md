---
name: duoship-setup
description: >-
  Zero-code Agent-First setup for DuoShip. Automatically inspects the current
  project (single-repo or polyrepo), detects Node, Git, Codex CLI and local VM
  runtimes (UTM, VMware Fusion, Parallels, Docker), configures .duoship/ and
  MCP, guides one-paste multi-device pairing between Antigravity/Codex agents,
  and sets up local, direct LAN, Tailscale, or self-hosted relay connectivity.
  Use when the user asks to "set up DuoShip", "configure DuoShip", "connect
  another computer/Mac Mini/Windows PC", or "create a unified DuoShip link".
---

# DuoShip Zero-Code Agent-First Setup Skill

Use this skill so **both developers and non-technical users** can set up DuoShip on one computer, connect additional machines (Mac Mini, Windows PC, Linux VM), and get **one unified private management URL** without manually editing JSON files.

## Plain-Language Rule (Critical for Ordinary Users)

- **Never overwhelm the user with networking or config jargon.** Do NOT dump subnet masks, routing tables, `utun` interfaces, HTTP 401 codes, `mesh.json` paths, or Bearer token internals in user-facing explanations unless the user explicitly asks to debug them.
- Use `duoship mode show` to check the machine’s current mode. Keep an existing setup unless the user requests a switch. For new setup, choose the mode that fits the user’s devices and hosting preference.

## Safety Guardrails (Mandatory)

- **Backup before editing global configs**: never overwrite `~/.gemini/config/mcp_config.json` or `~/.codex/` without a timestamped backup.
- **Keep secrets out of Git**: Bearer tokens and `~/.duoship/mesh.json` live ONLY in the user's home directory (`chmod 600` on Unix). Never write tokens, private IPs, or credentials into `.duoship/`, code, or Markdown files.
- **Private links only**: when setting up a unified remote URL via Tailscale, ALWAYS use private tailnet **`tailscale serve`**—NEVER expose the workbench to the public internet with `tailscale funnel`.
- **Ask before system-wide side effects**: confirm before installing missing runtimes, registering OS startup services, or modifying user VMs.

---

## Local Mode

When the user asks to set up DuoShip on their current machine:

1. **Detect environment**:
   - Locate Node `>= 20`, Git, Codex CLI, and any local VMs.
   - Detect whether the target workspace is **single-repo** or **polyrepo**, plus its existing build/test scripts.
2. **Generate project config**:
   - Run `node <duoship>/bin/duoship.mjs init --executor codex` (or create `.duoship/project.json`, `.duoship/qa-matrix.json`, and 2–4 concise `.duoship/qa-cases/*.md` cards tailored to the repo).
   - Protect `main`, `master`, and any active release/trunk branch in `protectedBranches`; keep `maxReviewRounds: 2` and Codex defaults (`xhigh` coding / `high` QA, blank `model` tracking latest CLI default).
3. **Wire Skills & MCP automatically**:
   - Run `node <duoship>/bin/duoship.mjs install-skills --target all --with-mcp --project-root <projectRoot>`.
4. **Start the Workbench & verify**:
   - Save `duoship mode set local`. Start `duoship ui --port 4600 --project-root <projectRoot>` and give the user the local link `http://127.0.0.1:4600`.
   - Ask in one short line whether they also want to **connect a second computer** or **create a unified cross-device HTTPS link**.

---

## Direct LAN and Tailscale Modes

When a user wants to connect another computer (e.g. Mac Mini, Windows desktop, Linux VM) without manually editing `~/.duoship/mesh.json`:

### On the Primary Machine (Controller)
1. Use `lan` for devices on one trusted LAN, or `tailscale` for devices on one private Tailscale network. If the chosen network is unavailable, help the user connect to that network and retry. Use the same mode on both machines.
2. Reuse an existing Peer Node when available. Otherwise, initialize and start it on the private address that the other device can reach:
   - `duoship node init --mode <lan|tailscale> --name <self-name> --project-root <projectRoot>`
   - `duoship node start --mode <lan|tailscale> --project-root <projectRoot>`
   - Suppress `node init` output when running it through an agent tool because it prints the node credential.
3. Give the user **ONE copy-paste paragraph** to send to the second machine's Agent (Antigravity / Codex). That prompt MUST instruct the peer Agent to:
   - Clone/pull `https://github.com/LatoAndroid/duoship.git` into `~/duoship`
   - Verify Node `>= 20`, Git, Codex CLI, and run `install-skills --target all --with-mcp`
   - Reuse its running Peer Node, or initialize and start it on its own private address with the commands above.
   - Probe `curl -s -o /dev/null -w "%{http_code}" http://<primary-ip>:4590/health` (expecting `401` to confirm network & firewall reachability)
   - Exchange only the two devices’ own peer entries using an existing private transfer such as SCP or, in Tailscale mode, Taildrop. Report the device name and connection status in chat. Keep the token and peer JSON out of chat, command output, and Git.
4. When the transferred peer entry arrives:
   - Merge it into `modes.lan.peers` or `modes.tailscale.peers` in `~/.duoship/mesh.json` (`chmod 600`). Preserve the remaining settings and remove the temporary transfer copy.
   - Run `duoship mode set <mode>` on the controller and restart the Workbench. For an existing legacy setup, copy the old peer entries to the appropriate mode before switching.
   - Verify connectivity via `duoship_agent_nodes` (or `/api/nodes`) and confirm the new device shows **Online** in the Workbench's **Devices** tab.

---

## Optional Browser Link in Tailscale Mode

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

## Self-Hosted Relay Mode

Use relay mode when the user wants to connect through their own HTTPS server. Follow the [self-hosting guide](../../docs/self-hosting.md) for root and subpath reverse proxy configuration. Use the same HTTPS URL on every machine.

1. Initialize the server with `duoship relay init`, start the shared Relay Hub with `duoship relay start`, and sign in at the HTTPS URL. The Hub hosts the board and stays available while the devices are offline.
2. In **Devices → Add device**, create a single-use invite for each computer. A relay host or joined computer can also run `duoship relay invite <id> --tags <a,b>`. Run the generated `duoship join --relay <url> --code <code> --project-root <dir>` privately on that computer. Join saves its credential and installs or replaces startup at sign-in. Use `--no-service` when the user chooses manual startup.
3. For trusted QA/VM worker devices that need `git fetch`, loopback tests, OS installers, or VM control (`vmrun` / `utmctl` / SSH), pass `--sandbox danger-full-access` on `duoship join` or `duoship service install --role node --mode relay --sandbox danger-full-access`. Verify `defaultSandbox` and `aiClis.codex.available` in `duoship_agent_nodes` (and for nested dependency dirs like `runtime/node_modules`, list them in `.duoship/project.json` under `repos[].worktreeLinks`).

Verify the device is online, can read the shared project and can dispatch or receive a job. Read the device card and `duoship service status` if it stays offline. Use `duoship hub import` to migrate an existing board and match the Hub project ID across checkouts. The explicit `--proxy-bridge` server option keeps the legacy one-host proxy available.
