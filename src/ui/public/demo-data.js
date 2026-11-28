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
    mode: "lan",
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

// 八秒自制演示短片，内嵌数据避免在线依赖。
const DESK_LAMP_VIDEO = "data:video/mp4;base64," +
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAVrbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAH0AAAQAAAQAAAAAAAAAAAAAAAAEAAAAA" +
  "AAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAABJV0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAAB" +
  "AAAAAAAAH0AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAUAAAAC0AAAAAAAkZWR0cwAAABxlbHN0AAAAAAAA" +
  "AAEAAB9AAAAQAAABAAAAAAQNbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAwAAABgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRl" +
  "b0hhbmRsZXIAAAADuG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAA3hzdGJsAAAAsHN0c2QA" +
  "AAAAAAAAAQAAAKBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAUAAtABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDAgbGlieDI2NAAAAAAAAAAAAAAA" +
  "GP//AAAANmF2Y0MBZAAM/+EAGWdkAAys2UFBn54QAAADABAAAAMAwPFCmWABAAZo6+HSyLD9+PgAAAAAFGJ0cnQAAAAAAAAYNgAAAAAAAAAYc3R0cwAAAAAA" +
  "AAABAAAAMAAACAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAAZBjdHRzAAAAAAAAADAAAAABAAAQAAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEAAAgAAAAA" +
  "AQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAABAAAoAAAAAAEAABAAAAAAAQAAAAAAAAABAAAIAAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEA" +
  "AAgAAAAAAQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAABAAAQAAAAAAEAABgAAAAAAQAACAAAAAABAAAoAAAAAAEAABAAAAAAAQAAAAAAAAABAAAI" +
  "AAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEAAAgAAAAAAQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAABAAAoAAAAAAEAABAAAAAAAQAAAAAA" +
  "AAABAAAIAAAAAAEAACgAAAAAAQAAEAAAAAABAAAAAAAAAAEAAAgAAAAAAQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAAcc3RzYwAAAAAAAAABAAAA" +
  "AQAAADAAAAABAAAA1HN0c3oAAAAAAAAAAAAAADAAAAyHAAAAUQAAABcAAAAUAAAAEQAAABkAAAAWAAAAEQAAABEAAAEsAAAAJwAAABQAAAAbAAAB+AAAABoA" +
  "AAAYAAAAGQAAAmUAAAAcAAAAHAAAABAAAADkAAABxQAAABgAAAA0AAAAEwAAABEAAAANAAAAFgAAAA8AAAANAAAADQAAABYAAAAPAAAADQAAAA0AAAAWAAAA" +
  "DwAAAA0AAAANAAAAFQAAAA8AAAANAAAADQAAABUAAAAPAAAADQAAAA0AAAAUc3RjbwAAAAAAAAABAAAFmwAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIA" +
  "AAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjIuMTIuMTAwAAAACGZyZWUAABg+bWRhdAAAAq0G" +
  "Bf//qdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAz" +
  "LTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0w" +
  "eDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlz" +
  "PTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz02IGxvb2thaGVhZF90aHJl" +
  "YWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJm" +
  "cmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAg" +
  "a2V5aW50X21pbj02IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0zMy4wIHFjb21wPTAu" +
  "NjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAJ0mWIhAAT//7UafMsoLO7WzoCUGf7u3t1RgUL4NxlmVrU" +
  "gAEjx+BljeYD3bqVeHi+6IY4IqFHPx3DPemWTsswAlwqtQkCvEcoNOcE9zftV0PMY8DhmOVqlZYaldPgLtHUax3TMZgtPEEgqsqQATBCWcrHSyD/bfnKl4Kn" +
  "W1B439VRAT/O0uTTteq2ZXDgrEi3LleuFFP2M/UtUhBoFbZnjhvYlg1e5NRBCXqRUAAIJztAZMwTcrB3/+BzvPZoVhzqhHsXLdm7cTWAMn0c7JTykKaTMakS" +
  "qhe6kHlK6UO2m/wn/IIs+RfvGbgF9QenHScRfJATRsEyRn/726wehwidvcNtXOHTREbgmlfVm6KxWVjon1qFPIlKb/AkyH5yYWEOJRRXG5EdykQcId2//IfS" +
  "H2OgyW0GMBEjEaeYpMqzqOSIv3Mgu/rb2jMuQwKKQS7NtjX0TS+vt0PHGn4KNxVp+bFobvImqjNKQ6eU8mFzJCrV0Zt4k8t/7O8xnbrjev5lviAZlu5IjHQw" +
  "5HqkX5gDMiGETfD7hYuyQn5omVZFeK3hJ7GfCCwRVDtOAMIct80EA+7Ortv/4NLn/J9En3HdqsY26ARlh7f5nbipqc4B999OH/2Cr4LJBatAjkqpbV4b705H" +
  "7HZ62OWNcrvucHbRxyQ7Hv2qvuof6P6xdA1nf5dTMHzNvfZOn/M8HAyucJzV7KFQuatZfcw5GvdqT64NMKyc98jPU7/h0ip9hzkG9Zkm51Su1YsrKPg4DZ+F" +
  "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";

