---
kind: normative
applies_to: 0.1.0
tracks:
  - src/core/storage.ts
  - src/extension.ts
---

# 00. 术语表

本文固定 `pi-session-record` 在 `0.1.0` 的词汇。每个条目定义一个术语，说明它与最邻近概念的边界，并列出 `01-overview.md` 中依赖该术语的章节。

三条规则约束本系列中的所有术语：

1. 每个术语在所有文档中保持唯一含义；不同的概念必须使用不同的术语。
2. 同义词视为缺陷；若两个词指代同一事物，其中一个必须在 §8 中废弃。
3. 代码标识符在所有语言版本中保留完全一致的拼写与反引号：`record_search`、`rec_<8hex>`、`scope: "workspace"`、`ToolResultMessage.nestedCalls` 与 `incompleteNested`。

---

## 1. 核心对象与标识符

### `record`（记录）

`record` 是 `pi-session-record` 存储与检索的最小持久单元，归属于 `trace` 或 `note` 两种类型之一。

`~/.pi/agent/sessions/**/*.jsonl` 中的原始行只是宿主上游转录数据而非 `record`；`record` 携带已解析的 `realm` 与 `projectRoot` 元数据、结构化工具溯源信息以及双通道检索词元。

`01-overview.md` §1、§2 与 §4 依赖本术语。

### `record handle`（记录句柄）

`record handle` 是 `record_search` 返回的紧凑结构化描述符，用于唯一指向一条 `note`（`rec_<8hex>`）或一处 `trace` 命中点（`sessionId` 加 `entryId`），而不把完整正文灌入模型上下文。

完整正文留在磁盘上，仅在 `record_read` 请求有界切片时进入模型上下文。

`01-overview.md` §7（`C2`）与 §8 依赖本术语。

### `note id`（笔记 ID）

`note id` 是 `record_save` 创建 `note` 时分配的不可变标识符 `rec_<8hex>`。运行时绝不复用 `note id`。

`sessionId` 与 `entryId` 属于 Pi 的 `SessionManager`，而 `note id` 属于 `pi-session-record` 并直接对应磁盘文件 `notes/rec_<8hex>.md`。

`01-overview.md` §4、§7（`C6`、`C8`）与 §8 依赖本术语。

---

## 2. 物理分区与可见性作用域

### `realm`（身份分区）

`realm` 是磁盘上的物理存储分区（`~/.pi/agent/session-record/realms/<realm>/`），用于将属于同一身份边界（如 `school`、`personal` 或 `default`）的全部 `trace` 数据、`note` 文件与 `index.sqlite` 表彻底隔离。

`scope` 控制同一 `realm` 内部的可见范围，而 `realm` 在文件系统与数据库层面做物理切分，保证查询与词频统计绝不跨越身份边界。

`01-overview.md` §3、§5、`R3` 与 `R4` 依赖本术语。

### `projectRoot`（项目根目录）

`projectRoot` 是当前 `realm` 内最近一层项目边界经 `realpathSync` 归一化后的目录路径，由 `.jj`、`.git`、`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod` 或 `.pi/session-record.json` 标识；若工作区根目录下直接存放无包管理器的独立目录，则取该一级子目录。

进程当前目录 `cwd` 可以位于任意深度的子目录，而同一项目下所有子目录解析出的 `projectRoot` 恒定一致。

`01-overview.md` §3 与 §5 依赖本术语。

### `scope`（可见性作用域）

`scope` 是 `record` 的可见性层级，取值为 `project`、`workspace` 或 `global`。

保存时长与 `scope` 无关；所有 `scope` 均持久落盘，`scope` 仅决定哪些工作目录在检索时可见该 `record`。

`01-overview.md` §2、§5 与 §6 依赖本术语。

### `project`（项目级作用域）

`project` 是默认 `scope` 取值，将 `record` 限制在解析出的 `projectRoot` 与该记录一致的会话中可见。

`workspace` 覆盖同一 `realm` 下的全部项目，而 `project` 隔离单项目内部的架构决策、交接单与会话轨迹。

`01-overview.md` §5 与 §6 依赖本术语。

### `workspace`（工作区级作用域）

`workspace` 是覆盖当前 `realm` 全域的 `scope` 取值，使一条 `record` 对解析到同一 `realm` 的所有 `projectRoot` 可见。

