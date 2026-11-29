# Primary Agent Stack & Custom CLI Adapter Guide

DuoShip is designed primarily around **Antigravity + OpenAI Codex CLI**, while keeping an open adapter layer so teams can wire in any other coding CLI without modifying core code.

## Built-in Stack & Extension Points

| Layer | Role in DuoShip | Details |
| :--- | :--- | :--- |
| **Antigravity** | Orchestrator & Independent Subagent Reviewer | Connects via standard MCP stdio (`duoship mcp`) + built-in Skills (`duoship-setup`, `duoship-orchestrator`). Handles product scoping, invariants, worktree routing, and clean-context Fresh-Eyes diff review. |
| **Codex CLI** (`codex`) | Coding Executor, Visual QA & Peer Chat | Runs autonomously in isolated Git worktrees (`codex exec` / `codex exec resume`, `--model`, `-c model_reasoning_effort`, JSON event streaming & `--output-last-message`), plus Playwright/native QA via `duoship-qa-runner`. |
| **Claude Code** (`claude`) | Coding Executor & Cross-Machine Peer Chat | Built-in headless adapter (`claude -p --output-format stream-json --verbose --permission-mode ...` + `--resume <sessionId>`). |
| **Gemini CLI** (`gemini`) | Coding Executor & Cross-Machine Peer Chat | Built-in headless adapter (`gemini --output-format stream-json --approval-mode ...` + `--resume <sessionId>`). |
| **Auto-Detect** (`auto`) | Cross-Machine Peer Chat (`duoship_peer_chat`) | Automatically picks the target device's available CLI (`codex` → `claude` → `gemini`). |
| **Custom CLI Template** (`custom`) | Any External CLI | Declare any command template in `.duoship/project.json -> adapters` with `{cwd}`, `{sandbox}`, `{model}`, `{reasoning_effort}`, `{session_id}`, `{prompt_file}`, `{output_file}`. |
| **Programmatic Hook** (`registerAdapter`) | Community Adapters | Register custom built-in adapters cleanly in `src/core/adapters.mjs`. |

---

## Option 1: Plug In Any CLI via `.duoship/project.json`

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

For contributors adding a new adapter to `src/core/adapters.mjs`:

```js
import { registerAdapter } from "../src/core/adapters.mjs";

registerAdapter("my-cli", ({ cwd, sandbox, model, reasoningEffort, sessionId, resume, outputFile }) => ({
  adapter: "my-cli",
  bin: "my-cli",
  args: [/* CLI flags */],
  useStdin: true,
  readsOutputFile: false,
  env: {},
}));
```

## Checklist for Contributing a New Built-in Adapter PR

1. Real binary execution in both single-repo and polyrepo worktree roots (non-Git parent folder).
2. Multi-turn session capture (`extractSessionIdFromEvent`) and `resume` handling (`[CHALLENGE]` → `duoship_agent_reply`).
3. Explicit `--model` and reasoning effort override support.
4. Clean process-tree cancellation on macOS/Linux and Windows.
5. Unit test coverage added to `test/duoship.test.mjs`.
