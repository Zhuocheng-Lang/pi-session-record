// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { normalizePath, type Identity } from '../domain/identity.ts';
import {
  kinds, scopes,
  emptyNoteMetrics,
  type Broken, type Meta, type Note, type NoteParams as Params, type Scope, type Session,
} from '../domain/note.ts';
import { freshness, stamp, uncheckedFreshness } from '../knowledge/freshness.ts';
import { provenance, revision, unknownProvenance } from '../knowledge/provenance.ts';
import { TEXT_CAP } from '../pi/text.ts';
import { matchingRows, queryTokens, scoreCandidate } from '../search/retrieve.ts';
import {
  CorruptNote, flushDirectory, metadata, noteIds, notePath, noteSource as source,
  parseNoteSource as parseSource, publishNote as publish, readNoteFile as readFile, scanNoteFile as scanFile,
} from '../storage/markdown.ts';
import { apply, collect, collectTouched, schema, type Pending } from '../storage/reconciliation.ts';
import { openIndex } from '../storage/sqlite.ts';

const projectHandoffCountSql = `SELECT count(*) AS n FROM note_meta
  WHERE json_extract(meta,'$.scope')='project' AND json_extract(meta,'$.noteKind')='handoff'
    AND json_extract(meta,'$.status')='active' AND json_extract(meta,'$.anchor.projectRoot')=?
    AND NOT EXISTS(SELECT 1 FROM note_link WHERE previous=note_meta.id)`;
const projectHandoffPageSql = `SELECT id,meta FROM note_meta
  WHERE json_extract(meta,'$.scope')='project' AND json_extract(meta,'$.noteKind')='handoff'
    AND json_extract(meta,'$.status')='active' AND json_extract(meta,'$.anchor.projectRoot')=?
    AND NOT EXISTS(SELECT 1 FROM note_link WHERE previous=note_meta.id)
  ORDER BY json_extract(meta,'$.createdAt') DESC,id LIMIT ? OFFSET ?`;

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const nonnegative = (n: number | undefined, fallback: number) => Number.isSafeInteger(n) && n! >= 0 ? n! : fallback;
const file = notePath;
const ids = noteIds;

export class Notes {
  private identity: Identity;
  private readonly touched = new Map<string, Set<string>>();
  private readonly counters = emptyNoteMetrics();
  constructor(identity: Identity) { this.identity = identity; }

  metrics() { return { ...this.counters }; }
  resetMetrics() { Object.assign(this.counters, emptyNoteMetrics()); }
  private touchedIn(dir: string) {
    let ids = this.touched.get(dir);
    if (!ids) { ids = new Set<string>(); this.touched.set(dir, ids); }
    return ids;
  }

  private stores() { return [this.identity.global, this.identity.root]; }

  /** Publish a note and remember its id, so this transaction reindexes it without trusting `(mtime, size)`. */
  private emit(dir: string, note: Note) { this.touchedIn(dir).add(note.id); publish(dir, note); }

