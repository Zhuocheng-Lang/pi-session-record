---
kind: normative
applies_to: 0.1.1
tracks:
  - src/core/storage.ts
  - src/extension.ts
---

# 01. 心智模型

## 1. 论点

跨会话连续性取决于把“历史证据”与“当前断言”分开，并把两者严格关进显式的身份边界之内。

被动的 `trace` 证明过去某次会话在特定时刻说过什么、跑过什么、观察到什么。显式保存的 `note` 陈述一项工程结论、踩坑根因、参考配方或跨会话交接计划，并直接锚定到产生该结论的源码文件与会话节点。将 `trace` 与 `note` 拆开，既能保留完整的历史细节回溯能力，又不会让原始工具日志淹没当前有效决策，更不会把未经核实的聊天片段抬升为永久指令。

---

## 2. 为什么“智能体记忆”是错的抽象

这个日常说法把三个彼此独立变化的决定捆成了一个词：

1. **记录性质** —— 一条数据究竟是被动的历史证据（`trace`），还是显式固化的工程断言（`note`）。
2. **`realm` 内的可见性 `scope`** —— 在物理隔离的身份分区（`realm`）内部，哪些工作目录有权检索到这条数据（`project`、`workspace` 或 `global`）。
3. **进入上下文的路径** —— 历史信息是通过有界的 `pull-only retrieval`（`record_search`、`record_read`）按需拉取，还是每轮静默篡改系统提示词。

`@earendil-works/pi-coding-agent` 宿主上的两条已验证事实直接决定了这三个维度的工程形态：

- **宿主会话是只追加的条目树，且 `codemode` 的真实动作记录在 `ToolResultMessage.nestedCalls` 上。** 只索引顶层助手文本并丢弃非报错 `toolResult` 消息，会彻底丢失 `// goal:` 脚本意图、嵌套 `read` / `write` / `edit` 触碰过的文件路径以及命令执行结果。
- **动态注入系统提示词会对每一轮对话收税，并击穿模型服务商的前缀缓存。** `pull-only retrieval` 将常规轮次的提示词开销保持为零（`C2`），同时通过 `outputSchema` 向 `codemode` 脚本提供强类型 `structuredContent`。

---

## 3. 物理隔离前提：`realm` 与 `projectRoot`

在打开任何存储文件之前，任意工作目录都会确定性地解析为唯一的 `realm` 与唯一的 `projectRoot`：

1. `realpathSync` 先将 `cwd` 归一化，防止软链接把同一个项目拆成两份索引。
2. 按最长路径前缀匹配 `~/.pi/agent/session-record/config.json` 选定当前 `realm`（例如 `school`、`personal` 或 `default`）。每个 `realm` 独占物理隔离目录 `~/.pi/agent/session-record/realms/<realm>/`（权限 `0700`），内含独立的 `index.sqlite` 与 `notes/` 目录（文件权限 `0600`）。
3. 在当前 `realm` 边界内向上查找最近的 `.jj`、`.git`、`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod` 或 `.pi/session-record.json` 作为 `projectRoot`。若某目录直接位于工作区根级 `realm` 之下且无上述标记文件，则直接取该一级子目录作为 `projectRoot`。

---

## 4. 维度 A —— 记录类型（`trace` vs `note`）

| 属性 | `trace` | `note` |
|---|---|---|
| 创建触发源 | 会话与回合边界被动确定性同步 | 显式调用 `record_save` 工具或 `/record` 命令 |
| 权威数据源 | Pi 会话 `.jsonl` 加 `index.sqlite` 基础关系表 | 规范化 Markdown 文件 `notes/rec_<8hex>.md` |
| 可变性 | 只追加、不可篡改（受 `context_edit` 与 `purge` 约束） | 显式状态机（`active`、`resolved`、`superseded`、`archived`） |
| 细分子类 | `SessionEntry` 角色（`user`、`assistant`、`toolResult`、`compaction`、`branch_summary`） | 闭合枚举 `noteKind`：`decision`、`gotcha`、`reference`、`handoff` |
| 有效性判据 | 历史时间戳与 `onActiveBranch` 分支归属 | 基于 `anchor.fileStamps` 的实时 `freshness` 校验 |

### 推导规则 R1 —— 被动捕获只记证据，固化断言必须显式写入

