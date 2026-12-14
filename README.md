<p align="center">
  <img alt="pi-session-record logo" src="docs/assets/logo.svg" width="128">
</p>

# pi-session-record

Searchable session history and durable engineering notes for Pi. Every turn is projected into SQLite from the transcript Pi already writes, notes are plain Markdown you own, and both are partitioned by identity realm, so a `school` session never opens a `personal` store.

[中文说明](README.zh-CN.md)

Status: 0.x, so the tool surface can change in a minor release · Node.js 22.19 or later · developed and tested on Linux.

## Why not "agent memory"?

The phrase bundles three decisions that do not belong together: **what is stored**, **who may see it**, and **how it reaches the model**. Fusing them produces the two failure modes this package exists to avoid — stale chat turns promoted to permanent instructions, and every turn paying prompt tax for history nobody asked for.

`pi-session-record` keeps them separate:

- **Evidence is not a claim.** A `trace` is extracted deterministically from persisted session entries: prompts, assistant text, `codemode` `// goal:` headers, `ToolResultMessage.nestedCalls`, touched file paths, compaction summaries and branch summaries. A `note` is written on purpose through `record_save`, has a closed `noteKind` (`decision`, `gotcha`, `reference`, `handoff`), and carries a lifecycle `status`. No background model summarizes one into the other.
- **A realm is physical, a scope is logical.** `~/.pi/agent/session-record/config.json` maps absolute workspace roots to realms. Each realm owns its own `index.sqlite` and `notes/`, so isolation holds by file-descriptor absence, not by a WHERE clause. Inside a realm, `project` → `workspace` → `global` decides what `record_search` may return.
- **Retrieval is pull-only.** Nothing is injected into `SYSTEM.md` or into a turn prefix. Context arrives when the model calls `record_search` or `record_read`, or when a person runs `/record pickup`. A pending project handoff shows up as one footer status, and that is the whole ambient footprint.
- **A note records authorship and what it was true against.** `provenance` separates an `agent`/`human` author from human approval and evidence references; old files remain `unknown` rather than acquiring an invented history. `record_save` also stamps an `anchor` of session, project, VCS revision and per-file SHA-256 prefixes. Detail reads re-check those bytes and report `verified`, `modified`, `missing`, or `unanchored`; search handles say `unchecked` instead of hashing every anchor.

## Install & try in 30 seconds

Requirements: Node.js 22.19 or later, and Pi. `node:sqlite` is the only storage dependency; there is no build step and no runtime package to install.

1. Configure realms before first use. Unmatched directories fall into a shared `default` realm, so do not mix identities before this file exists.

```json
{
  "realms": {
    "school": "/home/you/Programs/school",
    "personal": "/home/you/Programs/personal"
  }
}
```

Write it to `~/.pi/agent/session-record/config.json`. Every path must be absolute; an array is accepted for a realm with several roots; the longest matching prefix wins.

2. Try it for one session, then install it for daily use:

```sh
pi -e npm:pi-session-record
pi install npm:pi-session-record
```

From a checkout, use `pi -e ./src/extension.ts`.

3. Ask for a handoff in one session and pick it up in the next:

```text
record_save({ noteKind: "handoff", title: "Index rebuild", body: "…" })
/record pickup
```

## The four tools

| Tool | What it does |
|---|---|
| `record_search` | Ranked discovery over active notes and session-grouped trace handles, filtered by `query`, `noteKind`, `status`, `scope`, `touchedPath` and `since`. Returns compact handles — no bodies, no byte stamps — and `omitted` reports the handles the text cap left out. |
| `record_read` | One note slice (8 000 characters by default, pageable by `offset`) with live freshness and supersession links, or one session branch window. The window leads with the focused entry and its paged text and tool evidence; the entries around it carry counts and 240-character previews, expand when read as the focused `entryId`, and `omittedEntries` reports what the 12 000-character cap left out. |
| `record_save` | Create a `decision`, `gotcha`, `reference` or `handoff` with an automatic anchor, optional `files`, optional `supersedes`, and a `request` key that makes a retried call return the original note. |
| `record_update` | `resolve`, `archive`, `reopen`, `promote`, or `purge`. Project → workspace promotion keeps the ID. Any global write or promotion first displays the target, title, tags and complete body for confirmation, then publishes an independent global ID without local anchors or predecessors. Purge also requires interactive confirmation. |

`/record` is the human side of the same store: `search`, `pickup`, `save`, `publish`, `edit`, `sync` (import new session bytes), `stats`, and `rebuild`. Pickup pages through exactly the active project handoffs counted in the footer, shows wider scopes separately, and asks before replacing a non-empty editor draft.

