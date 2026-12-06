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
- **笔记记录的是“当时对什么成立”。** `record_save` 自动打上 `anchor`：`sessionId`、`leafEntryId`、`cwd`、`projectRoot`、`.jj`/`.git` 版本号，以及 `files` 中每个文件的 size / mtime / SHA-256 前缀。每次读取都会重新校验这些字节，返回 `verified`、`modified`、`missing` 或 `unanchored`。文件被改写但 mtime 被保留，同样能查出来。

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
| `record_update` | `resolve`、`archive`、`reopen`、`promote`（扩大可见范围）或 `purge`。清除会删除字节，必须经过交互确认，无界面环境直接拒绝。 |

`/record` 是同一份存储的人类入口：`search`、`pickup`、`save`、`edit`、`sync`（导入新增会话字节）、`stats`、`rebuild`。

## 磁盘上有什么

| 路径 | 内容 |
|---|---|
| `config.json` | 分区根目录。每次解析身份时读取；修改它不会迁移既有记录。 |
| `realms/<realm>/index.sqlite` | 某个分区的轨迹、笔记元数据镜像与 FTS5 倒排。派生数据：可从 Markdown 和基础表重建。 |
| `realms/<realm>/notes/rec_<8hex>.md` | 一条笔记一个文件，经临时文件、`fsync` 与 `rename(2)` 落盘。文件头保存元数据。正文、标签与标题可手工编辑，`/record sync` 会重索引。 |
| `global/index.sqlite`、`global/notes/` | 存放去标识化的 `global` 笔记的机器级存储。轨迹永不进入。 |

目录权限 `0700`，文件 `0600`。全部为明文：`~/.pi/agent/session-record/` 不应进入公开仓库或未加密的同步盘。

## 需要提前知道的限制

- **文件触碰有检测下限。** `bash` 里的重定向、外部构建工具，或宿主丢弃参数的内层调用都不会留下结构化路径。这些记录标记 `incompleteNested: true`，而不是假装覆盖完整。
- **`freshness` 只校验已锚定的字节。** 依赖未列出的文件、网络服务或系统包的行为可能已经改变，而笔记仍显示 `verified`。
- **检索先裁剪候选再排序。** 只含常见词的旧条目可能落在候选集之外；请补上更具体的词，或用已知 ID 直接读取。
- **返回结果按字符设限，不只是按条目数。** 分支窗口与检索页会裁掉尾部以留在 12 000 字符以内，并报出 `omittedEntries` 或 `omitted`；需要更多内容时应收窄请求，而不是指望溢出。
- **文件头损坏的笔记会被跳过，而不是让整个分区失败。** 检索与同步略过该文件，`/record stats` 在 `broken` 下列出它，`/record edit <id>` 会返回原文，便于修好文件头。
- **`request` 键只在写入它的可见范围内生效。** 项目级的键只匹配同一个 `projectRoot`，因此同一键在同分区的另一个项目或另一个分区都会生成自己的笔记。
- **外部编辑靠 `(mtime, size)` 发现。** 经 `record_save`、`record_update` 或 `/record edit` 写入的内容会自己重索引，两个字段撞上也能落库；而保留这两个字段的手工编辑（粗粒度时间戳文件系统在一个时间刻度内即可做到）要等文件 mtime 变化或执行 `/record rebuild` 才会被看到。
- **`context_edit` 只隐藏被替换的条目，替换后的正文不入索引。** 宿主 `/tree` 的删除同样保留已经入库的 `trace` 行，因为飞行记录仪保存的是当时观测到的事实。
- **分区隔离的是不同会话路径，不是你的账号。** 以你的身份运行的任何程序都能读到所有分区。`purge` 也不会改动 Pi 自己写的 `.jsonl` 会话文件。

## 文档

| 文件 | 内容 |
|---|---|
| [docs/design/zh-CN/01-overview.md](docs/design/zh-CN/01-overview.md) | 心智模型、十条横切契约与诚实边界。 |
| [docs/design/zh-CN/00-terminology.md](docs/design/zh-CN/00-terminology.md) | 固定词汇：`trace`、`note`、`realm`、`scope`、`anchor`、`freshness`，以及被废弃的提法。 |
| [docs/design/](docs/design/) | 上述两份文档的英文版本，逐标题对齐维护。 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发环境、验证命令与发布步骤。 |
| [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) | 版本历史与漏洞报告方式。 |

## 许可证

[MPL-2.0](LICENSE)
