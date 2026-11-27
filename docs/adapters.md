# Adapter Support Policy & Extension Guide

DuoShip follows an **honest verification policy**: we only ship built-in adapters that have been dogfooded end-to-end against real CLI binaries.

## Current Verified Support Matrix

| Layer | Status | Details |
| --- | --- | --- |
| **Antigravity** (Orchestrator & Independent Subagent Reviewer) | **Tier-1 Verified** | Connects via standard MCP stdio (`duoship mcp`) + built-in Skills (`duoship-setup`, `duoship-orchestrator`). Host controls its own model selection cleanly. |
| **Codex CLI** (`codex` Executor & QA Runner) | **Tier-1 Verified** | Dogfooded on real `codex-cli` (`codex exec` / `codex exec resume`, `--skip-git-repo-check`, `--model`, `-c model_reasoning_effort`, JSON event stream & `--output-last-message`). |
| **Custom CLI Template** (`custom`) | **Tier-1 Interface** | Declare any command template in `.duoship/project.json -> adapters` with `{cwd}`, `{sandbox}`, `{model}`, `{reasoning_effort}`, `{session_id}`, `{prompt_file}`, `{output_file}`. |
| **Claude Code / Gemini CLI / OpenCode** | **Community / PRs Welcome** | Not bundled as unverified defaults yet. Use `custom` today or contribute a verified adapter via PR using the checklist below. |

---

## Option 1: Plug In Any CLI Immediately via `.duoship/project.json`

```json
{
  "adapters": {
    "my-agent": {
      "command": "/usr/local/bin/my-agent",
      "args": ["run", "--cwd", "{cwd}", "--model", "{model}", "--output", "{output_file}"],
      "resumeArgs": ["resume", "{session_id}", "--model", "{model}", "--output", "{output_file}"],
      "stdin": true,
      "readsOutputFile": true
    }
  }
}
```

Then assign it to any role:
```bash
duoship models set executor --adapter my-agent --model my-latest-model
```

## Option 2: Programmatic Registration (`registerAdapter`)

For contributors adding a new built-in adapter to `src/core/adapters.mjs`:

```js
import { registerAdapter } from "../src/core/adapters.mjs";

registerAdapter("my-cli", ({ cwd, sandbox, model, reasoningEffort, sessionId, resume, outputFile }) => ({
  adapter: "my-cli",
  bin: "my-cli",
  args: [/* verified CLI flags */],
  useStdin: true,
  readsOutputFile: false,
  env: {},
}));
```

## PR Verification Checklist for New Built-in Adapters

Before promoting any CLI (e.g., Claude Code, Gemini CLI, OpenCode) to Tier-1 built-in:
1. Real binary fresh execution test in a polyrepo worktree root (non-Git parent folder).
2. Real multi-turn session capture (`extractSessionIdFromEvent`) + `resume` test (`[CHALLENGE]` -> `duoship_agent_reply`).
3. Real `--model` override test against the live CLI binary.
4. Graceful cancellation test (process tree cleanup on macOS/Linux & Windows).
5. Unit test coverage added to `test/duoship.test.mjs`.
