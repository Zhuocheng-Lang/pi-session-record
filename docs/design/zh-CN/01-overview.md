---
kind: normative
applies_to: 0.2.0
tracks:
  - src/extension.ts
  - src/core/notes.ts
  - src/core/traces.ts
  - src/search/retrieve.ts
  - src/pi/publish.ts
---

# 01. 心智模型

## 1. 会话结束后留下什么？

接手人问，导入器为什么分批提交？轨迹可以找到当时的命令与输出，决策笔记可以解释取舍，交接可以请下一位维护者测试更大的批次。换机器后这个选择是否仍合适，要靠新的测量回答。

本系列保留 0.1.1 作为历史基线。`normative` 描述 0.2.0，`empirical` 记录观察，`proposal` 记录实现状态。[02](02-retrieval-baseline.md) 保留 `applies_to: 0.1.1`，因为它复现的缺陷属于该版本；提案中的 `applies_to` 仍指被评审的基线。

## 2. 阅读地图

| 问题 | 章节 |
|---|---|
| 字段是什么意思？ | [00 · 术语表](00-terminology.md) |
| 什么情况下会找不到记录？ | [02 · 检索基线](02-retrieval-baseline.md) |
| 应该选哪个操作？ | [03 · 记录原语](03-record-primitives.md) |
| Pi 条目怎样成为一次命中？ | [04 · 运行时架构](04-runtime-architecture.md) |
| 哪些数据可以恢复？ | [05 · 持久性与恢复](05-durability-and-recovery.md) |
| 哪些设计要改，如何验收？ | [06 · 改进提案](06-proposals.md) |

## 3. 记录类型与权威性

### R1. 被动采集证据，显式保存论断

Pi 提供消息、工具结果和摘要。扩展提取轨迹时不调用模型。即使摘要语气肯定，它仍是轨迹。人或 Agent 必须显式保存笔记。工具调用和 `decision` 标签都不能证明人类认可。

### R2. 保留改变决定的理由

修正错字用编辑；改变工程选择时应新建笔记，指明它取代哪一条；交接办结只需 `resolve`。当前版本的四种笔记共用一个生命周期。

## 4. 先确定身份，再决定可见性

### R3. 轨迹留在所属分区

轨迹归属会话所在项目。工作区查询只扩大读取范围，不移动轨迹。全局库不接收轨迹。

### R4. 分区物理分库，项目在库内过滤

扩展选择一个 `realms/<realm>/` 和独立的共享区 `global/`，不检索其他分区的索引。此规则约束记录库，不限制操作系统账号能读取的任意文件。历史导入器需要检查会话头才能判定归属。

| `record_search.scope` | 符合范围条件的笔记 | 符合范围条件的轨迹 |
|---|---|---|
| 省略 | 本项目 + 工作区 + 全局 | 本项目 |
| `project` | 仅本项目 | 本项目 |
| `workspace` | 仅工作区笔记 | 本分区全部项目 |
| `global` | 仅共享笔记 | 无 |

矩阵表示可见资格，不代表查询执行顺序。指定 `noteKind` 会排除轨迹，单独指定 `status` 不会。保存默认使用 `project`，而省略范围的检索还会返回更广范围的笔记。

## 5. 横切契约

| 编号 | 0.2.0 的契约 | 详见 |
|---|---|---|
| C1 | 默认检索选取活跃笔记。仍可见的旧笔记在删除前可按 ID 读取。 | [03](03-record-primitives.md) |
| C2 | 不自动追加历史前缀。工具文本上限为 12,000 字符，结构化结果另有类型约束。 | [03](03-record-primitives.md) |
| C3 | 保留树关系、分支归属和能获得的工具证据，标记已知采集缺口。 | [04](04-runtime-architecture.md) |
| C4 | 会话没有文件时不被动采集当前轨迹，仍可显式保存笔记。 | [04](04-runtime-architecture.md) |
| C5 | 详情读取比较锚定文件字节，检索句柄明确返回 `unchecked`。`verified` 表示锚定文件未变，不表示人类认可。时间本身不使笔记失效。 | [00](00-terminology.md) |
| C6 | Markdown 是笔记内容的权威来源。重建依赖 Markdown 和留存的轨迹基础行。 | [05](05-durability-and-recovery.md) |
| C7 | 双通道 OR 检索先应用可见性和字段过滤，再排序和限制候选。常见词成本通过测量公开。 | [02](02-retrieval-baseline.md)、[04](04-runtime-architecture.md) |
| C8 | 导入按会话与条目二元组去重。保存可用带作用域的请求键重试。 | [03](03-record-primitives.md)、[05](05-durability-and-recovery.md) |
| C9 | 写连接启用 WAL。钩子失败每会话至多告警一次，不中止对话。 | [05](05-durability-and-recovery.md) |
| C10 | 工具清除和全局发布必须交互确认。发布保留原件，不改动 Pi 源文件。 | [05](05-durability-and-recovery.md) |

## 6. 设计来源与边界

编号契约沿用 `pi-async-shell` 的组织方式。双通道分词借鉴 `pi-memory-sessions`。轨迹提取依照 Pi 会话树和 `pi-vcc-codemode` 的证据格式。前任链接借鉴架构决策记录。上述设计不保证检索穷尽、档案不可篡改，也不会自动审核共享文本。

[English](../01-overview.md)
