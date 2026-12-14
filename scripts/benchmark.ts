// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Notes } from '../src/core/notes.ts';
import type { Note } from '../src/domain/note.ts';
import { noteSource, parseNoteSource } from '../src/storage/markdown.ts';

const sizes = (process.env.RECORD_BENCHMARK_SIZES ?? '100,5000,50000')
  .split(',').map(value => Number(value.trim())).filter(value => Number.isSafeInteger(value) && value > 0);
if (!sizes.length) throw Error('RECORD_BENCHMARK_SIZES must contain positive integers');

function seed(dir: string, cwd: string, size: number) {
  mkdirSync(join(dir, 'notes'), { recursive: true });
  for (let i = 0; i < size; i++) {
    const now = new Date(Date.parse('2026-01-01T00:00:00.000Z') + i).toISOString();
    const note: Note = {
      id: 'rec_' + i.toString(16).padStart(8, '0'), noteKind: 'decision', title: 'cache 缓存 ' + i,
      body: 'topic_' + i + ' uses the cache', files: [], tags: ['benchmark'], scope: 'project', status: 'active',
      createdAt: now, updatedAt: now, supersedes: [],
      anchor: { sessionId: null, leafEntryId: null, cwd, projectRoot: cwd, vcs: null, fileStamps: [] },
    };
    writeFileSync(join(dir, 'notes', note.id + '.md'), noteSource(note));
  }
}

function measure(notes: Notes, operation: () => unknown) {
  notes.resetMetrics();
  const started = performance.now();
  operation();
  return { ms: Number((performance.now() - started).toFixed(3)), ...notes.metrics() };
}

const report = [];
for (const size of sizes) {
  const base = mkdtempSync(join(tmpdir(), 'session-record-benchmark-'));
  try {
    const cwd = join(base, 'project'), root = join(base, 'store'), global = join(base, 'global');
    mkdirSync(cwd);
    const notes = new Notes({ cwd, projectRoot: cwd, realm: 'benchmark', root, global });
    const setupStarted = performance.now();
    seed(root, cwd, size);
    notes.sync();
    const setupMs = Number((performance.now() - setupStarted).toFixed(3));
    const operations: Record<string, unknown> = {};
    operations.routineNoChange = measure(notes, () => notes.sync({ full: false }));
    const saved = measure(notes, () => notes.save({ noteKind: 'decision', title: 'single save',
      body: 'single cache write', files: [] }, { sessionId: 'benchmark' }));
    operations.singleSave = saved;
    operations.searchCommonTerm = measure(notes, () => notes.search({ query: 'cache', limit: 20 }));
    operations.searchChinese = measure(notes, () => notes.search({ query: '缓存', limit: 20 }));
    operations.searchMixed = measure(notes, () => notes.search({ query: '缓存 topic_42', limit: 20 }));
    operations.searchCodeIdentifier = measure(notes, () => notes.search({ query: 'topic_42', limit: 20 }));
    const first = notes.search({ query: 'topic_0', scope: 'project' })[0];
    operations.detailRead = measure(notes, () => notes.read({ id: first.id }));
    const externalPath = join(root, 'notes', first.id + '.md');
    const external = parseNoteSource(readFileSync(externalPath, 'utf8'), first.id);
    writeFileSync(externalPath, noteSource({ ...external, body: external.body + ' external_edit' }));
    operations.fullReconcile = measure(notes, () => notes.sync());
    operations.routineAfterReconcile = measure(notes, () => notes.sync({ full: false }));
    report.push({ sampleSize: size, setupMs, operations });
  } finally { rmSync(base, { recursive: true, force: true }); }
}
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, report }, null, 2));