`global` 用于跨 `realm` 共享基础设施笔记，而 `workspace` 严格封闭在当前 `realm` 边界之内。

`01-overview.md` §5、§6 与 `R4` 依赖本术语。

### `global`（本机全局作用域）

`global` 是存储在 `~/.pi/agent/session-record/global/` 下的本机级 `scope` 取值，仅允许存放不含身份敏感信息的本机环境与工具链 `note` 记录。

`trace` 记录在结构上禁止进入 `global`（`R3`），因为每次会话都运行在归属特定 `realm` 的具体 `cwd` 中。

`01-overview.md` §5、§6 与 `R3` 依赖本术语。

### `promote`（作用域提升）

`promote` 是单向的 `record_update` 动作（`action: "promote"`），用于将已有 `note` 从 `project` 提升至 `workspace`，或从 `project` / `workspace` 提升至 `global`。

将 `note` 缩窄回更小 `scope` 被明确禁止，因为更大 `scope` 中的后续会话可能已经引用了它的 `rec_<8hex>` 标识符。

`01-overview.md` §5 与 §8 依赖本术语。

---

## 3. 记录类型与子类型

### `trace`（会话轨迹）

`trace` 是从已持久化 Pi `SessionEntry` 对象确定性提取的只追加、不可变历史记录，涵盖用户提问、助手正文、`codemode` 的 `// goal:` 头部、`ToolResultMessage.nestedCalls`、`entry_touch` 文件路径、`compaction` 压缩摘要与 `branch_summary` 分支摘要。

`trace` 只证明过去某次轮次发生过什么；一项结论在当下是否继续成立，由 `note` 及其 `freshness` 校验回答。

`01-overview.md` §1、§4、`R1` 与 §7（`C3`、`C4`）依赖本术语。

### `note`（固化笔记）

`note` 是通过 `record_save` 或 `/record` 显式写入的记录，以 `notes/rec_<8hex>.md` 为权威源文件落盘，携带闭合枚举 `noteKind`、生命周期 `status` 与溯源 `anchor`。

自动生成的上下文摘要（`compaction` 与 `branch_summary`）仍归入 `trace`；`note` 永远代表为后续会话显式保存的工程断言。

`01-overview.md` §1、§4、`R1`、`R2` 与 §7（`C5`、`C6`）依赖本术语。

### `noteKind`（笔记子类型）

`noteKind` 将 `note` 的工程用途划分为四个闭合取值：`decision`、`gotcha`、`reference` 或 `handoff`。

自由标签 `tags` 用于按主题聚类，而 `noteKind` 决定生命周期预期与检索排序呈现：

- `decision` 记录架构或实现选型、被排除的备选方案及其支撑证据。
- `gotcha` 记录已验证的隐蔽故障根因、环境陷阱或反直觉失效模式及修复方式。
- `reference` 记录可复用的命令配方、模块入口地图或外部接口契约。
- `handoff` 记录跨会话未完成工作、已达成进展、阻塞项与下一会话的接手动作。

`01-overview.md` §4 与 §8 依赖本术语。

---

## 4. 生命周期状态与流转（`C1`、`C10`）

### `active`（活跃态）

`active` 是新保存 `note` 的初始 `status`，也是 `record_search` 的默认过滤状态。

历史状态（`resolved`、`superseded`、`archived`）仍可通过 `record_read` 或 `status: "all"` 按需读取，同时保证默认检索结果不被过时条目淹没。

`01-overview.md` §4、`R2` 与 §7（`C1`）依赖本术语。

### `supersede`（取代）

`supersede` 是由 `record_save({ supersedes })` 触发的原子状态转换，将新创建的 `active` `note` 与一条或多条旧 `note` 双向关联，并将旧记录标记为 `superseded`。

原地覆写会抹掉旧方案被推翻的原因，而 `supersede` 完整保留双向演变链（`supersedes` 与 `supersededBy`）。

`01-overview.md` §4、`R2` 与 §7（`C1`）依赖本术语。

### `resolved`（已结单）

`resolved` 是后续会话完成某条 `handoff`（或阶段性任务 `note`）后，通过 `record_update({ action: "resolve" })` 设定的终态 `status`。

`superseded` 表示新结论推翻并替代了旧结论，而 `resolved` 表示交接事项本身已经办结，无需生成替代 `note`。

`01-overview.md` §4、`R2` 与 §7（`C1`）依赖本术语。

