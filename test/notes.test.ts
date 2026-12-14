// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs, { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { TEXT_CAP } from '../src/core/storage.ts';
import { Notes } from '../src/core/notes.ts';
import { parseNoteSource, publishNote } from '../src/storage/markdown.ts';
import { pickupHandoff } from '../src/pi/handoff.ts';

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'pi-notes-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const make = (realm: string, project: string) => {
    const cwd = join(base, realm, project), root = join(base, 'store', realm), global = join(base, 'global');
    mkdirSync(cwd, { recursive: true });
    return { notes: new Notes({ cwd, projectRoot: cwd, realm, root, global }), cwd, root, global };
  };
  return { make, ...make('school', 'one') };
}

const session = { sessionId: 's1', leafEntryId: 'e1' };
const input = { noteKind: 'decision', title: '设计', body: '文件索引 uses read_buffer' };

test('search returns compact handles; read bounds the body and verifies bytes live', t => {
  const { notes, cwd, root } = fixture(t);
  const path = join(cwd, 'main.ts');
  writeFileSync(path, 'aaaa');
  const note = notes.save({ ...input, files: ['main.ts'], tags: ['组件'] }, session);
  assert.match(note.id, /^rec_[a-f0-9]{8}$/);
  assert.equal(note.freshness, 'verified');
  assert.equal(note.anchor.sessionId, 's1');
  assert.equal(note.anchor.leafEntryId, 'e1');
  assert.equal(note.anchor.fileStamps[0].size, 4);
  assert.equal(note.anchor.fileStamps[0].path, path);
  assert.equal(statSync(join(root, 'notes', note.id + '.md')).mode & 0o777, 0o600);
  const hit = notes.search({ query: '文件索引 read_buffer', touchedPath: './main.ts', noteKind: 'decision', scope: 'project' })[0];
  assert.equal(hit.id, note.id);
  assert.ok(!('body' in hit));
  assert.deepEqual(notes.search({ touchedPath: './elsewhere' }), []);
  assert.deepEqual(notes.search({ since: '9999-01-01' }), []);
  assert.equal(notes.read({ id: note.id, offset: 1, limit: 2 }).body, input.body.slice(1, 3));
  const old = statSync(path);
  writeFileSync(path, 'bbbb');
  utimesSync(path, old.atime, old.mtime);
  assert.equal(notes.search({ query: '文件索引' })[0].freshness, 'unchecked');
  assert.deepEqual(notes.search({ query: '文件索引' })[0].modifiedFiles, []);
  assert.deepEqual(notes.read({ id: note.id }).modifiedFiles, [path]);
  unlinkSync(path);
  assert.equal(notes.read({ id: note.id }).freshness, 'missing');
});

test('read defaults to an 8000-character slice that fits the tool text cap', t => {
  const { notes } = fixture(t);
  const long = notes.save({ ...input, body: 'z'.repeat(12000) }, session);
  const slice = notes.read({ id: long.id });
  assert.equal(slice.body.length, 8000);
  assert.equal(slice.totalLength, 12000);
  assert.equal(slice.truncated, true);
  assert.ok(JSON.stringify(slice).length < 12000);
  assert.equal(notes.read({ id: long.id, offset: 8000 }).body, 'z'.repeat(4000));
});

