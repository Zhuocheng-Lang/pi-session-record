---
kind: normative
applies_to: 0.1.1
tracks:
  - src/core/storage.ts
  - src/extension.ts
---

# 00. Terminology

This document fixes the vocabulary of `pi-session-record` at `0.1.1`. Each entry defines one term, states how the nearest neighboring concept differs, and lists the sections in `01-overview.md` that depend on the term.

Three rules govern every term in this series:

1. Each term keeps one meaning across every document; a distinct concept requires a distinct term.
2. Synonyms are defects; if two words name the same thing, one of them is retired in §8.
3. Code identifiers keep their exact spelling and backticks in every language: `record_search`, `rec_<8hex>`, `scope: "workspace"`, `ToolResultMessage.nestedCalls`, and `incompleteNested`.

---

## 1. Core Objects and Identifiers

### `record`

A `record` is one durable unit stored and retrieved by `pi-session-record`, belonging to either the `trace` kind or the `note` kind.

A raw line in `~/.pi/agent/sessions/**/*.jsonl` is upstream host transcript data rather than a `record`; a `record` carries resolved `realm` and `projectRoot` metadata, extracted tool provenance, and dual-channel search tokens.

`01-overview.md` §1, §2, and §4 depend on this term.

### `record handle`

A `record handle` is the compact structured descriptor returned by `record_search` that identifies a `note` (`rec_<8hex>`) or a `trace` hit (`sessionId` plus `entryId`) without loading its full body into model context.

The full body lives on disk and enters model context only when `record_read` requests a bounded slice.

`01-overview.md` §7 (`C2`) and §8 depend on this term.

### `note id`

A `note id` is the immutable identifier `rec_<8hex>` assigned when `record_save` creates a `note`. The runtime never reuses a `note id`.

A `sessionId` or `entryId` belongs to Pi's `SessionManager`, whereas a `note id` belongs to `pi-session-record` and names `notes/rec_<8hex>.md`.

`01-overview.md` §4, §7 (`C6`, `C8`), and §8 depend on this term.

---

## 2. Partition and Visibility Scope

### `realm`

A `realm` is a physical storage partition on disk (`~/.pi/agent/session-record/realms/<realm>/`) that isolates all `trace` data, `note` files, and `index.sqlite` tables belonging to one identity boundary, such as `school`, `personal`, or `default`.

A `scope` controls visibility inside one `realm`, whereas a `realm` separates filesystems and databases so that queries and term statistics never cross identity boundaries.

`01-overview.md` §3, §5, `R3`, and `R4` depend on this term.

### `projectRoot`

`projectRoot` is the canonicalized directory path (`realpathSync`) of the nearest project boundary inside the active `realm`, identified by `.jj`, `.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, or `.pi/session-record.json`, or the direct child directory under a workspace-root `realm`.

The process working directory `cwd` can be any nested subdirectory, whereas `projectRoot` stays constant across subdirectories of the same project.

`01-overview.md` §3 and §5 depend on this term.

### `scope`

`scope` is the visibility tier of a `record`, taking one of three values: `project`, `workspace`, or `global`.

Retention duration is independent of `scope`; all scopes persist on disk, and `scope` decides only which working directories see the `record` during search.

`01-overview.md` §2, §5, and §6 depend on this term.

### `project`

`project` is the default `scope` value, restricting a `record` to sessions whose resolved `projectRoot` matches the `projectRoot` recorded on that `record`.

`workspace` spans every project inside the same `realm`, whereas `project` isolates project-local decisions, handoffs, and traces.

`01-overview.md` §5 and §6 depend on this term.

### `workspace`

`workspace` is the `realm`-wide `scope` value, making a `record` visible across every `projectRoot` that resolves to the same `realm`.

`global` crosses `realm` boundaries for infrastructure notes, whereas `workspace` stays strictly inside the current `realm`.

`01-overview.md` §5, §6, and `R4` depend on this term.

### `global`

`global` is the machine-wide `scope` value stored under `~/.pi/agent/session-record/global/`, reserved exclusively for de-identified environment and tooling `note` records.

`trace` records never enter `global` (`R3`), because every session runs in a concrete `cwd` owned by one `realm`.

`01-overview.md` §5, §6, and `R3` depend on this term.

### `promote`

`promote` is the one-directional `record_update` action (`action: "promote"`) that widens an existing `note` from `project` to `workspace`, or from `project` / `workspace` to `global`.

Narrowing a `note` to a smaller `scope` is forbidden because sessions in the wider `scope` may already cite its `rec_<8hex>` identifier.

`01-overview.md` §5 and §8 depend on this term.

---

## 3. Record Kinds and Subtypes

### `trace`

A `trace` is an append-only, immutable episodic `record` extracted deterministically from persisted Pi `SessionEntry` objects, capturing user prompts, assistant text, `codemode` `// goal:` headers, `ToolResultMessage.nestedCalls`, `entry_touch` paths, `compaction` summaries, and `branch_summary` entries.

