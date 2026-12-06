---
kind: normative
applies_to: 0.1.0
tracks:
  - src/core/storage.ts
  - src/extension.ts
---

# 01. The Mental Model

## 1. Thesis

Cross-session continuity requires separating historical evidence from current claims, and keeping both inside an explicit identity boundary.

An episodic `trace` proves what a past session said, ran, and observed at a point in time. An authored `note` states an engineering conclusion, pitfall, reference, or continuation plan anchored to the files and session entry that produced it. Keeping `trace` and `note` distinct preserves complete historical recall without burying active decisions under raw transcript noise or elevating unverified chat turns into permanent instructions.

---

## 2. Why "Agent Memory" Is the Wrong Primitive

The phrase bundles three independent decisions into one word:

1. **Record kind** — whether an item is passive historical evidence (`trace`) or an explicitly saved claim (`note`).
2. **Visibility `scope` inside a `realm`** — which working directories may see the item (`project`, `workspace`, or `global`), bounded by a physical identity partition (`realm`).
3. **Retrieval path** — whether historical text enters context through bounded `pull-only retrieval` (`record_search`, `record_read`) or through ambient prompt mutation.

Two host facts on `@earendil-works/pi-coding-agent` govern how those three decisions behave on this machine:

- **Host sessions are append-only trees whose `codemode` work lives on `ToolResultMessage.nestedCalls`.** Indexing only top-level assistant text and discarding non-error `toolResult` messages loses the `// goal:` intent, nested `read` / `write` / `edit` file paths, and command outcomes recorded inside `codemode`.
- **Dynamic system-prompt injection taxes every turn and invalidates provider prefix caches.** `pull-only retrieval` keeps normal-path prompt overhead at zero (`C2`) while returning typed `structuredContent` to `codemode` scripts through `outputSchema`.

---

## 3. Physical Containment: `realm` and `projectRoot`

Every working directory resolves deterministically to one `realm` and one `projectRoot` before any storage file is opened:

