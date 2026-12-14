// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Notes } from '../src/core/notes.ts';
import { resolveIdentity } from '../src/domain/identity.ts';

function projects(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'session-record-properties-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const a = join(base, 'a'), b = join(base, 'b');
  mkdirSync(a); mkdirSync(b);
  writeFileSync(join(a, 'package.json'), '{}');
  writeFileSync(join(b, 'package.json'), '{}');
  return { a: new Notes(resolveIdentity(a, base)), b: new Notes(resolveIdentity(b, base)) };
}
const ids = (notes: Notes, query: string) => notes.search({ query, limit: 100 }).map(note => note.id).sort();
const session = { sessionId: 'property', leafEntryId: 'leaf' };

test('invisible writes and query term order preserve the visible OR match set', t => {
  const { a, b } = projects(t);
  a.save({ noteKind: 'decision', title: 'cache', body: '缓存 alpha' }, session);
  a.save({ noteKind: 'gotcha', title: 'zebra', body: 'snake_case beta' }, session);
  a.save({ noteKind: 'reference', title: 'unrelated', body: 'other' }, session);
  const queries = ['cache zebra', '缓存 snake_case', 'cache missing', '缓存 alpha'];
  for (const query of queries) {
    const before = ids(a, query);
    assert.deepEqual(ids(a, query.split(' ').reverse().join(' ')), before);
    for (let i = 0; i < 12; i++) {
      b.save({ noteKind: 'handoff', title: ['cache', 'zebra', '缓存', 'snake_case'][i % 4],
        body: 'invisible ' + i }, session);
      assert.deepEqual(ids(a, query), before);
    }
  }
  assert.equal(ids(a, 'cache zebra').length, 2, 'unquoted terms use OR semantics');
});