### `archived`（已归档）

`archived` 是通过 `record_update({ action: "archive" })` 设定的非破坏性状态，使不再相关的 `note` 退出默认检索但保留磁盘上的 `notes/rec_<8hex>.md`；`action: "reopen"` 可将其恢复为 `active`。

`purge` 会永久销毁字节，而 `archived` 可逆，因此允许 Agent 在无需打断人类确认的前提下执行。

`01-overview.md` §4 与 §7（`C1`、`C10`）依赖本术语。

### `purge`（物理清除）

`purge` 是通过 `record_update({ action: "purge" })` 触发的破坏性操作，用于永久删除 `note` 文件或从 `index.sqlite` 中彻底抹除指定 `sessionId` 的 `trace` 索引，强制要求通过 `ctx.ui.confirm()` 获得人类主权确认。

`archived` 与 `context_edit` 仅在常规检索中隐藏记录而不销毁审计文件；`purge` 物理销毁数据，因此必须经过人类授权门禁（`C10`）。

`01-overview.md` §7（`C1`、`C10`）与 §8 依赖本术语。

---

## 5. 溯源与新鲜度（`C3`、`C5`）

### `anchor`（溯源锚点）

`anchor` 是 `record_save` 自动采集并写入 `note` 的客观环境快照，包含 `sessionId`、`leafEntryId`、`cwd`、`projectRoot`、`vcs` 版本标识（`.jj` 或 `.git`），以及 `files` 列表中每个路径的 `fileStamps`（`size`、`mtimeMs`、`sha256Prefix`）。

模型在正文中手写的路径引用可能遗漏或失真，而 `anchor` 在保存瞬间直接从 `SessionManager` 与文件系统确定性采集。

`01-overview.md` §4 与 §7（`C5`）依赖本术语。

### `freshness`（新鲜度）

`freshness` 是在读取或列举 `note` 时，将其 `anchor.fileStamps` 与当前磁盘文件实时比对计算出的校验状态：

- `verified` 表示所有锚定文件均存在且内容摘要与保存时一致。
- `modified` 表示至少一个锚定文件在保存后发生了字节变更，变更路径列于 `modifiedFiles`。
- `missing` 表示至少一个锚定文件已从磁盘删除或移走。
- `unanchored` 表示该 `note` 保存时未提供 `files` 锚定路径。

自然流逝的时间不决定 `freshness`；半年前保存但源码未动的记录依然是 `verified`，十秒前刚被改写过源码的记录立即变为 `modified`。

`01-overview.md` §4、§7（`C5`）与 §10 依赖本术语。

### `entry_touch`（文件触碰索引）

`entry_touch` 是将直接工具调用与 `ToolResultMessage.nestedCalls` 中规范化后的文件路径及操作类型（`read`、`write`、`edit`）映射回 `(sessionId, entryId)` 的关系索引表。

全文检索匹配自然语言词元，而 `entry_touch` 精确回答结构化反查（`touchedPath`）——历史上哪些会话读取或修改过指定文件。

`01-overview.md` §7（`C3`、`C7`）与 §8 依赖本术语。

### `incompleteNested`（嵌套记录不完整标记）

`incompleteNested` 是当 `nestedCalls.complete` 为 `false`，或嵌套调用因 `argumentsBytes` 超出宿主捕获上限导致 `arguments` 被省略时，在 `trace` 工具记录上置位的布尔标记。

在 `incompleteNested: true` 前提下未查到某路径，意味着宿主裁剪了嵌套参数元数据，而不能证明该脚本未触碰其他文件。

`01-overview.md` §7（`C3`）与 §10 依赖本术语。

### `onActiveBranch`（活跃分支标记）

`onActiveBranch` 是标识某条 `trace` 条目是否位于当前会话 `leafEntryId`（`ctx.sessionManager.getLeafId()`）祖先链上的布尔属性。

被 `/tree` 切走的废弃分支条目仍保存在只追加会话树中供回溯找回，而 `onActiveBranch` 确保活跃主线上的记录在检索排序中优先于废弃分支。

`01-overview.md` §7（`C3`、`C7`）与 §8 依赖本术语。

---

## 6. 索引、并发与重放安全（`C6`–`C9`）

### `derived index`（派生索引）

