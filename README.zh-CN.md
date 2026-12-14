<p align="center">
  <img alt="pi-session-record logo" src="docs/assets/logo.svg" width="128">
</p>

# pi-session-record

Pi 的可检索会话历史与持久工程笔记。每一轮的轨迹都从 Pi 已经写好的会话文件投影进 SQLite，笔记是归你所有的纯 Markdown，两者按身份分区隔离，因此 `school` 会话永远不会打开 `personal` 的存储。

[English](README.md)

状态：0.x，工具表面可能随次版本变动 · 需要 Node.js 22.19 或更高版本 · 在 Linux 上开发和测试。

## 为什么不用“Agent 记忆”这一说法？

这个词把三个本不该捆在一起的决策揉成了一团：**存什么**、**谁能看**、**怎么进入上下文**。捆在一起的后果，正是本包要避开的两种失效：把聊天记录里过时的内容升格为长期指令；以及每一轮都为一个没人索取的历史付出提示词开销。

`pi-session-record` 把三者拆开：

- **证据不是论断。** `trace` 由持久化的会话条目确定性提取：用户提示、助手正文、`codemode` 的 `// goal:` 头部、`ToolResultMessage.nestedCalls`、被触碰的文件路径、压缩摘要与分支摘要。`note` 必须由 `record_save` 显式写入，带有封闭的 `noteKind`（`decision`、`gotcha`、`reference`、`handoff`）和生命周期 `status`。没有任何后台模型把前者总结成后者。
- **`realm` 是物理的，`scope` 是逻辑的。** `~/.pi/agent/session-record/config.json` 把绝对工作区根目录映射到分区，每个分区独占自己的 `index.sqlite` 与 `notes/`，隔离靠“根本不打开那个文件描述符”实现，而不是靠 WHERE 子句。分区内部再由 `project` → `workspace` → `global` 决定 `record_search` 能返回什么。
- **检索是纯拉取式的。** 不修改 `SYSTEM.md`，也不往每轮前缀里塞东西。历史只在模型调用 `record_search` / `record_read`，或人类执行 `/record pickup` 时进入上下文。待接手的项目 `handoff` 只在页脚显示一个计数，这就是全部常态开销。
- **笔记分别记录作者、认可和成立条件。** `provenance` 区分 `agent` / `human` 作者、人类认可与证据引用；旧文件保持 `unknown`，不会补造历史。`record_save` 还写入会话、项目、VCS 版本和逐文件 SHA-256 前缀组成的 `anchor`。详情读取重新校验字节并返回 `verified`、`modified`、`missing` 或 `unanchored`；检索句柄返回 `unchecked`，不再逐条哈希。

## 30 秒安装与试用

环境要求：Node.js 22.19 或更高版本，以及 Pi。存储只用 `node:sqlite`，没有构建步骤，也没有运行时依赖包。

1. 首次使用前先配置分区。未匹配的目录会归入共享的 `default` 分区，因此在这个文件存在之前不要混用多个身份。

```json
{
  "realms": {
    "school": "/home/you/Programs/school",
    "personal": "/home/you/Programs/personal"
  }
}
```

写入 `~/.pi/agent/session-record/config.json`。路径必须是绝对路径；一个分区可配置多个根目录（数组）；最长匹配优先。

2. 先单会话试用，再持久安装：

```sh
pi -e npm:pi-session-record
pi install npm:pi-session-record
```

从源码目录试用时用 `pi -e ./src/extension.ts`。

3. 在一个会话里留下交接，在下一个会话里捡起来：

```text
record_save({ noteKind: "handoff", title: "索引重建", body: "…" })
/record pickup
```

## 四个工具

| 工具 | 作用 |
|---|---|
| `record_search` | 在活跃笔记与按会话聚合的轨迹句柄上排序检索，可按 `query`、`noteKind`、`status`、`scope`、`touchedPath`、`since` 过滤。只返回紧凑句柄（不含正文、不含字节戳），被文本上限挤掉的句柄数由 `omitted` 报出。 |
| `record_read` | 展开一条笔记切片（默认 8 000 字符，可用 `offset` 续读），附带实时 `freshness` 与取代链；或展开一个会话分支窗口。窗口以目标条目开头，返回分页的正文与工具证据；周围条目只给计数与 240 字符预览，以其作为 `entryId` 重新读取才展开，被 12 000 字符上限挤掉的条目数由 `omittedEntries` 报出。 |
| `record_save` | 创建 `decision`、`gotcha`、`reference` 或 `handoff`，自动采集 `anchor`，可选 `files` 与 `supersedes`；传入 `request` 后重试会返回首次创建的笔记。 |
| `record_update` | `resolve`、`archive`、`reopen`、`promote` 或 `purge`。项目到工作区的提升保留 ID。任何全局写入或提升都先展示目标、标题、标签和完整正文，经确认后创建独立的全局 ID，不携带本地锚点或前任。清除同样需要交互确认。 |

`/record` 是同一份存储的人类入口：`search`、`pickup`、`save`、`publish`、`edit`、`sync`（导入新增会话字节）、`stats`、`rebuild`。`pickup` 分页列出的正好是页脚统计的活跃项目交接，更广范围单独展示；替换非空编辑器草稿前必须确认。

