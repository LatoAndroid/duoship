# NoteCraft Studio — Runnable Open-Source Demo for DuoShip

A minimal, zero-dependency Node.js web app built to demonstrate **DuoShip's complete dual-agent workflow** (Antigravity Orchestrator + Codex Executor + Independent Fresh-Eyes Review + Visual Before/After QA Matrix).

## Intentional Reproducible Bug

`src/export-theme.mjs` currently returns pale gray tokens (`#cbd5e1` / `#e2e8f0`) on white PDF paper (`#ffffff`) when the user enables **Dark Mode**, producing a `1.6:1` contrast failure.

## Try It Locally (2 Minutes)

```bash
# 1. Copy this demo into a standalone Git repository
cp -R examples/notecraft-demo /tmp/notecraft-demo
cd /tmp/notecraft-demo
git init -b main && git add . && git commit -m "chore: initial notecraft demo"

# 2. See the failing test & visual bug
npm test    # fails: Dark mode exported PDF header contrast too low (1.6:1)
npm start   # open http://127.0.0.1:4700 to see the pale header in Dark Mode

# 3. Launch DuoShip Workbench on this real project
node /path/to/duoship/bin/duoship.mjs ui --port 4600
```

Then ask Antigravity (with DuoShip MCP & `duoship-orchestrator` Skill) to pick up a task to fix the Dark Mode PDF export contrast bug — watch Codex fix it inside an isolated Git worktree, Antigravity independently review the real `git diff`, and DuoShip render the real Before/After visual comparison!
