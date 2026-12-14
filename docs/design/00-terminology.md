---
kind: normative
applies_to: 0.2.0
tracks:
  - src/domain/note.ts
  - src/knowledge/freshness.ts
  - src/knowledge/provenance.ts
---

# 00. Terminology

The [overview](01-overview.md) defines the contracts. This glossary distinguishes fields that look interchangeable in a search result. Literal names match the 0.1.1 tools.

## 1. Records and handles

| Term | Meaning | Limit |
|---|---|---|
| `record` | A stored `trace` or `note`. | A Pi JSONL line can supply tree structure without a searchable body. |
| `trace` | Evidence extracted from a Pi entry, addressed by `sessionId` and `entryId`. | A recorded tool request does not establish success. |
| `note` | An explicit assertion or handoff in `notes/rec_<8hex>.md`. | Saving does not imply human approval. |
| `record handle` | A search result with enough identity to request detail. | A trace group repeats its best hit at the top level; count `hits` once. |
| `request` | Caller’s key for retrying one save intent. | Use the returned `id` to read the note later. |

## 2. Identity and visibility

- `cwd` identifies the working directory. `projectRoot` is the nearest detected project boundary or a fallback path. A nested package can change the root.
- `realm` selects one physical store. `workspace` spans all projects in that realm, even when several directories map to it.
- `scope` classifies a saved note and selects a search range for traces. `global` names a separate shared note store. `promote` widens project to workspace; `publish` is a reviewed operation that creates an independent global copy and preserves the source. [The matrix](01-overview.md) explains omitted versus explicit scope.

## 3. Purpose and status

`noteKind` describes the writer’s intent. `decision` records a choice and its rationale; `gotcha` describes a failure and its conditions; `reference` preserves a procedure or fact; `handoff` identifies unfinished work and the next action. The schema checks the category, not the quality of the explanation.

`status` controls default discovery. `active` is the default. `resolved` means work ended; `archived` sets a note aside. Either can reopen. `superseded` means a successor displaced the note or the predecessor retained that status after purge. `supersedes` points back; `supersededBy` points forward. [Transitions](03-record-primitives.md) specify the guards.

## 4. Authorship, approval and byte checks

`provenance` separates `author` (`agent`, `human` or `unknown`), `approvedBy` (`none`, `human` or `unknown`) and structured `evidence` references. Reading, rebuilding or publishing never turns an agent decision into a human-approved one. Legacy files without this field report unknown authorship and approval.

An `anchor` captures the save location, session leaf, optional VCS revision and `fileStamps`. The leaf locates the save context; it need not be the entry that demonstrated the claim. `freshness` compares current files with the stored SHA-256 prefixes, in this order:

1. `missing` — at least one path is missing or no longer a regular file.
2. `modified` — at least one digest differs. `modifiedFiles` can also be populated when `missing` wins.
3. `verified` — at least one stamp exists and all digests match. Unlisted dependencies remain unchecked.
4. `unanchored` — no file stamps.

Search handles instead return `unchecked`, with empty change lists and omitted stamps; they perform no anchor I/O. A detail read computes the four states above. `verified` means only “anchor files unchanged”, never engineering validity or human approval.

## 5. History and recovery

- `onActiveBranch` denotes membership in the indexed leaf’s ancestry. A `focused entry` is the target of one read, including reads on an older branch.
- `entry_touch` stores a normalized path and operation. `incompleteNested` flags known gaps; a false value cannot certify complete filesystem coverage.
- The `incremental tailer` imports complete lines from a saved cursor. A `derived index` can be regenerated from surviving sources. [Recovery](05-durability-and-recovery.md) identifies which SQLite tables also hold durable state.

## 6. Terms to avoid

“Memory” leaves the source unspecified. Name the trace or note. “Forget” hides the difference between closing work, archiving a note and purging data. “Expired” implies a time policy the extension does not implement. “Zero overhead” confuses pull-only retrieval with the cost of tool declarations and indexing.

[Design map](01-overview.md) · [简体中文](zh-CN/00-terminology.md)