test('anchor records a Git revision and freshness depends on bytes, not mtime', t=>{
  const {notes,cwd}=fixture(t);
  const git=(...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  try {git('init','-q');}
  catch(error) {if((error as NodeJS.ErrnoException).code==='ENOENT'){t.skip('git unavailable');return;}throw error;}
  const path=join(cwd,'anchor.ts');
  writeFileSync(path,'same bytes');
  git('add','anchor.ts');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  const {id,anchor}=notes.save({...input,files:['anchor.ts']},session);
  assert.deepEqual(anchor.vcs,{kind:'git',revision:git('rev-parse','HEAD')});
  utimesSync(path,new Date(0),new Date(0));
  assert.equal(notes.read({id}).freshness,'verified');
  unlinkSync(path);mkdirSync(path);
  assert.equal(notes.read({id}).freshness,'missing');
});

test('lifecycle, atomic supersession, and active handoff count', t => {
  const { notes } = fixture(t);
  const h = notes.save({ ...input, noteKind: 'handoff' }, session);
  assert.equal(h.freshness, 'unanchored');
  assert.equal(notes.handoffCount(), 1);
  assert.deepEqual(notes.stats().byScope, { project: 1, workspace: 0, global: 0 });
  notes.update({ id: h.id, action: 'resolve' });
  assert.equal(notes.handoffCount(), 0);
  assert.deepEqual(notes.search(), []);
  assert.equal(notes.search({ status: 'resolved' })[0].id, h.id);
  notes.update({ id: h.id, action: 'reopen' });
  notes.update({ id: h.id, action: 'archive' });
  notes.update({ id: h.id, action: 'reopen' });
  const other = notes.save(input, session);
  assert.throws(() => notes.save({ ...input, supersedes: [h.id, 'rec_00000000'] }, session));
  assert.equal(notes.handoffCount(), 1);
  const next = notes.save({ ...input, supersedes: [h.id, other.id] }, session);
  assert.equal(notes.handoffCount(), 0);
  assert.deepEqual(notes.search().map(n => n.id), [next.id]);
  assert.deepEqual(notes.read({ id: h.id }).supersededBy, [next.id]);
  assert.equal(notes.read({ id: h.id }).body, input.body);
  assert.deepEqual(notes.read({ id: next.id }).supersedes, [h.id, other.id]);
  assert.equal(notes.search({ status: 'all' }).length, 3);
  assert.throws(() => notes.update({ id: h.id, action: 'reopen' }));
  assert.deepEqual(notes.update({ id: next.id, action: 'purge' }), { id: next.id, purged: true });
  assert.deepEqual(notes.search(), []);
  assert.equal(notes.read({ id: h.id }).status, 'superseded');
});

test('promotion widens visibility without exporting private provenance', t => {
  const { notes, make, global } = fixture(t);
  const sibling = make('school', 'two').notes;
  const outsider = make('personal', 'one').notes;
  const n = notes.save({ ...input, request: 'repeat' }, session);
  assert.equal(existsSync(global),false);
  assert.throws(() => sibling.read({ id: n.id }));
  assert.deepEqual(sibling.search(), []);
  assert.throws(() => outsider.read({ id: n.id }));
  const workspace = notes.update({ id: n.id, action: 'promote', scope: 'workspace' });
  assert.equal(workspace.id, n.id);
  assert.equal(sibling.search()[0].id, n.id);
  assert.deepEqual(outsider.search(), []);
  assert.throws(() => notes.update({ id: n.id, action: 'promote', scope: 'project' }));
  assert.throws(() => notes.update({ id: n.id, action: 'promote', scope: 'global' }), /reviewed publish/);
  const shared = notes.publish(n.id);
  assert.notEqual(shared.id, n.id);
  assert.equal(notes.publish(n.id).id, shared.id);
  assert.deepEqual(outsider.search().map(row => row.id), [shared.id]);
  const read = outsider.read({ id: shared.id });
  assert.equal(read.anchor.cwd, null);
  assert.equal(read.anchor.sessionId, null);
  assert.deepEqual(read.files, []);
  assert.deepEqual(read.supersedes, []);
  assert.equal(notes.read({ id: n.id }).scope, 'workspace');
  assert.equal(notes.save({ request: 'repeat' }, session).id, n.id);
  assert.notEqual(outsider.save({ ...input, request: 'repeat' }, session).id, shared.id);
  notes.update({ id: shared.id, action: 'purge' });
  assert.equal(notes.read({ id: n.id }).body, input.body);
  assert.throws(() => outsider.read({ id: shared.id }));
  const prior = notes.save(input, session);
  const successor = notes.save({ ...input, supersedes: prior.id }, session);
  notes.update({ id: prior.id, action: 'promote', scope: 'workspace' });
  assert.equal(sibling.read({ id: prior.id }).status, 'superseded');
  assert.deepEqual(sibling.read({ id: prior.id }).supersededBy, []);
  assert.deepEqual(notes.read({ id: prior.id }).supersededBy, [successor.id]);
});

test('Markdown edits survive restart and rebuild; request replay creates only one note', t => {
  const { notes, root, make } = fixture(t);
  const saved = notes.save({ ...input, request: 'one' }, session);
  const reopened = make('school', 'one').notes;
  assert.equal(reopened.save({ ...input, body: 'ignored', request: 'one' }, { sessionId: 's2' }).id, saved.id);
  const path = join(root, 'notes', saved.id + '.md');
  const source = reopened.editSource(saved.id);
  assert.throws(() => reopened.editSource(saved.id, source.replace('"scope":"project"', '"scope":"global"')));
  assert.equal(readFileSync(path, 'utf8'), source);
  reopened.editSource(saved.id, source.replace(input.body, 'replacement_buffer 日本語'));
  assert.deepEqual(reopened.search({ query: 'uses' }).filter(hit => hit.id === saved.id), []);
  assert.equal(reopened.search({ query: 'replacement_buffer' })[0].id, saved.id);
  writeFileSync(path, reopened.editSource(saved.id).replace('replacement_buffer 日本語', '外部编辑 very_different_identifier'));
  reopened.sync();
  assert.equal(reopened.search({ query: '外部编辑' })[0].id, saved.id);
  assert.equal(reopened.read({ id: saved.id }).body, '外部编辑 very_different_identifier');
  rmSync(join(root, 'index.sqlite'));
  reopened.rebuild();
  assert.equal(reopened.search({ query: 'very_different_identifier' })[0].id, saved.id);
  assert.equal(reopened.save({ request: 'one' }, session).id, saved.id);
  assert.equal(reopened.search().length, 1);
});

test('simultaneous request replay publishes one Markdown note', async t => {
  const { notes, cwd, root, global } = fixture(t);
  const run = promisify(execFile);
  const moduleUrl = new URL('../src/core/notes.ts', import.meta.url).href;
  const program = `import { Notes } from ${JSON.stringify(moduleUrl)};
    const [identity, input, session] = process.argv.slice(1).map(x => JSON.parse(x));
    console.log(new Notes(identity).save(input, session).id);`;
  const args = ['--input-type=module', '-e', program, JSON.stringify({ cwd, projectRoot: cwd, realm: 'school', root, global }),
    JSON.stringify({ ...input, request: 'same-request' }), JSON.stringify(session)];
  const writes = await Promise.all(Array.from({ length: 4 }, () => run(process.execPath, args)));
  assert.equal(new Set(writes.map(w => w.stdout.trim())).size, 1);
  assert.deepEqual(notes.search().map(hit => hit.id), [writes[0].stdout.trim()]);
});

test('a note file that no longer parses never blocks the rest of its store', t => {
  const { notes, cwd, root } = fixture(t);
  const good = notes.save({ ...input, noteKind: 'handoff' }, session);
  const broken = join(root, 'notes', 'rec_00000000.md');
  writeFileSync(broken, '');
  assert.deepEqual(notes.sync().map(row => row.id), ['rec_00000000']);
  assert.match(notes.stats().broken[0].reason, /rec_00000000\.md/);
  assert.equal(notes.handoffCount(), 1);
  assert.deepEqual(notes.search().map(note => note.id), [good.id]);
  const later = notes.save({ ...input, title: 'still saving' }, session);
  assert.deepEqual(notes.search().map(note => note.id), [later.id, good.id]);
  // The editor is the repair path: a broken header comes back verbatim and is accepted once fixed.
  assert.equal(notes.editSource('rec_00000000'), '');
  const repaired = { id: 'rec_00000000', noteKind: 'decision', title: 'repaired', files: [], tags: [],
    scope: 'project', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    supersedes: [], anchor: { sessionId: null, leafEntryId: null, cwd: null, projectRoot: cwd, vcs: null, fileStamps: [] } };
  notes.editSource('rec_00000000', '---\n' + JSON.stringify(repaired) + '\n---\n\nrepaired body');
  assert.equal(notes.read({ id: 'rec_00000000' }).body, 'repaired body');
  assert.deepEqual(notes.stats().broken, []);
});

test('a header field outside its closed set is treated as a broken file', t => {
  const { notes, root } = fixture(t);
  const saved = notes.save({ ...input, noteKind: 'handoff' }, session);
  const path = join(root, 'notes', saved.id + '.md');
  writeFileSync(path, readFileSync(path, 'utf8').replace('"status":"active"', '"status":"done"'));
  // Nothing outside the declared sets may reach a tool result, where it would fail the schema.
  assert.deepEqual(notes.sync().map(row => row.id), [saved.id]);
  assert.deepEqual(notes.search({ status: 'all' }), []);
  assert.deepEqual(notes.stats().broken.map(row => row.id), [saved.id]);
  notes.editSource(saved.id, readFileSync(path, 'utf8').replace('"status":"done"', '"status":"active"'));
  assert.deepEqual(notes.search({ status: 'all' }).map(row => row.status), ['active']);
  assert.deepEqual(notes.stats().broken, []);
});

test('a request key is answered inside its own project, not across the realm', t => {
  const { notes, make } = fixture(t);
  const sibling = make('school', 'two').notes;
  const mine = notes.save({ ...input, request: 'handoff' }, session);
  assert.equal(notes.save({ request: 'handoff' }, session).id, mine.id);
  const theirs = sibling.save({ ...input, title: 'another project', request: 'handoff' }, session);
  assert.notEqual(theirs.id, mine.id);
  assert.deepEqual(sibling.search().map(note => note.id), [theirs.id]);
  // Workspace scope is realm-wide, so one request key is one note for the whole realm.
  const shared = notes.save({ ...input, scope: 'workspace', request: 'workspace-key' }, session);
  assert.equal(sibling.save({ ...input, scope: 'workspace', title: 'ignored', request: 'workspace-key' }, session).id, shared.id);
});

test('a same-size edit is reindexed even when the file system reports no change', t => {
  const { notes, root } = fixture(t);
  const saved = notes.save({ ...input, body: 'alpha alpha' }, session);
  const target = join(root, 'notes', saved.id + '.md');
  // A coarse-timestamp file system reports the same mtime for two writes inside one tick,
  // so the index cannot see the edit through (mtime, size) alone.
  const stale = statSync(target).mtimeMs, real = fs.statSync, patched = fs as unknown as { statSync: typeof fs.statSync };
  patched.statSync = ((path: fs.PathLike, options?: fs.StatOptions) => {
    const stats = (options === undefined ? real(path) : real(path, options)) as fs.Stats;
    if (String(path) === target) stats.mtimeMs = stale;
    return stats;
  }) as typeof fs.statSync;
  syncBuiltinESMExports();
  t.after(() => { patched.statSync = real; syncBuiltinESMExports(); });
  notes.editSource(saved.id, notes.editSource(saved.id).replace('alpha alpha', 'bravo bravo'));
  assert.equal(notes.search({ query: 'bravo' })[0].id, saved.id);
  assert.deepEqual(notes.search({ query: 'alpha' }), []);
});


test('handoff pages exactly cover the footer count across lifecycle changes', t => {
  const { notes } = fixture(t);
  const ids = Array.from({ length: 31 }, (_, i) =>
    notes.save({ ...input, noteKind: 'handoff', title: 'handoff ' + i, body: 'next ' + i }, session).id);
  assert.equal(notes.handoffCount(), 31);
  const first = notes.handoffs({ limit: 30 });
  const second = notes.handoffs({ offset: first.nextOffset!, limit: 30 });
  assert.equal(first.notes.length, 30);
  assert.equal(first.nextOffset, 30);
  assert.equal(second.notes.length, 1);
  assert.equal(second.nextOffset, null);
  assert.deepEqual(new Set([...first.notes, ...second.notes].map(note => note.id)), new Set(ids));
  notes.update({ id: ids[0], action: 'resolve' });
  assert.equal(notes.handoffCount(), 30);
  assert.equal(notes.handoffs({ limit: 30 }).total, 30);
  notes.update({ id: ids[0], action: 'reopen' });
  assert.equal(notes.handoffCount(), 31);
  assert.equal(notes.handoffs({ limit: 30 }).total, 31);
});

test('invisible notes cannot change or exhaust another project\'s query candidates', t => {
  const { notes, make } = fixture(t);
  const other = make('school', 'two').notes;
  const first = notes.save({ ...input, noteKind: 'handoff', title: 'cache', body: 'task' }, session);
  const second = notes.save({ ...input, noteKind: 'handoff', title: 'cache', body: 'task' }, session);
  const before = notes.search({ query: 'cache zebra' }).map(note => note.id);
  assert.deepEqual(new Set(before), new Set([first.id, second.id]));
  other.save({ ...input, title: 'zebra', body: 'task' }, session);
  const after = notes.search({ query: 'cache zebra' });
  assert.deepEqual(new Set(after.map(note => note.id)), new Set([first.id, second.id]));
  assert.deepEqual(new Set(notes.search({ query: 'zebra cache' }).map(note => note.id)), new Set(after.map(note => note.id)));
  for (let i = 0; i < 30; i++) other.save({ ...input, noteKind: 'handoff', scope: 'workspace', title: 'team' + i, body: 'task' }, session);
  assert.equal(notes.handoffCount(), 2);
  assert.deepEqual(new Set(notes.handoffs().notes.map(note => note.id)), new Set([first.id, second.id]));

  // More than the old 500-row pre-filter limit now belongs to an invisible project.
  for (let i = 0; i < 501; i++) {
    other.save({ ...input, title: 'cache', body: 'invisible ' + i }, session);
  }
  assert.deepEqual(new Set(notes.search({ query: 'cache', limit: 100 }).map(note => note.id)), new Set([first.id, second.id]));
});


test('authorship and approval stay distinct across reads, rebuilds, and publication', t => {
  const { notes, cwd, root } = fixture(t);
  const agent = notes.save({ ...input, noteKind: 'decision' }, session);
  assert.equal(agent.provenance.author, 'agent');
  assert.equal(agent.provenance.approvedBy, 'none');
  assert.deepEqual(agent.provenance.evidence, [{ sessionId: 's1', entryId: 'e1' }]);
  assert.equal(notes.search({ id: agent.id })[0].freshness, 'unchecked');
  const shared = notes.publish(agent.id);
  assert.equal(shared.provenance.approvedBy, 'none');
  assert.deepEqual(shared.provenance.evidence, []);
  notes.rebuild();
  assert.equal(notes.read({ id: agent.id }).provenance.approvedBy, 'none');
  const human = notes.save(input, session, { author: 'human' });
  assert.equal(human.provenance.author, 'human');
  assert.equal(human.provenance.approvedBy, 'human');

  // A pre-provenance Markdown record remains readable with unknown authorship.
  const legacy = { id: 'rec_00000001', noteKind: 'decision', title: 'legacy', files: [], tags: [],
    scope: 'project', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    supersedes: [], anchor: { sessionId: null, leafEntryId: null, cwd: null, projectRoot: cwd,
      vcs: null, fileStamps: [] } };
  writeFileSync(join(root, 'notes', legacy.id + '.md'), '---\n' + JSON.stringify(legacy) + '\n---\n\nold');
  notes.sync();
  assert.equal(notes.read({ id: legacy.id }).provenance.author, 'unknown');
  assert.equal(notes.read({ id: legacy.id }).provenance.approvedBy, 'unknown');
});

test('duplicate and self supersession are broken files, not transaction-wide failures', t => {
  const { notes, root } = fixture(t);
  const previous = notes.save(input, session);
  const good = notes.save({ ...input, title: 'good' }, session);
  const goodSource = readFileSync(join(root, 'notes', good.id + '.md'), 'utf8');
  const duplicate = goodSource.replaceAll(good.id, 'rec_00000002')
    .replace('"supersedes":[]', '"supersedes":["' + previous.id + '","' + previous.id + '"]');
  const self = goodSource.replaceAll(good.id, 'rec_00000003')
    .replace('"supersedes":[]', '"supersedes":["rec_00000003"]');
  writeFileSync(join(root, 'notes', 'rec_00000002.md'), duplicate);
  writeFileSync(join(root, 'notes', 'rec_00000003.md'), self);
  writeFileSync(join(root, 'notes', 'rec_00000004.md'), goodSource.replaceAll(good.id, 'rec_00000004').replace('good', 'external'));
  writeFileSync(join(root, 'notes', 'rec_00000006.md'), goodSource.replaceAll(good.id, 'rec_00000006')
    .replace('"supersedes":[]', '"supersedes":["rec_00000007"]'));
  writeFileSync(join(root, 'notes', 'rec_00000007.md'), goodSource.replaceAll(good.id, 'rec_00000007')
    .replace('"supersedes":[]', '"supersedes":["rec_00000006"]'));
  writeFileSync(join(root, 'notes', 'rec_00000008.md'), goodSource.replaceAll(good.id, 'rec_00000008')
    .replace('"supersedes":[]', '"supersedes":["rec_ffffffff"]'));
  const broken = notes.sync();
  assert.deepEqual(new Set(broken.map(row => row.id)), new Set([
    'rec_00000002', 'rec_00000003', 'rec_00000006', 'rec_00000007', 'rec_00000008',
  ]));
  assert.equal(notes.read({ id: 'rec_00000004' }).title, 'external');
  assert.equal(notes.read({ id: 'rec_00000008' }).id, 'rec_00000008');
  assert.deepEqual(notes.search({ id: 'rec_00000008', status: 'all' }), []);
  assert.equal(notes.read({ id: previous.id }).status, 'active');
  assert.deepEqual(notes.search({ query: 'external' }).map(note => note.id), ['rec_00000004']);
  const before = notes.search({ status: 'all', limit: 100 }).map(note => note.id).sort();
  notes.rebuild();
  assert.deepEqual(notes.search({ status: 'all', limit: 100 }).map(note => note.id).sort(), before);
});

test('routine sync does no directory or hash work; search defers hashing to detail reads', t => {
  const { notes, cwd } = fixture(t);
  writeFileSync(join(cwd, 'anchor.ts'), 'anchor');
  const saved = notes.save({ ...input, files: ['anchor.ts'] }, session);
  notes.resetMetrics();
  assert.deepEqual(notes.sync({ full: false }), []);
  assert.deepEqual(notes.metrics(), { directoryEntries: 0, fileStats: 0, hashedBytes: 0,
    writeTransactions: 0, writeTransactionMs: 0 });
  notes.search({ id: saved.id });
  assert.equal(notes.metrics().hashedBytes, 0);
  notes.read({ id: saved.id });
  assert.equal(notes.metrics().hashedBytes, Buffer.byteLength('anchor'));
  notes.resetMetrics();
  notes.save({ ...input, title: 'incremental' }, session);
  assert.equal(notes.metrics().directoryEntries, 0);
  assert.equal(notes.metrics().writeTransactions, 1);
  assert.ok(notes.metrics().writeTransactionMs >= 0);
});

test('a rename before index commit is recovered identically by sync and rebuild', t => {
  const { notes, root } = fixture(t);
  const saved = notes.save({ ...input, title: 'committed' }, session);
  const original = readFileSync(join(root, 'notes', saved.id + '.md'), 'utf8');
  const recoveredId = 'rec_00000005';
  const recovered = parseNoteSource(original.replaceAll(saved.id, recoveredId).replace('committed', 'after_rename'), recoveredId);
  publishNote(root, recovered);
  // The Markdown is authoritative immediately; the derived search index is intentionally stale.
  assert.equal(notes.read({ id: recoveredId }).body, recovered.body);
  assert.deepEqual(notes.search({ query: 'after_rename' }), []);
  assert.deepEqual(notes.sync(), []);
  const incremental = notes.search({ status: 'all', limit: 100 }).map(note => note.id).sort();
  assert.deepEqual(notes.search({ query: 'after_rename' }).map(note => note.id), [recoveredId]);
  notes.rebuild();
  assert.deepEqual(notes.search({ status: 'all', limit: 100 }).map(note => note.id).sort(), incremental);
  assert.deepEqual(notes.search({ query: 'after_rename' }).map(note => note.id), [recoveredId]);
});

test('a same ID in local and global stores is reported instead of silently choosing one', t => {
  const { notes, root, global } = fixture(t);
  const original = notes.save(input, session);
  const shared = notes.publish(original.id);
  const source = readFileSync(join(global, 'notes', shared.id + '.md'), 'utf8');
  writeFileSync(join(root, 'notes', shared.id + '.md'), source);
  assert.throws(() => notes.read({ id: shared.id }), /Conflicting note id/);
  assert.deepEqual(notes.stats().conflicts, [shared.id]);
});

test('a long anchor shrinks the body slice instead of overflowing the text cap', t => {
  const { notes } = fixture(t);
  const files = Array.from({ length: 8 }, (_, i) => join('a'.repeat(50), 'b'.repeat(50), 'file-' + i + '.ts'));
  const body = 'z'.repeat(12000), saved = notes.save({ ...input, files, body }, session);
  const slice = notes.read({ id: saved.id });
  assert.ok(JSON.stringify(slice).length <= TEXT_CAP);
  assert.equal(slice.truncated, true);
  assert.equal(slice.totalLength, body.length);
  assert.ok(slice.body.length > 0 && slice.body.length <= 8000);
  assert.equal(slice.anchor.fileStamps.length, 8);
  const rest = notes.read({ id: saved.id, offset: slice.body.length });
  assert.equal(slice.body + rest.body, body);
  assert.equal(rest.truncated, false);
  // A note whose anchor alone fills the budget still answers with a schema-valid detail, so
  // `record_save` cannot fail after its Markdown file is already on disk.
  const heavy = notes.save({ ...input, files: Array.from({ length: 32 }, (_, i) => join('a'.repeat(60), 'b'.repeat(60), 'f' + i + '.ts')) }, session);
  const detail = notes.read({ id: heavy.id });
  assert.equal(detail.truncated, true);
  assert.equal(typeof detail.body, 'string');
  assert.equal(detail.anchor.fileStamps.length, 32);
  assert.equal(detail.totalLength, input.body.length);
});

test('pickup reaches every wider scope even when newer project handoffs fill the page', async t => {
  const { notes, cwd, root } = fixture(t);
  const session = { sessionId: 'pickup' };
  notes.save({ ...input, noteKind: 'handoff', scope: 'global', title: 'older shared handoff' }, session);
  const seed = (dir: string, id: string, scope: 'project' | 'workspace', createdAt: string, title: string) =>
    publishNote(dir, { id, noteKind: 'handoff', title, body: 'body', files: [], tags: [], scope, status: 'active',
      createdAt, updatedAt: createdAt, supersedes: [],
      anchor: { sessionId: null, leafEntryId: null, cwd: null, projectRoot: scope === 'project' ? cwd : null,
        vcs: null, fileStamps: [] } });
  // Newer project handoffs than any one mixed-scope page can hold, plus 31 workspace handoffs.
  const start = Date.parse('2027-01-01T00:00:00.000Z');
  for (let i = 0; i < 120; i++) seed(root, 'rec_10' + i.toString(16).padStart(6, '0'), 'project', new Date(start + i).toISOString(), 'project ' + i);
  for (let i = 0; i < 31; i++) seed(root, 'rec_20' + i.toString(16).padStart(6, '0'), 'workspace', new Date(start - i).toISOString(), 'team ' + i);
  notes.sync();
  const wider = [...notes.search({ noteKind: 'handoff', scope: 'workspace', limit: 100 }),
    ...notes.search({ noteKind: 'handoff', scope: 'global', limit: 100 })].map(note => note.id);
  assert.equal(wider.length, 32);

  const menus: { title: string; options: string[] }[] = [], seen: string[] = [];
  const ctx = { hasUI: true, ui: {
    select: async (title: string, options: string[]) => {
      menus.push({ title, options });
      if (!title.startsWith('Workspace')) return options[options.length - 1];
      for (const option of options) if (/^rec_[a-f0-9]{8} /.test(option)) seen.push(option.slice(0, 12));
      return options.find(option => option.startsWith('More '));
    },
    notify: () => {}, confirm: async () => true, getEditorText: () => '', setEditorText: () => {},
  } };
  await pickupHandoff(ctx as never, notes);
  assert.equal(menus[0].title, 'Project handoffs (1-30 of 120)');
  // Each wider scope is selected inside its own page, then paged: 32 entries become 30 + 2.
  assert.deepEqual(menus.slice(1).map(menu => menu.title), [
    'Workspace and global handoffs (1-30 of 32)', 'Workspace and global handoffs (31-32 of 32)',
  ]);
  assert.deepEqual(new Set(seen), new Set(wider));
});

test('a refused relation is reported by stats and repaired through the editor', t => {
  const { notes, root } = fixture(t);
  const previous = notes.save({ ...input, title: 'previous' }, session);
  const successor = notes.save({ ...input, title: 'successor', supersedes: previous.id }, session);
  rmSync(join(root, 'notes', previous.id + '.md'));
  assert.deepEqual(notes.sync(), []);
  assert.equal(notes.search({ query: 'previous' }).length, 0, 'the deleted file is gone from the index');
  // The successor stays readable and stays counted, because the only invalid predecessor is now absent.
  assert.equal(notes.read({ id: successor.id }).id, successor.id);

  // Editing it is what turns the dangling reference into an index refusal: it must not be silent.
  assert.throws(() => notes.editSource(successor.id, notes.editSource(successor.id).replace('successor', 'renamed')),
    /Cannot index note .*missing predecessor/);
  assert.throws(() => notes.update({ id: successor.id, action: 'resolve' }), /Cannot index note .*missing predecessor/);
  assert.equal(notes.editSource(successor.id).includes('"title":"successor"'), true, 'a refused edit writes nothing');

  // Removing the dead predecessor is the repair, and it is the only header field an edit may change.
  notes.editSource(successor.id, notes.editSource(successor.id).replace('"supersedes":["' + previous.id + '"]', '"supersedes":[]'));
  assert.deepEqual(notes.search({ query: 'successor' }).map(note => note.id), [successor.id]);
  notes.update({ id: successor.id, action: 'resolve' });
  assert.equal(notes.read({ id: successor.id }).status, 'resolved');
  assert.throws(() => notes.editSource(successor.id, notes.editSource(successor.id).replace('"scope":"project"', '"scope":"workspace"')));

  // A cycle is reported by stats with the reason sync uses, and does not change what the note reads as.
  const good = notes.save(input, session);
  const source = readFileSync(join(root, 'notes', good.id + '.md'), 'utf8');
  for (const [id, target] of [['rec_0000000a', 'rec_0000000b'], ['rec_0000000b', 'rec_0000000a']] as const) {
    writeFileSync(join(root, 'notes', id + '.md'),
      source.replaceAll(good.id, id).replace('"supersedes":[]', '"supersedes":["' + target + '"]'));
  }
  assert.deepEqual(new Set(notes.sync().map(row => row.id)), new Set(['rec_0000000a', 'rec_0000000b']));
  assert.deepEqual(notes.stats().broken.map(row => row.id).sort(), ['rec_0000000a', 'rec_0000000b']);
  assert.match(notes.stats().broken[0].reason, /supersession cycle at rec_0000000[ab]/);
  assert.equal(notes.search({ status: 'all', limit: 100 }).some(note => note.id === 'rec_0000000a'), false);
  // The count matches search: a refused note is reported, never counted as an ordinary one.
  assert.equal(notes.stats().notes, notes.search({ status: 'all', limit: 100 }).length);
  notes.editSource('rec_0000000a', readFileSync(join(root, 'notes', 'rec_0000000a.md'), 'utf8').replace('"supersedes":["rec_0000000b"]', '"supersedes":[]'));
  assert.deepEqual(notes.search({ id: 'rec_0000000a', status: 'all' }).map(note => note.id), ['rec_0000000a']);
  assert.deepEqual(notes.stats().broken.map(row => row.id), []);
});