A `trace` proves what occurred during a past turn; current validity of a conclusion belongs to a `note` and its `freshness` check.

`01-overview.md` §1, §4, `R1`, and §7 (`C3`, `C4`) depend on this term.

### `note`

A `note` is an explicitly authored `record` written through `record_save` or `/record`, stored canonically at `notes/rec_<8hex>.md` with a closed `noteKind`, a lifecycle `status`, and an `anchor`.

Automatic transcript summaries (`compaction` and `branch_summary`) remain `trace` entries; a `note` always records a deliberate claim saved for future sessions.

`01-overview.md` §1, §4, `R1`, `R2`, and §7 (`C5`, `C6`) depend on this term.

### `noteKind`

`noteKind` classifies the operational role of a `note` into one of four values: `decision`, `gotcha`, `reference`, or `handoff`.

Free-form `tags` group topics across notes, whereas `noteKind` governs lifecycle expectations and search presentation:

- `decision` records an architectural or implementation choice, the rejected alternatives, and the evidence behind it.
- `gotcha` records a verified root cause, environment pitfall, or non-obvious failure mode and its fix.
- `reference` records a reusable command recipe, module map, or external contract.
- `handoff` records unfinished cross-session work, completed steps, blockers, and the next action for a successor session.

`01-overview.md` §4 and §8 depend on this term.

---

## 4. Lifecycle States and Transitions (`C1`, `C10`)

### `active`

`active` is the initial `status` of a newly saved `note` and the default filter of `record_search`.

Historical states (`resolved`, `superseded`, `archived`) remain readable on demand through `record_read` or `status: "all"`, while leaving default search results free of stale entries.

`01-overview.md` §4, `R2`, and §7 (`C1`) depend on this term.

### `supersede`

`supersede` is the atomic transition triggered by `record_save({ supersedes })` that links a new `active` `note` to one or more older `note` records and marks each older `note` as `superseded`.

Overwriting a `note` in place destroys why an earlier design changed, whereas `supersede` preserves the bidirectional chain (`supersedes` and `supersededBy`).

`01-overview.md` §4, `R2`, and §7 (`C1`) depend on this term.

### `resolved`

`resolved` is the terminal lifecycle `status` set by `record_update({ action: "resolve" })` when a `handoff` (or time-bounded `note`) has been completed by a successor session.

`superseded` means a newer claim replaced an older claim, whereas `resolved` means the requested continuation work is finished and needs no replacement `note`.

`01-overview.md` §4, `R2`, and §7 (`C1`) depend on this term.

### `archived`

`archived` is the non-destructive lifecycle `status` set by `record_update({ action: "archive" })` that hides an obsolete `note` from default search while keeping `notes/rec_<8hex>.md` on disk; `action: "reopen"` restores it to `active`.

`purge` deletes bytes permanently, whereas `archived` is reversible by the agent without human confirmation.

`01-overview.md` §4 and §7 (`C1`, `C10`) depend on this term.

### `purge`

`purge` is the destructive operation `record_update({ action: "purge" })` that permanently deletes a `note` file or removes a `sessionId`'s indexed `trace` rows from `index.sqlite`, gated on interactive confirmation from the human principal via `ctx.ui.confirm()`.

`archived` and `context_edit` hide records from normal retrieval without destroying audit files; `purge` destroys stored data and therefore requires principal approval (`C10`).

`01-overview.md` §7 (`C1`, `C10`) and §8 depend on this term.

---

## 5. Provenance and Freshness (`C3`, `C5`)

### `anchor`

An `anchor` is the provenance snapshot stamped automatically by `record_save`, recording `sessionId`, `leafEntryId`, `cwd`, `projectRoot`, `vcs` revision (`.jj` or `.git`), and `fileStamps` (`size`, `mtimeMs`, `sha256Prefix`) for every path listed in `files`.

Model-written prose citations can drift or hallucinate, whereas an `anchor` is captured directly from `SessionManager` and the filesystem at save time.

`01-overview.md` §4 and §7 (`C5`) depend on this term.

### `freshness`

`freshness` is the live verification status computed when reading or listing a `note` by comparing its `anchor.fileStamps` against the current filesystem:

- `verified` means every anchored file exists and matches its recorded content digest.
- `modified` means at least one anchored file changed bytes since the `note` was saved, surfaced in `modifiedFiles`.
- `missing` means at least one anchored file no longer exists on disk.
- `unanchored` means the `note` was saved with an empty `files` list.

Wall-clock age does not determine `freshness`; an untouched file from six months ago remains `verified`, and a file edited ten seconds ago becomes `modified`.

`01-overview.md` §4, §7 (`C5`), and §10 depend on this term.

### `entry_touch`

`entry_touch` is the relational index table mapping normalized file paths and operations (`read`, `write`, `edit`) from both direct tool calls and `ToolResultMessage.nestedCalls` back to `(sessionId, entryId)`.