function demoAudio(mixed) {
  const rate = 8000;
  const duration = 2;
  const audio = new Uint8Array(44 + rate * duration);
  const view = new DataView(audio.buffer);
  const phrase = (offset, value) => {
    for (const [index, char] of [...value].entries()) audio[offset + index] = char.charCodeAt(0);
  };
  phrase(0, "RIFF");
  view.setUint32(4, audio.length - 8, true);
  phrase(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  phrase(36, "data");
  view.setUint32(40, audio.length - 44, true);
  for (let i = 44; i < audio.length; i++) {
    const t = (i - 44) / rate;
    const index = Math.floor(t / 0.5);
    const position = t % 0.5;
    const envelope = 4 * position * Math.max(0, 1 - 2 * position);
    const tone = Math.sin(2 * Math.PI * t * [262, 330, 392, 523][index]);
    const backing = mixed ? 18 * Math.sin(2 * Math.PI * 131 * t) * Math.sin(Math.PI * t / duration) : 0;
    audio[i] = 128 + Math.round(54 * envelope * tone + backing);
  }
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...audio))}`;
}

function demoCards() {
  const specs = [
    ["一束暖光", "Warm Light", "#1c3731", "#e8bd72", "M191 85L250 103L288 143H142Z"],
    ["调整角度", "Set the Angle", "#375352", "#d5dec0", "M173 217L239 126L289 109M161 221H256"],
    ["给桌面留白", "Clear the Desk", "#e1cba5", "#375352", "M82 235H358M245 229H317M272 225V135L244 118"],
    ["从这里开始", "Take a Seat", "#263b31", "#f3d48b", "M128 226H318M204 205H277M243 199V116L213 104"],
  ];
  return specs.map(([zh, en, background, ink, graphic], index) => ({
    id: `card-${index + 1}`, kind: "image", title: zh, titleEn: en, width: 440, height: 330,
    url: svgDataUri(`<svg xmlns="http://www.w3.org/2000/svg" width="440" height="330" viewBox="0 0 440 330">
      <rect width="440" height="330" fill="${background}"/>
      <circle cx="220" cy="158" r="111" fill="none" stroke="${ink}" opacity=".34"/>
      <path d="${graphic}" fill="none" stroke="${ink}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="26" y="36" fill="${ink}" font-family="sans-serif" font-size="13">DESK NOTES / 0${index + 1}</text>
      <text x="26" y="301" fill="${ink}" font-family="sans-serif" font-size="27" font-weight="bold">${en}</text>
    </svg>`),
  }));
}

export function createDemoWorkspaces() {
  const code = createDemoBundle();
  const project = {
    name: "Content Studio", mode: "polyrepo", repos: [],
    deliveryHooks: { "local-package": { label: "Package & Ship", labelZh: "打包并交付" } },
  };
  const tasks = [
    {
      id: "demo-desk-light", taskKind: "artifact", title: "桌面照明演示短片", titleEn: "Desk Lamp Demo",
      plainSummary: "检查短片节奏，并试听干轨和配乐混音。", plainSummaryEn: "Check the pacing and compare the dry track with the mix.",
      status: "needs_human", priority: "medium", deliveryHook: "local-package",
    },
    {
      id: "demo-desk-cards", taskKind: "artifact", title: "桌面布置四张图卡", titleEn: "Desk Setup in Four Cards",
      plainSummary: "核对四张图卡的顺序，再复制配套文案。", plainSummaryEn: "Review the four cards in order and copy the accompanying text.",
      status: "needs_human", priority: "medium",
    },
  ].map((task) => ({ ...task, reviewRound: 0, maxReviewRounds: 2, updatedAt: new Date().toISOString() }));
  const manifest = (task, items) => ({ manifest: { taskId: task.id, manifestSha256: task.id, items }, reviewPassed: true });
  const deliverables = {
    [tasks[0].id]: manifest(tasks[0], [
      { id: "desk-lamp-demo", kind: "video", title: "灯光从暗到亮", titleEn: "From Dim to Lit", durationSec: 8,
        url: DESK_LAMP_VIDEO },
      { id: "dry-track", kind: "audio", role: "dry-track", title: "提示音", titleEn: "Cue", durationSec: 2, url: demoAudio(false) },
      { id: "final-mix", kind: "audio", role: "final-mix", title: "提示音与低音衬底", titleEn: "Cue with Bass", durationSec: 2, url: demoAudio(true) },
    ]),
    [tasks[1].id]: manifest(tasks[1], [
      ...demoCards(),
      { id: "post-copy", kind: "copy", title: "把桌面留给手头的事", titleEn: "Make Room for the Work at Hand",
        text: "把灯移到手边，调好角度，留出一块干净的桌面。\nMove the lamp closer, set the angle, and leave a clear patch of desk.",
        tags: ["#桌面布置", "#DeskSetup"] },
    ]),
  };
  const timelines = Object.fromEntries(tasks.map(({ id }) => [id, [
    { id: "plan", phase: "plan", status: "passed", summaryZh: "已确认素材清单和验收要求。", summary: "Deliverables and review criteria confirmed." },
    { id: "production", phase: "coding", status: "passed", titleZh: "制作", title: "Production",
      summaryZh: "已登记全部素材。", summary: "All deliverables registered." },
    { id: "review", phase: "review", status: "passed", verdict: "PASS", round: 1,
      summaryZh: "已按清单逐项核对。", summary: "Checked each item in the manifest." },
  ]]));
  const content = { project, qaMatrix: { targets: [] }, tasks, archivedTasks: [], timelines, deliverables,
    qaReports: {}, diffs: {}, liveJobs: [], nodes: code.nodes };
  return {
    activeId: "demo-code",
    projects: [
      { id: "demo-code", name: code.project.name, path: "samples/notebook" },
      { id: "demo-content", name: project.name, path: "samples/content-studio" },
    ],
    bundles: new Map([["demo-content", content], ["demo-code", code]]),
  };
}
