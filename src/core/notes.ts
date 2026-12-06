// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { TEXT_CAP, candidates, changeTermCounts, migrateTermCounts, normalizePath, openIndex, tokenize, type Identity } from './storage.ts';

const kinds = ['decision', 'gotcha', 'reference', 'handoff'] as const;
const scopes = ['project', 'workspace', 'global'] as const;
const statuses = ['active', 'resolved', 'archived', 'superseded'] as const;
type Scope = typeof scopes[number];
type Status = typeof statuses[number];
type Session = { sessionId: string; leafEntryId?: string | null };
type Stamp = { path: string; size: number | null; mtimeMs: number | null; sha256Prefix: string | null };
type Meta = {
  id: string; noteKind: typeof kinds[number]; title: string; files: string[]; tags: string[];
  scope: Scope; status: Status; createdAt: string; updatedAt: string; supersedes: string[];
  requestKey?: string;
  anchor: { sessionId: string | null; leafEntryId: string | null; cwd: string | null;
    projectRoot: string | null; vcs: { kind: 'jj' | 'git'; revision: string } | null; fileStamps: Stamp[] };
};
type Note = Meta & { body: string };
type Params = { id?: string; query?: string; noteKind?: string; title?: string; body?: string;
  files?: string[]; tags?: string[]; scope?: string; status?: string; touchedPath?: string;
  since?: string | number; request?: string; supersedes?: string | string[]; action?: string;
  limit?: number; offset?: number; length?: number };
