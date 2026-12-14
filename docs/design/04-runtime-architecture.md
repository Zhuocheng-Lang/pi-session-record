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

# 04. Runtime Architecture

## 1. Ownership and data flow

```text
SessionManager ── live sync ─┐
                             ├─ prepare → publish → trace_entry → trace_fts
Pi JSONL ─────── tail ───────┘              │             └─────→ entry_touch
                                            └─ branch projection
Markdown ─────── collect → apply → note_meta + note_link + note_fts
                                  ↓
                         search → handles → focused read
```

[Identity resolution](../../src/domain/identity.ts) resolves `cwd` through `realpathSync`. The longest matching directory prefix in `config.json` selects a realm. Conflicting names for the same winning prefix are an error. Unmatched directories share `default`. A malformed config raises an error rather than silently switching stores.

The nearest `.jj`, `.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` or `.pi/session-record.json` determines the project root. Without a marker, the first child under a configured root identifies the project; at the boundary or without a match, the fallback is the working directory. The adapter caches the store until session shutdown. Configuration changes do not migrate rows.

## 2. Two ingestion paths (C3, C4, C8)

| Trigger | Work |
|---|---|
| `session_start` | Synchronize the live session, fully reconcile external Markdown edits and refresh the UI count. |
| `turn_end`, `session_tree`, `session_shutdown` | Synchronize the live session when persisted and refresh the count without scanning the notes directory. Shutdown releases the store. |
| `turn_start`, `agent_end` | Recheck traces after structural edits from other end-of-turn handlers have landed. |
| `/record sync` | Also import historical files from Pi’s sessions directory and a distinct session directory if configured. |

[Live sync](../../src/core/traces.ts) checks the session header’s directory against the selected realm. It reuses the previous count when the file, session, owner, prior endpoint and index still agree. A leaf change alone can require a different projection. No session file means no passive capture of that conversation.

Historical import reads 64 KiB chunks and waits for a newline before consuming a line. It checks the header before publishing entries. A batch flushes at 128 entries or after at least 256 KiB of complete lines, and yields between batches. A single long line can exceed that byte threshold. [05](05-durability-and-recovery.md) covers cursor recovery.

## 3. Evidence and branch projection

`prepare` preserves parent links even for entries without searchable bodies. It indexes `user`, `assistant`, `toolResult`, `compaction` and `branch_summary`. A `codemode` call supplies `// goal:` lines. A result may supply `nestedCalls`. Structured `read`, `write` and `edit` arguments yield normalized touches. Shell commands contribute searchable text but cannot enumerate all filesystem effects.

The active projection follows parent links from the indexed leaf. On that chain the latest applicable `context_edit` with null replacement hides its target. A non-null replacement clears the omission flag; the replacement text itself is not indexed. Switching branches can therefore change visibility without changing the original body. Host tree deletion alone does not purge retained rows.

## 4. Retrieval pipeline (C7)

1. Normalize with NFKC. For `缓存 resolveIdentity`, `chars` contains `缓 存 resolve identity` and `grams` contains `缓存 resolveidentity`. The two channels preserve both partial and whole identifiers.
2. For a nonblank query, form one FTS5 OR expression over every token in both channels. SQL joins apply realm/project visibility, status, kind, time and path predicates before any candidate cap. No indexed token yields no candidates.
3. Score every eligible match without duplicate counting: two points per gram, one per character-channel term. Notes return the requested page after the cross-store sort. Traces retain at most 512 eligible scored entries before session grouping. Without query text the listing path applies the same SQL filters before limiting.
4. Notes break score ties by creation time then ID. Traces prefer active membership, then timestamp and row ID. Group traces by session and apply the [response budget](03-record-primitives.md).

The trace cap and response limits do not guarantee end-to-end latency: a common term scores every eligible match. [Note search](../../src/core/notes.ts) returns `unchecked` handles without hashing; detail reads perform anchor I/O. [02](02-retrieval-baseline.md) preserves the historical recall failure and its regression results. BM25 remains an evaluation candidate rather than an adopted ranking contract.

[Design map](01-overview.md) · [简体中文](zh-CN/04-runtime-architecture.md)
