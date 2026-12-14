---
kind: normative
applies_to: 0.2.0
tracks:
  - src/extension.ts
  - src/core/notes.ts
  - src/core/traces.ts
  - src/search/retrieve.ts
  - src/pi/publish.ts
---

# 01. The Mental Model

## 1. What survives a session?

A new maintainer asks why the importer commits in batches. A trace can show the command and its output. A decision can explain the trade-off. A handoff can ask the next maintainer to measure larger batches. Only a new measurement can tell whether the choice still works on a new machine.

This series preserves 0.1.1 as its historical baseline. Chapters marked `normative` describe 0.2.0, `empirical` records observations, and `proposal` records implementation status. [02](02-retrieval-baseline.md) keeps `applies_to: 0.1.1` because the failures it reproduces belong to that release; for proposals, `applies_to` still names the baseline under review.

## 2. Reading map

| Question | Chapter |
|---|---|
| What does a field mean? | [00 · Terminology](00-terminology.md) |
| When does discovery fail? | [02 · Retrieval baseline](02-retrieval-baseline.md) |
| Which operation should I use? | [03 · Record primitives](03-record-primitives.md) |
| How does a Pi entry become a hit? | [04 · Runtime architecture](04-runtime-architecture.md) |
| What can I recover? | [05 · Durability and recovery](05-durability-and-recovery.md) |
| What should change, and how do we test it? | [06 · Proposals](06-proposals.md) |

## 3. Record kind and authority

### R1. Capture evidence passively; save claims explicitly

Pi supplies messages, tool results and summaries. The extension extracts traces without a model call. A summary stays a trace even when its text sounds conclusive. A human or an agent must explicitly save a note. Neither a tool call nor the label `decision` proves that a human accepted it.

### R2. Preserve the reason for a change

A correction to a typo belongs in an edit. A different engineering choice deserves a new note that names its predecessor. A completed handoff needs only `resolve`. All four note kinds share one lifecycle in this release.

## 4. Identity before visibility

### R3. Traces stay in their realm

A trace belongs to the session’s project. A workspace query broadens the read, without moving the trace. There is no global trace.

### R4. Separate realm stores; filter projects within a store

Global sharing is a reviewed publication, not a cross-store move: the source stays intact and the shared copy receives a new ID. The extension selects one `realms/<realm>/` and a separate shared `global/`. It does not search another realm’s index. This rule covers record stores, not arbitrary files readable by the OS account. The history importer must inspect session headers to establish ownership.

| `record_search.scope` | Notes eligible before ranking | Traces eligible before ranking |
|---|---|---|
| omitted | Current project + workspace + global | Current project |
| `project` | Current project only | Current project |
| `workspace` | Workspace notes only | Every project in this realm |
| `global` | Shared notes only | None |

The matrix specifies eligibility, not query execution order. A `noteKind` filter excludes traces. `status` alone does not. A save defaults to `project` even though an unqualified search includes wider notes.

## 5. Cross-cutting contracts

| ID | Contract in 0.2.0 | Details |
|---|---|---|
| C1 | Default search selects active notes. A visible older note remains readable by ID until removed. | [03](03-record-primitives.md) |
| C2 | No automatic history prefix. Tool text has a 12,000-character ceiling; structured results have their own schema. | [03](03-record-primitives.md) |
| C3 | Preserve tree links, branch membership and available tool evidence. Mark known capture gaps. | [04](04-runtime-architecture.md) |
| C4 | No session file means no passive live trace capture. Explicit saves still work. | [04](04-runtime-architecture.md) |
| C5 | Detail reads compare anchored bytes; search handles say `unchecked`. `verified` means anchor files unchanged, not human approval. Time alone does not invalidate a note. | [00](00-terminology.md) |
| C6 | Markdown owns note content. Rebuild uses Markdown and retained trace rows. | [05](05-durability-and-recovery.md) |
| C7 | Dual-channel OR retrieval applies visibility and field filters before ranking and candidate caps. Common-term cost is measured rather than hidden. | [02](02-retrieval-baseline.md), [04](04-runtime-architecture.md) |
| C8 | Import deduplicates entry pairs. A scoped request key supports save retries. | [03](03-record-primitives.md), [05](05-durability-and-recovery.md) |
| C9 | Writers use WAL. Hook failures warn once per session rather than aborting the conversation. | [05](05-durability-and-recovery.md) |
| C10 | Tool purge and global publication require interactive confirmation. Publication preserves its source and leaves Pi’s source files alone. | [05](05-durability-and-recovery.md) |

## 6. Design lineage and limits

The numbered contracts follow `pi-async-shell`. The two token channels follow `pi-memory-sessions`. The trace extractor follows Pi’s session tree and `pi-vcc-codemode` evidence. Architecture decision records inspired the predecessor links. These choices do not imply exhaustive search, a tamper-proof archive or automatic review of shared text.

[简体中文](zh-CN/01-overview.md)
