# DuoShip Manual Configuration Guide

DuoShip is intentionally file-driven so both humans and AI agents can inspect or edit every setting cleanly.

## 1. Project Config (`.duoship/project.json`)

```json
{
  "version": 1,
  "name": "notecraft",
  "mode": "single",
  "branchStrategy": "trunk-tag",
  "protectedBranches": ["main", "master", "develop"],
  "maxReviewRounds": 2,
  "defaultLandingMode": "review-first",
  "agents": {
    "orchestrator": "antigravity",
    "executor": "codex",
    "reviewer": "antigravity-subagent",
    "qaRunner": "codex"
  },
  "agentProfiles": {
    "orchestrator": { "adapter": "antigravity", "model": "", "reasoningEffort": "" },
    "executor": { "adapter": "codex", "model": "", "reasoningEffort": "xhigh" },
    "reviewer": { "adapter": "antigravity-subagent", "model": "", "reasoningEffort": "" },
    "qaRunner": { "adapter": "codex", "model": "", "reasoningEffort": "high" }
  },
  "modelCatalog": {
    "codex": ["gpt-6.2-sol", "gpt-5.4", "gpt-5.3-codex"]
  },
  "adapters": {
    "my-custom-cli": {
      "command": "/usr/local/bin/my-agent",
      "args": ["run", "--cwd", "{cwd}", "--model", "{model}", "--output", "{output_file}"],
      "resumeArgs": ["resume", "{session_id}", "--model", "{model}", "--output", "{output_file}"],
      "stdin": true,
      "readsOutputFile": true
    }
  },
  "repos": [
    { "id": "notecraft", "path": ".", "aliases": ["root"], "verifyCommands": ["npm test"] }
  ],
  "sharedLinks": ["README.md"],
  "sensitivePatterns": ["auth-state.json", ".env", "node-token", "mesh.json"]
}
```

### Managing Models per Role & per Task

- **Latest Default by Default**: leaving `model: ""` tells Codex CLI to automatically use your latest configured CLI default (`~/.codex/config.toml`), so DuoShip never locks you onto an outdated model. Default reasoning effort uses `xhigh` for complex coding (`executor`) and `high` for visual QA (`qaRunner`), adjustable anytime from the auto-saving topbar model pill.
- **Explicit Override via CLI or Web UI**:
  ```bash
  duoship models list
  duoship models set executor --adapter codex --model gpt-6.2-sol --effort xhigh
  duoship models set qaRunner --adapter codex --effort high
  ```
- **Host-Managed Roles**: `orchestrator` (`antigravity`) and `reviewer` (`antigravity-subagent`) inherit the flagship model selected directly in Antigravity. If you want a CLI reviewer instead, set `reviewer` to `codex` or a `custom` adapter.
- **Timeline Updates via CLI**:
  ```bash
  duoship timeline append --task <id> --phase review --status passed --title "Independent Review" --summary "0 P0/P1 findings"
  ```
- **Want to plug in another CLI?** See [Primary Stack & Custom CLI Adapter Guide](./adapters.md).

## 2. QA Matrix & Risk Routing (`.duoship/qa-matrix.json`)

- **`targets`**: declare local hosts, remote peer machines, and optional VMs (`kind: "host" | "vm"`).
- **`suites`**: point to concise Markdown case cards in `.duoship/qa-cases/*.md`.
- **`routingRules`**: map changed file path patterns to recommended QA levels (`L0`, `L1`, `L2`, `L3`), targets, and suites.

## 3. Connection Modes (`~/.duoship/mesh.json`)

Run `duoship mode show` to see the active mode and `duoship mode set <mode>` to save a choice. Restart the Workbench after switching. For one run, `duoship ui --mode <mode>` takes precedence over `DUOSHIP_CONNECTION_MODE`, which takes precedence over the file. `duoship ui --relay <url>` and `duoship ui --relay-config [<file>]` select relay mode.

| Mode | How devices connect |
| --- | --- |
| `local` | Run jobs and QA on this computer. |
| `lan` | Connect directly to devices on a trusted LAN. The controller uses `modes.lan.peers`. |
| `tailscale` | Connect directly to devices on the same Tailscale network. The controller uses `modes.tailscale.peers`. For a private browser link, run `tailscale serve --bg http://127.0.0.1:4600` on the controller. |
| `relay` | Host the shared Workbench on your HTTPS server. Start the Hub, then invite each computer with `duoship join`. Devices connect outbound and start automatically at sign-in. See the [self-hosting setup](self-hosting.md). |

In relay mode, MCP, `duoship task` and `duoship timeline` share the Hub board. The project ID comes from `.duoship/project.json` or the folder name. Set `DUOSHIP_HUB_PROJECT` to share a project across differently named checkouts, or pass `--project` to CLI board commands. Use `duoship service install|restart|stop|status` to manage automatic startup.

