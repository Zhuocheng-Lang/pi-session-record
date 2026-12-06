# Changelog

All notable changes to pi-session-record are documented here. The format follows Keep a Changelog, and versions follow Semantic Versioning.

## [Unreleased]

## [0.1.0] - 2026-12-06

### Added

- Automatic `trace` capture. Persisted Pi session entries — user prompts, assistant text, `codemode` `// goal:` headers, `ToolResultMessage.nestedCalls`, `compaction` summaries and `branch_summary` entries — are projected into SQLite on `session_start`, `turn_end`, `turn_start`, `agent_end`, `session_tree` and `session_shutdown`, with no model call. Entries are branch-aware: abandoned `/tree` branches stay searchable and are ranked behind the active lineage, and `context_edit` hides a replaced entry without deleting it.
- Explicit `note` files. `record_save` writes `notes/rec_<8hex>.md` through a temporary file, `fsync` and atomic `rename(2)`, with a closed `noteKind` (`decision`, `gotcha`, `reference`, `handoff`), a lifecycle `status`, an `anchor` of `sessionId`, `leafEntryId`, `cwd`, `projectRoot`, `.jj`/`.git` revision and per-file `fileStamps`, plus optional `supersedes` links and a `request` key that makes a retried save return the original note.
- Four tools: `record_search`, `record_read`, `record_save` and `record_update`, each declaring `outputSchema` so `codemode` scripts receive typed `structuredContent`.
- `/record` for the human operator: `search`, `pickup` into the editor, `save`, `edit`, `sync`, `stats`, and `rebuild`. A pending `project` `handoff` count sits in the footer through `ctx.ui.setStatus()`, and nothing is injected into the system prompt.
- Identity realms. `~/.pi/agent/session-record/config.json` maps absolute workspace roots to realms; the longest matching prefix wins, `realpathSync` keeps symlinks from splitting a project, and `projectRoot` is resolved from `.jj`, `.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod` or `.pi/session-record.json`. A realm is a separate `index.sqlite` and `notes/` directory, so isolation holds by file-descriptor absence rather than by a SQL predicate.
- Live `freshness` over anchored bytes: `verified`, `modified` with `modifiedFiles`, `missing`, or `unanchored`. A rewritten file is detected even when its mtime is preserved.
- Dual-channel FTS5 search for CJK and code identifiers: unigram plus split sub-word `chars`, bigram plus full-identifier `grams`, candidate pruning by the rarest anchor with a constant `LIMIT`, then rerank by token coverage and `onActiveBranch`. Note visibility is filtered per scope, and `trace` hits are grouped by session.
- History import for sessions that ran without the extension: an incremental tailer tracks `(sessionFile, inode, byteOffset, mtimeMs)`, reads only committed bytes, commits bounded batches, and yields the event loop between them. `/record sync` imports `~/.pi/agent/sessions/` and the current session directory.
- `docs/design/00-terminology.md` and `docs/design/01-overview.md`, with a `zh-CN` mirror of each: the vocabulary, the ten cross-cutting contracts, and the honest limits this release implements.

### Security

- Realm and global stores are created `0700`, index files and note files `0600`. Records are plaintext by design: exact symbol names and error strings are what make them useful, so `~/.pi/agent/session-record/` must stay out of public repositories and unencrypted shares.
- `record_update({ action: "purge" })` requires interactive confirmation through `ctx.ui.confirm()` and refuses to run headless. Purging a `trace` session writes a tombstone, so replaying the upstream JSONL cannot resurrect the rows.
- `global` notes cannot carry file anchors or realm-local supersession links, and `trace` data never enters `global`.
