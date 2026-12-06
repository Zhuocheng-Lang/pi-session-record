# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | Yes |
| < 0.1 | No |

The package is pre-1.0. Fixes land in the latest published release; older releases do not receive backports.

## Report a vulnerability

Report privately through GitHub: open the **Security** tab of the repository and choose **Report a vulnerability**. If you cannot use GitHub, write to 2435060515@usst.edu.cn.

Do not open a public issue for a suspected vulnerability.

Please include:

- the pi-session-record version, the Pi version, and the Node.js version;
- the tool calls, the realm configuration, and the affected paths, with secrets removed;
- what an attacker gains: which files, records or credentials become reachable;
- whether the problem needs a specific `scope`, a symlink, or a concurrent Pi process.

Expect an acknowledgement within 7 days and an assessment within 30 days. This is a single-maintainer project, so those are best-effort targets, not a service commitment. A fix ships as a new version with an entry under Security in `CHANGELOG.md`, and reporters are credited unless they ask otherwise.

## What this project does and does not protect

pi-session-record reads Pi's own session files and writes plaintext records under the agent directory. The following are documented limits, not vulnerabilities:

- **Records are unredacted plaintext.** A `trace` stores conversation text, `// goal:` comments, tool arguments, commands and absolute file paths; a `note` stores whatever the author wrote. The stores are `0700` directories with `0600` files, which keeps other Unix users out and keeps nothing out of the owner, a backup of the home directory, or a sync client. Treat `~/.pi/agent/session-record/` as a copy of your transcripts.
- **A realm is a separate store, not an encryption boundary.** Isolation holds because a process in one realm never opens another realm's `index.sqlite` or `notes/`. It does not hold against a process that reads the other path directly, and it does not survive `root`.
- **Global notes rely on the author.** The code refuses file anchors and realm-local supersession links when a note is promoted to `global`, but it cannot inspect prose, and it does not attempt redaction. De-identifying the body and tags is the author's job.
- **`freshness` verifies anchored bytes only.** `verified` means the files listed in the note's `anchor` still hash to the recorded digests. Behaviour governed by unrelated files, services or packages can change while the anchor stays green.
- **File-touch coverage has a floor.** A shell redirection inside `bash`, an external build tool, or a nested call whose arguments Pi dropped for size leaves no structured path. Those records carry `incompleteNested: true` instead of claiming complete coverage.
- **Purging a trace does not touch Pi's transcript.** `record_update({ action: "purge" })` deletes the indexed rows and writes a tombstone, so a replay cannot resurrect them. The originating `.jsonl` under `~/.pi/agent/sessions/` stays where Pi wrote it.
- **Note identifiers are not secrets.** `rec_<8hex>` is a random 32-bit handle for references, not an unguessable capability. Anything in the same realm can read it.

## In scope

Reports are most useful when they describe one of these:

- a path or symlink that lets a record be read or written outside the configured store;
- a crafted session entry, note file or realm configuration that escapes validation, executes something, or crosses a realm boundary;
- a purge, tombstone or replay path that resurrects deleted rows or leaves them readable;
- a note read or a `projectRoot` resolution that exposes a `global` record to the wrong realm;
- an FTS, SQL or Markdown parse path that a record's own text can corrupt.
