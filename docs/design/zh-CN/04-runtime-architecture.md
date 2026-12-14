---
kind: normative
applies_to: 0.2.0
tracks:
  - src/extension.ts
  - src/domain/identity.ts
  - src/history/extract.ts
  - src/core/traces.ts
  - src/core/notes.ts
  - src/search/tokenize.ts
  - src/search/retrieve.ts
---

# 04. 运行时架构

## 1. 归属与数据流

```text
SessionManager ── live sync ─┐
                             ├─ prepare → publish → trace_entry → trace_fts
Pi JSONL ─────── tail ───────┘              │             └─────→ entry_touch
                                            └─ branch projection
Markdown ─────── collect → apply → note_meta + note_link + note_fts
                                  ↓
                         search → handles → focused read
```

[身份模块](../../../src/domain/identity.ts)用 `realpathSync` 解析 `cwd`，按 `config.json` 中最长匹配目录前缀选分区。命中的同一前缀对应多个名称时报错。未匹配目录共用 `default`。配置解析失败时报错，不静默切库。

最近的 `.jj`、`.git`、`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod` 或 `.pi/session-record.json` 决定项目根。无标记时取配置根下的一级子目录；位于边界本身或未匹配时回退到工作目录。适配层缓存存储对象直到会话关闭。修改配置不会迁移记录。

## 2. 两条采集路径（C3、C4、C8）

| 触发点 | 工作 |
|---|---|
| `session_start` | 同步当前轨迹，完整协调外部 Markdown 编辑并刷新界面计数。 |
| `turn_end`、`session_tree`、`session_shutdown` | 有会话文件时同步当前轨迹并刷新计数，不扫描笔记目录。关闭时释放存储对象。 |
| `turn_start`、`agent_end` | 其他回合结束处理器提交结构编辑后，再核对轨迹。 |
| `/record sync` | 另行导入 Pi 会话目录中的历史文件，当前会话目录不同时也扫描该目录。 |

[实时同步](../../../src/core/traces.ts)核对会话头目录与所选分区。文件、会话、归属、上次末端和索引仍一致时，可复用上次计数。仅叶节点变化也可能需要重新投影。没有会话文件就不被动采集该次对话。

历史导入每次读 64 KiB，遇到换行才消费一行，发布前校验会话头。累计 128 个条目或至少 256 KiB 完整行时提交一批，批间让出事件循环。单个长行可能超过该字节阈值。[05](05-durability-and-recovery.md)说明游标恢复。

## 3. 证据与分支投影

`prepare` 为没有可检索正文的节点保留父链接，索引 `user`、`assistant`、`toolResult`、`compaction` 和 `branch_summary`。`codemode` 调用提供 `// goal:` 行，结果可能提供 `nestedCalls`。结构化 `read`、`write`、`edit` 参数产生规范化触碰。Shell 命令文本可检索，但无法枚举全部文件操作。

活跃投影从已索引叶节点沿父链接回溯。链上最后适用的 `context_edit` 若替换值为 null，就隐藏目标；非空替换清除隐藏标记，替换文本本身不入索引。因此切换分支可以改变可见性而不改动原正文。宿主删除树节点不会自动清除已留存的行。

## 4. 检索流水线（C7）

1. 用 NFKC 归一化。对 `缓存 resolveIdentity`，`chars` 包含 `缓 存 resolve identity`，`grams` 包含 `缓存 resolveidentity`。两通道分别保留子词与完整标识符。
2. 对非空白查询，用两个通道的全部查询词组成一条 FTS5 OR 表达式。SQL 连接在任何候选上限之前应用分区/项目可见性、状态、类型、时间和路径条件。没有入库词就没有候选。
3. 对每条合格命中不重复计分，`grams` 每词两分，`chars` 每词一分。笔记跨库排序后返回请求页。轨迹最多保留 512 条已过滤并完成评分的条目，再按会话聚合。没有查询文本的列举路径使用相同 SQL 条件再限制数量。
4. 笔记同分时按创建时间、ID 排序。轨迹同分时依次看活跃分支、时间戳、行号。轨迹按会话聚合后应用[返回预算](03-record-primitives.md)。

轨迹上限和返回上限都不保证端到端延迟：常见词需要评分全部合格命中。[笔记检索](../../../src/core/notes.ts)返回不执行哈希的 `unchecked` 句柄，详情读取才执行锚定 I/O。[02](02-retrieval-baseline.md)保留历史漏召回及回归结果。BM25 仍是待评测候选，不是已采用的排序契约。

[设计总览](01-overview.md) · [English](../04-runtime-architecture.md)
