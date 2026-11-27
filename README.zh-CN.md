# DuoShip（双核交付台）

**本地优先的双 Agent 协作开发、对抗式代码评审与可视化跨端 QA 测试矩阵工作台 —— 在 Antigravity + Codex CLI 上完整实测验证，并保留开放适配器接口。**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-brightgreen.svg)](./package.json)
[![零运行时依赖](https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6%E4%BE%9D%E8%B5%96-0-16a34a.svg)](./package.json)

---

## 为什么做 DuoShip？

当你用 AI 真正开发和维护复杂软件时，单聊窗口很快会撞上 4 堵墙：

1. **同一模型自审盲区**：让写代码的同一个会话给自己做 Code Review，极易流于形式、漏掉边界 Bug。
2. **多任务纯聊天失控**：一旦并行 5～15 个需求/Bug，线性聊天记录根本看不清谁在编码、谁在审校、谁卡住等你拍板、谁测过了哪些系统。
3. **临场硬怼测试质量差**：每次临时让 Agent “去测一下”，产出的是散落各处的日志、无命名截图，甚至“进程启动不报错就宣称通过”的假通过。
4. **单仓/单系统局限**：市面上大多数 Worktree 面板按单 Git 仓假设设计，面对多仓 Polyrepo、Windows COM/GUI 宿主或 Linux 虚拟机立刻抓瞎。

**DuoShip 用最轻的本地文件架构一次解决这 4 个问题：**

- **实测验证的 Antigravity + Codex 双核对抗（保留开放扩展接口）**：官方端到端实测 **Antigravity（标准 MCP 主控 + 独立干净子代理对抗审校） + Codex CLI（编码执行 + Playwright 真机 QA）**，不虚假承诺未真测过的第三方 CLI。Codex 默认自动追踪本机最新默认模型（复杂编码 `xhigh`、实机验收 `high`），可在顶栏精简模型设置弹窗（即时自动保存）或 `duoship models set` 精确指定模型 ID 与推理强度；同时保留 `custom` 自定义 CLI 模板与 `registerAdapter` 扩展点（见 [适配器扩展指南](./docs/adapters.md)）。执行端拥有 **Freedom Zone（自主优化权）** 与 **`[CHALLENGE]` 质疑权**，独立审校看真实 `git diff` 并硬限最多 2 轮防死循环。
- **一体化冷静工作台（简洁视图 + 开发者模式）**：清爽的 4 栏聚焦首页（支持看板/列表与归档切换）；点开任意任务在**同一面板内**即可完整查看 **零闪烁分阶段手风琴实时流**（`立项 → 编码 R1/R2 → 独立盲审 → 实机验收 → 确认上线`，支持 Sticky Auto-Scroll 上滑暂停与「↓ 回到最新」）、状态机驱动的单一主按钮、内联多行返工意见框，以及 **16:10 前后对比滑块、录屏与同页键盘灯箱**，全程不跳页。切换「开发者模式」随时展开多仓 Git Diff 与编排指令。
- **30 秒 Skill 全自动配置（也支持完整手动配置）**：把内置 `duoship-setup` Skill 交给你的 Agent 说一句“帮我给当前项目配好 DuoShip”，它会自动扫描单仓/多仓、构建测试脚本、本机 AI CLI 与虚拟机（UTM / VMware / Parallels / Docker 通用），生成全部配置与首批测试用例卡。
- **同页可视化实机验收（支持交互 WebM/GIF + 16:10 基线滑块对比）**：单机或多设备结果直接在任务详情内切换查看，拖动前后对比滑块、播放 3～8 秒真实交互录屏、同页灯箱翻页缩放，一键内联退回修改或导出**单文件 `report.html`**。
- **全对等节点网格（单机零配置，多机随时切换主控）**：只有 1 台电脑时 3 分钟开箱即用；有多台测试机时每台装同一套 `duoship`，坐哪台开工作台哪台就是主控，其余在线机器自动当带 FIFO 排队锁的测试节点——网络层零绑定（局域网 IP / Tailscale / EasyTier / ZeroTier / SSH 隧道均可）。

> **多仓 Worktree 隔离边界说明**：在 Polyrepo 模式下，本次涉及修改的目标仓库会创建独立 `git worktree` 与短期 `task/<id>` 分支；未涉及的兄弟仓库以符号链接透传，保证跨仓依赖与联调构建立即可用而无需重复拷贝数 GB 代码。DuoShip 会在创建工作区时记录所有兄弟仓库的基线 `HEAD` 提交，若执行端意外修改了非目标仓库或切换了其提交，`duoship worktree diff` 会自动高亮告警。

---

## 架构总览

```mermaid
flowchart TB
    Dev["开发者（任意对等电脑 / 手机经私有内网查看）"]
    UI["DuoShip 本地 Web 工作台（看板 · GIF 测试矩阵 · 多机状态）"]
    Board["文件即数据库（.duoship/board/tasks/*.md + project.json）<br/>一任务一文件走 Git 同步，多机并行零冲突"]

    subgraph PeerA["当前主控节点（任意电脑随时切换）"]
        Orch["主控与独立对抗审校<br/>（Antigravity / Claude Code / Cursor）"]
        MCP["DuoShip MCP 服务"]
        WT["单仓 / 多仓 Worktree 隔离引擎"]
        ExecA["本机执行适配器<br/>（Codex / Claude / Gemini / OpenCode / Custom）"]
    end

    subgraph PeerB["可选远端对等节点（局域网 / Tailscale / EasyTier / SSH）"]
        NodeB["DuoShip 节点守护进程（Bearer Token + 单机 FIFO 队列锁）"]
        ExecB["远端执行 Agent + 真机 / 虚拟机<br/>（Windows GUI/COM · UTM · VMware · Parallels · Docker）"]
    end

    Dev --> Orch
    Dev --> UI
    UI <--> Board
    Orch --> MCP
    MCP --> Board
    MCP --> WT
    MCP --> ExecA
    MCP -.Git 任务分支 + HTTP 拉回截图与 GIF.-> NodeB
    NodeB --> ExecB
```

