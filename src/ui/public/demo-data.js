/**
 * Self-contained realistic product demo for `duoship ui --demo` and GitHub Pages Live Demo.
 * Showcases "NoteCraft Studio" — a generic open-source cross-platform Notes & Whiteboard app
 * (Web, macOS, Windows, Linux VM) with zero private or personal information.
 */

function svgDataUri(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

const DEMO_SHOT_BASELINE = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#0f172a"/>
  <rect x="28" y="24" width="744" height="452" rx="14" fill="#1e293b" stroke="#334155" stroke-width="2"/>
  <rect x="28" y="24" width="744" height="44" rx="14" fill="#0f172a"/>
  <circle cx="54" cy="46" r="6" fill="#ef4444"/><circle cx="74" cy="46" r="6" fill="#f59e0b"/><circle cx="94" cy="46" r="6" fill="#22c55e"/>
  <text x="122" y="51" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="13" font-weight="600">NoteCraft Studio — Export Preview (Baseline v2.0)</text>
  <rect x="64" y="92" width="672" height="352" rx="10" fill="#ffffff"/>
  <rect x="64" y="92" width="672" height="60" rx="10" fill="#f8fafc"/>
  <text x="92" y="128" fill="#0f172a" font-family="system-ui,sans-serif" font-size="22" font-weight="700">Q4 Product Roadmap — NoteCraft</text>
  <text x="612" y="126" fill="#475569" font-family="system-ui,sans-serif" font-size="12">Page 1 of 4</text>
  <line x1="92" y1="152" x2="708" y2="152" stroke="#e2e8f0" stroke-width="1.5"/>
  <rect x="92" y="176" width="380" height="14" rx="5" fill="#cbd5e1"/>
  <rect x="92" y="204" width="560" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="92" y="226" width="510" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="92" y="264" width="286" height="144" rx="10" fill="#eff6ff" stroke="#bfdbfe"/>
  <text x="114" y="294" fill="#1d4ed8" font-family="system-ui,sans-serif" font-size="13" font-weight="700">Key Milestones</text>
  <rect x="114" y="312" width="210" height="10" rx="4" fill="#93c5fd"/>
  <rect x="114" y="334" width="180" height="10" rx="4" fill="#bfdbfe"/>
  <rect x="114" y="356" width="228" height="10" rx="4" fill="#bfdbfe"/>
  <rect x="400" y="264" width="308" height="144" rx="10" fill="#f0fdf4" stroke="#bbf7d0"/>
  <text x="422" y="294" fill="#15803d" font-family="system-ui,sans-serif" font-size="13" font-weight="700">Header Contrast: 14.8:1 (AAA)</text>
  <rect x="422" y="314" width="240" height="10" rx="4" fill="#86efac"/>
  <rect x="422" y="336" width="205" height="10" rx="4" fill="#bbf7d0"/>
</svg>
`);

const DEMO_SHOT_PASS = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#0f172a"/>
  <rect x="28" y="24" width="744" height="452" rx="14" fill="#1e293b" stroke="#22c55e" stroke-width="2"/>
  <rect x="28" y="24" width="744" height="44" rx="14" fill="#0f172a"/>
  <circle cx="54" cy="46" r="6" fill="#ef4444"/><circle cx="74" cy="46" r="6" fill="#f59e0b"/><circle cx="94" cy="46" r="6" fill="#22c55e"/>
  <text x="122" y="51" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="13" font-weight="600">NoteCraft Studio — Dark Mode PDF Export (Verified PASS)</text>
  <rect x="64" y="92" width="672" height="352" rx="10" fill="#ffffff"/>
  <rect x="64" y="92" width="672" height="60" rx="10" fill="#f8fafc"/>
  <text x="92" y="128" fill="#0f172a" font-family="system-ui,sans-serif" font-size="22" font-weight="700">Q4 Product Roadmap — NoteCraft</text>
  <text x="612" y="126" fill="#334155" font-family="system-ui,sans-serif" font-size="12">Page 1 of 4</text>
  <line x1="92" y1="152" x2="708" y2="152" stroke="#cbd5e1" stroke-width="1.5"/>
  <rect x="92" y="176" width="380" height="14" rx="5" fill="#cbd5e1"/>
  <rect x="92" y="204" width="560" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="92" y="226" width="510" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="92" y="264" width="286" height="144" rx="10" fill="#eff6ff" stroke="#bfdbfe"/>
  <text x="114" y="294" fill="#1d4ed8" font-family="system-ui,sans-serif" font-size="13" font-weight="700">Key Milestones</text>
  <rect x="114" y="312" width="210" height="10" rx="4" fill="#93c5fd"/>
  <rect x="114" y="334" width="180" height="10" rx="4" fill="#bfdbfe"/>
  <rect x="114" y="356" width="228" height="10" rx="4" fill="#bfdbfe"/>
  <rect x="400" y="264" width="308" height="144" rx="10" fill="#dcfce7" stroke="#22c55e" stroke-width="1.5"/>
  <text x="422" y="294" fill="#15803d" font-family="system-ui,sans-serif" font-size="13" font-weight="700">PASS · Contrast 15.1:1 · DPI 200%</text>
  <text x="422" y="320" fill="#166534" font-family="system-ui,sans-serif" font-size="12">Print stylesheet forced light ink cleanly.</text>
  <rect x="598" y="400" width="122" height="30" rx="15" fill="#16a34a"/>
  <text x="626" y="420" fill="#ffffff" font-family="system-ui,sans-serif" font-size="12" font-weight="700">VERIFIED</text>
</svg>
`);

