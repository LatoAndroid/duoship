# DuoShip（双核交付台）

**以 Antigravity + Codex CLI 为核心的本地优先双 Agent 协作开发、对抗式代码评审与可视化跨端验收工作台。**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-brightgreen.svg)](./package.json)
[![零运行时依赖](https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6%E4%BE%9D%E8%B5%96-0-16a34a.svg)](./package.json)

<p align="center">
  <img src="./docs/images/board-zh.png" alt="DuoShip 工作台 v2 — 四栏聚焦任务看板" width="100%" />
</p>

---

## 为什么做 DuoShip？

在单一聊天窗口里让一个 AI 从头干到尾，一旦进入真实项目迭代很快会遇到 4 个痛点：

1. **同上下文自审盲区**：让写代码的同一个模型会话给自己做 Review，很容易被自己之前的思路说服，放过边界缺陷。
2. **多任务聊天失控**：同时推进多个需求或 Bug 时，线性对话框里根本看不清哪项在写代码、哪项盲审被打回、哪项已经验收完等你拍板。
3. **测试缺少真凭实据**：临时让 AI「帮我测一下」，常常只跑个接口返回 200 就宣布通过，缺少真实界面操作、截图和前后对比。
4. **单仓与单机局限**：不少 Worktree 工具默认单仓库、单台 Mac，遇到多仓联调（Polyrepo）、Windows 桌面端或 Linux 虚拟机就难以为继。

**DuoShip 用零运行时依赖、纯本地文件的轻架构把这 4 件事串成一条清爽的交付流水线**——默认「简洁视图」让普通用户看画面就能拍板上线，切到「开发者模式」随时看多仓 Diff、隔离 Worktree 和执行命令。

---

## 为什么选 Antigravity + Codex 组合？

DuoShip 的主力技术栈围绕 **Antigravity + OpenAI Codex CLI** 设计。选择这对组合，核心原因是两者的能力边界高度互补，单独用哪一方都有明显短板：

| 协作角色 | 负责工具与默认配置 | 核心优势 | 单独使用时的局限 |
| :--- | :--- | :--- | :--- |
| **主控编排 & 独立盲审** | **Antigravity**（MCP 宿主 + 干净独立子代理） | 擅长产品拆解、交互状态机设计、跨仓库全局信息综合与硬边界制定；通过干净子代理只看真实 `git diff` 盲审，能敏锐抓出逻辑回归与体验漏洞。 | 如果让主控亲自扎进冗长的本地编译、反复改文件、跑测试循环里，很快会占满上下文，拖慢整体决策与把关质量。 |
| **编码执行 & 实机验收** | **Codex CLI**（编码默认 `xhigh`，实机 QA 默认 `high`，自动跟随本机最新模型） | 在独立 Git Worktree 内持续自主改多文件、补单测、系统排错的执行力极强；配合 Playwright 与本机桌面自动化能力，在 macOS、Windows 和 Linux 虚拟机上跑真实端到端验收非常扎实。 | 缺少外部硬边界约束和跨模型独立盲审时，再强的编码模型也难免自审偏误，容易过度相信自己写的单测或忽略产品层面的交互割裂。 |

**为什么「1 + 1 > 2」：**
- **权责清晰不越位**：Antigravity 只定硬边界、审真实 Diff、做终审把关，不直接下场乱改业务代码；Codex 在隔离工作区里拥有充分的自主优化空间，发现需求与现有代码冲突时可直接发起 **`[CHALLENGE]`** 质疑。
- **独立实机 QA 不假通过**：写完代码并通过独立盲审后，另起一轮干净的 Codex QA 会话用 Playwright / 真机按用例实测，强制产出结构化断言、PNG 截图和 3～8 秒交互录屏（WebM/GIF）。
- **最多 2 轮熔断防死循环**：对抗返工硬限 `maxReviewRounds = 2`，两轮仍未收敛会自动挂起转入 **等你拍板**，不白烧 Token。

如果你平时还习惯用其他命令行 Agent，DuoShip 也内置了声明式 `custom` 模板和 `registerAdapter()` 扩展口，详见 [适配器扩展指南](./docs/adapters.md)。

---

## 工作台实机界面

### 1. 一体化任务详情：多阶段手风琴实时流 + 同屏拍板（绝不跳页）

点击任意任务卡，在一个宽幅双栏面板里走完整个验收闭环：**左栏**按时间顺序完整保留 `立项 → 编码 R1 → 独立盲审 R1 → 编码 R2 → 独立盲审 R2 → 实机验收` 全部阶段，支持零闪烁增量推送与 Sticky Auto-Scroll（上滑看历史自动暂停，点「↓ 回到最新」恢复）；**右栏**只展示当前阶段合法的主操作按钮、内联多行修改意见框以及实机对比证据。

<p align="center">
  <img src="./docs/images/unified-approval-zh.png" alt="DuoShip 一体化任务审批面板 — 多轮时间线、唯一主按钮与 16:10 前后对比滑块" width="100%" />
</p>

### 2. 合并前一眼揪出跨端画面回归