`derived index` 是 `index.sqlite` 内的 SQLite FTS5 虚拟表与笔记元数据镜像表集合，可随时丢弃并由 `notes/rec_<8hex>.md` 与基础 `trace` 表确定性重建。

`notes/rec_<8hex>.md` 与 Pi 会话 `.jsonl` 文件是主数据资产；`index.sqlite` 负责加速检索，而不把人工与模型沉淀的知识锁死在二进制库里（`C6`）。

`01-overview.md` §7（`C6`）依赖本术语。

### `incremental tailer`（增量追尾器）

`incremental tailer` 是记录 `(sessionFile, inode, byteOffset, mtimeMs)` 水位线、仅按有界批次读取 `~/.pi/agent/sessions/**/*.jsonl` 新增尾部字节的导入通道。

会话内生命周期钩子（`turn_end`、`session_shutdown`）负责实时同步当前进程，而 `incremental tailer` 在不重复解析旧文件的前提下补齐未挂载扩展或因 `SIGKILL` 中断的历史会话。

`01-overview.md` §7（`C8`、`C9`）依赖本术语。

### `request key`（幂等请求键）

`request key` 是调用方传给 `record_save` 的可选字符串参数（`request`），用于执行不覆盖发布（no-replace publication）：同一 `realm` 内携带相同 `request key` 的重复调用直接返回首次创建的 `note`，绝不产生重复记录。

`note id`（`rec_<8hex>`）命名创建出的记录实体，而 `request key` 命名调用方发起的这一次写入意图（`C8`）。

`01-overview.md` §7（`C8`）与 §8 依赖本术语。

---

## 7. 宿主交互面（`C2`）

### `pull-only retrieval`（纯拉取式检索）

`pull-only retrieval` 是指历史记录仅在模型主动调用 `record_search` / `record_read`，或人类显式执行 `/record pickup` 时才进入 LLM 请求的交互准则。

静默提示词注入会在每轮篡改 `~/.pi/agent/SYSTEM.md` 或塞入隐藏前缀，不仅在无需历史的轮次白白消耗上下文预算，还会频繁击穿模型服务商的前缀缓存（`C2`）。

`01-overview.md` §2 与 §7（`C2`）依赖本术语。

### `focused entry`（聚焦条目）

`focused entry` 是 `record_read({ sessionId, entryId })` 指定的那条 `trace` 条目。它排在返回窗口的首位，携带分页的 `text`、`nestedCalls` 与 `toolCalls` 证据，并在容量允许时带上自身的 `goals` 与 `touches`。

窗口内的其余条目只是上下文：各自返回 `goalCount`、`touchCount` 与 240 字符的 `text` 预览并标记 `focused: false`；当后续 `record_read` 以其作为 `entryId` 读取时，它才成为 `focused entry`。会超出上限的窗口会裁掉尾部条目，并把数量报在 `omittedEntries` 中。

`01-overview.md` §7（`C2`、`C3`）与 §8 依赖本术语。

---

## 8. 废弃与禁用词汇

以下词汇在本项目代码与文档中明确禁用：

### `agent memory` / `long-term memory`（智能体记忆 / 长期记忆）

作为设计术语废弃。该说法把被动历史轨迹（`trace`）、显式工程断言（`note`）以及自动改写系统提示词的画像注入混为一谈。文档必须指明 `trace` 或 `note` 并声明其 `scope`。

### `auto-extract` / `background reflection`（自动提炼 / 后台反思）

在架构上排除（`R1`）。每轮对话后暗自调用后台模型把聊天记录浓缩成永久结论，既引入未经证实的猜测，又产生隐蔽开销。`trace` 捕获保持纯确定性；`note` 固化必须经由 `record_save` 显式完成。

### `TTL expiration`（基于时间的过期淘汰）

排除作为有效性判据（`C5`）。距离创建时间的长短既不能推翻一条源码未动的架构约束，也不能证明一条五秒前刚被改写过源码的记录依然有效。有效性判断统一使用 `freshness`（`verified`、`modified`、`missing`、`unanchored`）与 `supersede`。

### `forget`（作为单一工具动词）

废弃。该词把三种安全契约截然不同的操作揉成一团：办结交接单（`action: "resolve"`）、归档过时笔记（`action: "archive"`），以及需经 `ctx.ui.confirm()` 人类确认的物理销毁（`action: "purge"`）。统一使用带显式 `action` 的 `record_update`。
