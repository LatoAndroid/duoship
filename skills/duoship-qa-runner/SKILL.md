---
name: duoship-qa-runner
description: >-
  Evidence-based QA execution protocol for DuoShip executor agents running on
  local machines, remote peer hosts, or VMs (UTM, VMware Fusion, Parallels,
  Docker, etc.). Enforces Git task branch checkout, scoped case execution,
  real screenshot + interactive GIF/WebM evidence capture, strict no-fake-pass
  verification, and standard run-result.json v1 output.
---

# DuoShip Evidence-Based QA Runner Skill

Follow this protocol whenever dispatched to run QA for a DuoShip task on a local machine, remote host, or virtual machine.

## Core Rules (No Ad-Hoc Testing, No Fake Passes)

1. **Git Source of Truth**: fetch `origin` and check out the exact `task/<taskId>` branch (or build/install the target artifact built from that commit). Always restore the previous branch when finished.
2. **Never Write Throwaway 200KB Monolithic Scripts**: reuse the repository's existing test/verification commands and Playwright/host helpers. Keep new test harnesses small and modular.
3. **Protect User Sessions**: use isolated test profiles / `userData` directories. Never overwrite, log out, or rotate the developer's daily client login session (`auth-state.json` or equivalent).
4. **Evidence Over Claims**: a case CANNOT be marked `pass` merely because a process started without crashing. Every functional or UI case must include concrete assertions AND visual evidence (PNG screenshot + short 3–8s GIF/WebM for key interactions).

## VM Handling (Runtime-Agnostic)

Use whichever VM tool the host provides—do NOT assume one vendor:
- **UTM (macOS)**: `utmctl status <vm>`, `utmctl start <vm>`, `utmctl ip-address <vm>`, `utmctl exec <vm> -- ...`, `utmctl stop <vm>`. Prefer a pre-test cleanup script or clean template clone (`utmctl clone`).
- **VMware Fusion / Workstation**: `vmrun revertToSnapshot <vmx> <snapshot>` (when clean state requested), `vmrun start <vmx>`, run guest commands via SSH/`vmrun runProgramInGuest`, then collect artifacts.
- **Parallels**: `prlctl status / start / exec / stop`.
- **Native Windows Host**: run inside the logged-in interactive desktop session (Session 1) so GUI/native desktop automation has full window & accessibility access.

## Mandatory Output Contract (`run-result.json` v1)

Save all artifacts for this target into `<projectRoot>/.duoship/artifacts/<taskId>/<targetId>/`:

1. Screenshots: clear PNG files (e.g., `01-launch.png`, `02-dark-pdf-preview.png`, `03-quick-search.png`).
2. Interactive recordings (for key animations, window layering, hover/click flows): 3–8 second lightweight **GIF or WebM** (e.g., via Playwright video or `ffmpeg -i input.mp4 -vf "fps=10,scale=960:-1:flags=lanczos" output.gif`).
3. Structured result file `run-result.json`:
   ```json
   {
     "schemaVersion": 1,
     "taskId": "20261126-dark-pdf-export",
     "targetId": "win-desktop",
     "targetLabel": "Windows 11 Desktop",
     "os": "win32",
     "arch": "x64",
     "hostApp": "NoteCraft Desktop 2.1",
     "commit": "abc1234",
     "branch": "task/20261126-dark-pdf-export",
     "runnerAdapter": "codex",
     "status": "pass",
     "summary": "All 3 targeted cases passed on Windows 11 Desktop.",
     "cases": [
       {
         "id": "pdf-dark-export",
         "title": "Dark Mode PDF Header Contrast",
         "status": "pass",
         "durationMs": 6400,
         "assertions": [
           "Exported PDF header contrast ratio >= 7.0:1 under Dark Theme",
           "No clipped margins at 150% Windows DPI scaling"
         ],
         "screenshots": [
           { "path": "01-dark-pdf-preview.png", "label": "Exported PDF preview at 150% DPI" }
         ],
         "gifs": [
           { "path": "01-export-flow.gif", "label": "Click Export PDF & inspect preview" }
         ],
         "error": "",
         "logExcerpt": ""
       }
     ]
   }
   ```
4. If the target is running locally on the controller, call `duoship qa ingest <path/to/run-result.json>` (or let the orchestrator pull it over the Peer Mesh).
