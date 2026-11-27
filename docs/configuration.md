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

## 3. Symmetric Peer Mesh (`~/.duoship/mesh.json`)

Stored strictly in your home directory (`chmod 600`), never committed to Git:

```json
{
  "self": "dev-mac",
  "peers": {
    "dev-mac": {
      "url": "http://100.x.x.1:4590",
      "token": "<64-char-random-token>",
      "defaultAdapter": "codex",
      "tags": ["macos", "arm64", "utm"]
    },
    "qa-win": {
      "url": "http://100.x.x.2:4590",
      "token": "<64-char-random-token>",
      "defaultAdapter": "codex",
      "tags": ["windows", "x64", "desktop"]
    }
  }
}
```