const idPattern = /^rec_[a-f0-9]{8}$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
type Broken = { id: string; reason: string };
/** A note file that no longer parses. One broken file must not fail the rest of its store. */
class CorruptNote extends Error {
  readonly id: string;
  constructor(id: string, reason: string) { super('Invalid note source: ' + reason); this.name = 'CorruptNote'; this.id = id; }
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const nonnegative = (n: number | undefined, fallback: number) => Number.isSafeInteger(n) && n! >= 0 ? n! : fallback;
const file = (dir: string, id: string) => join(dir, 'notes', id + '.md');
const metadata = ({ body: _body, ...meta }: Note) => meta;

function stamp(path: string): Stamp {
  try {
    const s = statSync(path);
    if (!s.isFile()) return { path, size: null, mtimeMs: null, sha256Prefix: null };
    return { path, size: s.size, mtimeMs: s.mtimeMs, sha256Prefix: digest(readFileSync(path)).slice(0, 16) };
  } catch (error) {
    if (!missing(error)) throw error;
    return { path, size: null, mtimeMs: null, sha256Prefix: null };
  }
}

function freshness(meta: Meta) {
  const modifiedFiles: string[] = [], missingFiles: string[] = [];
  for (const before of meta.anchor.fileStamps) {
    const now = stamp(before.path);
    if (now.sha256Prefix === null) missingFiles.push(before.path);
    else if (now.sha256Prefix !== before.sha256Prefix) modifiedFiles.push(before.path);
  }
  return { freshness: missingFiles.length ? 'missing' : modifiedFiles.length ? 'modified' :
    meta.anchor.fileStamps.length ? 'verified' : 'unanchored', modifiedFiles, missingFiles };
}

function revision(root: string): Meta['anchor']['vcs'] {
  for (const [kind, args] of [['jj', ['log', '-r', '@', '--no-graph', '-T', 'commit_id']], ['git', ['rev-parse', 'HEAD']]] as const) {
    if (!existsSync(join(root, '.' + kind))) continue;
    try {
      return { kind, revision: execFileSync(kind, [...args], { cwd: root, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() };
    } catch { /* A missing executable or unborn repository has no revision. */ }
  }
  return null;
}

/** Validate a header before it reaches an index or a tool result: a closed field outside its set is a broken file. */
function isNote(meta: Partial<Meta>): meta is Meta {
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
  const anchor = meta.anchor as {fileStamps?: unknown} | null | undefined;
  return kinds.includes(meta.noteKind as Meta['noteKind']) && scopes.includes(meta.scope as Scope) &&
    statuses.includes(meta.status as Status) && typeof meta.title === 'string' &&
    typeof meta.createdAt === 'string' && typeof meta.updatedAt === 'string' &&
    strings(meta.files) && strings(meta.tags) && strings(meta.supersedes) &&
    typeof anchor === 'object' && anchor !== null && Array.isArray(anchor.fileStamps) &&
    anchor.fileStamps.every((stamp: {path?: unknown} | null) => typeof stamp?.path === 'string');
}

function parseSource(contents: string, id: string): Note {
  const header = /^---\r?\n([^\r\n]+)\r?\n---\r?\n\r?\n/.exec(contents);
  if (!header) throw Error('Invalid note metadata: ' + id);
  const meta = JSON.parse(header[1]) as Partial<Meta> | null;
  if (meta?.id !== id) throw Error('Note id does not match filename: ' + id);
  if (!isNote(meta)) throw Error('Invalid note metadata: ' + id);
  return { ...meta, body: contents.slice(header[0].length) };
}

function source(note: Note) {
  return '---\n' + JSON.stringify(metadata(note)) + '\n---\n\n' + note.body;
}

function readFile(dir: string, id: string): Note | undefined {
  if (!idPattern.test(id)) throw Error('Invalid note id');
  const path = file(dir, id);
  try { if (!lstatSync(join(dir, 'notes')).isDirectory()) throw Error('Invalid notes directory'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  try { if (!lstatSync(path).isFile()) throw new CorruptNote(id, path + ' (not a regular file)'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  let contents: string;
  try { contents = readFileSync(path, 'utf8'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  try { return parseSource(contents, id); }
  catch (error) { throw new CorruptNote(id, path + ' (' + (error instanceof Error ? error.message : String(error)) + ')'); }
}

/** Read one note while scanning a whole store: a broken file is reported by `stats()` instead of failing the scan. */
function scanFile(dir: string, id: string): Note | undefined {
  try { return readFile(dir, id); }
  catch (error) { if (error instanceof CorruptNote) return undefined; throw error; }
}

function flushDirectory(dir: string) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function publish(dir: string, note: Note) {
  const folder = join(dir, 'notes');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw Error('Invalid notes directory');
  const temp = join(folder, '.tmp-' + randomBytes(12).toString('hex'));
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, source(note));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temp, file(dir, note.id));
    flushDirectory(folder);
  } finally { if (existsSync(temp)) unlinkSync(temp); }
}

function schema(db: DatabaseSync) {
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

function ids(dir: string) {
  const folder = join(dir, 'notes');
  if (!existsSync(folder)) return [];
  if (!lstatSync(folder).isDirectory()) throw Error('Invalid notes directory');
  return readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile())
    .map(e => e.name.endsWith('.md') ? e.name.slice(0, -3) : '').filter(id => idPattern.test(id)).sort();
}

type Pending = { removed: {id:string; rowid:number}[]; upserts: {
  id:string; mtimeMs:number; size:number; note:Note; terms:ReturnType<typeof tokenize>;
}[]; invalid: Record<string,string> };

// `force` holds the ids this process just published: their bytes are reindexed even when
// `(mtime, size)` happens to match the previous row.
function collect(db: DatabaseSync, dir: string, rebuild = false, force?: ReadonlySet<string>): Pending {
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get();
  const known = new Map((rebuild || !hasMeta ? [] : db.prepare('SELECT rowid,id,mtime,size FROM note_meta').all())
    .map(row => [String(row.id), row]));
  const removed:Pending['removed'] = [], upserts:Pending['upserts'] = [], invalid:Pending['invalid'] = {};
  for (const id of ids(dir)) {
    const old = known.get(id);
    try {
      const {mtimeMs,size} = statSync(file(dir,id));
      if (!force?.has(id) && old?.mtime === mtimeMs && old.size === size) {known.delete(id); continue;}
      const note = readFile(dir,id);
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
  return {removed,upserts,invalid};
}

function apply(db:DatabaseSync, pending:Pending, rebuild = false) {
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

export class Notes {
  private identity: Identity;
  private readonly touched = new Set<string>();
  constructor(identity: Identity) { this.identity = identity; }

  private stores() { return [this.identity.global, this.identity.root]; }

  /** Publish a note and remember its id, so this transaction reindexes it without trusting `(mtime, size)`. */
  private emit(dir: string, note: Note) { this.touched.add(note.id); publish(dir, note); }

  // Both stores are locked in one order, including when a request replays after promotion.
  // Markdown is authoritative if a process dies before committing the derived index.
  private write<T>(fn: () => T, rebuild = false, dirs = this.stores()): T {
    const connections: { db: DatabaseSync; dir: string }[] = [];
    try {
      for (const dir of dirs) {
        const db = openIndex(dir);
        connections.push({ dir, db });
        db.exec('BEGIN IMMEDIATE');
        schema(db);
      }
      const result = fn();
      for (const { db, dir } of connections) apply(db, collect(db,dir,rebuild,this.touched), rebuild);
      for (const { db } of connections) db.exec('COMMIT');
      return result;
    } finally {
      this.touched.clear();
      for (const { db } of connections.reverse()) db.close();
    }
  }

  private visible(note: Meta, dir: string) {
    return dir === this.identity.global ? note.scope === 'global' :
      note.scope === 'workspace' || (note.scope === 'project' && note.anchor.projectRoot === this.identity.projectRoot);
  }

  private locate(id: string) {
    for (const dir of this.stores()) {
      const note = readFile(dir, id);
      if (note) return this.visible(note, dir) ? { dir, note } : undefined;
    }
  }

  // Markdown is authoritative, so supersession links come from disk rather than from the derived index.
  private successors(dir: string, id: string): string[] {
    return ids(dir).filter(other => scanFile(dir, other)?.supersedes.includes(id));
  }

  private view(meta: Meta, supersededBy: string[], superseded = supersededBy.length > 0) {
    const { requestKey: _request, ...publicMeta } = meta;
    return { kind: 'note' as const, ...publicMeta, status: superseded ? 'superseded' as const : meta.status,
      supersededBy, ...freshness(meta) };
  }

  /** Reindex changed Markdown. Files that no longer parse are returned, never thrown. */
  sync(): Broken[] {
    const invalid: Pending['invalid'] = {};
    for (const dir of this.stores()) {
      const index = join(dir,'index.sqlite');
      if (!existsSync(index) && !ids(dir).length) continue;
      // Inspect existing global handles read-only. Open a writer only for actual source changes.
      if (existsSync(index)) {
        const reader = openIndex(dir,true);
        try {
          const snapshot = collect(reader,dir);
          Object.assign(invalid,snapshot.invalid);
          if (!snapshot.removed.length && !snapshot.upserts.length) continue;
        } finally { reader.close(); }
      }
      const db = openIndex(dir);
      try {
        // Discard a snapshot if a concurrent writer committed during collection.
        const version = db.prepare('PRAGMA data_version');
        for (let attempt=0; attempt<3; attempt++) {
          const start=version.get()?.data_version;
          const snapshot=collect(db,dir);
          Object.assign(invalid,snapshot.invalid);
          if (!snapshot.removed.length && !snapshot.upserts.length) break;
          db.exec('BEGIN IMMEDIATE');
          if (start!==version.get()?.data_version){db.exec('ROLLBACK');continue;}
          schema(db);
          apply(db,snapshot);
          db.exec('COMMIT');
          break;
        }
      } finally { db.close(); }
    }
    return Object.entries(invalid).map(([id,reason])=>({id,reason}));
  }
  rebuild() { this.write(() => undefined, true); }

  search(params: Params = {}) {
    const results: { meta: Meta; links: string[]; score: number; superseded: boolean }[] = [];
    const seen = new Set<string>();
    const touched = params.touchedPath && normalizePath(this.identity.cwd, params.touchedPath);
    const since = typeof params.since === 'string' ? Date.parse(params.since) : params.since;
    if (since !== undefined && !Number.isFinite(since)) throw Error('Invalid since timestamp');
    const limit = Math.min(nonnegative(params.limit, 20), 100);
    for (const dir of this.stores()) {
      if (!existsSync(join(dir, 'index.sqlite'))) continue;
      const db = openIndex(dir, true);
      try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) continue;
        db.exec('BEGIN');
        const scores = candidates(db, 'note_fts', params.query ?? '', 500);
        const at = db.prepare('SELECT rowid,meta FROM note_meta WHERE rowid=?');
        const status = params.status ?? 'active';
        const rows = scores ? Array.from(scores.keys(), rowid => at.get(rowid)) : db.prepare(`
          SELECT rowid,meta FROM note_meta WHERE
            CASE WHEN :global THEN json_extract(meta,'$.scope')='global' ELSE (
              json_extract(meta,'$.scope')='workspace' OR (json_extract(meta,'$.scope')='project'
                AND json_extract(meta,'$.anchor.projectRoot')=:project)) END
            AND (:scope IS NULL OR json_extract(meta,'$.scope')=:scope)
            AND (:noteKind IS NULL OR json_extract(meta,'$.noteKind')=:noteKind)
            AND (:id IS NULL OR id=:id)
            AND (:touched IS NULL OR EXISTS(SELECT 1 FROM json_each(meta,'$.files') WHERE value=:touched))
            AND (:since IS NULL OR json_extract(meta,'$.createdAt')>=:since)
            AND (:status='all' OR :status=CASE WHEN EXISTS(SELECT 1 FROM note_link WHERE previous=note_meta.id)
              THEN 'superseded' ELSE json_extract(meta,'$.status') END)
          ORDER BY json_extract(meta,'$.createdAt') DESC,id LIMIT :limit
        `).all({ global: Number(dir === this.identity.global), project: this.identity.projectRoot,
          scope: params.scope ?? null, noteKind: params.noteKind ?? null, id: params.id ?? null,
          touched: touched ?? null, since: since === undefined ? null : new Date(since).toISOString(), status, limit });
        const linksFor = db.prepare('SELECT successor FROM note_link WHERE previous=? ORDER BY successor');
        const metaFor = db.prepare('SELECT meta FROM note_meta WHERE id=?');
        const visibleLink = (id: string) => {
          const row = metaFor.get(id);
          return row && this.visible(JSON.parse(String(row.meta)) as Meta, dir);
        };
        for (const row of rows) {
          if (!row) continue;
          const meta = JSON.parse(String(row.meta)) as Meta;
          if (seen.has(meta.id) || !this.visible(meta, dir)) continue;
          seen.add(meta.id);
          if (params.id && params.id !== meta.id || params.scope && params.scope !== meta.scope ||
              params.noteKind && params.noteKind !== meta.noteKind || touched && !meta.files.includes(touched) ||
              since !== undefined && Date.parse(meta.createdAt) < since) continue;
          const links = linksFor.all(meta.id).map(link => String(link.successor));
          const effective = links.length ? 'superseded' : meta.status;
          if (status !== 'all' && effective !== status) continue;
          results.push({ meta: { ...meta, supersedes: meta.supersedes.filter(visibleLink) },
            links: links.filter(visibleLink), superseded: effective === 'superseded', score: scores?.get(Number(row.rowid)) ?? 0 });
        }
      } finally { db.close(); }
    }
    return results.sort((a, b) => b.score - a.score || b.meta.createdAt.localeCompare(a.meta.createdAt) ||
      a.meta.id.localeCompare(b.meta.id)).slice(0, limit).map(({ meta, links, superseded }) => {
        // A handle carries what identifies a note. Byte provenance stays in the detail read,
        // so a page of handles fits the model text cap.
        const handle = this.view(meta, links, superseded);
        return { ...handle, anchor: { ...handle.anchor, fileStamps: [] } };
      });
  }

  handoffCount() {
    const dir = this.identity.root;
    if (!existsSync(join(dir, 'index.sqlite'))) return 0;
    const db = openIndex(dir, true);
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) return 0;
      return Number(db.prepare(`SELECT count(*) AS n FROM note_meta
        WHERE json_extract(meta,'$.scope')='project' AND json_extract(meta,'$.noteKind')='handoff'
          AND json_extract(meta,'$.status')='active' AND json_extract(meta,'$.anchor.projectRoot')=?
          AND NOT EXISTS(SELECT 1 FROM note_link WHERE previous=note_meta.id)`).get(this.identity.projectRoot)?.n ?? 0);
    } finally { db.close(); }
  }

  close() { /* Connections are scoped to individual operations. */ }

  stats() {
    const byScope = { project: 0, workspace: 0, global: 0 };
    const broken: Broken[] = [];
    for (const dir of this.stores()) for (const id of ids(dir)) {
      let note: Note | undefined;
      try { note = readFile(dir, id); }
      catch (error) {
        if (!(error instanceof CorruptNote)) throw error;
        broken.push({id, reason: error.message});
        continue;
      }
      if (note && this.visible(note, dir) && this.locate(id)?.dir === dir) byScope[note.scope]++;
    }
    return { notes: byScope.project + byScope.workspace + byScope.global, byScope, handoffs: this.handoffCount(), broken };
  }

  /** Locate a note for editing. A file that no longer parses still resolves, so its header can be repaired here. */
  private editTarget(id: string): { dir: string; note?: Note } {
    for (const dir of this.stores()) {
      if (!existsSync(file(dir, id))) continue;
      let note: Note | undefined;
      try { note = readFile(dir, id); }
      catch (error) { if (!(error instanceof CorruptNote)) throw error; }
      if (note && !this.visible(note, dir)) break;
      return { dir, note };
    }
    throw Error('Note not found: ' + id);
  }

  editSource(id: string, input?: string): string {
    const selected = this.editTarget(id);
    if (input === undefined) return readFileSync(file(selected.dir, id), 'utf8');
    return this.write(() => {
      const { dir, note } = this.editTarget(id);
      if (dir!==selected.dir) throw Error('Note moved; reopen the editor');
      const proposed = parseSource(input, id);
      const { title, tags, body, ...rest } = proposed;
      if (typeof title !== 'string' || !title.trim() || !Array.isArray(tags) || tags.some(t => typeof t !== 'string')) {
        throw Error('Edit only the title, tags, and body');
      }
      if (note) {
        const { title: _title, tags: _tags, body: _body, ...original } = note;
        if (JSON.stringify(rest) !== JSON.stringify(original)) throw Error('Edit only the title, tags, and body');
      }
      // `note` is absent only for a repaired file, and there the editor owns the whole header.
      const changed = { ...(note ?? proposed), title, tags, body, updatedAt: new Date().toISOString() };
      this.emit(dir, changed);
      return source(changed);
    },false,selected.dir===this.identity.global?this.stores():[this.identity.root]);
  }

  read(params: Params) {
    const found = this.locate(params.id ?? '');
    if (!found) throw Error('Note not found: ' + params.id);
    const { note, dir } = found;
    const links = this.successors(dir, note.id);
    const visibleLink = (id: string) => {
      const related = scanFile(dir, id);
      return related && this.visible(related, dir);
    };
    const offset = nonnegative(params.offset, 0), wanted = Math.min(nonnegative(params.length ?? params.limit, 8000), 8000);
    const meta = { ...metadata(note), supersedes: note.supersedes.filter(visibleLink) };
    const view = this.view(meta, links.filter(visibleLink), links.length > 0);
    // The model text cap bounds the metadata too, so the slice shrinks rather than the JSON.
    const framing = JSON.stringify({ ...view, body: '', offset, totalLength: note.body.length, truncated: false }).length;
    const length = Math.max(0, Math.min(wanted, TEXT_CAP - framing - 200));
    return { ...view, body: note.body.slice(offset, offset + length),
      offset, totalLength: note.body.length, truncated: offset + length < note.body.length };
  }

  /** The note a request key already owns, if any. Read-only, so a retry can be answered before the lock. */
  private findRequest(requestKey: string): string | undefined {
    for (const dir of this.stores()) for (const id of ids(dir)) {
      const note = scanFile(dir, id);
      if (note?.requestKey === requestKey) {
        if (!this.visible(note, dir)) throw Error('Request already owns a note in another scope');
        return id;
      }
    }
  }

  save(params: Params, session: Session) {
    const scope = (params.scope ?? 'project') as Scope;
    const noteKind = params.noteKind as Meta['noteKind'];
    const title = params.title;
    // A request key identifies one retried call inside its own visibility domain, so a key
    // chosen by one project cannot collide with a different project in the same realm.
    const domain = scope === 'project' ? this.identity.projectRoot : scope === 'workspace' ? this.identity.realm : 'global';
    const requestKey = params.request === undefined ? undefined : digest(JSON.stringify([this.identity.realm, domain, params.request]));
    if (!scopes.includes(scope) || !kinds.includes(noteKind) || !title?.trim() || typeof params.body !== 'string') {
      // A retry may carry only the request key, so the digest answers it before the payload matters.
      const owned = requestKey === undefined ? undefined : this.findRequest(requestKey);
      if (owned) return this.read({ id: owned });
      throw Error('Expected valid scope, noteKind, title and body');
    }
    const body = params.body;
    const files = [...new Set((params.files ?? []).map(p => normalizePath(this.identity.cwd, p)))];
    if (scope === 'global' && files.length) throw Error('Global notes cannot anchor local files');
    // The anchor hashes files and may spawn jj or git, so it is built before the write lock is taken.
    const anchor: Meta['anchor'] = scope === 'global' ?
      { sessionId: null, leafEntryId: null, cwd: null, projectRoot: null, vcs: null, fileStamps: [] } :
      { sessionId: session.sessionId, leafEntryId: session.leafEntryId ?? null, cwd: this.identity.cwd,
        projectRoot: this.identity.projectRoot, vcs: revision(this.identity.projectRoot), fileStamps: files.map(stamp) };
    const id = this.write(() => {
      const owned = requestKey === undefined ? undefined : this.findRequest(requestKey);
      if (owned) return owned;
      const dir = scope === 'global' ? this.identity.global : this.identity.root;
      const supersedes = [...new Set([params.supersedes ?? []].flat())];
      for (const old of supersedes) {
        const found = this.locate(old);
        if (!found || found.dir !== dir || scopes.indexOf(found.note.scope)>scopes.indexOf(scope) ||
            this.successors(dir, old).length || found.note.status === 'superseded') {
          throw Error('Cannot supersede note: ' + old);
        }
      }
      let created: string;
      do { created = 'rec_' + randomBytes(4).toString('hex'); }
      while (this.stores().some(store => existsSync(file(store, created)) || existsSync(file(store, created) + '.purged')));
      const now = new Date().toISOString();
      // The new file publishes all supersession edges together. Old Markdown bodies are never rewritten.
      this.emit(dir, { id: created, scope, noteKind, title, body, files, tags: params.tags ?? [],
        supersedes, requestKey, status: 'active', createdAt: now, updatedAt: now, anchor });
      return created;
    },false,scope==='global'?this.stores():[this.identity.root]);
    return this.read({ id });
  }

  update(params: Params) {
    const id = params.id ?? '';
    const selected = this.locate(id)?.dir;
    if (!selected) throw Error('Note not found: ' + id);
    const writesGlobal = selected===this.identity.global || (params.action==='promote' && params.scope==='global');
    const result = this.write(() => {
      const found = this.locate(id);
      if (!found) throw Error('Note not found: ' + id);
      if (found.dir!==selected && !writesGlobal) throw Error('Note moved; retry the update');
      const { dir, note } = found;
      const successors = this.successors(dir, id);
      let target = dir;
      switch (params.action) {
        case 'resolve':
        case 'archive':
          if (note.status !== 'active' || successors.length) throw Error('Only active notes can be resolved or archived');
          note.status = params.action === 'resolve' ? 'resolved' : 'archived';
          break;
        case 'reopen':
          if (successors.length || !['resolved', 'archived'].includes(note.status)) throw Error('Only resolved or archived notes can be reopened');
          note.status = 'active';
          break;
        case 'promote': {
          const scope = params.scope as Scope;
          if (!scopes.includes(scope) || scopes.indexOf(scope) <= scopes.indexOf(note.scope)) throw Error('Promotion must widen scope');
          if (scope === 'global') {
            if (note.supersedes.length || successors.length) throw Error('Global promotion cannot carry realm supersession links');
            if (note.files.length) throw Error('Global notes cannot anchor local files');
            target = this.identity.global;
            note.anchor = { sessionId: null, leafEntryId: null, cwd: null, projectRoot: null, vcs: null, fileStamps: [] };
          }
          note.scope = scope;
          break;
        }
        case 'purge': {
          // The extension obtains principal confirmation before dispatching this action.
          for (const previous of note.supersedes) {
            const old = scanFile(dir, previous);
            if (old) this.emit(dir, { ...old, status: 'superseded' });
          }
          const marker = openSync(file(dir, id) + '.purged', 'a', 0o600);
          closeSync(marker);
          unlinkSync(file(dir, id));
          flushDirectory(join(dir, 'notes'));
          return { id, purged: true as const };
        }
        default: throw Error('Unknown note action');
      }
      this.emit(target, { ...note, updatedAt: new Date().toISOString() });
      if (target !== dir) {
        unlinkSync(file(dir, id));
        flushDirectory(join(dir, 'notes'));
      }
    },false,writesGlobal?this.stores():[this.identity.root]);
    return result ?? this.read({ id });
  }
}