在详情页内直接切换各设备验收结果，拖动 **16:10 前后对比滑块**、播放真实操作录屏，或点开当前页灯箱（支持左右方向键翻页、点击缩放、`Esc` 关闭并归还焦点）；发现问题直接内联退回修复，或一键导出单文件离线 `report.html`。

<p align="center">
  <img src="./docs/images/qa-issue-compare-zh.png" alt="DuoShip 同页实机验收对比 — 直观暴露 Windows 11 深色模式 PDF 页眉对比度问题" width="100%" />
</p>

---

## 核心特性

- **清爽的四栏聚焦看板 + 列表与归档视图**：`待开始` · `AI 处理中`（卡片展示子阶段徽章、3 点微进度与实时步进）· `等你拍板` · `已上线`，支持时间/优先级筛选与一键归档。
- **持久化多阶段时间线（`timeline.json` + 分类 SSE）**：完整保留多轮编码作业、盲审结论、过程截图与历史复测媒体；SSE 按 `job_delta`、`timeline_delta`、`board_changed` 分流做局部 DOM 增量更新，绝不闪白清空抽屉，也绝不丢失你在返工框里敲到一半的草稿。
- **简洁视图与开发者模式随时切换**：默认隐藏繁琐 Git 术语；右上角点「开发者」即可展开真实多仓 Diff、提交哈希、工作区状态和编排指令。
- **即改即存的精简模型配置**：Codex 默认自动追踪 `~/.codex/config.toml` 最新模型（编码 `xhigh` / 验收 `high`），点击顶栏模型胶囊修改立刻自动保存；Antigravity 角色直接沿用宿主当前模型。
- **单仓 / 多仓 Git Worktree 隔离引擎**：目标仓库自动切短期 `task/<id>` 分支，未涉及的兄弟仓通过软链透传并监控基线 `HEAD` 漂移；强制「先过盲审再合入」且对主干/版本分支做脚本级硬保护。
- **可选多机全对等网格**：单台电脑开箱即用；接入第二台 Mac、Windows 台式机或 Linux 虚拟机时，每台跑同一份代码，随时互为主控或带单机排队锁（FIFO）的真机验收节点。

---

## 架构总览

```mermaid
flowchart TB
    User["用户（任意对等电脑或私有内网浏览器）"]
    UI["DuoShip 本地 Web 工作台（四栏看板 · 分阶段实时流 · 同页可视化验收 · 测试设备）"]
    Store["文件即数据库（.duoship/board/tasks/*.md + artifacts/timeline.json）<br/>一任务一文件走 Git 同步，免装数据库"]

    subgraph PeerA["当前主控节点（如主力 Mac）"]
        Orch["Antigravity 主控与独立盲审子代理"]
        MCP["DuoShip MCP 服务（stdio）"]
        WT["单仓 / 多仓 Worktree 隔离引擎"]
        ExecA["Codex CLI（编码执行与本机 Playwright 实机验收）"]
    end

    subgraph PeerB["可选远端对等节点（局域网 / Tailscale / SSH）"]
        NodeB["DuoShip 节点守护进程（Bearer Token + 单机 FIFO 队列锁）"]
        ExecB["Codex CLI + 真机 / 虚拟机（macOS · Windows · Linux）"]
    end

    User --> Orch
    User --> UI
    UI <--> Store
    Orch --> MCP
    MCP --> Store
    MCP --> WT
    MCP --> ExecA
    MCP -.Git 任务分支 + HTTP 拉回截图与录屏.-> NodeB
    NodeB --> ExecB
```

---

## 零代码快速上手（不懂代码，复制三句话让 Agent 自动配通）

**前置条件**：`Git`、`Node.js 20+`（推荐 `22+`）、**Codex CLI** 以及 **Antigravity**（或任意标准 MCP 宿主）。零运行时依赖，无需数据库或 Docker。

你不需要背命令，也不需要手动改 JSON——直接把下面对应的自然语言复制发给你的 Agent 即可：

### 第 1 步：30 秒在主力电脑装好并打开工作台

在你的项目目录打开 **Antigravity**，直接发送：

```text
帮我把 https://github.com/LatoAndroid/duoship.git 拉到 ~/duoship，阅读里面的 duoship-setup Skill，自动探测我当前项目环境、安装 Skill 并注册 MCP、初始化 DuoShip 配置，然后启动本地工作台把访问链接发给我。
```

### 第 2 步：一贴一复，打通第 2 台 / 多台设备（Mac Mini、Windows 台式机、Linux 虚拟机）

想让另一台电脑一起帮忙跑构建或真机验收？对主力电脑的 Agent 说：

```text
请帮我启动本机的 DuoShip 对等节点，并生成一段可以直接发给另一台电脑（如 Mac Mini 或 Windows 电脑）的接入话术，方便我们在局域网或 Tailscale 下免手改配置直接联调。
```

1. 把主力电脑生成的那段话，直接复制发给第二台电脑上的 Agent（Antigravity / Codex）；
2. 等第二台电脑自动装好并回复一段连接信息后，**原样粘回给主力电脑的 Agent**——它会自动写入 `~/.duoship/mesh.json` 并测试连通，你在工作台「测试设备」里看到绿灯在线就能直接派单！

