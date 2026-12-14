---
kind: normative
applies_to: 0.2.0
tracks:
  - src/extension.ts
  - src/core/notes.ts
  - src/core/traces.ts
  - src/pi/handoff.ts
  - src/pi/publish.ts
  - src/pi/schemas.ts
---

# 03. 记录原语

## 1. 选择操作

已有笔记 ID 或轨迹条目时直接用 `record_read`。追溯过去的工作用 `record_search`，写下新论断用 `record_save`，改变已有笔记的状态用 `record_update`。[第 01 章](01-overview.md)定义谁能看到结果。

下面的调用演示一次交接。调用方从保存结果取得 `id`，核对工作完成后才办结交接。

```js
record_save({ noteKind: "handoff", title: "Import batches",
  body: "Compare 128 and 256 entries on the same fixture.",
  files: ["src/core/traces.ts"], request: "batch-comparison-1" })
record_search({ scope: "project", noteKind: "handoff" })
record_read({ id })
record_update({ id, action: "resolve" })
```

## 2. 发现与展开（C2、C3、C7）

`query` 用于文本排序。无引号查询词采用 OR 语义，所有可见性、生命周期和字段过滤都先于候选截断。笔记句柄返回 `freshness: "unchecked"`，详情读取执行字节校验。`touchedPath` 匹配笔记列出的文件或轨迹中的结构化触碰。`since` 比较笔记创建时间或轨迹时间。工具的 `limit` 取 1–30，分别作用于笔记和会话组。每组最多三次命中。共享文本预算不足时，先裁尾部轨迹命中，再裁笔记。`omitted` 只统计这次裁剪，不统计页外全部匹配。

**笔记。** `record_read({id, offset, limit})` 最多返回 8,000 字符正文，元数据较大时会更短。若 `truncated` 为真，按 `body.length` 推进；遇到空切片应停止，避免重复请求同一偏移。笔记不存在或不可见时返回错误。

**轨迹。** 读取其他项目的工作区命中时仍需传 `scope: "workspace"`。目标缺失时返回 `found: false`。省略 `entryId` 时从已索引叶节点定位，该节点可能没有可展示的正文。前后默认各三条，`before` 与 `after` 各可取 0–15。

```text
A ─ B ─ C ─ D    (leaf)
    └── X ─ Y
```

假设正文均可见且使用默认限制，聚焦 C 返回 C、B、A、D；聚焦 X 返回 X、B、A、Y。向后每步只选一个子节点，在活跃链上就沿该链继续，不按时间把兄弟分支摊平。上下文条目只有计数和 240 字符预览。查看证据需按 ID 重新聚焦。`omittedEntries` 只统计因文本预算被裁掉的窗口条目。

| 通道 | 取返回值 | 传入参数 |
|---|---|---|
| `text` | `textNextOffset` | `offset` |
| `nestedCallsChunk` | `nestedCallsNextOffset` | `nestedOffset` |
| `toolCallsChunk` | `toolCallsNextOffset` | `toolOffset` |

续读时保持会话和条目不变。下一偏移为 null 表示该通道结束。完整调用可直接出现在 `toolCalls` 或 `nestedCalls`；若收到分片，应分通道按顺序拼接后再解析 JSON。

## 3. 写入与重试（C1、C8、C10）

| 操作 | 条件与结果 |
|---|---|
| `record_save` | 提供 `title`、`body` 和 `noteKind`。工具接受最多 64,000 字符正文和 32 个文件。初始状态为活跃。`scope: "global"` 必须先交互展示目标、标题、标签和完整正文并获得确认。 |
| 保存时的 `supersedes` | 每个前任必须可见、同库、范围不宽于后继且尚未被取代。新文件记录这些关系。 |
| `resolve` / `archive` | 无后继的活跃笔记 → 办结 / 归档。 |
| `reopen` | 无后继的已办结或归档笔记 → 活跃。 |
| `promote` | 项目到工作区扩大可见性并保留 ID。请求提升到全局时改用下述发布流程，不再移动文件。 |
| `publish` | 审阅目标、标题、标签和正文后创建独立全局 ID。保留原件，去除本地文件、证据和前任链接。重试同一来源版本意图返回同一副本。无界面或取消时不写入。 |
| `purge` | 按笔记 ID 或会话 ID 确认清除笔记或整场会话的轨迹。参见[恢复边界](05-durability-and-recovery.md)。 |

重试应沿用原 `request`、分区和保存范围；项目笔记还须保持项目根一致。键标识意图，不是内容哈希。已有匹配笔记时，即使重试更改正文仍返回原记录。不同意图应使用新键。

核心库刻意比工具更窄。`Notes.update()` 拒绝 `scope: "global"`，`Notes.publish()` 自身不做审阅；确认由适配层负责，确认后才调用核心。无界面或取消时不写入。

## 4. 宿主入口

[适配层](../../../src/extension.ts)返回模型文本、带 `ok` 和 `data` 或 `error` 的 `structuredContent`，以及操作详情。若渲染文本仍超限，文本会提示缩小请求范围，结构化结果仍保留。

`/record search` 展示候选。`pickup` 分页列出的正好是页脚统计的活跃且未被取代的项目交接，更广范围单独展示。替换非空草稿前需要确认；取消不改变草稿，拾取不发送也不办结笔记。`save`、`publish` 和 `edit` 管理 Markdown 与审阅共享。`sync`、`stats` 和 `rebuild` 用于[维护](05-durability-and-recovery.md)。[02](02-retrieval-baseline.md)保留已修复的 0.1.1 故障及新测试结果。

[设计总览](01-overview.md) · [English](../03-record-primitives.md)
