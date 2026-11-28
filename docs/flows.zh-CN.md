# 任务流程

流程规定一个任务要依次完成的步骤。在工作台打开「流程编排」，新建流程或复制内置预设。可视化和 JSON 编辑同一份草稿，保存后在项目内共享。「新建任务」时先选代码或产物，再选流程并确认步骤预览。看板始终使用四个泳道，进行中的卡片显示当前步骤，任务抽屉展示完整顺序。

| 预设 | 任务类型 | 步骤 |
| --- | --- | --- |
| `duoship-standard` | 代码 | 需求确认 → 开发 → 独立审查 → 验收 → 合入 |
| `fast-solo` | 代码 | 开发 → 合入 |
| `cross-review` | 代码 | Claude 开发 → Codex 审查 → 合入 |
| `artifact-standard` | 产物 | 需求确认 → 制作 → 独立审查 → 交付 |

异议处理和批准可发生在步骤内或步骤之间。启用 Review-First 的项目，仍须取得绑定到待合入提交的独立评审结论。产物交付仍须校验实际文件和已审查的清单 SHA-256。流程进度用于记录，审查证据通过原有入口提交。

## 定义流程

自定义流程保存在 `.duoship/flows/<id>.json`，每个项目最多保存 64 个。内置预设为只读。直接修改文件后，工作台会在 JSON 有效时实时刷新。Relay Hub 按共享项目保存流程。可通过 `duoship hub import` 将本地流程随看板一并导入。定义无效、文件名与 ID 不符或占用内置 ID 时，整批导入会被拒绝。

```json
{
  "id": "backend-review",
  "name": "Backend review",
  "nameZh": "后端审查",
  "taskKind": "code",
  "steps": [
    { "id": "build", "title": "Implement", "titleZh": "开发", "kind": "agent", "actor": "codex", "sandbox": "workspace-write" },
    { "id": "verify", "title": "Review", "titleZh": "审查", "kind": "review_gate", "actor": "claude", "onFail": "build", "maxLoops": 2 },
    { "id": "land", "title": "Land", "titleZh": "合入", "kind": "human_gate", "action": "git_land" }
  ]
}
```

| 字段 | 规则 |
| --- | --- |
| 流程信息 | `id` 以小写字母或数字开头，可包含下划线和连字符，最多 48 字符。`name` 必填，`nameZh` 可选，各最多 80 字符。`description`、`descriptionZh` 各最多 240 字符。`taskKind` 默认为 `code`，也可设为 `artifact`。 |
| 步骤 | 每个流程有 1–12 步。`id` 与流程 ID 的字符规则相同，最多 32 字符，在流程内唯一。`title` 必填，`titleZh` 可选，各最多 80 字符。 |
| 类型与阶段 | `agent` 默认对应 `coding`，`review_gate` 对应 `review`，`qa_gate` 对应 `qa`，`human_gate` 对应 `land`。也可显式设置阶段 `plan`。 |
| Agent 设置 | 可指定 `actor`、`model`、`reasoningEffort`（`low`、`medium`、`high`、`xhigh`）、`target`（`any`、`local`、`auto`、设备 ID 或 `tag:<标签>`）及 `sandbox`（`read-only`、`workspace-write`、`danger-full-access`）。 |
| 执行要求 | `instructions`、`instructionsZh` 为提示文本，各最多 2,000 字符。`allowChallenge` 为可选布尔值。定义中不可包含命令、钩子或其他未知字段。 |
| 批准与回跳 | 人工门禁可设置 `action` 为 `approve`、`git_land` 或 `artifact_deliver`。`onFail` 只能指向前面的步骤。设置回跳后，`maxLoops` 可为 1–5，默认为 2。 |

流程和步骤 ID 不能使用 `constructor`、`prototype` 等保留名称。在可视化编辑器中，重命名步骤会更新指向它的回跳链接。删除回跳目标，或将目标移到引用它的步骤之后，会清除该链接和回跳次数上限。

主控根据这些声明通过现有入口派发任务。保存或推进流程只更新元数据。Agent 和权限仍由项目及设备配置决定。

## 推进任务

任务可保存 `flowId`、`currentStepId` 和 `stepLoops`。没有指定流程或流程已删除时，根据任务类型使用默认预设，并从看板状态推断当前步骤。创建任务时可只提供流程 ID 来继承任务类型。如同时提供任务类型，两者必须一致。

- `start` 激活首步或当前步，并记录时间线。
- `pass` 完成当前步，进入下一步。有关联 Git 工作树或合入门禁时，使用专用合入操作。所有产物任务都须通过交付操作完成。
- `fail` 记录失败，并在重试次数未用完时按 `onFail` 回跳。审查回跳会增加 `reviewRound`。没有回跳目标或达到熔断条件时，任务暂停在「等你拍板」并标记异议。产物审查的原有返工上限继续适用。
- `goto` 用于恢复或纠正当前步骤。跳转只记录进度。

任务有待处理异议时，先解决异议再使用 `start` 或 `pass`。在中途的人工审批步骤，可通过任务抽屉批准步骤，或在允许时提交修改意见。产物任务可以在制作开始前暂停，等待大纲审批。

从缓存状态提交 `pass` 或 `fail` 时可附带当前步骤 ID。步骤已经变化时，请求会被拒绝，可刷新后再操作。

## 命令与接口

```sh
duoship flow list
duoship flow show duoship-standard
duoship flow save ./backend-review.json
duoship task create --title "审查后端改动" --flow backend-review
duoship flow delete backend-review
```

命令使用当前连接模式。Relay 模式可加 `--project <slug>` 指定共享项目。

| MCP 工具 | 参数 |
| --- | --- |
| `duoship_flows_list` | 可选 `project_root` |
| `duoship_flow_save` | `flow` 对象，可选 `project_root` |
| `duoship_flow_delete` | `flow_id`，可选 `project_root` |
| `duoship_flow_step` | `task_id`、`action`，可选 `step_id`、`project_root`。使用 `goto` 时必须传 `step_id`。 |

`duoship_board_create` 和 `duoship_board_update` 支持 `flowId`，更新还支持 `currentStepId`。`duoship_timeline_append` 可传 `step_id` 把时间线条目关联到流程步骤。

`GET /api/flows` 返回 `{ "flows": [...] }`，`GET /api/state` 也包含 `flows`。通过 `POST /api/flows` 新建流程、`PUT /api/flows/:id` 替换自定义流程、`DELETE /api/flows/:id` 删除流程。向 `POST /api/tasks/:id/flow` 提交 `{ "action": "pass", "stepId": "build" }` 可推进步骤，响应包含 `task`、`stage`，以及适用的回跳或熔断信息。写入会推送 `board_changed`，步骤推进同时推送 `timeline_delta`。设备通过 Hub 调用相同接口时添加前缀 `/_hub/projects/:slug`。

[English](./flows.md)
