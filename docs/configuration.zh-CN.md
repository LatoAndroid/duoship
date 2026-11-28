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

## 3. 设备连接方式（`~/.duoship/mesh.json`）

运行 `duoship mode show` 查看当前模式，运行 `duoship mode set <模式>` 保存选择。切换后重启工作台。单次启动时，`duoship ui --mode <模式>` 优先于环境变量 `DUOSHIP_CONNECTION_MODE`，环境变量优先于配置文件。`duoship ui --relay <地址>` 和 `duoship ui --relay-config [<文件>]` 都会选用中继模式。

| 模式 | 设备连接方式 |
| --- | --- |
| `local` | 任务和验收都在本机执行。 |
| `lan` | 直连同一可信局域网里的设备，主控读取 `modes.lan.peers`。 |
| `tailscale` | 直连同一 Tailscale 网络里的设备，主控读取 `modes.tailscale.peers`。可在主控机运行 `tailscale serve --bg http://127.0.0.1:4600` 生成私有浏览器链接。 |
| `relay` | 在自己的 HTTPS 服务器上运行共享工作台，再用 `duoship join` 加入每台电脑。设备主动向外连接，并在登录后自动启动。参见[自托管步骤](self-hosting.zh-CN.md)。 |

中继模式下，MCP、`duoship task` 和 `duoship timeline` 使用同一个共享看板。项目 ID 来自 `.duoship/project.json` 的项目名或目录名。各电脑的目录名不同时，可以设置同一个 `DUOSHIP_HUB_PROJECT`，命令行看板操作也可以传 `--project`。用 `duoship service install|restart|stop|status` 管理自动启动。

直连时，在节点电脑上运行 `duoship node init --mode lan --name qa-laptop` 或 `duoship node init --mode tailscale --name qa-laptop`。局域网模式只识别 `10/8`、`172.16/12` 和 `192.168/16` 的 IPv4 地址。Tailscale 模式只识别 `100.64/10` 的 IPv4 地址。找不到对应地址时会报错，也可用 `--bind-host <IP>` 手动指定。然后在节点的项目目录运行 `duoship node start --mode <模式>`，或使用生成的启动脚本。

在主控机上将节点配置添加到对应模式。Unix 上请将 `mesh.json` 权限设为 `0600`，通过私密渠道交换配置。切换模式会保留已保存的设备条目。

```json
{
  "self": "dev-mac",
  "mode": "lan",
  "modes": {
    "lan": {
      "peers": {
        "qa-laptop": { "url": "http://192.168.1.40:4590", "token": "<节点令牌>", "tags": ["qa"] }
      }
    },
    "tailscale": {
      "peers": {
        "qa-laptop": { "url": "http://100.64.1.40:4590", "token": "<节点令牌>", "tags": ["qa"] }
      }
    }
  }
}
```

没有设置模式或启动覆盖项时，已有顶层 `peers` 配置仍按兼容模式运行。兼容模式下的 `node init --bind-host 0.0.0.0` 仍优先选 Tailscale 网段地址，其次选局域网地址。迁移时，把已有设备条目复制到对应模式，再切换模式。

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

命令和 MCP 的 `duoship_capture_pull` 通过当前模式的连接校验清单和其中声明的媒体，再装入主控机的任务目录。清单上限 1 MiB，单文件上限 100 MiB，单次拉取上限 256 MiB。交付前审阅装入主控机的清单。此流程可独立于 Git 测试分支运行。

QA 证据文件通过同一连接流式拉取，每个文件上限为 25 MiB。