Full-text search matches words in prose, whereas `entry_touch` answers structural queries (`touchedPath`) over which past sessions read or modified a specific file.

`01-overview.md` §7 (`C3`, `C7`) and §8 depend on this term.

### `incompleteNested`

`incompleteNested` is the boolean flag set on a `trace` tool record when `nestedCalls.complete` is `false` or when Pi omitted `arguments` on a nested call whose `argumentsBytes` exceeded the host's inline capture cap.

An empty hit list under `incompleteNested: true` means nested call metadata was truncated by the host, rather than proving that the script touched no other files.

`01-overview.md` §7 (`C3`) and §10 depend on this term.

### `onActiveBranch`

`onActiveBranch` is the boolean attribute indicating whether a `trace` entry lies on the ancestor chain ending at the session's current `leafEntryId` (`ctx.sessionManager.getLeafId()`).

Entries on abandoned `/tree` branches remain stored in the append-only session tree and stay searchable for recovery, while `onActiveBranch` ranks active-lineage entries ahead of abandoned branches.

`01-overview.md` §7 (`C3`, `C7`) and §8 depend on this term.

---

## 6. Indexing, Concurrency, and Replay Safety (`C6`–`C9`)

### `derived index`

The `derived index` is the set of SQLite FTS5 virtual tables and note metadata mirrors inside `index.sqlite` that can be dropped and rebuilt deterministically from `notes/rec_<8hex>.md` and base `trace` tables.

`notes/rec_<8hex>.md` and Pi's session `.jsonl` files are primary artifacts; `index.sqlite` accelerates retrieval without trapping authored notes inside an opaque binary format (`C6`).

`01-overview.md` §7 (`C6`) depends on this term.

### `incremental tailer`

The `incremental tailer` is the ingestion path that tracks `(sessionFile, inode, byteOffset, mtimeMs)` and reads only newly appended bytes from `~/.pi/agent/sessions/**/*.jsonl` in bounded batches.

Live session hooks (`turn_end`, `session_shutdown`) sync active sessions in memory, while the `incremental tailer` recovers sessions that ran without the extension or exited via `SIGKILL` without re-parsing unchanged files.

`01-overview.md` §7 (`C8`, `C9`) depends on this term.

### `request key`

A `request key` is an optional caller-supplied string (`request`) passed to `record_save` that enforces no-replace publication: a repeated call with the same `request key` in the same `realm` returns the first `note` instead of creating a duplicate.

A `note id` (`rec_<8hex>`) names the created `note`, whereas a `request key` names the caller's write attempt (`C8`).

`01-overview.md` §7 (`C8`) and §8 depend on this term.

---

## 7. Host Surfaces (`C2`)

### `pull-only retrieval`

`pull-only retrieval` is the rule that historical context enters an LLM request only when the model invokes `record_search` or `record_read`, or when the human explicitly invokes `/record pickup`.

Ambient prompt injection mutates `~/.pi/agent/SYSTEM.md` or prepends hidden context on every turn, taxing tokens and invalidating provider prompt caches even on turns that need no history (`C2`).

`01-overview.md` §2 and §7 (`C2`) depend on this term.

### `focused entry`

A `focused entry` is the `trace` entry named by `record_read({ sessionId, entryId })`. It leads the returned window and carries the paged `text`, `nestedCalls`, and `toolCalls` evidence, plus its `goals` and `touches` while they fit the text cap.

The other entries in the window are context only: each returns `goalCount`, `touchCount` and a 240-character `text` preview with `focused: false`, and becomes a `focused entry` when a later `record_read` names it as `entryId`. A window that would exceed the cap drops trailing entries and reports the count in `omittedEntries`.

`01-overview.md` §7 (`C2`, `C3`) and §8 depend on this term.

---

## 8. Retired and Forbidden Terms

The following terms are excluded from this codebase and its documentation:

### `agent memory` / `long-term memory`

Retired as a design term. The phrase conflates passive episodic transcripts (`trace`), authored claims (`note`), and automatic system-prompt profile injection. Specify `trace` or `note` and name its `scope`.

### `auto-extract` / `background reflection`

Excluded by design (`R1`). Calling a background model after turns to summarize chat logs into permanent facts introduces unverified claims and hidden cost. `trace` capture is deterministic; `note` creation is explicit through `record_save`.

### `TTL expiration`

Excluded as a validity model (`C5`). Time elapsed since creation neither invalidates an untouched invariant nor validates a note whose anchored file was rewritten five seconds ago. Use `freshness` (`verified`, `modified`, `missing`, `unanchored`) and `supersede`.

### `forget` (as a single tool verb)

Retired because it fuses three operations with incompatible safety contracts: closing a completed `handoff` (`action: "resolve"`), hiding an obsolete `note` (`action: "archive"`), and permanently destroying stored data (`action: "purge"` under `ctx.ui.confirm()`). Use `record_update` with an explicit `action`.