---

## ⚡ 30 秒快速上手（单机零门槛）

**前置条件**：只需 `Git` + `Node.js 20+`（推荐 `22+`）+ **Codex CLI**（配合 **Antigravity** 或任意支持标准 MCP 的宿主；也可通过 `docs/adapters.md` 接入自定义 CLI）。无需数据库、无需 Docker、无需 Python。

### 方式 A：Agent 全自动配置（推荐）

```bash
# 1. 一键安装内置 3 个 Skill 并注册 MCP
node /path/to/duoship/bin/duoship.mjs install-skills --target all --with-mcp

# 2. 在你的项目里打开 Antigravity / Claude Code / Cursor，说一句：
#    “用 duoship-setup 帮我给当前项目配置 DuoShip（顺便探测我的测试命令和虚拟机）”

# 3. 启动中英双语本地工作台
node /path/to/duoship/bin/duoship.mjs ui
```

### 方式 B：手动 CLI 配置

```bash
cd /path/to/your-project
duoship doctor                        # 探测 Git、Node、AI CLI 与本机虚拟机
duoship init --executor codex         # 生成 .duoship/project.json、qa-matrix.json 与用例卡
duoship ui --port 4600                # 打开 http://127.0.0.1:4600（右上角支持 中/EN 切换）
```

想先免配置体验界面？直接启动内置演示模式：
```bash
duoship ui --demo
```
*(将 `src/ui/public/` 直接托管到 **GitHub Pages** 即可零后端运行交互式公开 Live Demo！)*

---

## 3 个内置通用 Skill

| Skill | 适用端 | 核心能力 |
| --- | --- | --- |
| [`duoship-setup`](./skills/duoship-setup/SKILL.md) | 主控 Agent | 自动扫描单仓/多仓、验证命令、AI CLI 与本机虚拟机（UTM / VMware / Parallels / Docker 通用），安全备份并接入 MCP，生成项目配置与测试机一键接入指令。 |
| [`duoship-orchestrator`](./skills/duoship-orchestrator/SKILL.md) | 主控 Agent | 全自动双 Agent 闭环：建看板卡 → 定硬合同 → 开独立 Worktree → 派执行端自主开发与 `[CHALLENGE]` 仲裁 → 独立干净子代理看真实 `git diff` 对抗评审（最多 2 轮熔断）→ 按改动风险智能路由真机测试 → 等你拍板一键合入。 |
| [`duoship-qa-runner`](./skills/duoship-qa-runner/SKILL.md) | 执行/测试 Agent | 规范拉取 Git `task/<id>` 分支、按需调用宿主或虚拟机跑指定专项用例、录制 3～8 秒交互 GIF/WebM + 高清截图 + 真实断言，并输出标准 [`run-result.json` v1](./docs/schemas/run-result.schema.json)。 |

---

## 进阶：多电脑全对等网格（每台随时可切主控）

想在公司和家里跨设备同步看报告、或者睡前发一个任务让 Windows 真机/Linux 虚拟机自动过夜测完？

1. **在各台电脑的已登录真实桌面会话里初始化节点**（天然避开 Windows OpenSSH Session 0 桌面权限限制）：
   ```bash
   duoship node init --name win-pc --bind-host <局域网或Tailscale内网IP> --adapter codex
   duoship node start --host <局域网或Tailscale内网IP> --port 4590
   ```
2. **在每台电脑家目录配置 `~/.duoship/mesh.json`**（`600` 权限，**绝不入 Git**），把 `self` 填成当前电脑名。
3. **随时切换主控**：坐到哪台电脑前 `git pull` + `duoship ui`，那台就是主控，其他在线机器自动作为带单机排队锁的远端节点响应派测。

> **安全边界提醒**：私有商业产品的真机截图与 GIF 切勿挂到公开 GitHub Pages。跨设备（含公司 ↔ 家里 ↔ 手机）实时看工作台与点合入，推荐使用 **Tailscale Serve**（纯个人账号私有加密网，切勿用 `funnel`），或 EasyTier / ZeroTier / SSH 隧道。需要离线存档或分享给团队时，在工作台点击 **导出单文件 `report.html`** 即可。

---

## 详细文档与开源实战 Demo

- [开源可运行实战 Demo：NoteCraft Studio](./examples/notecraft-demo/README.md) — 自带真实深色模式 PDF 对比度 Bug 与单元测试，可直接用来跑通 DuoShip 全流程
- [完整手动配置与模型管理指南（中文）](./docs/configuration.zh-CN.md) | [Manual Configuration (EN)](./docs/configuration.md)
- [适配器支持策略与社区扩展指南](./docs/adapters.md)
- [QA 报告 `run-result.json` v1 Schema](./docs/schemas/run-result.schema.json)

## 开源协议

[MIT](./LICENSE)
