---
kind: normative
applies_to: 0.2.0
tracks:
  - src/core/notes.ts
  - src/core/traces.ts
  - src/storage/markdown.ts
  - src/storage/reconciliation.ts
  - src/extension.ts
---

# 05. Durability and Recovery

## 1. What must survive? (C6)

`/record rebuild` needs an intact source for each index. Deleting `index.sqlite` first discards some of those sources.

| State | Owner | Recovery boundary |
|---|---|---|
| Note text, metadata and predecessor IDs | `notes/rec_<8hex>.md` | Rebuild reads surviving valid files to restore `note_meta`, `note_link` and search terms. |
| Session tree and evidence already seen | `trace_session`, `trace_entry`, `entry_touch` | Trace rebuild regenerates FTS and term counts, not these rows. Import can only recover what source sessions still contain. |
| Import progress | `trace_tail` | Losing a cursor can force a rescan. Entry keys prevent duplicate publication in an intact base table. |
| Purge decisions | `trace_purge` and note `.purged` markers | Rebuild cannot infer a lost deletion decision from Pi JSONL. |

The record directory contains plaintext. A backup intended to preserve observed history needs the Markdown files, markers and a consistent SQLite snapshot, including committed WAL state. The Pi session files have a separate lifetime.

## 2. Publication and interrupted writes (C6, C9)

[Reconciliation](../../src/storage/reconciliation.ts) runs inside `BEGIN IMMEDIATE` on the selected store and updates only explicitly touched IDs. A temporary file in the destination directory receives the content. The writer syncs the file, renames it over the destination and syncs the directory, then applies that ID's index change and commits. Ordinary turn hooks do not scan notes; session startup and `/record sync` retain full reconciliation.

| Interruption point | Consequence |
|---|---|
| Before rename | The new file has not replaced the destination. |
| After rename, before index commit | A direct read can see newer data than search. Reconcile or rebuild from Markdown. |
| During global publication | A confirmed publication creates only a new global ID. It never unlinks the source, so interruption cannot strand a move. A crash after rename but before commit is recovered by sync/rebuild. |

The rename-before-commit window is covered by a test that publishes real atomic Markdown without applying its index, then compares sync and rebuild. The suite also covers concurrent request replay and purge-tombstone replay. Process-kill and power-loss fault injection have not been run. SQLite rollback cannot undo a filesystem rename. [Connections](../../src/storage/sqlite.ts) use a 5,000 ms busy timeout; writers enable WAL. Neither setting guarantees a latency bound for a whole operation.

## 3. Resuming a history import (C8)

The [tailer](../../src/core/traces.ts) tracks file identity, committed offset, scan size, modification time, a sample digest and the session header. An unchanged file can be skipped. For a changed file, identity, length and samples at the start and committed boundary determine whether the cursor is reusable. Sampling cannot detect every interior rewrite.

The importer compares the saved cursor with its expected value inside the batch transaction. If another importer advanced it, this batch stops. Otherwise publication and cursor advance commit together. Replaying an existing endpoint alone does not move a live leaf. An incomplete final line waits for more bytes; a malformed complete line after a valid header is skipped.

## 4. Maintenance decisions

| Symptom | First action | Why |
|---|---|---|
| A past session is absent | Check realm and project in `/record stats`, then `/record sync`. | Rebuild does not scan Pi history. |
| A manual edit is absent from search | Run `/record sync`. If size and mtime were preserved, use `/record rebuild`. | Incremental detection compares both fields. Extension writes explicitly mark touched IDs. |
| A header or relation is invalid | Inspect `broken` in `/record stats` and repair via `/record edit <id>`. | Duplicate/self/missing predecessors and cycles drop that derived row without blocking valid neighbours, and `/record sync` and `/record stats` report the same reason. Raw Markdown remains available for diagnosis. While the relation is refused, an edit may change `supersedes`; otherwise it accepts only title, tags and body. A body edit or lifecycle change that would still be refused fails with that reason instead of rewriting the file. |
| The same ID exists locally and globally | Inspect `conflicts` in `/record stats` and repair deliberately. | Reads and eligible searches report the conflict instead of silently selecting a copy. Publication allocates a fresh ID and does not migrate old duplicates. |
| A known ID reads correctly but keywords miss | Check filters and [candidate selection](02-retrieval-baseline.md). | Rebuilding a healthy index repeats the same retrieval policy; semantic relation errors remain excluded. |

## 5. Removal (C10)

The [tool adapter](../../src/extension.ts) rejects purge without a UI or affirmative confirmation. Note purge marks predecessors as superseded before removing the successor so the old guidance does not silently return. Session purge deletes stored trace rows and records the session ID to block reimport in that store. It does not remove Pi JSONL, other copies or backups, and makes no forensic erasure guarantee.

[Design map](01-overview.md) · [简体中文](zh-CN/05-durability-and-recovery.md)