### 第 3 步：生成一个「统一管理链接」（电脑 / 平板 / 手机全端通用）

不想记各个电脑的局域网 IP？对主力电脑的 Agent 说：

```text
请帮我用 Tailscale Serve 给本地 DuoShip 工作台生成一个仅限我自己设备访问的统一私有 HTTPS 管理链接（不要开公网 funnel），方便我在任何电脑和手机浏览器里打开同一个地址管理所有任务和设备。
```

完成后你会得到一个固定的专属私有链接（`https://<你的设备名>.<你的网络>.ts.net`）——**只有登录了你本人 Tailscale 账号的设备打得开**，在主力电脑、Mac Mini、Windows 或手机上收藏这一个地址，就能随时看实时流、拖对比滑块和点「确认上线」。

<details>
<summary><strong>开发者命令行方式（手动配置与免配置 Demo 预览）</strong></summary>

#### 立即免配置预览交互演示

```bash
git clone https://github.com/LatoAndroid/duoship.git
cd duoship
node bin/duoship.mjs ui --demo
```

浏览器打开 `http://127.0.0.1:4600`，即可体验四栏看板、多轮时间线、16:10 前后对比滑块和中英双语切换。

#### 手动接入现有项目

```bash
# 1. 安装 DuoShip 内置 3 个流程 Skill 并自动注册 Antigravity MCP
node /path/to/duoship/bin/duoship.mjs install-skills --target all --with-mcp --project-root /path/to/your-project

# 2. 初始化项目配置
cd /path/to/your-project
node /path/to/duoship/bin/duoship.mjs doctor
node /path/to/duoship/bin/duoship.mjs init --executor codex

# 3. 启动本地双语工作台
node /path/to/duoship/bin/duoship.mjs ui --port 4600
```

#### 手动启动第二台设备节点

```bash
# 在另一台电脑执行（测桌面 GUI 应用时请在已登录桌面终端运行）
node /path/to/duoship/bin/duoship.mjs node init --name qa-peer --bind-host 0.0.0.0 --port 4590 --tags macos,qa
node /path/to/duoship/bin/duoship.mjs node start --host 0.0.0.0 --port 4590 --project-root /path/to/your-project
```

</details>

---

## 多设备是如何自动同步的？

- **代码与任务卡走 Git**：隔离 Worktree 自动推送短期 `task/<id>` 分支，任务看板是 `.duoship/board/tasks/<id>.md`（一任务一文件，无合并冲突）。
- **远程派单与实时状态走点对点 HTTP**：带 64 位随机 Bearer Token 鉴权 + 单机 FIFO 串行排队锁，防止多任务抢占桌面焦点。
- **截图与录屏自动拉回主控缓存**：远端测完后，`run-result.json`、PNG 和 WebM/GIF 会自动拉回主控本地缓存——对端之后休眠或关机，你依然可以随时在统一链接里看报告和拖滑块。

---

## 3 个内置核心 Skill

DuoShip 保持极简与克制，只内置双 Agent 流程运转必需的 3 个协议 Skill，不替用户预塞第三方开发/设计方法论 Skill（你在 Antigravity 或 Codex 里自己装的 Skill 会继续原生生效）：

| Skill | 适用角色 | 职责说明 |
| :--- | :--- | :--- |
| [`duoship-setup`](./skills/duoship-setup/SKILL.md) | 主控 Agent | 扫描单仓/多仓结构、测试脚本、Codex CLI 与本机虚拟机（UTM / VMware / Parallels / Docker），自动生成 `.duoship/` 配置。 |
| [`duoship-orchestrator`](./skills/duoship-orchestrator/SKILL.md) | 主控 Agent | 驱动完整闭环：建看板卡 → 写硬边界合同 → 开独立 Worktree → 派 Codex 编码与 `[CHALLENGE]` 仲裁 → 独立干净子代理审真实 `git diff`（限 2 轮）→ 派实机 QA → 绑定提交安全合入。 |
| [`duoship-qa-runner`](./skills/duoship-qa-runner/SKILL.md) | QA 执行器 | 切到 `task/<id>` 分支，在 Playwright 或真机/虚拟机上按用例实测，杜绝假通过，采集 PNG 截图与 3～8 秒 WebM/GIF 录屏并输出 [`run-result.json` v1](./docs/schemas/run-result.schema.json)。 |

---

## 详细文档与开源实战 Demo

- [可运行实战 Demo：NoteCraft Studio](./examples/notecraft-demo/README.md) — 自带可复现深色模式 PDF 对比度 Bug 与单元测试，可直接拿来跑通 DuoShip 全流程
- [手动配置与模型管理指南（中文）](./docs/configuration.zh-CN.md) | [Configuration Reference (EN)](./docs/configuration.md)
- [主力组合与自定义 CLI 适配器扩展指南](./docs/adapters.md)
- [QA 报告 `run-result.json` v1 Schema](./docs/schemas/run-result.schema.json)

## 开源协议

[MIT](./LICENSE)
