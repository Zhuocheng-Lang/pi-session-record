---
kind: proposal
applies_to: 0.1.1
tracks:
  - src/search/retrieve.ts
  - src/core/notes.ts
  - src/core/traces.ts
  - src/pi/handoff.ts
  - src/pi/publish.ts
  - src/storage/reconciliation.ts
  - scripts/benchmark.ts
  - test/properties.test.ts
---

# 06. Proposals and Acceptance Criteria (0.1.1 Baseline)

This chapter reviews the 0.1.1 baseline and records the 0.2.0 outcome. The normative chapters describe the implemented contract; this chapter retains design trade-offs and remaining evaluation work.

## 1. P1 — Select eligible records before truncating (C7)

**Status: implemented and tested.** `src/search/retrieve.ts` forms an OR query; note and trace stores apply eligibility in SQL before scoring. Regression and property tests cover both reproduced defects, 501 invisible notes, 513 invisible traces, term order and mixed Chinese/code queries.

**Decision proposed.** Give unquoted terms OR semantics. Form the union of matching rows, apply visibility, status, kind, time and path conditions, then allocate candidate slots. Keep the existing two token channels for the first comparison. Switching ranking functions alone cannot recover a discarded row.

**Trade-off.** Common terms can cost more. Compare the current ranker and FTS5 BM25 on the same eligible set. Measure Recall@5 and p95 latency for Chinese phrases, code identifiers and mixed queries before choosing one. Corpus-wide scores must not let invisible rows displace eligible results.

**Acceptance.** [Case 1](02-retrieval-baseline.md) returns the same two IDs before and after B writes. Repeat with more than 500 invisible notes and 512 invisible trace entries. Reverse the query terms and verify the same match set. Add the properties to [note](../../test/notes.test.ts), [trace](../../test/traces.test.ts) and [storage](../../test/storage.test.ts) tests.

## 2. P2 — Make the handoff count actionable (C1, C2)

**Status: implemented and tested.** `Notes.handoffs()` shares the footer predicate and provides stable pages. The pickup UI separates wider scopes, protects non-empty drafts and leaves lifecycle unchanged. Core tests cover 31 items and resolve/reopen; real Pi RPC tests cover draft cancellation and confirmation.

The footer and picker should share one project predicate. Fetch active project handoffs first and show wider scopes separately. Offer continuation beyond 30 items and ask before replacing a draft. Picking up a handoff should leave it active until someone explicitly resolves it.

**Acceptance.** [Case 2](02-retrieval-baseline.md) displays both project IDs. With 31 project handoffs, the union of pages equals the counted set. Resolving one changes both surfaces; reopening restores it. Cancelling leaves the draft untouched. Check the core predicate separately from the [host integration](../../test/host.test.ts).

A separate workflow object can wait until simultaneous ownership or resumable progress is required. Splitting the type now would require migrating existing `handoff` notes without fixing selection.

## 3. P3 — Treat sharing as publication (R3, R4, C10)

**Status: implemented and tested.** Global saves and promotions use interactive review. Publication allocates a fresh ID, preserves the source, strips local evidence/relationships and is idempotent for a source-version intent. Existing global files remain readable. Local/global ID conflicts are reported by reads and `/record stats`; no automatic duplicate migration is attempted.

Keep project-to-workspace promotion. Replace both direct global saves and moves to global with a reviewed publication flow. Show the destination, title, tags and body. A confirmed publication creates an independent shared ID and leaves the original intact. Existing global IDs remain readable. A shared copy must not carry private paths or local predecessor links.

**Acceptance.** Cancellation or missing UI writes nothing. Retrying a confirmed intent creates one shared copy. Interrupting publication cannot remove the original. Purging one copy does not remove the other. Before migration, report existing same-ID conflicts across the two stores rather than choosing a winner silently.

## 4. P4 — Separate evidence from acceptance (C1, C5)

**Status: implemented and tested.** Optional on-disk `provenance` records author, approval and evidence separately. Legacy values stay unknown. Search returns `unchecked`, detail reads retain `verified`, and the UI calls it “anchor files unchanged”. Publication does not upgrade agent approval.

The versioned format now distinguishes `unchecked` search handles from `unanchored` details while preserving the compatible `verified` detail value. Unknown legacy authorship stays unknown; a matching digest reads “anchor files unchanged” in the UI.

**Acceptance.** A model-authored decision with unchanged files never acquires human approval by being read, reindexed or promoted. Changing a cited file changes the drift report without rewriting the decision.

## 5. P5 — Bound routine work and test recovery (C6, C8, C9)

**Status: implemented with measured routine costs and explicit residual risks.** Writes reconcile touched IDs only, ordinary turns perform no note-directory scan, and search defers hashing through `unchecked`. Tests cover malformed relations, concurrent request replay, rename-before-commit recovery, sync/rebuild equivalence and purge replay. Process-kill/power-loss injection remains unverified. `npm run benchmark` reproduces the measurements below; ranking quality and BM25 remain unevaluated.

Instrument an idle turn, a single save, search and detail read separately. Count directory entries visited, bytes hashed and time holding a write transaction. Compare 100, 5,000 and 50,000 notes. These are proposed fixture sizes, not benchmark results.

Move full scans off the ordinary turn path. Reconcile explicit writes by ID and retain a full scan for missed external edits. Defer search-time hashing only after P4 provides an unchecked state. Validate duplicate predecessor IDs before insertion so a malformed file cannot abort unrelated updates.

**Acceptance.** An idle turn performs no full directory walk. After an interrupted rename or index commit, reconciliation converges to the same valid note set as rebuild. A duplicate predecessor is reported against its file. Replaying history with intact purge markers never restores the purged session.

### Measured once on Node 22.19.0, Linux x64

| Notes | Routine sync | Single save | Common term | Chinese | Mixed | Code identifier | Detail read | Full reconcile |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 0.012 ms | 6.88 ms | 8.08 ms | 1.67 ms | 2.28 ms | 2.22 ms | 0.37 ms | 5.97 ms |
| 5,000 | 0.009 ms | 6.79 ms | 40.09 ms | 38.40 ms | 38.43 ms | 41.75 ms | 0.49 ms | 39.90 ms |
| 50,000 | 0.019 ms | 11.74 ms | 750.32 ms | 723.50 ms | 682.74 ms | 662.78 ms | 0.82 ms | 599.79 ms |

Routine sync performed zero directory-entry reads, file stats and hashed bytes at every size. A save traversed no directory and held one measured write transaction. These are single local runs, not percentiles or latency promises; search time on a shared machine varies between runs, and the 5,000-note row measured 79 ms for the same queries in an earlier run. The benchmark uses temporary directories and cleans them up.

[Design map](01-overview.md) · [简体中文](zh-CN/06-proposals.md)
