---
kind: empirical
applies_to: 0.1.1
tracks:
  - test/notes.test.ts
  - test/traces.test.ts
  - test/properties.test.ts
---

# 02. 检索基线

以下观测针对核心 `Notes` API，不涉及界面。[概览](01-overview.md)定义了可见性。下文的预期性质是评估[提案](06-proposals.md)的标准。

---

## 1. 共用测试环境

创建两个独立目录 A 和 B，各放一份内容为 `{}` 的 `package.json`。两者共用同一个空的临时存储目录 `base`。[`resolveIdentity`](../../../src/domain/identity.ts) 将两者解析为 `default` 身份分区内不同的项目根目录。按顺序执行两个用例，中途不重置存储。

```js
const a = new Notes(resolveIdentity(A, base));
const b = new Notes(resolveIdentity(B, base));
const save = (store, scope, title) =>
  store.save({ noteKind: 'handoff', scope, title, body: 'task' }, { sessionId: 's1' });
```

---

## 2. 不可见笔记改变了检索结果

```js
save(a, 'project', 'cache');
save(a, 'project', 'cache');
a.search({ query: 'cache zebra' }).length; // 2
save(b, 'project', 'zebra');
a.search({ query: 'cache zebra' }).length; // 0
a.search().length;                         // 2
```

**原因。** [`candidates`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/storage.ts#L127-L146) 忽略未出现的词，只用共享索引中出现于最少文档的查询词选取候选行。起初只有 `cache` 出现过，命中两条笔记。B 写入后，`zebra` 只命中一条，因而成为唯一的候选筛选词。[`Notes.search`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L325-L356) 随后剔除 A 不可见的 B 笔记。A 的两条笔记都没有进入可见性检查。

**预期性质。** 新增一条 A 不可见的笔记后，A 对同一查询应得到与之前相同的结果。

---

## 3. 较新的工作区交接笔记占满了结果页

等到时钟越过 A 两条笔记的 `createdAt` 时间戳，确保每条工作区笔记都严格晚于这两条笔记。

```js
for (let i = 0; i < 30; i++) save(b, 'workspace', 'team' + i);
a.handoffCount(); // 2
a.search({ noteKind: 'handoff', limit: 30 }).filter(x => x.scope === 'project').length; // 0
```

**原因。** [`handoffCount`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L376-L386) 只统计 A 项目中仍活跃且未被取代的交接笔记。未指定范围和查询词时，[`search`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L328-L368) 将各范围内可见的交接笔记按创建时间从新到旧排列。调用方过滤结果页时，30 个名额已全部被工作区笔记占用。

**预期性质。** 用于展示计数所涵盖交接笔记的列表应先按 `scope: 'project'` 筛选，再限制条数。无论工作区新增多少笔记，这一页都应能列出 A 的两条笔记。

## 4. 0.1.1 之后的复测（0.2.0）

上述历史观察仍是 0.1.1 基线。当前实现使用 OR 匹配，在评分或候选截断之前应用可见性、生命周期和字段条件。

- 案例一在 B 写入前后返回相同的两个项目 ID。交换查询词顺序不改变集合，可见匹配采用 OR 语义。
- 501 条不可见笔记不能耗尽 A 的候选，513 条不可见轨迹也不能耗尽轨迹候选。这些是回归测试，不是把旧预筛选上限调大。
- `Notes.handoffs()` 直接使用页脚条件。31 条项目交接按 30 + 1 分页，并集等于计数对应集合。办结和重开会同步改变两处视图。
- `/record pickup` 替换非空草稿前需要确认；取消后草稿不变。拾取不会办结笔记。

运行 `node --test test/notes.test.ts test/traces.test.ts test/properties.test.ts` 和 `node --test test/host.test.ts`。所有夹具都使用隔离临时目录。

[设计总览](01-overview.md) · [English](../02-retrieval-baseline.md)
