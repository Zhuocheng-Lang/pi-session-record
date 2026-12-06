// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { Notes } from '../src/core/notes.ts';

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
  assert.deepEqual(notes.search({ query: '文件索引' })[0].modifiedFiles, [path]);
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
  notes.update({ id: n.id, action: 'promote', scope: 'global' });
  assert.deepEqual(outsider.search().map(row => row.id), [n.id]);
  const read = outsider.read({ id: n.id });
  assert.equal(read.anchor.cwd, null);
  assert.equal(read.anchor.sessionId, null);
  assert.equal(notes.save({ request: 'repeat' }, session).id, n.id);
  assert.notEqual(outsider.save({ ...input, request: 'repeat' }, session).id, n.id);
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