  // Stores are locked in caller order. Global publication is deliberately a one-store operation.
  // Markdown is authoritative if a process dies before committing the derived index.
  private write<T>(fn: () => T, rebuild = false, dirs = this.stores()): T {
    const connections: { db: DatabaseSync; dir: string }[] = [];
    try {
      const started = performance.now();
      for (const dir of dirs) {
        const db = openIndex(dir);
        connections.push({ dir, db });
        db.exec('BEGIN IMMEDIATE');
        schema(db);
      }
      const result = fn();
      for (const { db, dir } of connections) {
        const pending = rebuild ? collect(db, dir, true, undefined, this.counters) :
          collectTouched(db, dir, this.touched.get(dir) ?? new Set(), this.counters);
        apply(db, pending, rebuild);
      }
      for (const { db } of connections) db.exec('COMMIT');
      this.counters.writeTransactions++;
      this.counters.writeTransactionMs += performance.now() - started;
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
    const found: { dir: string; note: Note }[] = [];
    for (const dir of this.stores()) {
      const note = readFile(dir, id);
      if (note) found.push({ dir, note });
    }
    if (found.length > 1) throw Error('Conflicting note id in local and global stores: ' + id);
    if (found.length && this.visible(found[0].note, found[0].dir)) return found[0];
  }

  // Explicit writes reconcile links before returning; /record sync compensates for external edits.
  private successors(dir: string, id: string): string[] {
    if (existsSync(join(dir, 'index.sqlite'))) {
      const db = openIndex(dir, true);
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_link'").get()) {
          return db.prepare('SELECT successor FROM note_link WHERE previous=? ORDER BY successor')
            .all(id).map(row => String(row.successor));
        }
      } finally { db.close(); }
    }
    return ids(dir, this.counters).filter(other => scanFile(dir, other)?.supersedes.includes(id));
  }

  /**
   * The reason the predecessor links of a note cannot be indexed, or undefined.
   * reconciliation.ts enforces the same two rules while it builds the index; an editor needs
   * them before it writes, so a repair cannot silently drop the file it just saved.
   */
  private relationProblem(dir: string, note: Pick<Note, 'id' | 'supersedes'>): string | undefined {
    const visiting = new Set([note.id]);
    const walk = (previousIds: readonly string[]): string | undefined => {
      for (const previousId of previousIds) {
        if (visiting.has(previousId)) return 'supersession cycle at ' + previousId;
        const previous = scanFile(dir, previousId);
        if (!previous) return 'missing predecessor: ' + previousId;
        visiting.add(previousId);
        const problem = walk(previous.supersedes);
        visiting.delete(previousId);
        if (problem) return problem;
      }
      return undefined;
    };
    return walk(note.supersedes);
  }

  private view(meta: Meta, supersededBy: string[], superseded = supersededBy.length > 0, check = true) {
    const { requestKey: _request, ...publicMeta } = meta;
    return { kind: 'note' as const, ...publicMeta,
      provenance: meta.provenance ?? unknownProvenance(),
      status: superseded ? 'superseded' as const : meta.status,
      supersededBy, ...(check ? freshness(meta, this.counters) : uncheckedFreshness()) };
  }

  /** Reindex changed Markdown. Files that no longer parse are returned, never thrown. */
  sync(options: { full?: boolean } = {}): Broken[] {
    if (options.full === false) return [];
    const invalid: Pending['invalid'] = {};
    for (const dir of this.stores()) {
      const index = join(dir,'index.sqlite');
      if (!existsSync(index) && !ids(dir, this.counters).length) continue;
      // Inspect existing global handles read-only. Open a writer only for actual source changes.
      if (existsSync(index)) {
        const reader = openIndex(dir,true);
        try {
          const snapshot = collect(reader, dir, false, undefined, this.counters);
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
          const snapshot = collect(db, dir, false, undefined, this.counters);
          Object.assign(invalid,snapshot.invalid);
          if (!snapshot.removed.length && !snapshot.upserts.length) break;
          const transactionStarted = performance.now();
          db.exec('BEGIN IMMEDIATE');
          if (start!==version.get()?.data_version){db.exec('ROLLBACK');continue;}
          schema(db);
          apply(db,snapshot);
          db.exec('COMMIT');
          this.counters.writeTransactions++;
          this.counters.writeTransactionMs += performance.now() - transactionStarted;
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
    const status = params.status ?? 'active';
    const filters = {
      scope: params.scope ?? null, noteKind: params.noteKind ?? null, id: params.id ?? null,
      touched: touched ?? null, since: since === undefined ? null : new Date(since).toISOString(), status,
    };
    const predicates = `
      (:scope IS NULL OR json_extract(meta,'$.scope')=:scope)
      AND (:noteKind IS NULL OR json_extract(meta,'$.noteKind')=:noteKind)
      AND (:id IS NULL OR id=:id)
      AND (:touched IS NULL OR EXISTS(SELECT 1 FROM json_each(meta,'$.files') WHERE value=:touched))
      AND (:since IS NULL OR json_extract(meta,'$.createdAt')>=:since)
      AND (:status='all' OR :status=CASE WHEN EXISTS(SELECT 1 FROM note_link WHERE previous=note_meta.id)
        THEN 'superseded' ELSE json_extract(meta,'$.status') END)`;
    for (const dir of this.stores()) {
      if (!existsSync(join(dir, 'index.sqlite'))) continue;
      const db = openIndex(dir, true);
      try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) continue;
        db.exec('BEGIN');
        const visibility = dir === this.identity.global
          ? "json_extract(meta,'$.scope')='global'"
          : `(json_extract(meta,'$.scope')='workspace' OR (json_extract(meta,'$.scope')='project'
              AND json_extract(meta,'$.anchor.projectRoot')=:project))`;
        const where = visibility + ' AND ' + predicates;
        const bindings = { ...filters, ...(dir === this.identity.global ? {} : { project: this.identity.projectRoot }) };
        const hasQuery = Boolean(params.query?.trim());
        const rows: Record<string, unknown>[] = hasQuery
          ? matchingRows(db, 'note_fts', params.query!, {
              join: 'JOIN note_meta ON note_meta.rowid=note_fts.rowid', select: 'note_meta.meta AS meta', where, params: bindings,
            })
          : db.prepare('SELECT rowid,meta FROM note_meta WHERE ' + where +
              " ORDER BY json_extract(meta,'$.createdAt') DESC,id LIMIT :limit")
              .all({ ...bindings, limit });
        const tokens = hasQuery ? queryTokens(params.query!) : [];
        const linksFor = db.prepare('SELECT successor FROM note_link WHERE previous=? ORDER BY successor');
        const metaFor = db.prepare('SELECT meta FROM note_meta WHERE id=?');
        const visibleLink = (id: string) => {
          const row = metaFor.get(id);
          return row && this.visible(JSON.parse(String(row.meta)) as Meta, dir);
        };
        for (const row of rows) {
          const meta = JSON.parse(String(row.meta)) as Meta;
          if (seen.has(meta.id)) throw Error('Conflicting note id in local and global stores: ' + meta.id);
          const links = linksFor.all(meta.id).map(link => String(link.successor));
          const effective = links.length ? 'superseded' : meta.status;
          seen.add(meta.id);
          results.push({
            meta: { ...meta, supersedes: meta.supersedes.filter(visibleLink) },
            links: links.filter(visibleLink), superseded: effective === 'superseded',
            score: hasQuery ? scoreCandidate(row as { chars: unknown; grams: unknown }, tokens) : 0,
          });
        }
      } finally { db.close(); }
    }
    return results.sort((a, b) => b.score - a.score || b.meta.createdAt.localeCompare(a.meta.createdAt) ||
      a.meta.id.localeCompare(b.meta.id)).slice(0, limit).map(({ meta, links, superseded }) => {
        // A handle carries what identifies a note. Byte provenance stays in the detail read,
        // so a page of handles fits the model text cap.
        const handle = this.view(meta, links, superseded, false);
        return { ...handle, anchor: { ...handle.anchor, fileStamps: [] } };
      });
  }

  private handoffCountIn(db: DatabaseSync): number {
    return Number(db.prepare(projectHandoffCountSql).get(this.identity.projectRoot)?.n ?? 0);
  }

  handoffCount() {
    const dir = this.identity.root;
    if (!existsSync(join(dir, 'index.sqlite'))) return 0;
    const db = openIndex(dir, true);
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) return 0;
      return this.handoffCountIn(db);
    } finally { db.close(); }
  }

  /** The exact, stable project-handoff set represented by the footer count. */
  handoffs(params: { offset?: number; limit?: number } = {}) {
    const offset = nonnegative(params.offset, 0);
    const limit = Math.max(1, Math.min(nonnegative(params.limit, 30), 30));
    const empty = { notes: [] as ReturnType<Notes['search']>, total: 0, offset, nextOffset: null as number | null };
    const dir = this.identity.root;
    if (!existsSync(join(dir, 'index.sqlite'))) return empty;
    const db = openIndex(dir, true);
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='note_meta'").get()) return empty;
      db.exec('BEGIN');
      const total = this.handoffCountIn(db);
      const rows = db.prepare(projectHandoffPageSql).all(this.identity.projectRoot, limit, offset);
      const notes = rows.map(row => {
        const meta = JSON.parse(String(row.meta)) as Meta;
        const handle = this.view(meta, [], false, false);
        return { ...handle, anchor: { ...handle.anchor, fileStamps: [] } };
      });
      return { notes, total, offset, nextOffset: offset + notes.length < total ? offset + notes.length : null };
    } finally { db.close(); }
  }

  close() { /* Connections are scoped to individual operations. */ }

  stats() {
    const byScope = { project: 0, workspace: 0, global: 0 };
    const broken: Broken[] = [];
    const conflicts: string[] = [];
    for (const dir of this.stores()) for (const id of ids(dir, this.counters)) {
      let note: Note | undefined;
      try { note = readFile(dir, id); }
      catch (error) {
        if (!(error instanceof CorruptNote)) throw error;
        broken.push({id, reason: error.message});
        continue;
      }
      if (note && this.stores().some(other => other !== dir && existsSync(file(other, id)))) {
        if (!conflicts.includes(id)) conflicts.push(id);
      } else if (note) {
        // A relation the index refuses is reported under the same reason sync reports, so
        // /record stats never counts a note that search cannot return.
        const problem = this.relationProblem(dir, note);
        if (problem) broken.push({ id, reason: new CorruptNote(id, file(dir, id) + ' (' + problem + ')').message });
        else if (this.visible(note, dir)) byScope[note.scope]++;
      }
    }
    return { notes: byScope.project + byScope.workspace + byScope.global, byScope,
      handoffs: this.handoffCount(), broken, conflicts };
  }

  /** Locate a note for editing. A file that no longer parses still resolves, so its header can be repaired here. */
  private editTarget(id: string): { dir: string; note?: Note } {
    const locations = this.stores().filter(dir => existsSync(file(dir, id)));
    if (locations.length > 1) throw Error('Conflicting note id in local and global stores: ' + id);
    for (const dir of locations) {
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
        const { title: _title, tags: _tags, body: _body, supersedes: previous, ...original } = note;
        const { supersedes: repair, ...other } = rest;
        // A relation the index refuses is the one header field an edit may repair; every other
        // header field stays owned by the operation that wrote it.
        const broken = this.relationProblem(dir, note) !== undefined;
        if (JSON.stringify(other) !== JSON.stringify(original) ||
            (!broken && JSON.stringify(repair) !== JSON.stringify(previous))) {
          throw Error('Edit only the title, tags, and body');
        }
      }
      // `note` is absent only for a repaired file, and there the editor owns the whole header.
      const problem = this.relationProblem(dir, proposed);
      if (problem) throw Error('Cannot index note ' + id + ': ' + problem);
      const changed = { ...(note ?? proposed), title, tags, body, supersedes: proposed.supersedes,
        updatedAt: new Date().toISOString() };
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
    for (const dir of this.stores()) for (const id of ids(dir, this.counters)) {
      const note = scanFile(dir, id);
      if (note?.requestKey === requestKey) {
        if (!this.visible(note, dir)) throw Error('Request already owns a note in another scope');
        return id;
      }
    }
  }

  save(params: Params, session: Session, options: { author?: 'agent' | 'human' } = {}) {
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
        projectRoot: this.identity.projectRoot, vcs: revision(this.identity.projectRoot),
        fileStamps: files.map(path => stamp(path, this.counters)) };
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
      const authorship = provenance(options.author ?? 'agent', session);
      if (scope === 'global') authorship.evidence = [];
      this.emit(dir, { id: created, scope, noteKind, title, body, files, tags: params.tags ?? [],
        supersedes, requestKey, provenance: authorship, status: 'active', createdAt: now, updatedAt: now, anchor });
      return created;
    },false,scope==='global'?this.stores():[this.identity.root]);
    return this.read({ id });
  }

  publicationPreview(id: string) {
    const found = this.locate(id);
    if (!found) throw Error('Note not found: ' + id);
    const { note } = found;
    return { target: 'global' as const, sourceId: id, noteKind: note.noteKind,
      title: note.title, tags: note.tags, body: note.body };
  }

  /** Publish an independent global copy. The source and all of its local relationships stay untouched. */
  publish(id: string, request?: string) {
    const found = this.locate(id);
    if (!found) throw Error('Note not found: ' + id);
    const source = found.note;
    if (source.scope === 'global') throw Error('Note is already global: ' + id);
    // The source version identifies a default intent; an explicit request can additionally namespace it.
    const requestKey = digest(JSON.stringify(['publish', this.identity.realm, id, source.updatedAt, request ?? '']));
    const shared = this.write(() => {
      const owned = this.findRequest(requestKey);
      if (owned) return owned;
      let created: string;
      do { created = 'rec_' + randomBytes(4).toString('hex'); }
      while (this.stores().some(store => existsSync(file(store, created)) || existsSync(file(store, created) + '.purged')));
      const now = new Date().toISOString();
      const authorship = { ...(source.provenance ?? unknownProvenance()), evidence: [] };
      this.emit(this.identity.global, {
        ...source, id: created, scope: 'global', files: [], supersedes: [], requestKey,
        provenance: authorship, anchor: { sessionId: null, leafEntryId: null, cwd: null, projectRoot: null, vcs: null, fileStamps: [] },
        createdAt: now, updatedAt: now,
      });
      return created;
    }, false, [this.identity.global]);
    return this.read({ id: shared });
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
          if (scope === 'global') throw Error('Global sharing requires the reviewed publish operation');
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
          this.touchedIn(dir).add(id);
          flushDirectory(join(dir, 'notes'));
          return { id, purged: true as const };
        }
        default: throw Error('Unknown note action');
      }
      // A lifecycle change must not take a note out of the index. The file stays on disk and
      // /record edit can still repair the relation, so fail before the Markdown is rewritten.
      const problem = this.relationProblem(dir, note);
      if (problem) throw Error('Cannot index note ' + id + ': ' + problem);
      this.emit(target, { ...note, updatedAt: new Date().toISOString() });
      if (target !== dir) {
        unlinkSync(file(dir, id));
        this.touchedIn(dir).add(id);
        flushDirectory(join(dir, 'notes'));
      }
    },false,writesGlobal?this.stores():[this.identity.root]);
    return result ?? this.read({ id });
  }
}