const DEMO_SHOT_FAIL = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#0f172a"/>
  <rect x="28" y="24" width="744" height="452" rx="14" fill="#1e293b" stroke="#ef4444" stroke-width="2.5"/>
  <rect x="28" y="24" width="744" height="44" rx="14" fill="#0f172a"/>
  <circle cx="54" cy="46" r="6" fill="#ef4444"/><circle cx="74" cy="46" r="6" fill="#f59e0b"/><circle cx="94" cy="46" r="6" fill="#22c55e"/>
  <text x="122" y="51" fill="#fecaca" font-family="system-ui,sans-serif" font-size="13" font-weight="700">Windows 11 Desktop — Faded Header Text Detected (150% DPI)</text>
  <rect x="64" y="92" width="672" height="352" rx="10" fill="#ffffff"/>
  <rect x="64" y="92" width="672" height="60" rx="10" fill="#f8fafc"/>
  <text x="92" y="128" fill="#cbd5e1" font-family="system-ui,sans-serif" font-size="22" font-weight="700">Q4 Product Roadmap — NoteCraft</text>
  <text x="612" y="126" fill="#e2e8f0" font-family="system-ui,sans-serif" font-size="12">Page 1 of 4</text>
  <rect x="82" y="98" width="440" height="48" rx="8" fill="none" stroke="#ef4444" stroke-width="2.5" stroke-dasharray="7 5"/>
  <rect x="530" y="104" width="186" height="32" rx="6" fill="#fef2f2" stroke="#ef4444"/>
  <text x="544" y="124" fill="#b91c1c" font-family="system-ui,sans-serif" font-size="12" font-weight="700">Contrast 1.6:1 (&lt; 4.5:1)</text>
  <line x1="92" y1="152" x2="708" y2="152" stroke="#e2e8f0" stroke-width="1.5"/>
  <rect x="92" y="176" width="380" height="14" rx="5" fill="#cbd5e1"/>
  <rect x="92" y="204" width="560" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="92" y="264" width="616" height="144" rx="10" fill="#fef2f2" stroke="#fecaca"/>
  <text x="116" y="298" fill="#991b1b" font-family="system-ui,sans-serif" font-size="14" font-weight="700">Issue: Windows print webview inherited dark-theme variable --ink-header</text>
  <text x="116" y="324" fill="#b91c1c" font-family="system-ui,sans-serif" font-size="12">Header rendered in #cbd5e1 on white PDF paper when OS High-Contrast/Dark mode is active.</text>
</svg>
`);

const DEMO_INTERACTIVE_ANIM = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="460" viewBox="0 0 800 460">
  <rect width="800" height="460" fill="#0f172a"/>
  <rect x="30" y="26" width="740" height="408" rx="14" fill="#1e293b" stroke="#334155" stroke-width="2"/>
  <text x="56" y="64" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="15" font-weight="700">Interactive Recording — Dark Mode Toggle → Export PDF Preview</text>
  <rect x="56" y="88" width="688" height="316" rx="10" fill="#0b1220" stroke="#334155"/>
  <rect x="86" y="114" width="210" height="36" rx="8" fill="#2563eb">
  </rect>
  <text x="128" y="137" fill="#ffffff" font-family="system-ui,sans-serif" font-size="13" font-weight="700">Export as PDF</text>
  <rect x="86" y="170" width="628" height="10" rx="5" fill="#1e293b"/>
  <rect x="86" y="170" width="628" height="10" rx="5" fill="#22c55e">
  </rect>
  <rect x="86" y="200" width="628" height="178" rx="10" fill="#ffffff">
  </rect>
  <text x="112" y="242" fill="#0f172a" font-family="system-ui,sans-serif" font-size="19" font-weight="700">Q4 Product Roadmap — Crisp Light Print Ink</text>
  <rect x="112" y="264" width="460" height="12" rx="5" fill="#cbd5e1"/>
  <rect x="112" y="288" width="520" height="12" rx="5" fill="#e2e8f0"/>
  <rect x="112" y="320" width="210" height="34" rx="8" fill="#dcfce7"/>
  <text x="130" y="342" fill="#15803d" font-family="system-ui,sans-serif" font-size="12" font-weight="700">Contrast check: 15.1:1 OK</text>
  <circle cx="192" cy="132" r="10" fill="#facc15" opacity="0.9">
  </circle>
</svg>
`);