回合与会话钩子以零模型调用的方式将已持久化的 `SessionEntry` 提取为 `trace`。把一次排查结论转化为持久 `note`，必须由掌握现场证据的 Agent 或人类显式调用 `record_save` 完成。系统绝不在后台调用模型把聊天流水自动改写成 `note` 文件。

### 推导规则 R2 —— 取代与结单在不抹除历史的前提下淘汰过时条目

推翻过时的 `decision`、`gotcha` 或 `reference` 时调用 `record_save({ supersedes })`，将新生成的 `rec_<8hex>` 与旧记录双向链接，并将旧记录置为 `superseded`。办结跨会话 `handoff` 时调用 `record_update({ action: "resolve" })`，将其置为 `resolved`。默认 `record_search` 仅返回 `status: "active"` 的笔记，而 `record_read` 与 `status: "all"` 完整保留演变审计链。

---

## 5. 维度 B —— 可见性作用域（`project`、`workspace`、`global`）

| `scope` | 存储归属 | 可见范围 | `record_save` 默认值 | 可单向提升至 |
|---|---|---|---|---|
| `project` | 当前 `realm`（`realms/<realm>/`） | 解析出相同 `projectRoot` 的会话 | 是 | `workspace`、`global` |
| `workspace` | 当前 `realm`（`realms/<realm>/`） | 同一 `realm` 内的全部 `projectRoot` | 否 | `global` |
| `global` | 本机全局区（`global/`） | 本机所有 `realm`（仅限 `note`） | 否 | —— |

`promote`（`record_update({ action: "promote" })`）只允许沿 `project -> workspace -> global` 单向扩大 `note` 的可见范围，拒绝逆向缩窄。

### 推导规则 R3 —— `global` + `trace` 在结构上禁止存在

每一次 Pi 会话都运行在归属于特定 `realm` 的具体 `cwd` 中。把原始会话 `trace` 写入 `global` 会直接将文件路径、执行命令与对话原文泄露到其他身份分区（例如在 `school` 与 `personal` 之间串流）。只有显式撰写且剥离了身份敏感信息的 `note` 才允许指定 `scope: "global"`。

### 推导规则 R4 —— `realm` 隔离靠物理分库，`scope` 可见性在分区内逻辑收敛

运行在 `realm = "school"` 下的进程只打开 `realms/school/index.sqlite` 与只读合并的 `global/index.sqlite`。该进程绝不打开 `realms/personal/index.sqlite` 或 `realms/personal/notes/`。身份边界靠未打开的文件描述符保证，而不靠易漏写的 SQL 过滤条件保证。

---

## 6. 空间矩阵：3 种作用域 × 2 种记录类型

| `scope` \ 类型 | `trace` | `note` |
|---|---|---|
| `project` | **项目黑匣子。** 本项目的历史提问、`codemode` 目标、`entry_touch` 文件轨迹、报错与分支摘要。 | **项目记录本。** 锚定到本项目源码的 `decision`、`gotcha`、`reference` 与待接手 `handoff`。 |
| `workspace` | **同分区跨项目回溯。** 同一 `realm` 下其他项目曾如何配置工具或排查同类故障。 | **工作区经验册。** 同一 `realm` 下所有项目共享的工程规范、环境排障结论与参考命令。 |
| `global` | **构造性禁止（`R3`）。** 原始对话严禁离开所属 `realm`。 | **本机基础设施库。** 可在所有 `realm` 安全读取的操作系统、工具链与 Pi 宿主事实。 |

---

## 7. 横切契约

`pi-session-record` 的每项操作均同时遵守以下十条契约：

### C1. 生命周期状态将当前有效指引与历史档案严格分离

`trace` 条目入库后不可篡改。`note` 记录初始为 `active`，经显式动作流转为 `resolved`、`superseded` 或 `archived`（`action: "reopen"` 可将 `archived` 或 `resolved` 恢复为 `active`）。默认检索始终将 `active` 笔记排在按会话聚合的 `trace` 命中之前。

### C2. 零常态提示词税与有界三通道返回