## 磁盘上有什么

| 路径 | 内容 |
|---|---|
| `config.json` | 分区根目录。每次解析身份时读取；修改它不会迁移既有记录。 |
| `realms/<realm>/index.sqlite` | 某个分区的轨迹、导入游标、清除标记、笔记元数据镜像与 FTS5 倒排。只有索引是派生数据：`trace_session`、`trace_entry`、`entry_touch`、`trace_tail`、`trace_purge` 保存 Markdown 无法替代的历史或持久状态。备份应包含整个 SQLite 数据库及已提交 WAL 状态。 |
| `realms/<realm>/notes/rec_<8hex>.md` | 一条笔记一个文件，经临时文件、`fsync` 与 `rename(2)` 落盘。文件头保存元数据。正文、标签与标题可手工编辑，`/record sync` 会重索引。 |
| `global/index.sqlite`、`global/notes/` | 存放去标识化的 `global` 笔记的机器级存储。轨迹永不进入。 |

目录权限 `0700`，文件 `0600`。全部为明文：`~/.pi/agent/session-record/` 不应进入公开仓库或未加密的同步盘。

## 需要提前知道的限制

- **文件触碰有检测下限。** `bash` 里的重定向、外部构建工具，或宿主丢弃参数的内层调用都不会留下结构化路径。这些记录标记 `incompleteNested: true`，而不是假装覆盖完整。
- **`freshness` 只校验已锚定的字节。** `verified` 表示“锚定文件未变”，不表示结论经过验证或获得认可。检索句柄使用 `unchecked`，打开详情才测量当前文件。未列出的依赖仍可能改变。
- **检索先判断资格，再限制候选。** 无引号查询词采用 OR 语义；可见性、生命周期和字段过滤先于评分与截断，不可见项目不会挤占当前项目的候选。常见词仍需评分全部合格命中：本机 50,000 条基准约为 750 ms，因此候选上限不是延迟保证。BM25 仍是待评测选项，并未被悄悄选为替代品。
- **返回结果按字符设限，不只是按条目数。** 分支窗口与检索页会裁掉尾部以留在 12 000 字符以内，并报出 `omittedEntries` 或 `omitted`；需要更多内容时应收窄请求，而不是指望溢出。
- **坏笔记文件会被隔离，而不是让整个分区失败。** 非法文件头、重复或自指前任、缺失前任和关系环不会进入派生索引，`/record sync` 与 `/record stats` 都以同一原因列入 `broken`；其他有效记录继续同步，计数与检索结果一致。原始 Markdown 仍可按 ID 读取以恢复，`/record edit <id>` 用于修复；索引拒绝某条关系时，编辑可以修改 `supersedes`，而改正文后仍会被拒时，操作带着原因失败，不会静默丢记录。本地与全局库出现同 ID 时列入 `conflicts`，不静默选一个。
- **`request` 键只在写入它的可见范围内生效。** 项目级的键只匹配同一个 `projectRoot`，因此同一键在同分区的另一个项目或另一个分区都会生成自己的笔记。
- **常规回合不扫描笔记目录。** 显式写入只协调受影响 ID；会话启动和 `/record sync` 对外部编辑执行完整 `(mtime, size)` 协调。保留这两个字段的手工编辑仍需 `/record rebuild`。重建只再生成索引，不会把不可恢复的轨迹基础行或清除标记当作缓存删除。
- **`context_edit` 只隐藏被替换的条目，替换后的正文不入索引。** 宿主 `/tree` 的删除同样保留已经入库的 `trace` 行，因为飞行记录仪保存的是当时观测到的事实。
- **分区隔离的是不同会话路径，不是你的账号。** 以你的身份运行的任何程序都能读到所有分区。`purge` 也不会改动 Pi 自己写的 `.jsonl` 会话文件。

## 文档

| 文件 | 内容 |
|---|---|
| [docs/design/zh-CN/01-overview.md](docs/design/zh-CN/01-overview.md) | 心智模型与十条横切契约。 |
| [docs/design/zh-CN/00-terminology.md](docs/design/zh-CN/00-terminology.md) | 固定词汇及来源、认可与新鲜度的区别。 |
| [docs/design/zh-CN/02-retrieval-baseline.md](docs/design/zh-CN/02-retrieval-baseline.md) | 0.1.1 已复现缺陷及 0.2.0 的实测结果。 |
| [03-record-primitives.md](docs/design/zh-CN/03-record-primitives.md) · [04-runtime-architecture.md](docs/design/zh-CN/04-runtime-architecture.md) | 工具、生命周期、分页、采集、投影与检索。 |
| [05-durability-and-recovery.md](docs/design/zh-CN/05-durability-and-recovery.md) · [06-proposals.md](docs/design/zh-CN/06-proposals.md) | 持久数据、中断恢复、基准与实现状态。 |
| [docs/design/](docs/design/) | 全部七篇文档的英文版本，逐标题对齐维护。 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境、验证命令与发布步骤。 |
| [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) | 版本历史与漏洞报告方式。 |

## 许可证

[MPL-2.0](LICENSE)
