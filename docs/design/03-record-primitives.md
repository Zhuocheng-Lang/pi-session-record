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

# 03. Record Primitives

## 1. Choose an operation

A known note ID or trace entry goes directly to `record_read`. A question about past work starts with `record_search`. A new claim calls for `record_save`. A change to the standing of an existing note calls for `record_update`. [Chapter 01](01-overview.md) defines who can see the result.

The following calls illustrate a handoff. The caller obtains `id` from the save result and resolves the handoff only after checking the work.

```js
record_save({ noteKind: "handoff", title: "Import batches",
  body: "Compare 128 and 256 entries on the same fixture.",
  files: ["src/core/traces.ts"], request: "batch-comparison-1" })
record_search({ scope: "project", noteKind: "handoff" })
record_read({ id })
record_update({ id, action: "resolve" })
```

## 2. Discovery and detail (C2, C3, C7)

`query` ranks text. Unquoted terms use OR semantics, and all visibility, lifecycle and field filters run before candidate truncation. Note handles return `freshness: "unchecked"`; detail reads perform the byte check. `touchedPath` matches a note’s listed files or a trace’s structured touches. `since` compares note creation time or trace time. A tool `limit` of 1–30 applies separately to notes and session groups. Each group carries up to three hits. The shared text budget drops trailing trace hits before notes. `omitted` counts those drops, not all matches outside the page.

**Note.** `record_read({id, offset, limit})` returns at most 8,000 body characters and may return fewer to fit metadata. Advance by `body.length` while `truncated` is true. Stop on an empty slice to avoid retrying the same offset. A missing or invisible note produces an error.

**Trace.** A workspace hit from another project needs `scope: "workspace"` again on read. A missing target returns `found: false`. Without `entryId` the window starts at the indexed leaf, which may have no displayable body. Each side defaults to three entries; `before` and `after` allow 0–15 each.

```text
A ─ B ─ C ─ D    (leaf)
    └── X ─ Y
```

With visible bodies and default limits, focusing C yields C, B, A, D. Focusing X yields X, B, A, Y. The reader follows one child at each step, preferring the active lineage when on it. It never flattens sibling branches by timestamp. Context entries carry counts and a 240-character preview. Refocus by ID for evidence. `omittedEntries` counts window entries dropped for text size.

| Channel | Continue from | Pass as |
|---|---|---|
| `text` | `textNextOffset` | `offset` |
| `nestedCallsChunk` | `nestedCallsNextOffset` | `nestedOffset` |
| `toolCallsChunk` | `toolCallsNextOffset` | `toolOffset` |

Keep the same session and entry. A null next offset ends that channel. A complete call list can arrive as `toolCalls` or `nestedCalls` directly. Otherwise concatenate each channel’s chunks in order before parsing JSON.

## 3. Writes and retries (C1, C8, C10)

| Operation | Guard and result |
|---|---|
| `record_save` | Supply `title`, `body` and `noteKind`. The tool accepts up to 64,000 body characters and 32 files. New notes start active. `scope: "global"` first shows the target, title, tags and complete body for interactive confirmation. |
| `supersedes` on save | Each predecessor must be visible, in the same store, no wider than the successor and not already superseded. The new file records the edges. |
| `resolve` / `archive` | Active note without a successor → resolved / archived. |
| `reopen` | Resolved or archived note without a successor → active. |
| `promote` | Project → workspace widens visibility with the same ID. A requested global promotion uses the publication flow below instead of moving the file. |
| `publish` | Review the target, title, tags and body, then create an independent global ID. Preserve the source; strip local files, evidence and predecessor links. Repeating the same source-version intent returns the same copy. No UI or cancellation writes nothing. |
| `purge` | Confirm removal of a note by ID or a session’s traces by session ID. [Recovery limits](05-durability-and-recovery.md) apply. |

A retry repeats the original `request`, realm and save scope, including the project root for project notes. The key identifies an intent, not a content hash. A matching existing note wins even if the retry changes the body. Use a new key for a different intent.

The core store is deliberately narrower than the tools. `Notes.update()` rejects `scope: "global"`, and `Notes.publish()` performs no review of its own; the adapter owns the confirmation and calls the core only after it. A headless or cancelled review writes nothing.

## 4. Host surfaces

The [adapter](../../src/extension.ts) returns model text, `structuredContent` with `ok` and `data` or `error`, and operation details. If the rendered text still exceeds the cap, the text asks for a narrower request while the structured result remains available.

`/record search` displays a selection. `pickup` pages through exactly the active, unsuperseded project handoffs counted by the footer, with wider scopes shown separately. It asks before replacing a non-empty draft; cancellation leaves the draft unchanged, and pickup never sends or resolves the note. `save`, `publish` and `edit` manage Markdown and reviewed sharing. `sync`, `stats` and `rebuild` serve [maintenance](05-durability-and-recovery.md). [02](02-retrieval-baseline.md) retains the fixed 0.1.1 failure and its new test result.

[Design map](01-overview.md) · [简体中文](zh-CN/03-record-primitives.md)