1. `realpathSync` canonicalizes `cwd` so symlinks never split one project across two paths.
2. Longest-prefix matching against `~/.pi/agent/session-record/config.json` selects the active `realm` (for example `school`, `personal`, or `default`). Each `realm` owns an isolated directory `~/.pi/agent/session-record/realms/<realm>/` (`0700`) containing its own `index.sqlite` and `notes/` directory (`0600`).
3. Upward traversal inside that `realm` locates the nearest `.jj`, `.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, or `.pi/session-record.json` as `projectRoot`. When a directory sits directly under a configured workspace-root `realm` with none of those markers, that direct child directory serves as `projectRoot`.

---

## 4. Dimension A — Record Kind (`trace` vs `note`)

| Property | `trace` | `note` |
|---|---|---|
| Creation trigger | Passive deterministic sync at session and turn boundaries | Explicit `record_save` tool call or `/record` command |
| Primary artifact | Pi session `.jsonl` plus base relational tables in `index.sqlite` | Canonical Markdown file `notes/rec_<8hex>.md` |
| Mutability | Append-only and immutable (subject to `context_edit` and `purge`) | Lifecycle state machine (`active`, `resolved`, `superseded`, `archived`) |
| Subtypes | `SessionEntry` roles (`user`, `assistant`, `toolResult`, `compaction`, `branch_summary`) | Closed `noteKind`: `decision`, `gotcha`, `reference`, `handoff` |
| Validity check | Historical timestamp and `onActiveBranch` lineage | Live `freshness` check over `anchor.fileStamps` |

### Derived rule R1 — Passive capture records evidence; durable claims require an explicit write

Turn and session hooks extract persisted `SessionEntry` records into `trace` with zero LLM calls. Turning an observation into a `note` requires an explicit `record_save` call by the agent that holds the evidence or by the human user. No background model summarizes chat transcripts into `note` files.

### Derived rule R2 — Supersession and resolution retire stale notes without erasing audit history

Replacing an outdated `decision`, `gotcha`, or `reference` uses `record_save({ supersedes })`, which links the new `rec_<8hex>` record to the older record and transitions the older record to `superseded`. Completing a `handoff` uses `record_update({ action: "resolve" })`, which transitions it to `resolved`. Default `record_search` returns `status: "active"` notes only, while `record_read` and `status: "all"` expose the complete chain.

---

## 5. Dimension B — Visibility Scope (`project`, `workspace`, `global`)

| `scope` | Storage owner | Visible from | Default for `record_save` | Promotable to |
|---|---|---|---|---|
| `project` | Active `realm` (`realms/<realm>/`) | Sessions sharing the same `projectRoot` | Yes | `workspace`, `global` |
| `workspace` | Active `realm` (`realms/<realm>/`) | Every `projectRoot` inside the same `realm` | No | `global` |
| `global` | Machine store (`global/`) | Every `realm` on the machine (`note` only) | No | — |

`promote` (`record_update({ action: "promote" })`) widens a `note` along `project -> workspace -> global` and refuses narrowing.

### Derived rule R3 — `global` + `trace` is forbidden by construction

Every Pi session executes inside a `cwd` that belongs to one `realm`. Writing raw `trace` transcripts into `global` would expose file paths, commands, and conversation text across incompatible identity partitions (such as `school` and `personal`). Only explicitly authored, de-identified `note` records may use `scope: "global"`.

### Derived rule R4 — `realm` isolation is physical; `scope` visibility is logical inside that `realm`

A process running in `realm = "school"` opens `realms/school/index.sqlite` and `global/index.sqlite` (read-merged for `global` notes). That process never opens `realms/personal/index.sqlite` or `realms/personal/notes/`. Identity isolation holds by file-descriptor absence rather than by SQL predicates.

---

## 6. The Space: 3 Scopes × 2 Record Kinds

| `scope` \ Kind | `trace` | `note` |
|---|---|---|
| `project` | **Project flight recorder.** Past prompts, `codemode` goals, `entry_touch` history, errors, and branch summaries in this project. | **Project notebook.** Local `decision`, `gotcha`, `reference`, and pending `handoff` records anchored to project files. |
| `workspace` | **Same-realm cross-project history.** How another project in the same `realm` configured a tool or fixed a shared failure. | **Workspace playbook.** Conventions, environment fixes, and references shared across all projects in this `realm`. |
| `global` | **Forbidden (`R3`).** Raw transcripts remain inside their owning `realm`. | **Machine knowledge base.** Host OS, toolchain, and Pi harness facts safe to read from every `realm`. |

---

## 7. Cross-Cutting Contracts

Every operation in `pi-session-record` satisfies these ten contracts:

### C1. Lifecycle states separate active guidance from historical records

`trace` entries remain immutable after ingestion. `note` records start in `active` and transition explicitly to `resolved`, `superseded`, or `archived` (with `action: "reopen"` returning `archived` or `resolved` to `active`). Default search surfaces `active` notes ahead of session-grouped `trace` hits.

### C2. Zero ambient prompt tax and bounded three-channel results

The extension leaves `~/.pi/agent/SYSTEM.md` and per-turn prompt prefixes untouched. At `session_start`, pending `project` `handoff` counts appear only in `ctx.ui.setStatus()` for the human operator. Every tool declares `outputSchema` and returns bounded `content` for the LLM, typed `structuredContent` for `codemode`, and `details` for TUI rendering. Model-visible text is capped at 12 000 characters, so a `note` body slice defaults to 8 000 characters and a `trace` window leads with its `focused entry` while the surrounding entries return counts and 240-character previews. A window or search page that would exceed the cap trims its own tail and reports `omittedEntries` or `omitted`, so the model never receives a JSON string cut in half.

### C3. First-class `codemode` and session-tree extraction

Ingestion reads `ctx.sessionManager.getEntries()` and `ctx.sessionManager.getLeafId()`. Extraction records `// goal:` comments, `ToolResultMessage.nestedCalls`, normalized `entry_touch` paths, `parentSession` links, `compaction` and `branch_summary` entries, and `onActiveBranch` flags, hides entries cleared by `context_edit`, and sets `incompleteNested` whenever `nestedCalls.complete` is `false` or nested arguments were dropped for size.

### C4. Ephemeral sessions leave zero `trace`

When `ctx.sessionManager.getSessionFile()` returns `undefined` (`pi --no-session`), automatic `trace` capture does nothing. Explicit `record_save` calls remain available only when the caller invokes them deliberately.

### C5. File-state `freshness` replaces time-based expiration

`record_save` stamps each `note` with an `anchor` containing `sessionId`, `leafEntryId`, `cwd`, `projectRoot`, `.jj` or `.git` revision, and per-file `fileStamps` (`size`, `mtimeMs`, `sha256Prefix`). `record_search` and `record_read` compare those stamps against current disk state and report `verified`, `modified` (with `modifiedFiles`), `missing`, or `unanchored`.

### C6. Plain Markdown files own `note` truth; SQLite owns the `derived index`

Each `note` writes `notes/rec_<8hex>.md` via temporary file, `fsync`, and atomic `rename(2)`. `index.sqlite` mirrors metadata and FTS5 postings; external edits to `notes/rec_<8hex>.md` are detected via `mtimeMs` and `size`, and FTS5 tables can be rebuilt from `notes/rec_<8hex>.md` and base `trace` tables at any time. A note the index wrote itself is reindexed without consulting those fields, and a file that no longer parses is skipped instead of failing the store: `/record stats` reports it under `broken` and `/record edit` returns its source for repair.

### C7. `O(K)` retrieval with CJK and code-identifier tokenization

