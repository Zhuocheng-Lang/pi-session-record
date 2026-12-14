---
kind: normative
applies_to: 0.2.0
tracks:
  - src/domain/note.ts
  - src/knowledge/freshness.ts
  - src/knowledge/provenance.ts
---

# 00. 术语表

[总览](01-overview.md)定义契约。本表区分检索结果里容易混淆的字段。代码标识符沿用 0.1.1 工具的拼写。

## 1. 记录与句柄

| 术语 | 含义 | 边界 |
|---|---|---|
| `record` | 已存储的 `trace` 或 `note`。 | Pi 的一行 JSONL 可能只提供树结构，没有可检索的正文。 |
| `trace` | 从 Pi 条目提取的证据，用 `sessionId` 和 `entryId` 定位。 | 工具请求本身不能证明执行成功。 |
| `note` | 显式写入 `notes/rec_<8hex>.md` 的论断或交接。 | 保存不代表人类认可。 |
| `record handle` | 带有详情定位信息的检索结果。 | 轨迹组顶层重复最佳命中；计数时只算一次 `hits`。 |
| `request` | 调用方为一次保存意图指定的重试键。 | 后续读取使用返回的 `id`。 |

## 2. 身份与可见性

- `cwd` 是工作目录；`projectRoot` 是最近的项目边界或回退路径。进入嵌套包可能改变项目根。
- `realm` 选择一个物理存储区。`workspace` 覆盖该分区内所有项目，包括映射到同一分区的多个目录。
- `scope` 表示笔记的存储范围，也用于选择轨迹检索范围。`global` 指独立的共享笔记库。`promote` 只把项目笔记提升到工作区；`publish` 是经过审阅的发布操作，创建独立全局副本并保留原件。[矩阵](01-overview.md)区分省略和显式指定作用域。

## 3. 用途与状态

`noteKind` 表示作者的意图。`decision` 记录选择及理由，`gotcha` 说明故障及触发条件，`reference` 留下操作方法或事实，`handoff` 交代未完成的工作与下一步。工具校验分类，不判断内容质量。

`status` 控制默认检索。新笔记为 `active`。`resolved` 表示事项办结，`archived` 表示暂时收起，两者均可重开。`superseded` 表示已有后继取代该笔记，或后继清除后旧笔记仍保留此状态。`supersedes` 指向前任，`supersededBy` 指向后继。[状态转换](03-record-primitives.md)列出前置条件。

## 4. 作者、认可与字节校验

`provenance` 分别记录 `author`（`agent`、`human` 或 `unknown`）、`approvedBy`（`none`、`human` 或 `unknown`）和结构化 `evidence` 引用。读取、重建或发布都不会把 Agent 决定变成人类认可的决定。没有该字段的旧文件报告未知作者和认可方。

`anchor` 记录保存时的位置、会话叶节点、可用的版本号和 `fileStamps`。叶节点定位保存现场，未必是证明结论的条目。`freshness` 按以下优先级比较当前文件与保存的 SHA-256 前缀：

1. `missing`：至少一个路径缺失或不再是普通文件。
2. `modified`：至少一个摘要不同。即便 `missing` 优先，`modifiedFiles` 仍可列出变化。
3. `verified`：至少有一个文件戳，且所有摘要相同。未列出的依赖不在校验范围内。
4. `unanchored`：没有文件戳。

检索句柄改为返回 `unchecked`，变化列表为空并省略文件戳，不执行锚定 I/O。详情读取才计算上述四种状态。`verified` 仅表示“锚定文件未变”，不表示工程结论有效或获得人类认可。

## 5. 历史与恢复

- `onActiveBranch` 标记条目是否在已索引叶节点的祖先链上。`focused entry` 是本次读取的目标，也可以位于旧分支。
- `entry_touch` 保存规范化路径和操作。`incompleteNested` 标记已知缺口；值为假也不能保证覆盖所有文件操作。
- `incremental tailer` 从保存的游标继续导入完整行。`derived index` 可从尚存的数据源重新生成。[恢复章节](05-durability-and-recovery.md)列出还承担持久状态的 SQLite 表。

## 6. 容易误导的说法

“记忆”没有说明来源，应写明轨迹或笔记。“忘记”混淆了办结、归档和清除。“过期”暗示了扩展并未实现的时间策略。“零开销”把按需检索与工具声明、索引维护的成本混为一谈。

[设计总览](01-overview.md) · [English](../00-terminology.md)
