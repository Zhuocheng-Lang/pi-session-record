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
- **A note records what it was true against.** `record_save` stamps an `anchor` — `sessionId`, `leafEntryId`, `cwd`, `projectRoot`, the `.jj`/`.git` revision, and a size/mtime/SHA-256 prefix for every file listed in `files`. Every read re-checks those bytes and reports `verified`, `modified`, `missing`, or `unanchored`. A rewritten file is caught even when its mtime is preserved.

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
| `record_update` | `resolve`, `archive`, `reopen`, `promote` (widen the scope), or `purge`. Purge deletes bytes and requires an interactive confirmation, so it refuses to run headless. |

`/record` is the human side of the same store: `search`, `pickup`, `save`, `edit`, `sync` (import new session bytes), `stats`, and `rebuild`.

## What lands on disk

| Path | Content |
|---|---|
| `config.json` | Realm roots. Read on every resolve; changing it never migrates existing records. |
| `realms/<realm>/index.sqlite` | Traces, note metadata mirrors, and the FTS5 postings for one realm. Derived: it can be rebuilt from the Markdown and the base tables. |
| `realms/<realm>/notes/rec_<8hex>.md` | One note per file, written through a temporary file, `fsync` and `rename(2)`. The header holds the metadata. Edit the body, tags and title by hand; `/record sync` reindexes it. |
| `global/index.sqlite`, `global/notes/` | The machine-wide store for de-identified `global` notes. Traces never enter it. |

Directories are `0700` and files are `0600`. Everything is plaintext: keep `~/.pi/agent/session-record/` out of public repositories and unencrypted shares.

## Limits worth knowing

- **File-touch coverage has a floor.** A shell redirection inside `bash`, an external build tool, or a nested call whose arguments the host dropped leaves no structured path. Those records say `incompleteNested: true` instead of pretending otherwise.
- **`freshness` verifies anchored bytes only.** Behaviour that depends on files you did not list, on services, or on system packages can change while a note still reads `verified`.
- **Search prunes candidates before it ranks.** An older entry with a common word may fall outside the candidate set; add a more specific term or read it by its known ID.
- **A payload is bounded by characters, not only by counts.** A branch window and a search page trim their tail to stay inside 12 000 characters and report `omittedEntries` or `omitted`; ask for fewer records rather than expecting the overflow.
- **A note file that no longer parses is skipped, not fatal.** Search and sync pass over the file instead of failing the store, `/record stats` lists it under `broken`, and `/record edit <id>` returns its source so the header can be repaired.
- **A `request` key is answered inside the scope that wrote it.** A project key matches only that `projectRoot`, so the same key in a sibling project or another realm creates its own note.
- **External edits are detected by `(mtime, size)`.** A write made through `record_save`, `record_update` or `/record edit` reindexes itself, so it lands even when both fields collide. A hand edit that keeps both, which a coarse-timestamp filesystem allows inside one tick, stays invisible until the file's mtime moves or `/record rebuild` runs.
- **A `context_edit` hides the entry it replaces; the replacement text is not indexed.** Host `/tree` deletion likewise leaves the `trace` rows that already exist, because the flight recorder keeps what was observed.
- **A realm is isolation from other session paths, not from your own account.** Anything running as you can read every realm. `purge` also leaves Pi's own `.jsonl` transcript untouched.

## Documentation

| File | Content |
|---|---|
| [docs/design/01-overview.md](docs/design/01-overview.md) | The mental model, the ten cross-cutting contracts, and the honest limits. |
| [docs/design/00-terminology.md](docs/design/00-terminology.md) | Fixed vocabulary: `trace`, `note`, `realm`, `scope`, `anchor`, `freshness`, and the retired terms. |
| [docs/design/zh-CN/](docs/design/zh-CN/) | The `zh-CN` mirror of both documents, maintained heading for heading. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, verification commands, and release steps. |
| [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) | Release history and vulnerability reporting. |

## License

[MPL-2.0](LICENSE)