扩展绝不修改 `~/.pi/agent/SYSTEM.md` 或每轮系统提示词前缀。`session_start` 仅通过 `ctx.ui.setStatus()` 向人类展示当前项目待接手的 `handoff` 数量。所有工具均声明 `outputSchema`，同时返回面向模型的有界 `content`、面向 `codemode` 的强类型 `structuredContent` 以及面向 TUI 的 `details`。模型可见文本上限为 12 000 字符，因此 `note` 正文切片默认 8 000 字符，`trace` 窗口以 `focused entry` 开头，其余条目只返回计数与 240 字符预览。窗口或检索页若会超出上限，会自行裁掉尾部并报出 `omittedEntries` 或 `omitted`，模型因此永远拿不到被切断一半的 JSON。

### C3. `codemode` 与会话树一等公民提取

同步逻辑直接读取 `ctx.sessionManager.getEntries()` 与 `ctx.sessionManager.getLeafId()`。提取器完整记录 `// goal:` 注释、`ToolResultMessage.nestedCalls`、规范化的 `entry_touch` 文件路径、`parentSession` 血缘、`compaction` 与 `branch_summary` 节点以及 `onActiveBranch` 标记，自动屏蔽被 `context_edit` 置空的条目，并在 `nestedCalls.complete` 为 `false` 或嵌套参数因超长被宿主裁剪时诚实标记 `incompleteNested`。

### C4. 无痕会话绝不留下 `trace`

当 `ctx.sessionManager.getSessionFile()` 返回 `undefined`（即 `pi --no-session`）时，被动 `trace` 同步立即旁路跳过。显式 `record_save` 仅在调用方主动发起时才执行写入。

### C5. 基于文件内容的 `freshness` 取代基于时间的过期猜测

`record_save` 自动为每条 `note` 打上 `anchor` 快照，记录 `sessionId`、`leafEntryId`、`cwd`、`projectRoot`、`.jj` 或 `.git` 版本号以及关联文件的 `fileStamps`（`size`、`mtimeMs`、`sha256Prefix`）。`record_search` 与 `record_read` 实时比对当前磁盘状态，返回 `verified`、`modified`（附带 `modifiedFiles`）、`missing` 或 `unanchored`。

### C6. 纯文本 Markdown 持有 `note` 真相，SQLite 仅作 `derived index`

每条 `note` 均通过写临时文件、`fsync` 与原子 `rename(2)` 落盘为 `notes/rec_<8hex>.md`。`index.sqlite` 仅镜像元数据与 FTS5 倒排表；人类在外部直接编辑 `notes/rec_<8hex>.md` 后可通过 `mtimeMs` 与 `size` 增量重索引，且 FTS5 表损坏时可随时从 `notes/rec_<8hex>.md` 与基础 `trace` 表无损重建。扩展自己写入的笔记不再依赖这两个字段判定是否变更；解析失败的文件只会被跳过而不会拖垮整个存储：`/record stats` 在 `broken` 下列出它，`/record edit` 返回原文用于修复。

### C7. 中英双通道加代码标识符拆词的 `O(K)` 检索

`node:sqlite` FTS5 维护双通道词元：`chars` 通道存放中文单字与代码切分子词（`snake_case`、`camelCase`、路径片段），`grams` 通道存放中文双字与完整标识符。检索先取最稀有锚点执行 `ORDER BY rowid DESC LIMIT K` 早停召回（耗时不随总库体积增长），再按双字/词元覆盖率与 `onActiveBranch` 重排，并将 `trace` 命中按 `sessionId` 聚合。

### C8. 声明式重放安全与幂等导入

`record_search` 与 `record_read` 纯只读无副作用。`trace` 同步按 `(sessionId, entryId)` 幂等去重，`incremental tailer` 按 `(sessionFile, inode, byteOffset)` 推进水位线。`record_save` 支持可选 `request key` 执行不覆盖发布，中断重试会直接返回首次创建的 `rec_<8hex>` 句柄。幂等键与其 `scope` 一起摘要，`project` 作用域还计入 `projectRoot`，因此同一键不会串到同分区的另一个项目。

### C9. 多进程 WAL 并发安全与非致命降级

所有连接均以 `journal_mode = WAL` 与 `busy_timeout = 5000` 打开 `index.sqlite`。回合同步采用毫秒级单事务且绝不在事务内做外部 I/O；批量追尾与 `/record sync` 分批提交并在批间让出事件循环。任何存储层异常每会话仅告警一次，绝不阻断用户当前对话轮次。