For a direct connection, run `duoship node init --mode lan --name qa-laptop` or `duoship node init --mode tailscale --name qa-laptop` on the peer. LAN detection uses IPv4 in `10/8`, `172.16/12` or `192.168/16`. Tailscale detection uses IPv4 in `100.64/10`. Initialization reports an error when the selected network has no matching address. Use `--bind-host <ip>` to set an address explicitly. Run `duoship node start --mode <mode>` in the peer’s project folder, or use the generated startup script.

Add the peer entry under its mode on the controller. Keep `mesh.json` private (mode `0600` on Unix) and exchange entries through a private channel. Switching modes preserves saved entries.

```json
{
  "self": "dev-mac",
  "mode": "lan",
  "modes": {
    "lan": {
      "peers": {
        "qa-laptop": { "url": "http://192.168.1.40:4590", "token": "<node token>", "tags": ["qa"] }
      }
    },
    "tailscale": {
      "peers": {
        "qa-laptop": { "url": "http://100.64.1.40:4590", "token": "<node token>", "tags": ["qa"] }
      }
    }
  }
}
```

Existing configurations with top-level `peers` stay in legacy mode until you save a mode or apply an override. Legacy `node init --bind-host 0.0.0.0` still prefers a Tailscale-range address, then a LAN address. To migrate, copy each peer entry to the matching mode and select that mode.

## 4. Project Folders and Artifact Tasks

The registry lives in `~/.duoship/projects.json` (or `$DUOSHIP_HOME/projects.json`). Use the top-bar switcher to add or switch folders. If you enable automatic setup, DuoShip writes a minimal `.duoship/project.json` for the folder. Removing a registry entry leaves its files in place.

```bash
duoship project add ./studio --name "Content Studio"
duoship project list
duoship project use ./studio
duoship ui
```

Starting the UI with `--project-root <dir>` registers and selects that folder. The switcher changes the running server's project for all connected clients. `project use` selects the default for the next UI launch. For other project commands an explicit root or a project discovered from the current directory takes precedence. Use `project_root` on MCP calls to select a registered folder explicitly. The demo keeps its project list in memory.

### Register, Review, and Deliver

1. Create an **Artifact** task and place files in the task's artifact folder. The default is `.duoship/artifacts/<taskId>/deliverables`. A custom folder must be a project subfolder with no symlinks or internal repository metadata. Keep generated media out of Git.
2. Register the ordered items with `duoship_deliverables_register` or `POST /api/tasks/<id>/deliverables` using an `items` array. Set `kind` to `video`, `audio`, `image`, `copy`, or `markdown`. Give each item a unique `id`, and include a relative file `path` for media or inline `text` for copy. File-backed text can use a relative path. The registry computes hashes and byte counts for local files. See the [deliverables.json v1 schema](./schemas/deliverables.schema.json).
3. Review the current manifest and its files independently. Call `duoship_review_record` with the task ID, verdict, and inspected `manifestSha256`. Delivery recalculates file hashes and checks the passing verdict against the current manifest and revision round. If the deliverables change, register and review the revision before shipping.
4. Use the task sheet or `duoship_artifact_deliver` after approval. Select **Mark Shipped** to record delivery directly. Use a configured action to run a trusted local executable first. An explicit `skipReviewGate: true` skips the verdict check while retaining file integrity checks.

The UI serves registered assets at `/api/tasks/<id>/deliverables/file/<path>`, with `HEAD` and single byte ranges. Send `note`, optional `timecode` (such as `0:06`), and optional `itemId` to `POST /api/tasks/<id>/rework`.

### Delivery Actions

Add a map in the project's `.duoship/project.json`. Each entry names a local executable and an array of literal arguments. Each placeholder occupies one complete argument. The program runs from the project folder with shell expansion disabled. Use scripts from projects you trust.

```json
{
  "deliveryHooks": {
    "package": {
      "label": "Package & Ship",
      "labelZh": "打包并交付",
      "command": "node",
      "args": ["scripts/package-deliverables.mjs", "{artifactDir}", "{manifestPath}", "{taskId}"]
    }
  }
}
```

Select the action when creating the task or supply its ID to `POST /api/tasks/<id>/deliver`. A nonzero exit leaves the task open so you can fix the action and retry. A successful delivery records the final timeline stage and moves the task to Shipped.

### Capture on a Peer

On the peer, produce and register files for the same task ID and run the Peer Node with that project folder. Use a single filename per capture item on the peer. On the controller, create the artifact task, then run:

```bash
duoship deliverables pull --peer <peer> --task <id>
```

The command and `duoship_capture_pull` use the active connection mode, verify the manifest and declared files, and install the capture in the controller's artifact folder. The limits are 1 MiB for the manifest, 100 MiB per file, and 256 MiB per capture. Review the installed manifest before shipping. Capture runs independently of the Git QA branch workflow.

QA evidence streams over the same connection with a limit of 25 MiB per file.