`node:sqlite` FTS5 indexes two token channels: CJK unigrams plus split code sub-words (`snake_case`, `camelCase`, path segments) in `chars`, and CJK bigrams plus full identifiers in `grams`. Queries select the rarest anchors, scan `ORDER BY rowid DESC LIMIT K` for constant-ceiling recall regardless of archive size, rerank by bigram/token coverage and `onActiveBranch`, and group `trace` hits by `sessionId`.

### C8. Declared replay safety and idempotent ingestion

`record_search` and `record_read` are side-effect-free. `trace` sync is idempotent on `(sessionId, entryId)`, and the `incremental tailer` advances on `(sessionFile, inode, byteOffset)`. `record_save` honors an optional `request key` with no-replace publication so retrying an interrupted call returns the original `rec_<8hex>` handle. A key is digested together with its `scope` and, for `project`, with its `projectRoot`, so one key cannot answer a sibling project.

### C9. Multi-process WAL safety and non-fatal degradation

All connections open `index.sqlite` with `journal_mode = WAL` and `busy_timeout = 5000`. Live turn sync runs in single short transactions without holding locks across I/O; bulk tailing and `/record sync` commit bounded batches and yield the event loop between batches. Any storage error notifies once per session and never aborts the active turn.

### C10. Principal-gated destructive `purge`

Agents may resolve, supersede, archive, reopen, and promote records within contract rules. Physical deletion (`record_update({ action: "purge" })`) requires interactive confirmation from the human principal through `ctx.ui.confirm()` and refuses execution in headless runs.

---

## 8. Primitive Surface

Four model tools, one slash command, and one footer indicator cover the entire model:

| Surface | Role |
|---|---|
| `record_search` | Ranked discovery and filtering over `note` and session-grouped `trace` handles by `query`, `noteKind`, `status`, `scope`, `touchedPath`, and `since`. |
| `record_read` | Bounded inspection of one `rec_<8hex>` `note` (with live `freshness` and supersession links) or one `sessionId` branch window around `entryId`. The window leads with the focused entry and its paged text and tool evidence; the surrounding entries carry counts and 240-character previews, expand when read as the focused `entryId`, and `omittedEntries` reports what the text cap left out. |
| `record_save` | Explicit creation of a `decision`, `gotcha`, `reference`, or `handoff` `note` with automatic `anchor` capture, optional `supersedes`, and `request key` idempotency. |
| `record_update` | State and scope transitions on existing records: `action: "resolve"`, `action: "archive"`, `action: "reopen"`, `action: "promote"`, and principal-gated `action: "purge"`. |
| `/record` | Human interactive browser, `handoff` pickup into the editor, direct `note` editing, incremental JSONL sync, and `realm` statistics. |

---

## 9. Prior Art Each Decision Comes From

| Decision | Source |
|---|---|
| Orthogonal axes, retired folk nouns, three-channel tool outputs, and `ADR` discipline | `pi-async-shell` design series and ADR records |
| Zero-dependency `node:sqlite` WAL, dual-channel CJK FTS5, rarest-anchor `ORDER BY rowid DESC LIMIT K` early stop | `pi-memory-sessions` |
| Deterministic `codemode` `// goal:` parsing and `ToolResultMessage.nestedCalls` `entry_touch` extraction | `pi-vcc-codemode` and `@earendil-works/pi-coding-agent` `SessionManager` |
| Immutable supersession chains (`active -> superseded`) instead of in-place overwrites | Architecture Decision Records (Nygard / MADR) |
| Principal-gated destructive or outbound actions with zero normal-path prompt tax | `pi-async-shell` ADR 0010 |

---

## 10. Honest Limits

- **File-touch indexing has a structural detection floor.** Shell redirections inside `bash` (`cmd > out.txt`), external build tools, and nested calls whose `arguments` Pi dropped for size leave no structured `path` parameter. Those records carry `incompleteNested: true` rather than claiming complete coverage.
- **`freshness: "verified"` proves byte identity of anchored files only.** Behavior governed by unanchored transitive files, network services, or system packages can change while anchored files stay untouched. Notes saved without `files` report `unanchored`.
- **Cross-`realm` records are invisible by construction.** A session inside `school` cannot search or read `personal` records through tool parameters; switching directories into that `realm` is the only way to open its store.
- **A replaced entry is hidden, not re-indexed.** `context_edit` removes its target from search results and from windows, but the replacement content the host shows the model is not indexed here, and `/tree` deletion leaves the `trace` rows that were already observed.
- **External edits are detected by `(mtime, size)`.** A write made through the extension reindexes itself; a hand edit that preserves both fields, which a coarse-timestamp filesystem permits inside one tick, becomes visible when the mtime moves or `/record rebuild` runs.
- **On-disk files are unredacted local plaintext.** Preserving exact symbol names, config keys, and error strings requires storing raw text under `0700` directories and `0600` files; `~/.pi/agent/session-record/` must stay excluded from public repositories and unencrypted shares.
