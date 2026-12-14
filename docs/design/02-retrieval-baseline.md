---
kind: empirical
applies_to: 0.1.1
tracks:
  - test/notes.test.ts
  - test/traces.test.ts
  - test/properties.test.ts
---

# 02. Retrieval Baseline

These observations cover the core `Notes` API, not the UI. The [overview](01-overview.md) defines visibility. The expected properties below are design criteria for the [proposals](06-proposals.md).

---

## 1. Shared Fixture

Create two independent directories A and B, each with its own `package.json` containing `{}`. Use the same empty temporary storage directory `base` for both. [`resolveIdentity`](../../src/domain/identity.ts) assigns distinct project roots in the `default` realm. Run both cases in order without resetting the store.

```js
const a = new Notes(resolveIdentity(A, base));
const b = new Notes(resolveIdentity(B, base));
const save = (store, scope, title) =>
  store.save({ noteKind: 'handoff', scope, title, body: 'task' }, { sessionId: 's1' });
```

---

## 2. An Invisible Note Changes Search Results

```js
save(a, 'project', 'cache');
save(a, 'project', 'cache');
a.search({ query: 'cache zebra' }).length; // 2
save(b, 'project', 'zebra');
a.search({ query: 'cache zebra' }).length; // 0
a.search().length;                         // 2
```

**Cause.** [`candidates`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/storage.ts#L127-L146) ignores absent terms and selects rows only for the rarest remaining term in the shared index. Initially only `cache` occurs (two notes). After B writes, `zebra` occurs once and becomes the sole candidate selector. [`Notes.search`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L325-L356) then discards B’s row as invisible to A. Neither of A’s rows reached the visibility check.

**Expected property.** Adding a note invisible to A should leave A’s results unchanged for the same query.

---

## 3. Newer Workspace Handoffs Fill the Page

Wait until the clock advances past both A notes’ `createdAt` timestamps so every workspace note is strictly newer.

```js
for (let i = 0; i < 30; i++) save(b, 'workspace', 'team' + i);
a.handoffCount(); // 2
a.search({ noteKind: 'handoff', limit: 30 }).filter(x => x.scope === 'project').length; // 0
```

**Cause.** [`handoffCount`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L376-L386) counts active, unsuperseded handoffs in A’s project. Without a scope or query, [`search`](https://github.com/Zhuocheng-Lang/pi-session-record/blob/d6b5808c/src/core/notes.ts#L328-L368) orders visible handoffs across scopes by creation time, newest first. All 30 slots go to workspace notes before the caller filters the page.

**Expected property.** A list intended to show the counted handoffs should apply `scope: 'project'` before the limit. Both A notes should fit on this page regardless of newer workspace activity.

## 4. Verification after 0.1.1 (0.2.0)

The historical observations above remain a 0.1.1 baseline. The current implementation uses OR matching and applies visibility, lifecycle and field predicates before scoring or candidate caps.

- Case 1 returns the same two project IDs before and after B writes. Reversing the query terms preserves the set, and visible matches use OR semantics.
- 501 invisible notes cannot exhaust A's candidates; 513 invisible trace entries cannot exhaust the trace candidates. These are regression tests, not a larger hard-coded pre-filter.
- `Notes.handoffs()` uses the footer predicate directly. Thirty-one project handoffs paginate as 30 + 1, and their union equals the counted set. Resolving and reopening update both views.
- `/record pickup` confirms before replacing a non-empty draft; cancelling leaves the draft unchanged. Pickup does not resolve the note.

Run `node --test test/notes.test.ts test/traces.test.ts test/properties.test.ts` and `node --test test/host.test.ts`. All fixtures use isolated temporary directories.

[Design map](01-overview.md) · [简体中文](zh-CN/02-retrieval-baseline.md)
