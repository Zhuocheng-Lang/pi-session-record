// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { Note, NoteMetrics } from '../domain/note.ts';
import { tokenize } from '../search/tokenize.ts';
import {
  CorruptNote, metadata, noteIds, notePath, readNoteFile, scanNoteFile,
} from './markdown.ts';
import { changeTermCounts, migrateTermCounts } from './sqlite.ts';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function schema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS note_meta (
    rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, mtime REAL NOT NULL, size INTEGER NOT NULL, meta TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(chars, grams, tokenize="unicode61 tokenchars '_'");
    CREATE TABLE IF NOT EXISTS note_link (previous TEXT, successor TEXT, PRIMARY KEY(previous,successor)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS note_link_successor ON note_link(successor);
    CREATE INDEX IF NOT EXISTS note_meta_recent ON note_meta(json_extract(meta,'$.createdAt') DESC,id);
    CREATE INDEX IF NOT EXISTS note_meta_project_handoff ON note_meta(json_extract(meta,'$.anchor.projectRoot'))
      WHERE json_extract(meta,'$.scope')='project' AND json_extract(meta,'$.noteKind')='handoff'
      AND json_extract(meta,'$.status')='active';`);
  migrateTermCounts(db, 'note_fts');
}

export type Pending = { removed: {id:string; rowid:number}[]; upserts: {
  id:string; mtimeMs:number; size:number; note:Note; terms:ReturnType<typeof tokenize>;
}[]; invalid: Record<string,string> };

function validateRelations(db: DatabaseSync, dir: string, pending: Pending, rebuild: boolean) {
  if (!pending.upserts.some(item => item.note.supersedes.length)) return;
  const notes = new Map<string, Note>();
  if (!rebuild && db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) {
    for (const row of db.prepare('SELECT id,meta FROM note_meta').all()) {
      notes.set(String(row.id), JSON.parse(String(row.meta)) as Note);
    }
  }
  for (const removed of pending.removed) notes.delete(removed.id);
  for (const item of pending.upserts) notes.set(item.id, item.note);
  const rejected = new Set<string>();
  for (const item of pending.upserts) {
    let reason: string | undefined;
    const visiting = new Set<string>();
    const walk = (id: string): void => {
      if (reason) return;
      if (rejected.has(id)) { reason = 'invalid predecessor: ' + id; return; }
      if (visiting.has(id)) { reason = 'supersession cycle at ' + id; return; }
      // Markdown is authoritative: a predecessor that exists on disk but has not reached the
      // index yet (an interrupted commit, or a write this pass did not touch) is not missing.
      const note = notes.get(id) ?? scanNoteFile(dir, id);
      if (!note) { reason = 'missing predecessor: ' + id; return; }
      visiting.add(id);
      for (const previous of note.supersedes) walk(previous);
      visiting.delete(id);
    };
    walk(item.id);
    if (reason) {
      rejected.add(item.id);
      pending.invalid[item.id] = new CorruptNote(item.id, notePath(dir, item.id) + ' (' + reason + ')').message;
    }
  }
  if (!rejected.size) return;
  pending.upserts = pending.upserts.filter(item => !rejected.has(item.id));
  for (const id of rejected) {
    if (pending.removed.some(item => item.id === id)) continue;
    const old = db.prepare('SELECT rowid FROM note_meta WHERE id=?').get(id);
    if (old) pending.removed.push({ id, rowid: Number(old.rowid) });
  }
}

// `force` holds the ids this process just published: their bytes are reindexed even when
// `(mtime, size)` happens to match the previous row.
export function collect(db: DatabaseSync, dir: string, rebuild = false, force?: ReadonlySet<string>, metrics?: NoteMetrics): Pending {
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get();
  const known = new Map((rebuild || !hasMeta ? [] : db.prepare('SELECT rowid,id,mtime,size FROM note_meta').all())
    .map(row => [String(row.id), row]));
  const removed:Pending['removed'] = [], upserts:Pending['upserts'] = [], invalid:Pending['invalid'] = {};
  for (const id of noteIds(dir, metrics)) {
    const old = known.get(id);
    try {
      const {mtimeMs,size} = statSync(notePath(dir,id));
      if (metrics) metrics.fileStats++;
      if (!force?.has(id) && old?.mtime === mtimeMs && old.size === size) {known.delete(id); continue;}
      const note = readNoteFile(dir,id);
      if (!note) continue;
      known.delete(id);
      upserts.push({id,mtimeMs,size,note,terms:tokenize([note.title,note.body,...note.tags,...note.files].join(' '))});
    } catch(error) {
      if (missing(error)) continue;
      // A file that no longer parses keeps its place on disk and loses its index row.
      if (error instanceof CorruptNote) { invalid[error.id] = error.message; continue; }
      throw error;
    }
  }
  for (const row of known.values()) removed.push({id:String(row.id),rowid:Number(row.rowid)});
  const pending = { removed, upserts, invalid };
  validateRelations(db, dir, pending, rebuild);
  return pending;
}

export function collectTouched(db: DatabaseSync, dir: string, touched: ReadonlySet<string>, metrics?: NoteMetrics): Pending {
  const pending: Pending = { removed: [], upserts: [], invalid: {} };
  for (const id of touched) {
    const old = db.prepare('SELECT rowid FROM note_meta WHERE id=?').get(id);
    try {
      const stat = statSync(notePath(dir, id));
      if (metrics) metrics.fileStats++;
      const note = readNoteFile(dir, id);
      if (note) pending.upserts.push({ id, mtimeMs: stat.mtimeMs, size: stat.size, note,
        terms: tokenize([note.title, note.body, ...note.tags, ...note.files].join(' ')) });
      else if (old) pending.removed.push({ id, rowid: Number(old.rowid) });
    } catch (error) {
      if (old) pending.removed.push({ id, rowid: Number(old.rowid) });
      if (error instanceof CorruptNote) pending.invalid[id] = error.message;
      else if (!missing(error)) throw error;
    }
  }
  validateRelations(db, dir, pending, false);
  return pending;
}

export function apply(db:DatabaseSync, pending:Pending, rebuild = false) {
  if (rebuild) {
    db.exec('DROP TABLE IF EXISTS note_fts; DROP TABLE IF EXISTS note_fts_terms; DELETE FROM note_meta; DELETE FROM note_link;');
    schema(db);
  }
  const getTokens = db.prepare('SELECT chars,grams FROM note_fts WHERE rowid=?');
  const deleteFts = db.prepare('DELETE FROM note_fts WHERE rowid=?');
  const deleteLinks = db.prepare('DELETE FROM note_link WHERE successor=?');
  const addLink = db.prepare('INSERT INTO note_link(previous,successor) VALUES(?,?)');
  const deleteMeta = db.prepare('DELETE FROM note_meta WHERE rowid=?');
  const upsertMeta = db.prepare(`INSERT INTO note_meta(id,mtime,size,meta) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,meta=excluded.meta RETURNING rowid`);
  const insertFts = db.prepare('INSERT INTO note_fts(rowid,chars,grams) VALUES(?,?,?)');
  const clear = (rowid: number | bigint, id: string) => {
    const terms = getTokens.get(rowid);
    if (terms) changeTermCounts(db, 'note_fts', { chars: String(terms.chars), grams: String(terms.grams) }, -1);
    deleteFts.run(rowid);
    deleteLinks.run(id);
  };
  for (const {id,rowid} of pending.removed) { clear(rowid,id); deleteMeta.run(rowid); }
  for (const {id,mtimeMs,size,note,terms} of pending.upserts) {
    const rowid = Number(upsertMeta.get(id,mtimeMs,size,JSON.stringify(metadata(note)))!.rowid);
    clear(rowid,id);
    insertFts.run(rowid,terms.chars,terms.grams);
    changeTermCounts(db,'note_fts',terms,1);
    for (const previous of note.supersedes) addLink.run(previous,id);
  }
}