export function createDemoBundle() {
  const targets = [
    { id: "web-chrome", label: "Web (Chrome)", labelZh: "网页端 Chrome", os: "web", arch: "browser", peer: "dev-mac", defaultEnabled: true },
    { id: "mac-desktop", label: "macOS Desktop", labelZh: "macOS 桌面端", os: "darwin", arch: "arm64", peer: "dev-mac", defaultEnabled: true },
    { id: "win-desktop", label: "Windows 11 Desktop", labelZh: "Windows 11 桌面端", os: "win32", arch: "x64", peer: "qa-win", defaultEnabled: true },
    { id: "linux-vm", label: "Ubuntu Linux VM", labelZh: "Ubuntu Linux 虚拟机", os: "linux", arch: "x64", peer: "qa-linux", defaultEnabled: false },
  ];

  const project = {
    name: "NoteCraft Studio (Demo)",
    mode: "polyrepo",
    agents: {
      orchestrator: "antigravity",
      executor: "codex",
      reviewer: "antigravity-subagent",
      qaRunner: "codex",
    },
    agentProfiles: {
      orchestrator: { adapter: "antigravity", model: "", reasoningEffort: "" },
      executor: { adapter: "codex", model: "", reasoningEffort: "xhigh" },
      reviewer: { adapter: "antigravity-subagent", model: "", reasoningEffort: "" },
      qaRunner: { adapter: "codex", model: "", reasoningEffort: "high" },
    },
    modelCatalog: {
      codex: ["gpt-6.2-sol", "gpt-5.4", "gpt-5.3-codex"],
      custom: [],
    },
    repos: [
      { id: "web-app", path: "web-app" },
      { id: "desktop-shell", path: "desktop-shell" },
      { id: "export-engine", path: "export-engine" },
      { id: "sync-api", path: "sync-api" },
    ],
  };

  const detectedDefaults = {
    codex: { model: "gpt-6.2-sol", reasoningEffort: "high", source: "~/.codex/config.toml" },
  };

  const tasks = [
    {
      id: "20261126-dark-pdf-export",
      title: "修复深色模式下导出 PDF 页眉文字发灰看不清",
      titleEn: "Fix faded PDF header text when exporting in Dark Mode",
      plainSummary: "3 个平台验收通过，Windows 11 桌面端仍发现页眉对比度过低，附前后对比滑块图。",
      plainSummaryEn: "3 of 4 platforms passed; Windows 11 Desktop still has low-contrast header ink (compare slider attached).",
      status: "testing",
      priority: "high",
      repos: ["export-engine", "desktop-shell"],
      qaLevel: "L2",
      qaTargets: ["web-chrome", "mac-desktop", "win-desktop", "linux-vm"],
      executorAdapter: "codex",
      executorModel: "gpt-5.4",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 1,
      maxReviewRounds: 2,
      challengeActive: false,
      updatedAt: "2026-11-26T09:15:00Z",
      body: "## Objective\nEnsure exported PDF headers and footers always render in crisp dark ink on white paper even when the user enables Dark Mode.\n\n## Hard Invariants\n- Do not alter on-screen Dark Mode palette.\n- Maintain >= 7:1 WCAG AAA contrast on exported PDF headers at 100%–200% DPI.\n\n## Activity Log\n- [08:10] Antigravity Orchestrator scoped contract & isolated worktree (slot 1).\n- [08:26] Codex Executor (gpt-5.4 / high) added explicit `@media print` token overrides + unit tests.\n- [08:34] Antigravity Fresh-Eyes Reviewer Round 1: PASS (0 P0/P1).\n- [08:52] Cross-device QA completed: Web, macOS & Linux VM PASS; Windows 11 Desktop flagged faded header ink under OS Dark theme.",
    },
    {
      id: "20261126-offline-merge-banner",
      title: "断网重连后显示笔记同步冲突提醒条",
      titleEn: "Show sync conflict banner after reconnecting offline edits",
      plainSummary: "AI 在检查代码时发现原方案会误弹窗，主动提出了更轻量的优化方案等你确认。",
      plainSummaryEn: "The coding AI spotted an unnecessary popup in the original spec and proposed a cleaner alternative for your approval.",
      status: "needs_human",
      priority: "urgent",
      repos: ["web-app", "sync-api"],
      qaLevel: "L2",
      qaTargets: ["web-chrome", "mac-desktop"],
      executorAdapter: "codex",
      executorModel: "gpt-5.4",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 0,
      maxReviewRounds: 2,
      challengeActive: true,
      updatedAt: "2026-11-26T08:50:00Z",
      body: "## [CHALLENGE] Raised by Codex Executor (gpt-5.4 / high)\n- Conflict: `sync-api/src/crdt.ts:118` already auto-merges edits on different paragraphs cleanly.\n- Risk: Showing a blocking conflict banner on every offline reconnect will interrupt users unnecessarily.\n- Proposal: Only display the yellow banner when two edits collide on the exact same paragraph, and show a subtle green 'Synced' pill otherwise.\n\n## Activity Log\n- [08:50] Executor paused and raised [CHALLENGE] awaiting Antigravity orchestrator & human decision.",
    },
    {
      id: "20261126-quick-search-shortcuts",
      title: "全局快捷键 Cmd/Ctrl+K 快速搜笔记并高亮",
      titleEn: "Add global Cmd/Ctrl+K quick search with keyword highlighting",
      plainSummary: "功能代码已完成，正在由 Antigravity 独立审校子代理检查边缘情况与性能。",
      plainSummaryEn: "Implementation finished; an independent Antigravity Fresh-Eyes subagent is reviewing edge cases and keyboard navigation.",
      status: "review",
      priority: "medium",
      repos: ["web-app", "desktop-shell"],
      qaLevel: "L1",
      qaTargets: ["web-chrome", "mac-desktop"],
      executorAdapter: "codex",
      executorModel: "gpt-5.4",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 1,
      maxReviewRounds: 2,
      challengeActive: false,
      updatedAt: "2026-11-26T07:45:00Z",
      body: "## Objective\nLet users press Cmd/Ctrl+K anywhere in NoteCraft to search notes instantly with arrow-key navigation and matched phrase highlights.\n\n## Activity Log\n- [07:10] Codex Executor completed fuzzy index + shortcut listener.\n- [07:45] Independent Fresh-Eyes Review (antigravity-subagent) in progress.",
    },
    {
      id: "20261126-canvas-snap-grid",
      title: "白板卡片拖拽自动吸附网格与对齐参考线",
      titleEn: "Snap whiteboard cards to grid with smart alignment guides",
      plainSummary: "Codex 正在独立副本里编写拖拽吸附逻辑，不会影响你当前正在用的版本。",
      plainSummaryEn: "Codex is building magnetic alignment guides inside an isolated worktree without touching your main branch.",
      status: "coding",
      priority: "medium",
      repos: ["web-app"],
      qaLevel: "L1",
      qaTargets: ["web-chrome"],
      executorAdapter: "codex",
      executorModel: "gpt-5.3-codex",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 0,
      maxReviewRounds: 2,
      challengeActive: false,
      updatedAt: "2026-11-26T07:00:00Z",
      body: "## Objective\nSnap cards to 8px grid increments and display smart purple alignment guides when edges align with neighboring cards.",
    },
    {
      id: "20261126-voice-memo-card",
      title: "在笔记中插入语音便签并自动生成文字摘要",
      titleEn: "Insert voice memo cards with automatic text summary",
      plainSummary: "排队待办，随时可安排 AI 接手开发。",
      plainSummaryEn: "Queued in backlog — ready to assign whenever you want.",
      status: "backlog",
      priority: "low",
      repos: ["web-app", "sync-api"],
      qaLevel: "L2",
      qaTargets: ["web-chrome", "mac-desktop"],
      executorAdapter: "codex",
      executorModel: "",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 0,
      maxReviewRounds: 2,
      challengeActive: false,
      updatedAt: "2026-11-26T06:20:00Z",
      body: "## Objective\nAllow recording a short voice note inside any document and collapsing the transcript underneath.",
    },
    {
      id: "20261125-markdown-table-paste",
      title: "从表格软件直接粘贴自动转为 Markdown 表格",
      titleEn: "Auto-convert pasted spreadsheet cells into Markdown tables",
      plainSummary: "已通过全部检查并安全上线。",
      plainSummaryEn: "Passed all checks and merged cleanly.",
      status: "shipped",
      priority: "low",
      repos: ["web-app"],
      qaLevel: "L0",
      qaTargets: [],
      executorAdapter: "codex",
      executorModel: "",
      reviewerAdapter: "antigravity-subagent",
      reviewerModel: "",
      qaAdapter: "codex",
      qaModel: "",
      reviewRound: 1,
      maxReviewRounds: 2,
      challengeActive: false,
      updatedAt: "2026-11-25T19:10:00Z",
      body: "## Objective\nConvert TSV/HTML clipboard payloads into clean GFM tables with alignment preservation.\n\n## Activity Log\n- [19:10] Passed 28 unit tests & independent review; landed cleanly to main.",
    },
  ];

  const qaReports = {
    "20261126-dark-pdf-export": {
      taskId: "20261126-dark-pdf-export",
      summary: { pass: 8, fail: 1, blocked: 0, skipped: 1 },
      targets: [
        { id: "web-chrome", label: "Web (Chrome)", labelZh: "网页端 Chrome", os: "web", arch: "browser", status: "pass" },
        { id: "mac-desktop", label: "macOS Desktop", labelZh: "macOS 桌面端", os: "darwin", arch: "arm64", status: "pass" },
        { id: "linux-vm", label: "Ubuntu Linux VM", labelZh: "Ubuntu Linux 虚拟机", os: "linux", arch: "x64", status: "pass" },
        { id: "win-desktop", label: "Windows 11 Desktop", labelZh: "Windows 11 桌面端", os: "win32", arch: "x64", status: "fail" },
      ],
      cases: [
        { id: "pdf-dark-header", title: "深色模式导出 PDF 页眉清晰度 / Dark Mode PDF Header" },
        { id: "pdf-high-dpi", title: "高分屏缩放排版完整性 / 150%–200% DPI Layout" },
        { id: "export-speed", title: "导出进度条与大文档耗时 / Large Doc Export Flow" },
      ],
      cells: {
        "pdf-dark-header": {
          "web-chrome": {
            id: "pdf-dark-header",
            title: "Dark Mode PDF Header Contrast",
            plainStatus: "网页端导出正常，页眉文字清晰（对比度 15.1:1）。",
            plainStatusEn: "Web export passed — crisp header text on white paper (15.1:1 contrast).",
            status: "pass",
            durationMs: 3800,
            assertions: ["Header text rendered in #0f172a on white paper (15.1:1)", "On-screen dark editor remained unchanged"],
            screenshots: [{ path: DEMO_SHOT_PASS, label: "Chrome Dark Mode PDF preview", directUrl: true }],
            gifs: [{ path: DEMO_INTERACTIVE_ANIM, label: "Toggle Dark Mode & Export PDF", directUrl: true }],
            baselineUrl: DEMO_SHOT_BASELINE,
          },
          "mac-desktop": {
            id: "pdf-dark-header",
            title: "Dark Mode PDF Header Contrast",
            plainStatus: "macOS 桌面端导出清晰，Retina 200% 缩放无模糊。",
            plainStatusEn: "macOS Desktop export passed — sharp text at 200% Retina scaling.",
            status: "pass",
            durationMs: 4900,
            assertions: ["Header contrast 15.1:1 on Retina 2x display", "Zero Electron printToPDF warnings"],
            screenshots: [{ path: DEMO_SHOT_PASS, label: "macOS Desktop PDF preview", directUrl: true }],
            gifs: [{ path: DEMO_INTERACTIVE_ANIM, label: "macOS export preview animation", directUrl: true }],
            baselineUrl: DEMO_SHOT_BASELINE,
          },
          "linux-vm": {
            id: "pdf-dark-header",
            title: "Dark Mode PDF Header Contrast",
            plainStatus: "Ubuntu Linux 虚拟机导出清晰，字体回退正常。",
            plainStatusEn: "Ubuntu Linux VM export passed — clean contrast and CJK font fallback.",
            status: "pass",
            durationMs: 7400,
            assertions: ["Header contrast 14.9:1 on Ubuntu 24.04", "Embedded Noto Sans CJK fonts cleanly"],
            screenshots: [{ path: DEMO_SHOT_PASS, label: "Ubuntu VM PDF preview", directUrl: true }],
            gifs: [],
            baselineUrl: DEMO_SHOT_BASELINE,
          },
          "win-desktop": {
            id: "pdf-dark-header",
            title: "Dark Mode PDF Header Contrast",
            plainStatus: "发现问题：Windows 11 开启系统深色主题时，导出的 PDF 页眉文字变浅灰，几乎看不清。可拖动下方滑块对比修复前后的画面。",
            plainStatusEn: "Issue found: when Windows 11 OS Dark Mode is enabled, exported PDF header ink renders pale gray and is hard to read. Drag the slider below to compare Baseline vs Current.",
            status: "fail",
            durationMs: 6200,
            assertions: ["Export completed in 2.1s", "FAIL: Header contrast measured 1.6:1 (expected >= 4.5:1)"],
            screenshots: [{ path: DEMO_SHOT_FAIL, label: "Windows 11 faded header regression", directUrl: true }],
            gifs: [{ path: DEMO_INTERACTIVE_ANIM, label: "Windows 11 export capture", directUrl: true }],
            baselineUrl: DEMO_SHOT_BASELINE,
            error: "AssertionError: PDF header text computed color #cbd5e1 on #ffffff background (contrast 1.6:1 < 4.5:1 threshold).",
            logExcerpt: "[win-desktop] OS prefers-color-scheme: dark (150% DPI)\n[win-desktop] export-engine/print.css missing `color-scheme: light only` on WebView2 host\n[win-desktop] Captured 01-dark-pdf-preview.png & 01-export-flow.gif",
          },
        },
        "pdf-high-dpi": {
          "web-chrome": { id: "pdf-high-dpi", title: "150%–200% DPI Layout", status: "pass", durationMs: 2400, assertions: ["No cropped margins at 150% zoom"], screenshots: [{ path: DEMO_SHOT_PASS, label: "Chrome 150% zoom", directUrl: true }], gifs: [], baselineUrl: DEMO_SHOT_BASELINE },
          "mac-desktop": { id: "pdf-high-dpi", title: "150%–200% DPI Layout", status: "pass", durationMs: 3100, assertions: ["Retina 200% grid aligned"], screenshots: [{ path: DEMO_SHOT_PASS, label: "macOS Retina layout", directUrl: true }], gifs: [], baselineUrl: DEMO_SHOT_BASELINE },
          "linux-vm": { id: "pdf-high-dpi", title: "150%–200% DPI Layout", status: "pass", durationMs: 5200, assertions: ["125% fractional scaling clean"], screenshots: [{ path: DEMO_SHOT_PASS, label: "Ubuntu 125% layout", directUrl: true }], gifs: [], baselineUrl: DEMO_SHOT_BASELINE },
          "win-desktop": { id: "pdf-high-dpi", title: "150%–200% DPI Layout", status: "pass", durationMs: 4300, assertions: ["Margins and footer page numbers intact at 150% DPI"], screenshots: [{ path: DEMO_SHOT_PASS, label: "Windows 150% margins", directUrl: true }], gifs: [], baselineUrl: DEMO_SHOT_BASELINE },
        },
        "export-speed": {
          "web-chrome": { id: "export-speed", title: "Large Doc Export Flow", status: "pass", durationMs: 4100, assertions: ["40-page note exported in 2.4s"], screenshots: [], gifs: [{ path: DEMO_INTERACTIVE_ANIM, label: "Progress bar animation", directUrl: true }] },
          "mac-desktop": { id: "export-speed", title: "Large Doc Export Flow", status: "pass", durationMs: 3900, assertions: ["Zero UI freeze during export"], screenshots: [], gifs: [] },
          "linux-vm": { id: "export-speed", title: "Large Doc Export Flow", status: "skipped", durationMs: 0, assertions: ["Skipped in L2 focused run"], screenshots: [], gifs: [] },
          "win-desktop": { id: "export-speed", title: "Large Doc Export Flow", status: "pass", durationMs: 4600, assertions: ["Export dialog closed cleanly"], screenshots: [], gifs: [] },
        },
      },
    },
  };

  const pdfTask = tasks[0];
  const req = tasks.find(({ status }) => status === "shipped");
  const ready = {
    ...req, id: "20261126-export-approval", status: "needs_human", priority: "medium",
    title: "导出长笔记时保留页脚页码", titleEn: "Keep page numbers when exporting long notes",
    plainSummary: "三个设备已完成验收，可以核对导出效果。", plainSummaryEn: "Three devices passed the export checks.",
    body: "## Objective\nKeep page numbering visible across multi-page exports.",
  };
  tasks.push(ready);
  const exampleCell = qaReports[pdfTask.id].cells["pdf-dark-header"];
  const diffs = {
    [pdfTask.id]: { repos: [{ repoId: "export-engine", diff: "--- a/print.css\n+++ b/print.css\n@@ -1 +1 @@\n-.page-header { color: var(--ink); }\n+.page-header { color: #0f172a; }" }] },
  };

  for (const task of tasks) {
    if (task === pdfTask) continue;
    const deviceList = targets.slice(0, 3).map((target) => ({ ...target, status: "pass" }));
    const before = DEMO_SHOT_BASELINE;
    const after = task === ready ? DEMO_SHOT_PASS : svgDataUri(`
      <svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
        <rect width="800" height="500" fill="#e7edf5"/>
        <rect x="62" y="44" width="676" height="412" rx="12" fill="white" stroke="#bfcde0"/>
        <rect x="62" y="44" width="676" height="58" rx="12" fill="#192940"/>
        <text x="92" y="80" fill="white" font-family="system-ui" font-size="18">NoteCraft Studio</text>
        <text x="105" y="148" fill="#54657d" font-family="system-ui" font-size="14">DEMO PREVIEW / 演示预览</text>
        <text x="105" y="189" fill="#192940" font-family="system-ui" font-size="20">${task.titleEn.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</text>
        <rect x="105" y="228" width="540" height="54" rx="8" fill="#e9f2ed"/>
        <rect x="122" y="249" width="394" height="10" rx="5" fill="#8aaea0"/>
        <rect x="105" y="317" width="490" height="11" rx="5" fill="#dce4ef"/>
        <rect x="105" y="346" width="414" height="11" rx="5" fill="#e5eaf2"/>
      </svg>`);
    const checked = ["needs_human", "shipped"].includes(task.status) && !task.challengeActive;
    const status = checked ? "pass" : "skipped";
    qaReports[task.id] = {
      taskId: task.id,
      summary: { pass: checked ? deviceList.length : 0, fail: 0, blocked: 0 },
      targets: deviceList.map((item) => ({ ...item, status })),
      cases: [{ id: "preview", title: "Preview Comparison", titleZh: "画面对比" }],
      cells: {
        preview: Object.fromEntries(deviceList.map((target) => [target.id, {
          id: "preview", title: "Preview Comparison", titleZh: "画面对比", status,
          plainStatus: checked ? "页面内容和操作入口均已检查。" : "以下为演示样例，实际验收结果尚未记录。",
          plainStatusEn: checked ? "Page content and controls passed." : "Sample evidence. No test result has been recorded yet.",
          baselineUrl: before, screenshots: [{ path: after, label: "Preview", labelZh: "预览", directUrl: true }],
        }])),
      },
    };
  }

  const timelines = {};
  const past = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const sampleStage = (id, phase, status, summaryZh, summary, options = {}) => ({
    id, phase, status, summaryZh, summary,
    startedAt: past(options.start ?? 35), finishedAt: status === "running" ? "" : past((options.start ?? 35) - 3),
    actor: options.actor || "", actorZh: options.actorZh || "", model: options.model || "", round: options.round,
    verdict: options.verdict,
    events: (options.steps || []).map(([textZh, text], index) => ({ seq: index + 1, textZh, text })),
    media: options.media || [],
  });
  for (const task of tasks) {
    const rank = { backlog: 0, coding: 1, review: 2, testing: 3, needs_human: 4, shipped: 5 }[task.status];
    const stages = [sampleStage("scope", "plan", "passed", "已确认需求范围和验收条件。", "Scope and checks are defined.", {
      start: 61, actor: "Orchestrator", actorZh: "编排者",
      steps: [["确认目标设备。", "Chose the target devices."], ["记录改动边界。", "Recorded the change boundaries."]],
    })];
    if (rank >= 1) stages.push(sampleStage("coding-1", "coding", task.challengeActive ? "failed" : rank === 1 ? "running" : "passed",
      task.challengeActive ? "需要确认同步冲突提醒出现的时机。" : "已沿用户路径检查主要改动。",
      task.challengeActive ? "Need a decision on when to show sync conflicts." : "Checked the changed user flow.", {
        start: 49, actor: "Codex", model: task.executorModel, round: 1,
        steps: [["核对现有行为。", "Checked current behavior."], ["更新受影响的模块。", "Updated the affected module."],
          ["运行针对性测试。", "Ran targeted tests."], ["记录过程截图。", "Recorded a milestone screenshot."]],
        media: rank > 1 ? [{ url: qaReports[task.id].cells[task === pdfTask ? "pdf-dark-header" : "preview"]["web-chrome"].screenshots[0].path,
          labelZh: "实现预览", label: "Implementation preview" }] : [],
      }));
    if (rank >= 2 && !task.challengeActive) stages.push(sampleStage("review-1", "review", rank === 2 ? "running" : task === ready ? "failed" : "passed",
      task === ready ? "页脚在长文档中跨页时被裁切。" : "独立检查了改动与回归范围。",
      task === ready ? "Found clipped page footers in long documents." : "Checked the change and regression scope.", {
        start: 36, actor: "Independent reviewer", actorZh: "独立审查员", round: 1,
        verdict: rank === 2 ? undefined : task === ready ? "REWORK" : "PASS",
        steps: [["核对异常输入和键盘路径。", "Checked edge cases and keyboard navigation."]],
      }));
    if (task === ready) stages.push(
      sampleStage("coding-2", "coding", "passed", "修复跨页裁切，并补测长笔记。", "Fixed clipping and checked long notes.", {
        start: 27, actor: "Codex", model: task.executorModel, round: 2,
        steps: [["调整页脚边距。", "Adjusted footer margins."], ["验证多页导出。", "Verified multi-page exports."]],
      }),
      sampleStage("review-2", "review", "passed", "已确认跨页页脚完整显示。", "Confirmed footers display across pages.", {
        start: 17, actor: "Independent reviewer", actorZh: "独立审查员", round: 2, verdict: "PASS",
      }),
    );
    if (rank >= 3 && !task.challengeActive) stages.push(sampleStage("qa-final", "qa", task === pdfTask ? "running" : "passed",
      task === pdfTask ? "正在复核 Windows 页眉对比度。" : "已检查目标设备上的操作和画面。",
      task === pdfTask ? "Checking Windows header contrast." : "Checked the flow and visuals on the target devices.", {
        start: 9, actor: "QA runner", actorZh: "验收执行器", round: task === ready ? 2 : 1,
        steps: [["保存改动前的截图。", "Saved the baseline screenshot."], ["按同一路径复测并保存结果。", "Replayed the flow and saved the result."]],
        media: task === pdfTask ? [{ url: exampleCell["win-desktop"].screenshots[0].path, label: "Windows QA", labelZh: "Windows 验收截图" }] : [],
      }));
    if (rank === 5) stages.push(sampleStage("land", "land", "passed", "成果已合入主干。", "Merged the approved changes.", { start: 3 }));
    timelines[task.id] = stages;
  }

  for (const [caseId, cells] of Object.entries(qaReports[pdfTask.id].cells)) {
    const titles = {
      "pdf-dark-header": ["深色模式页眉对比度", "Dark-mode Header Contrast"],
      "pdf-high-dpi": ["高分屏布局", "High-DPI Layout"],
      "export-speed": ["长文档导出流程", "Long-document Export"],
    };
    const [titleZh, title] = titles[caseId];
    Object.assign(qaReports[pdfTask.id].cases.find(({ id }) => id === caseId), { titleZh, title });
    for (const cell of Object.values(cells)) {
      cell.titleZh = titleZh;
      for (const shot of cell.screenshots) shot.labelZh ||= "导出预览";
      for (const clip of cell.gifs) clip.labelZh ||= "导出过程";
    }
  }

  const nodes = {
    self: "dev-mac",
    nodes: [
      { id: "dev-mac", self: true, online: true, platform: "darwin", arch: "arm64", busy: false, queueLength: 0, defaultAdapter: "codex", defaultModel: "gpt-5.4", tags: ["controller", "macos", "arm64", "utm"], vms: ["UTM: Ubuntu-24.04-ARM"] },
      { id: "qa-win", self: false, online: true, platform: "win32", arch: "x64", busy: false, queueLength: 0, defaultAdapter: "codex", defaultModel: "gpt-5.4", tags: ["peer", "windows", "x64", "desktop"], vms: [] },
      { id: "qa-linux", self: false, online: true, platform: "linux", arch: "x64", busy: true, queueLength: 1, defaultAdapter: "codex", defaultModel: "gpt-5.3-codex", tags: ["peer", "linux", "x64", "docker"], vms: ["Docker: playwright-chromium"] },
    ],
  };

  const liveJobs = [
    {
      jobId: "job_demo_snap_grid",
      taskId: "20261126-canvas-snap-grid",
      adapter: "codex",
      status: "running",
      model: "gpt-6.2-sol",
      reasoningEffort: "xhigh",
      currentStep: "file.change: snap-guides.mjs, canvas-board.js",
      tailEvents: [
        "turn.started",
        "thinking: Checking existing 8px grid math and pointer drag handlers",
        "file.change: snap-guides.mjs",
        "cmd.start: node --test test/snap-guides.test.mjs",
        "cmd.done (exit 0): node --test test/snap-guides.test.mjs",
        "file.change: snap-guides.mjs, canvas-board.js",
      ],
      startedAt: new Date(Date.now() - 28000).toISOString(),
    },
  ];

  return {
    project,
    qaMatrix: { targets },
    tasks,
    archivedTasks: [],
    liveJobs,
    timelines,
    diffs,
    qaReports,
    nodes,
    detectedDefaults,
    availableAdapters: ["codex", "custom"],
  };
}
