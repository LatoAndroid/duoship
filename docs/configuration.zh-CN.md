# DuoShip 手动配置指南

如果你不想依赖 Agent 自动初始化，可以直接按本指南手动配置 `.duoship/` 和 `~/.duoship/mesh.json`。

## 1. 项目配置（`.duoship/project.json`）

- `mode`：`single`（单 Git 仓）或 `polyrepo`（多独立 Git 仓）。
- `branchStrategy`：推荐单人/小团队使用 `trunk-tag`（单主干开发 + 短期 `task/<id>` 分支 + 发版打 `vX.Y.Z` Tag）。
- `protectedBranches`：脚本级硬保护名单，绝不允许自动删除；任何非 `task/` 前缀分支默认均受保护。
- `agents` 与 `agentProfiles`：
  - **官方实测默认组合**：**Antigravity（规划主控 + 独立对抗审校子代理） + Codex CLI（编码执行 + 真机测试）**。
  - **自动追踪最新模型**：Codex 的 `model` 默认留空（`""`），表示自动沿用本机 Codex CLI 最新默认模型（从 `~/.codex/config.toml` 只读探测并展示），永不写死陈旧模型；推理强度默认复杂编码 `xhigh`、测试验收 `high`，在顶栏模型设置弹窗中修改即自动保存生效。
  - **宿主托管诚实标识**：`orchestrator`（Antigravity）和 `antigravity-subagent` 审校由宿主客户端直接选模型，DuoShip 不提供无效的假下拉框；若需要将审校改由命令行模型执行，可在界面或 CLI 将 `reviewer` 切换为 `codex` 或 `custom`。
  - **自定义扩展接口**：在 `adapters` 字段中可声明任意自定义 CLI 模板（支持 `{cwd}` / `{model}` / `{reasoning_effort}` / `{session_id}` / `{output_file}`），详见 [适配器支持策略与扩展指南](./adapters.md)。

### 命令行管理模型与时间线

```bash
duoship models list
duoship models set executor --adapter codex --effort xhigh
duoship models set executor --adapter codex --model gpt-6.2-sol --effort xhigh
duoship models set qaRunner --adapter codex --effort high
duoship timeline append --task <id> --phase review --status passed --title "独立盲审" --summary "0 P0/P1"
```

## 2. 风险路由与测试矩阵（`.duoship/qa-matrix.json`）

- `targets`：登记本机、远端节点与可选虚拟机（`defaultEnabled: false` 的环境默认不勾选，仅在命中路由规则或手动勾选时才跑）。
- `suites`：关联 `.duoship/qa-cases/*.md` 中的专项用例卡。
- `routingRules`：按改动的路径自动推荐 `L0`（快速自检）～`L3`（全设备大验收）及对应专项用例，工作台卡片上随时可手动覆盖。

## 3. 全对等节点网格（`~/.duoship/mesh.json`，绝不入库）

每台电脑家目录放一份，只把 `"self"` 改为当前电脑 ID：

```json
{
  "self": "dev-mac",
  "peers": {
    "dev-mac":    { "url": "http://100.x.x.1:4590", "token": "<本地生成的随机令牌>", "defaultAdapter": "codex", "tags": ["macos", "arm64", "utm"] },
    "qa-mac-x64": { "url": "http://100.x.x.2:4590", "token": "<本地生成的随机令牌>", "defaultAdapter": "codex", "tags": ["macos", "x86_64", "vmware"] },
    "qa-win":     { "url": "http://100.x.x.3:4590", "token": "<本地生成的随机令牌>", "defaultAdapter": "codex", "tags": ["windows", "x64", "desktop"] }
  }
}
```

- 同一局域网可直接填 `192.168.x.x`；跨公司和家里推荐通过 **Tailscale**（私有内网 `100.x.x.x`，切勿用 `funnel`）、EasyTier、ZeroTier 或 SSH 隧道互通。
- 跨设备实时访问工作台（含手机/平板）：在主力机运行 `duoship ui --port 4600`，配合 `tailscale serve --bg http://127.0.0.1:4600` 即可获得仅本人设备可见的私有 HTTPS 入口。

## 4. 项目文件夹与内容产物

项目列表保存在 `~/.duoship/projects.json`，也可用 `DUOSHIP_HOME` 指定位置。在顶栏添加项目时，勾选自动初始化会为尚未配置的目录创建最小的 `.duoship/project.json`。从列表移除项目会保留磁盘文件。

```bash
duoship project add ./studio --name "Content Studio"
duoship project list
duoship project use ./studio
duoship ui
```

带 `--project-root <目录>` 启动工作台会登记并选中该目录。顶栏切换会让已连接的工作台一起切换。命令行的 `project use` 为下次启动工作台选择默认目录。其他项目命令优先使用明确指定的目录或从当前目录找到的项目。MCP 可用 `project_root` 选择具体项目。演示项目仅保存在页面内存中。

### 登记、盲审与交付

1. 新建「内容产物」，把文件放入该任务的产物目录。默认目录为 `.duoship/artifacts/<任务 ID>/deliverables`。自定义目录须位于项目内，避开符号链接和仓库内部元数据。生成的媒体文件留在本地。
2. 用 `duoship_deliverables_register` 或 `POST /api/tasks/<id>/deliverables` 登记有序的 `items`。可登记 `video`、`audio`、`image`、`copy` 和 `markdown`。每项填写唯一 `id`。媒体填写相对目录的 `path`，文案可填写 `text` 或提供文本文件。登记时会计算文件 SHA-256 和字节数。[清单 v1 格式](./schemas/deliverables.schema.json)
3. 由独立审查员核对当前清单及其文件，再调用 `duoship_review_record`，提交任务 ID、审查结论和审阅过的 `manifestSha256`。交付会重算文件哈希，核对通过结论是否对应当前清单和返工轮次。改动产物后需要重新登记、重新审阅。
4. 批准后在工作台确认交付，或调用 `duoship_artifact_deliver`。可直接标记完成，也可先运行项目配置的交付动作。显式传入 `skipReviewGate: true` 可跳过盲审结论核对，文件完整性仍会校验。

登记过的文件由 `/api/tasks/<id>/deliverables/file/<path>` 提供，支持 `HEAD` 和单段字节范围。调用 `POST /api/tasks/<id>/rework` 时可随意见填写 `timecode`，例如 `0:06`，也可指定 `itemId`。

### 交付动作

在项目的 `.duoship/project.json` 中配置。每个动作指定本地可执行文件和参数数组，占位符各占一个完整参数。程序以项目目录为工作目录启动，参数按字面传入。只使用信任的项目和脚本。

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

创建任务时可选动作，调用 `POST /api/tasks/<id>/deliver` 时也可指定已配置的动作 ID。动作失败会保留任务，修好后可重试。成功后时间线记入「交付完成」，看板进入已交付状态。

### 拉取远端采集

在远端使用同一任务 ID 制作并登记产物，远端文件使用单层文件名，Peer Node 从对应项目目录启动。主控机建好同 ID 的内容产物任务后运行：

```bash
duoship deliverables pull --peer <节点> --task <任务 ID>
```

命令和 MCP 的 `duoship_capture_pull` 使用节点令牌认证，校验清单和其中声明的媒体，再装入主控机的任务目录。清单上限 1 MiB，单文件上限 100 MiB，单次拉取上限 256 MiB。交付前审阅装入主控机的清单。此流程可独立于 Git 测试分支运行。

使用 `duoship node init --bind-host 0.0.0.0` 时，配置示例优先填入 Tailscale 网段的本机 IPv4 地址，其次选局域网地址。仅有回环地址时，请在分享配置前换成其他节点能访问的地址。