### C10. 破坏性 `purge` 强制经过人类主权门禁

Agent 可在契约范围内自主执行结单、取代、归档、重开与提升。物理销毁数据（`record_update({ action: "purge" })`）必须在交互式会话中通过 `ctx.ui.confirm()` 获得人类确认，在无 UI 的单次运行模式下直接拒绝执行。

---

## 8. 最小原语表面

四个模型工具、一个斜杠命令与一个状态栏指示器完整覆盖上述空间：

| 接口表面 | 职责 |
|---|---|
| `record_search` | 按 `query`、`noteKind`、`status`、`scope`、`touchedPath` 与 `since` 对 `note` 及按会话聚合的 `trace` 句柄做排序检索与过滤列举。 |
| `record_read` | 有界展开单条 `rec_<8hex>` `note`（含实时 `freshness` 与取代链）或展开指定 `sessionId` 在 `entryId` 前后的分支窗口。窗口以目标条目开头，返回分页正文与工具证据；其余条目只带计数与 240 字符预览，需以其作为 `entryId` 重新读取才能展开，被文本上限挤掉的条目数由 `omittedEntries` 报出。 |
| `record_save` | 显式创建 `decision`、`gotcha`、`reference` 或 `handoff` `note`，自动采集 `anchor`，支持 `supersedes` 原子取代与 `request key` 幂等键。 |
| `record_update` | 对已有记录执行状态或作用域转换：`action: "resolve"`、`action: "archive"`、`action: "reopen"`、`action: "promote"` 以及受人类门禁保护的 `action: "purge"`。 |
| `/record` | 人类交互式检索面板、一键拾取 `handoff` 入编辑器、直接编辑 `note`、增量同步历史 JSONL 与查看 `realm` 统计。 |

---

## 9. 各项决策的先例来源

| 设计决策 | 来源 |
|---|---|
| 正交坐标轴拆解、废弃日常伪概念、三通道工具返回与 `ADR` 纪律 | `pi-async-shell` 设计系列与 ADR 决策记录 |
| 零依赖 `node:sqlite` WAL、双通道中英 FTS5、最稀有锚点 `ORDER BY rowid DESC LIMIT K` 早停 | `pi-memory-sessions` |
| 确定性解析 `codemode` `// goal:` 与 `ToolResultMessage.nestedCalls` 的 `entry_touch` 文件轨迹 | `pi-vcc-codemode` 与 `@earendil-works/pi-coding-agent` `SessionManager` |
| 用不可变取代链（`active -> superseded`）替代原地覆写 | 架构决策记录规范（Nygard / MADR） |
| 零常态提示词税与破坏性动作的人类主权门禁 | `pi-async-shell` ADR 0010 |

---

## 10. 诚实边界与已知限制

- **文件触碰索引存在结构性检测下界。** `bash` 命令内部的重定向（`cmd > out.txt`）、外部构建脚本以及因体积超限被宿主丢弃了 `arguments` 的嵌套调用，不存在结构化 `path` 参数。这类记录会置位 `incompleteNested: true`，绝不伪装成完整覆盖。
- **`freshness: "verified"` 仅证明锚定文件的字节未变。** 受未锚定间接依赖、远端接口或系统软件包支配的行为可能在锚定文件未动时已经改变。未传 `files` 的笔记一律标为 `unanchored`。
- **跨 `realm` 记录在构造上互不可见。** 在 `school` 会话中无法通过任何工具参数检索或读取 `personal` 的记录；切换到对应目录下启动会话是访问该分区的唯一途径。
- **被替换的条目只是被隐藏，不会重新入索引。** `context_edit` 会把目标条目从检索结果与窗口中移除，但宿主展示给模型的替换正文不进入本扩展的索引；`/tree` 的删除同样保留已经观测入库的 `trace` 行。
- **外部编辑靠 `(mtime, size)` 发现。** 经扩展写入的内容会自己重索引；保留这两个字段的手工编辑（粗粒度时间戳文件系统在一个时间刻度内即可做到）要等 mtime 变化或执行 `/record rebuild` 才会生效。
- **本地磁盘采用明文存储。** 为了让符号名、配置键名与报错原文可精确检索，数据以明文存放在 `0700` 目录与 `0600` 文件中；`~/.pi/agent/session-record/` 严禁提交至公开仓库或未加密网盘。
