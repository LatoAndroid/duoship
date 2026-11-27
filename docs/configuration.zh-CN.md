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