## What lands on disk

| Path | Content |
|---|---|
| `config.json` | Realm roots. Read on every resolve; changing it never migrates existing records. |
| `realms/<realm>/index.sqlite` | Traces, import cursors, purge tombstones, note metadata mirrors, and FTS5 postings for one realm. Only the indexes are derived: `trace_session`, `trace_entry`, `entry_touch`, `trace_tail` and `trace_purge` retain history or persistent state that Markdown cannot replace. Back up the whole SQLite database, including committed WAL state. |
| `realms/<realm>/notes/rec_<8hex>.md` | One note per file, written through a temporary file, `fsync` and `rename(2)`. The header holds the metadata. Edit the body, tags and title by hand; `/record sync` reindexes it. |
| `global/index.sqlite`, `global/notes/` | The machine-wide store for de-identified `global` notes. Traces never enter it. |

Directories are `0700` and files are `0600`. Everything is plaintext: keep `~/.pi/agent/session-record/` out of public repositories and unencrypted shares.

## Limits worth knowing

- **File-touch coverage has a floor.** A shell redirection inside `bash`, an external build tool, or a nested call whose arguments the host dropped leaves no structured path. Those records say `incompleteNested: true` instead of pretending otherwise.
- **`freshness` verifies anchored bytes only.** `verified` means “anchor files unchanged”, not that a conclusion was tested or approved. Search handles use `unchecked`; open the detail to measure the current files. Behaviour can still change through unlisted dependencies.
- **Search filters eligibility before it caps candidates.** Unquoted terms use OR semantics; visibility, lifecycle and field filters run before scoring and truncation, so invisible projects cannot consume another project's candidates. A common term still scores every eligible match: 50,000 local benchmark notes took about 750 ms, so the cap is not a latency guarantee. BM25 remains an evaluation option, not a silently selected replacement.
- **A payload is bounded by characters, not only by counts.** A branch window and a search page trim their tail to stay inside 12 000 characters and report `omittedEntries` or `omitted`; ask for fewer records rather than expecting the overflow.
- **A bad note file is isolated, not fatal.** Invalid headers, duplicate/self predecessors, missing predecessors and cycles are excluded from the derived index and listed under `broken` by both `/record sync` and `/record stats`; valid neighbours still synchronize and the count matches search. Raw Markdown can remain readable by ID for recovery. `/record edit <id>` repairs the source, and while the index refuses a relation it may change `supersedes`; a body edit that would still be refused fails with the reason instead of dropping the note. A duplicate ID across local/global stores is reported under `conflicts` instead of being silently selected.
- **A `request` key is answered inside the scope that wrote it.** A project key matches only that `projectRoot`, so the same key in a sibling project or another realm creates its own note.
- **Routine turns do not scan the notes directory.** Explicit writes reconcile only their affected IDs; session startup and `/record sync` perform a full `(mtime, size)` reconciliation for external edits. A hand edit that preserves both fields still needs `/record rebuild`. `/record rebuild` regenerates indexes but never treats irreplaceable trace rows or purge tombstones as disposable cache.
- **A `context_edit` hides the entry it replaces; the replacement text is not indexed.** Host `/tree` deletion likewise leaves the `trace` rows that already exist, because the flight recorder keeps what was observed.
- **A realm is isolation from other session paths, not from your own account.** Anything running as you can read every realm. `purge` also leaves Pi's own `.jsonl` transcript untouched.

## Documentation

| File | Content |
|---|---|
| [docs/design/01-overview.md](docs/design/01-overview.md) | The mental model and ten cross-cutting contracts. |
| [docs/design/00-terminology.md](docs/design/00-terminology.md) | Fixed vocabulary and provenance/freshness distinctions. |
| [docs/design/02-retrieval-baseline.md](docs/design/02-retrieval-baseline.md) | Reproduced 0.1.1 defects and the verified 0.2.0 results. |
| [docs/design/03-record-primitives.md](docs/design/03-record-primitives.md) · [04-runtime-architecture.md](docs/design/04-runtime-architecture.md) | Tools, lifecycle, pagination, collection, projection and retrieval. |
| [docs/design/05-durability-and-recovery.md](docs/design/05-durability-and-recovery.md) · [06-proposals.md](docs/design/06-proposals.md) | Persistent data, interruption recovery, benchmarks and implementation status. |
| [docs/design/zh-CN/](docs/design/zh-CN/) | The `zh-CN` mirror of all seven documents, maintained heading for heading. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, verification commands, and release steps. |
| [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) | Release history and vulnerability reporting. |

## License

[MPL-2.0](LICENSE)
