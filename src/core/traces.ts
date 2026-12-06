// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { constants, existsSync, openSync, closeSync, fstatSync, readSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { TEXT_CAP, candidates, changeTermCounts, fit, migrateTermCounts, normalizePath, openIndex, resolveIdentity, tokenize, type Identity } from './storage.ts';

type Scope = 'project' | 'workspace' | 'global';
type Params = { query?: string; scope?: Scope; touchedPath?: string; since?: string | number;
  sessionId?: string; entryId?: string; before?: number; after?: number; limit?: number;
  offset?: number; nestedOffset?: number; toolOffset?: number };
type Manager = { getSessionFile(): string | undefined; getSessionId(): string;
  getHeader?(): { cwd?: string; parentSession?: string } | null; getEntries(): readonly unknown[]; getLeafId(): string | null | undefined };
type Header = { id: string; cwd: string; parentSession?: string };
type Touch = { path: string; operation: 'read' | 'write' | 'edit' };
type Trace = { role: string; text: string; goals: string[]; touches: Touch[]; incompleteNested: boolean;
  nestedCalls?: unknown; toolCalls?: Record<string,unknown>[]; toolCallId?: string;
  isError?: boolean; toolName?: string; fromId?: string; firstKeptEntryId?: string };
type Entry = { id: string; parentId: string | null; timestamp: number; target: string | null; omit: number | null;
  body?: string; touches?: Touch[]; tokens?: ReturnType<typeof tokenize> };
type Cursor = { inode: string; offset: number; mtime: number; scan_size: number; stamp: string; header: string };
const CHUNK = 64 * 1024, BATCH = 128, K = 512, PREVIEW = 240, PAGE = 4096;
// A focused entry returns text, nested calls, tool calls, goals and touches at once. The paged
// channels have a fixed ceiling; the evidence lists are trimmed to keep the entry inside this.
const ENTRY_CAP = 10000;
const schema = `
CREATE TABLE IF NOT EXISTS trace_session (
  session_id TEXT PRIMARY KEY, project_root TEXT NOT NULL, cwd TEXT NOT NULL,
  parent_session TEXT, leaf TEXT
);
CREATE TABLE IF NOT EXISTS trace_entry (
  rowid INTEGER PRIMARY KEY, session_id TEXT NOT NULL, entry_id TEXT NOT NULL,
  parent_id TEXT, timestamp INTEGER NOT NULL, target TEXT, omit INTEGER,
  body TEXT, chars TEXT, grams TEXT, active INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0, UNIQUE(session_id,entry_id)
);
CREATE INDEX IF NOT EXISTS trace_children ON trace_entry(session_id,parent_id,active,rowid);
CREATE INDEX IF NOT EXISTS trace_edits ON trace_entry(session_id,target,active,rowid) WHERE target IS NOT NULL;
CREATE TABLE IF NOT EXISTS entry_touch (
  trace_id INTEGER NOT NULL, path TEXT NOT NULL, operation TEXT NOT NULL,
  PRIMARY KEY(trace_id,path,operation)
);
CREATE INDEX IF NOT EXISTS trace_touch_path ON entry_touch(path,trace_id);
CREATE TABLE IF NOT EXISTS trace_purge(session_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS trace_tail (
  file TEXT PRIMARY KEY, inode TEXT NOT NULL, offset INTEGER NOT NULL, mtime REAL NOT NULL,
  scan_size INTEGER NOT NULL, stamp TEXT NOT NULL, header TEXT NOT NULL
);
`;
const fts = `
CREATE VIRTUAL TABLE IF NOT EXISTS trace_fts USING fts5(chars,grams,tokenize="unicode61 tokenchars '_'");
`;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}
function str(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }
function content(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.map(object).filter(block => block.type === 'text').map(block => str(block.text) ?? '').join('\n') : '';
}
function timestamp(value: unknown): number {
  return typeof value === 'number' && Math.abs(value) <= 8.64e15 ? Math.trunc(value) : Date.parse(str(value) ?? '');
}
function prepare(raw: unknown, cwd: string): Entry | undefined {
  const e = object(raw), id = str(e.id);
  if (!id) return;
  const msg = object(e.message);
  const entry: Entry = { id, parentId: str(e.parentId) ?? null,
    timestamp: timestamp(e.timestamp ?? msg.timestamp) || 0,
    target: e.type === 'context_edit' ? str(e.targetId) ?? null : null,
    omit: e.type === 'context_edit' ? Number(e.replacement === null) : null };
  const role = e.type === 'message' ? str(msg.role) : str(e.type);
  if (role !== 'user' && role !== 'assistant' && role !== 'toolResult' && role !== 'compaction' && role !== 'branch_summary') return entry;
  const trace: Trace = { role, text: content(msg.content ?? e.summary), goals: [], touches: [], incompleteNested: false };
  const touches = new Set<string>(), commands:string[] = [];
  function call(name: unknown, args: unknown) {
    if (name === 'bash' || name === 'shell_start') {
      trace.incompleteNested = true;
      const command=str(object(args).command);
      if(command) commands.push(command);
    }
    const { path, code } = object(args);
    if (name === 'codemode' && typeof code === 'string') {
      for (const match of code.matchAll(/^[\t ]*\/\/[\t ]*goal:[\t ]*([^\r\n]+)$/gm)) trace.goals.push(match[1].trim());
    }
    if ((name === 'read' || name === 'write' || name === 'edit') && typeof path === 'string' && path) {
      const normalized = normalizePath(cwd, path), key = JSON.stringify([name, normalized]);
      if (!touches.has(key)) trace.touches.push({ operation: name, path: normalized });
      touches.add(key);
    }
  }
  if (role === 'assistant' && Array.isArray(msg.content)) {
    const calls=msg.content.map(object).filter(block=>block.type==='toolCall');
    if(calls.length) trace.toolCalls=calls;
    for (const block of calls) call(block.name, block.arguments);
  }
  if (role === 'toolResult') {
    trace.toolName = str(msg.toolName);
    trace.toolCallId = str(msg.toolCallId);
    trace.isError = msg.isError === true;
    if (msg.toolName === 'bash') trace.incompleteNested = true;
    if (msg.nestedCalls != null) {
      trace.nestedCalls = msg.nestedCalls;
      const nested = object(msg.nestedCalls);
      trace.incompleteNested ||= nested.complete === false;
      if (Array.isArray(nested.calls)) for (const item of nested.calls.map(object)) {
        call(item.name, item.arguments);
        if (item.arguments == null && typeof item.argumentsBytes === 'number' && item.argumentsBytes > 0) trace.incompleteNested = true;
      }
    }
  }
  if (role === 'branch_summary') trace.fromId = str(e.fromId);
  if (role === 'compaction') trace.firstKeptEntryId = str(e.firstKeptEntryId);
  entry.body = JSON.stringify(trace);
  entry.touches = trace.touches;
  entry.tokens = tokenize([trace.text, ...trace.goals, ...commands, ...trace.touches.map(t => relative(cwd,t.path))].join('\n'));
  return entry;
}
function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const result = run(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function eligible(scope: Scope | undefined): boolean { return scope === undefined || scope === 'project' || scope === 'workspace'; }
function count(n: number | undefined, fallback: number, max: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : fallback;
}
function publish(db: DatabaseSync, identity: Identity, h: Header, entries: Entry[], leaf: string | null | undefined) {
  if (db.prepare('SELECT 1 FROM trace_purge WHERE session_id=?').get(h.id)) return 0;
  db.prepare('INSERT OR IGNORE INTO trace_session(session_id,project_root,cwd,parent_session) VALUES (?,?,?,?)')
    .run(h.id, identity.projectRoot, identity.cwd, h.parentSession ?? null);
  const insert = db.prepare(`INSERT OR IGNORE INTO trace_entry(session_id,entry_id,parent_id,timestamp,target,omit,body,chars,grams)
    VALUES(?,?,?,?,?,?,?,?,?) RETURNING rowid`);
  const touch = db.prepare('INSERT INTO entry_touch VALUES (?,?,?)');
  const index = db.prepare('INSERT INTO trace_fts(rowid,chars,grams) VALUES (?,?,?)');
  let added = 0;
  const inserted: Entry[] = [];
  for (const e of entries) {
    const row = insert.get(h.id,e.id,e.parentId,e.timestamp,e.target,e.omit,e.body ?? null,e.tokens?.chars ?? null,e.tokens?.grams ?? null);
    if (!row) continue;
    inserted.push(e);
    if (!e.tokens) continue;
    added++;
    for (const t of e.touches ?? []) touch.run(row.rowid,t.path,t.operation);
    index.run(row.rowid,e.tokens.chars,e.tokens.grams);
    changeTermCounts(db,'trace_fts',e.tokens,1);
  }
  if (leaf === undefined) return added;
  const oldLeaf=db.prepare('SELECT leaf FROM trace_session WHERE session_id=?').get(h.id)?.leaf ?? null;
  if (!inserted.length && oldLeaf===leaf) return added;
  db.prepare('UPDATE trace_session SET leaf=? WHERE session_id=?').run(leaf,h.id);
  const append=inserted.length>0 && inserted.at(-1)?.id===leaf &&
    inserted.every((e,i)=>e.parentId===(i===0?oldLeaf:inserted[i-1].id));
  const changed=append ? projectAppend(db,h.id,inserted) : projectBranch(db,h.id,leaf);
  const remove = db.prepare('DELETE FROM trace_fts WHERE rowid=?');
  for (const row of changed) {
    const tokens = { chars: String(row.chars), grams: String(row.grams) };
    if (row.hidden) {
      changeTermCounts(db,'trace_fts',tokens,-1);
      remove.run(row.rowid);
    } else {
      index.run(row.rowid,row.chars,row.grams);
      changeTermCounts(db,'trace_fts',tokens,1);
    }
  }
  return added;
}

function projectAppend(db:DatabaseSync,id:string,entries:Entry[]) {
  const active=db.prepare('UPDATE trace_entry SET active=1 WHERE session_id=? AND entry_id=?');
  const edits=new Map<string,number>();
  for (const e of entries) {
    active.run(id,e.id);
    if (e.target!==null && e.omit!==null) edits.set(e.target,e.omit);
  }
  const apply=db.prepare('UPDATE trace_entry SET hidden=? WHERE session_id=? AND entry_id=? AND body IS NOT NULL AND hidden!=? RETURNING rowid,hidden,chars,grams');
  return [...edits].flatMap(([target,omit])=>apply.all(omit,id,target,omit));
}

function projectBranch(db:DatabaseSync,id:string,leaf:string|null) {
  db.prepare(`WITH RECURSIVE lineage(id) AS (
      SELECT ? WHERE ? IS NOT NULL UNION SELECT e.parent_id FROM trace_entry e JOIN lineage l ON e.entry_id=l.id
      WHERE e.session_id=? AND e.parent_id IS NOT NULL
    ) UPDATE trace_entry SET active=entry_id IN (SELECT id FROM lineage)
    WHERE session_id=? AND active != (entry_id IN (SELECT id FROM lineage))`).run(leaf,leaf,id,id);
  return db.prepare(`WITH projection AS MATERIALIZED (
      SELECT e.rowid, COALESCE((SELECT edit.omit FROM trace_entry edit
        WHERE edit.session_id=e.session_id AND edit.target=e.entry_id AND edit.active=1
        ORDER BY edit.rowid DESC LIMIT 1),0) AS hidden
      FROM trace_entry e WHERE e.session_id=? AND e.body IS NOT NULL
    ) UPDATE trace_entry SET hidden=(SELECT p.hidden FROM projection p WHERE p.rowid=trace_entry.rowid)
    WHERE rowid IN (SELECT p.rowid FROM projection p JOIN trace_entry e ON p.rowid=e.rowid WHERE p.hidden!=e.hidden)
    RETURNING rowid,hidden,chars,grams`).all(id);
}
function page(value: string, offset: number, length: number) {
  const chunk = value.slice(offset,offset+length);
  return { chunk, nextOffset: offset + chunk.length < value.length ? offset + chunk.length : null };
}
function describe(row: Record<string, unknown>) {
  const trace = JSON.parse(String(row.body)) as Trace;
  const { text, nestedCalls, toolCalls, goals, touches, ...metadata } = trace;
  const base = { kind: 'trace' as const, sessionId: String(row.session_id), entryId: String(row.entry_id),
    parentId: row.parent_id, timestamp: new Date(Number(row.timestamp)).toISOString(),
    projectRoot: row.project_root, parentSession: row.parent_session, onActiveBranch: Boolean(row.active),
    ...metadata, goals: goals.slice(0,8).map(goal=>goal.slice(0,240)),
    touches: touches.slice(0,16).map(t=>({ ...t, path: t.path.slice(0,512) })),
    goalCount: goals.length, touchCount: touches.length,
  };
  return { base, text, nestedCalls, toolCalls, snippet: (goals[0] || text).slice(0,240) };
}
// A handle stays compact so a page of them fits the model text cap. One goal and three touched
// paths are enough to recognise an entry, and reading it by `entryId` returns the full evidence.
function searchHandle(row: Record<string, unknown>) {
  const { base, snippet } = describe(row);
  return { ...base, goals: base.goals.slice(0,1), touches: base.touches.slice(0,3), snippet };
}
type EntryView = ReturnType<typeof describe>['base'] & {
  focused: boolean; text: string; textNextOffset: number | null;
  nestedCalls?: unknown; nestedCallsChunk?: string; nestedCallsNextOffset: number | null;
  toolCalls?: Record<string, unknown>[]; toolCallsChunk?: string; toolCallsNextOffset: number | null;
};
// Goals and touches are the only unbounded part of a focused entry: drop them from the tail until
// the entry fits, and let `goalCount`/`touchCount` keep the total visible.
function trimEvidence(entry: EntryView): EntryView {
  while (JSON.stringify(entry).length > ENTRY_CAP && (entry.touches.length || entry.goals.length)) {
    if (entry.touches.length) entry.touches.pop();
    else entry.goals.pop();
  }
  return entry;
}
function readEntry(row: Record<string, unknown>, offset: number, nestedOffset: number, toolOffset: number, focused: boolean): EntryView {
  const { base, text, nestedCalls, toolCalls } = describe(row);
  const nested = nestedCalls === undefined ? '' : JSON.stringify(nestedCalls);
  const tools = toolCalls === undefined ? '' : JSON.stringify(toolCalls);
  // Context entries carry a preview only, so a window stays inside the host's text cap.
  // Reading one by its entryId delivers its full text, nested calls, and tool evidence.
  if (!focused) {
    const head = page(text,0,PREVIEW);
    // Counts travel with a context entry; goals and touches are evidence and belong to the focused read.
    return { ...base, goals: [], touches: [], focused, text: head.chunk, textNextOffset: head.nextOffset,
      nestedCallsNextOffset: nested ? 0 : null, toolCallsNextOffset: tools ? 0 : null };
  }
  const preview = page(text,offset,PAGE);
  const chunk = page(nested,nestedOffset,PAGE);
  const whole = nestedOffset === 0 && chunk.nextOffset === null;
  const evidence = page(tools,toolOffset,PAGE);
  const wholeCalls=toolOffset===0 && evidence.nextOffset===null;
  return trimEvidence({ ...base, focused, text: preview.chunk, textNextOffset: preview.nextOffset,
    nestedCalls: whole ? nestedCalls : undefined, nestedCallsChunk: whole ? undefined : chunk.chunk,
    nestedCallsNextOffset: chunk.nextOffset, toolCalls:wholeCalls?toolCalls:undefined,
    toolCallsChunk:wholeCalls?undefined:evidence.chunk,toolCallsNextOffset:evidence.nextOffset });
}

export class Traces {
  readonly identity: Identity;
  private live?: {key:string; count:number; last:unknown; leaf:string|null};
  constructor(identity: Identity) { this.identity = identity; }

  private write<T>(fn: (db: DatabaseSync) => T): T {
    const db = openIndex(this.identity.root);
    try { db.exec(schema + fts); migrateTermCounts(db,'trace_fts'); return fn(db); } finally { db.close(); }
  }
  private inspect<T>(fallback: T, fn: (db: DatabaseSync) => T): T {
    if (!existsSync(join(this.identity.root, 'index.sqlite'))) return fallback;
    const db = openIndex(this.identity.root,true);
    try {
      db.exec('BEGIN');
      return db.prepare("SELECT 1 FROM sqlite_master WHERE name='trace_entry'").get() ? fn(db) : fallback;
    } finally { db.close(); }
  }

  sync(manager: Manager): number {
    const file=manager.getSessionFile();
    if (!file) return 0;
    const header = manager.getHeader?.();
    const owner = header?.cwd === undefined ? this.identity : this.owner(header.cwd);
    if (!owner) return 0;
    const h = { id: manager.getSessionId(), cwd: owner.cwd, parentSession: header?.parentSession };
    const raw=manager.getEntries(), leaf=manager.getLeafId() ?? null;
    const key=JSON.stringify([file,h.id,h.cwd,owner.projectRoot]);
    const prior=this.live;
    const incremental=prior && prior.key===key && prior.count<=raw.length &&
      (prior.count===0 || object(raw[prior.count-1]).id===prior.last) &&
      existsSync(join(this.identity.root,'index.sqlite'));
    if (incremental && prior.count===raw.length && prior.leaf===leaf) return 0;
    const entries=(incremental?raw.slice(prior.count):raw).map(e=>prepare(e,h.cwd)).filter((e):e is Entry=>e!==undefined);
    const published=this.write(db=>transaction(db,()=>publish(db,owner,h,entries,leaf)));
    this.live={key,count:raw.length,last:object(raw.at(-1)).id,leaf};
    return published;
  }

  search(params: Params = {}) {
    const limit = count(params.limit,10,50);
    if (!eligible(params.scope) || !limit) return [];
    const since = params.since === undefined ? undefined : timestamp(params.since);
    if (since !== undefined && !Number.isFinite(since)) return [];
    const path = params.touchedPath === undefined ? undefined : normalizePath(this.identity.cwd,params.touchedPath);
    return this.inspect([], db => {
      const scores = candidates(db,'trace_fts',params.query ?? '',K);
      if (scores && !scores.size) return [];
      const filters = {
        $project: params.scope === 'workspace' ? null : this.identity.projectRoot,
        $session: params.sessionId ?? null, $entry: params.entryId ?? null, $since: since ?? null, $path: path ?? null,
      };
      const rows = scores ? db.prepare(`SELECT e.*,s.project_root,s.parent_session
        FROM json_each($rowids) j CROSS JOIN trace_entry e ON e.rowid=j.value
        JOIN trace_session s USING(session_id) WHERE e.hidden=0 AND e.body IS NOT NULL
        AND ($project IS NULL OR s.project_root=$project) AND ($session IS NULL OR e.session_id=$session)
        AND ($entry IS NULL OR e.entry_id=$entry) AND ($since IS NULL OR e.timestamp>=$since)
        AND ($path IS NULL OR EXISTS (SELECT 1 FROM entry_touch t WHERE t.trace_id=e.rowid AND t.path=$path))`)
        .all({ ...filters, $rowids: JSON.stringify([...scores.keys()]) })
        : db.prepare(`SELECT e.*,s.project_root,s.parent_session FROM trace_entry e
        JOIN trace_session s USING(session_id) WHERE e.hidden=0 AND e.body IS NOT NULL
        AND ($project IS NULL OR s.project_root=$project) AND ($session IS NULL OR e.session_id=$session)
        AND ($entry IS NULL OR e.entry_id=$entry) AND ($since IS NULL OR e.timestamp>=$since)
        AND ($path IS NULL OR e.rowid IN (SELECT trace_id FROM entry_touch WHERE path=$path))
        ORDER BY e.rowid DESC LIMIT $cap`).all({ ...filters, $cap: K });
      const rank = (row: typeof rows[number]) => scores?.get(Number(row.rowid)) ?? 0;
      rows.sort((a,b) => rank(b)-rank(a) || Number(b.active)-Number(a.active) || Number(b.timestamp)-Number(a.timestamp) || Number(b.rowid)-Number(a.rowid));
      const groups = new Map<string, ReturnType<typeof searchHandle>[]>();
      for (const row of rows) {
        const id = String(row.session_id);
        const group = groups.get(id);
        if (group) { if (group.length < 3) group.push(searchHandle(row)); }
        else if (groups.size < limit) groups.set(id,[searchHandle(row)]);
      }
      return [...groups.values()].map(hits => ({ ...hits[0], hits }));
    });
  }

  read(params: Params) {
    const missing = { sessionId: params.sessionId, entryId: params.entryId, found: false,
      parentSession: null as string | null, omittedEntries: 0, entries: [] as ReturnType<typeof readEntry>[] };
    if (!eligible(params.scope) || !params.sessionId) return missing;
    const id = params.sessionId;
    return this.inspect(missing, db => {
      const session = db.prepare('SELECT * FROM trace_session WHERE session_id=?').get(id);
      if (!session || (params.scope !== 'workspace' && session.project_root !== this.identity.projectRoot)) return missing;
      const lookup = db.prepare('SELECT * FROM trace_entry WHERE session_id=? AND entry_id=?');
      const focus = lookup.get(id,params.entryId ?? session.leaf ?? '');
      if (!focus || (params.entryId && (focus.hidden || focus.body === null))) return missing;
      const before = count(params.before,3,25), after = count(params.after,3,25), limit = count(params.limit,51,51);
      const previous = [], next = [];
      const seen = new Set([focus.entry_id]);
      let parent = focus.parent_id;
      while (typeof parent === 'string' && previous.length < before && !seen.has(parent)) {
        seen.add(parent);
        const row = lookup.get(id,parent);
        if (!row) break;
        if (!row.hidden && row.body !== null) previous.push(row);
        parent = row.parent_id;
      }
      const child = db.prepare(`SELECT * FROM trace_entry WHERE session_id=? AND parent_id=?
        AND (?=0 OR active=1) ORDER BY rowid DESC LIMIT 1`);
      let current = focus;
      while (next.length < after) {
        const row = child.get(id,current.entry_id,current.active);
        if (!row || seen.has(row.entry_id)) break;
        seen.add(row.entry_id);
        if (!row.hidden && row.body !== null) next.push(row);
        current = row;
      }
      const middle = focus.body !== null && !focus.hidden ? [focus] : [];
      // The focused entry leads the window so a truncated payload never hides what was asked for;
      // the remaining entries stay in nearest-first order on both sides of it.
      const context = [...previous,...next].slice(0,Math.max(0,limit-middle.length));
      const entries = [...middle,...context].map(row =>
        readEntry({ ...row, project_root: session.project_root, parent_session: session.parent_session },
          count(params.offset,0,Number.MAX_SAFE_INTEGER), count(params.nestedOffset,0,Number.MAX_SAFE_INTEGER),
          count(params.toolOffset,0,Number.MAX_SAFE_INTEGER), row.entry_id === focus.entry_id));
      // The window is bounded by text, not only by entry count: the focused entry leads the window,
      // so the prefix is kept and `omittedEntries` reports what the cap pushed out.
      const kept = fit(entries, list => list, TEXT_CAP - 1200);
      return { sessionId: id, entryId: String(focus.entry_id), found: true, parentSession: str(session.parent_session) ?? null,
        omittedEntries: entries.length - kept.length, entries: kept };
    });
  }

  stats(): { sessions: number; traces: number } {
    return this.inspect({ sessions: 0, traces: 0 }, db => {
      const row = db.prepare(`SELECT count(DISTINCT session_id) AS sessions, count(*) AS traces
        FROM trace_entry WHERE body IS NOT NULL AND hidden=0`).get();
      return { sessions: Number(row?.sessions), traces: Number(row?.traces) };
    });
  }

  // Connections are scoped to individual operations.
  close(): void { this.live=undefined; }

  // The extension owns human confirmation. A tombstone prevents upstream replay from resurrecting purged data.
  purge(sessionId: string, scope?: Scope): number {
    if (!eligible(scope) || !existsSync(join(this.identity.root,'index.sqlite'))) return 0;
    return this.write(db => transaction(db, () => {
      const session = db.prepare('SELECT project_root FROM trace_session WHERE session_id=?').get(sessionId);
      if (!session || (scope !== 'workspace' && session.project_root !== this.identity.projectRoot)) return 0;
      db.prepare('INSERT OR IGNORE INTO trace_purge VALUES (?)').run(sessionId);
      const rows = db.prepare('SELECT chars,grams FROM trace_entry WHERE session_id=? AND body IS NOT NULL AND hidden=0');
      for (const row of rows.iterate(sessionId)) changeTermCounts(db,'trace_fts',{ chars: String(row.chars), grams: String(row.grams) },-1);
      db.prepare('DELETE FROM trace_fts WHERE rowid IN (SELECT rowid FROM trace_entry WHERE session_id=?)').run(sessionId);
      db.prepare('DELETE FROM entry_touch WHERE trace_id IN (SELECT rowid FROM trace_entry WHERE session_id=?)').run(sessionId);
      const removed = db.prepare('SELECT count(*) AS n FROM trace_entry WHERE session_id=? AND body IS NOT NULL').get(sessionId);
      db.prepare('DELETE FROM trace_entry WHERE session_id=?').run(sessionId);
      db.prepare('DELETE FROM trace_session WHERE session_id=?').run(sessionId);
      return Number(removed?.n ?? 0);
    }));
  }

  rebuild(): void {
    this.write(db => transaction(db, () => {
      db.exec('DROP TABLE IF EXISTS trace_fts_vocab; DROP TABLE IF EXISTS trace_fts; DROP TABLE IF EXISTS trace_fts_terms;');
      db.exec(fts);
      db.exec('INSERT INTO trace_fts(rowid,chars,grams) SELECT rowid,chars,grams FROM trace_entry WHERE body IS NOT NULL AND hidden=0;');
      migrateTermCounts(db,'trace_fts');
    }));
  }

  private owner(cwd: string): Identity | undefined {
    if (!isAbsolute(cwd)) return;
    try {
      const identity = resolveIdentity(cwd,dirname(dirname(this.identity.root)));
      if (identity.realm === this.identity.realm && identity.root === this.identity.root) return identity;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async importHistory(sessionsDir: string, signal?: AbortSignal): Promise<number> {
    if (signal?.aborted) return 0;
    let added = 0;
    const dirs = [resolve(sessionsDir)];
    while (dirs.length && !signal?.aborted) {
      const dir = dirs.pop()!;
      let children;
      try { children = readdirSync(dir,{withFileTypes:true}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      for (const child of children) {
        if (signal?.aborted) break;
        const file = join(dir,child.name);
        if (child.isDirectory()) dirs.push(file);
        else if (child.isFile() && child.name.endsWith('.jsonl')) added += await this.tail(file,signal);
        await yieldLoop();
      }
    }
    return added;
  }

  private async tail(file: string, signal?: AbortSignal): Promise<number> {
    let fd;
    try { fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if (['ENOENT','ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return 0; throw error; }
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return 0;
      const inode = `${stat.dev}:${stat.ino}`;
      const cursor = (db: DatabaseSync) => db.prepare('SELECT inode,offset,mtime,scan_size,stamp,header FROM trace_tail WHERE file=?').get(file) as Cursor | undefined;
      let expected = this.inspect<Cursor | undefined>(undefined,cursor);
      if (expected?.inode === inode && stat.size === expected.scan_size && stat.mtimeMs === expected.mtime) return 0;
      // Catch same-inode truncation/regrowth while only sampling committed bytes.
      const stamp = (end: number) => {
        const sample = Buffer.allocUnsafe(Math.min(end,1024));
        const hash = createHash('sha256');
        for (const position of new Set([0,end-sample.length])) {
          hash.update(sample.subarray(0,readSync(fd,sample,0,sample.length,position)));
        }
        return hash.digest('hex');
      };
      let offset = expected?.inode === inode && stat.size >= expected.offset && stamp(expected.offset) === expected.stamp ? expected.offset : 0;
      let header: Header | undefined, identity: Identity | undefined;
      const setHeader = (raw: unknown) => {
        const h = object(raw), cwd = str(h.cwd), id = str(h.id);
        if (h.type !== 'session' || !id || !cwd || !isAbsolute(cwd)) return false;
        identity = this.owner(cwd);
        if (!identity) return false;
        header = { id,cwd,parentSession:str(h.parentSession) };
        return true;
      };
      if (offset && expected && !setHeader({ ...JSON.parse(expected.header), type: 'session' })) return 0;
      let entries: Entry[] = [], added = 0, last = offset, committed = offset;
      const flush = (scan_size: number) => {
        if (!header || !identity || signal?.aborted) return false;
        const h = header, owner = identity;
        const next = { inode, offset:last, mtime:stat.mtimeMs, scan_size, stamp:stamp(last), header:JSON.stringify(h) };
        const result = this.write(db => transaction(db, () => {
          if (JSON.stringify(cursor(db)) !== JSON.stringify(expected)) return undefined;
          // Pi reconstructs the leaf from the last persisted entry. A duplicate endpoint
          // does not prove the live manager moved its leaf back to that entry.
          const newest = entries.at(-1)?.id;
          const isNew = newest !== undefined && !db.prepare('SELECT 1 FROM trace_entry WHERE session_id=? AND entry_id=?').get(h.id,newest);
          const n = publish(db,owner,h,entries,isNew ? newest : undefined);
          db.prepare('INSERT OR REPLACE INTO trace_tail(file,inode,offset,mtime,scan_size,stamp,header) VALUES (?,?,?,?,?,?,?)')
            .run(file,next.inode,next.offset,next.mtime,next.scan_size,next.stamp,next.header);
          return n;
        }));
        if (result === undefined) return false;
        expected = next; added += result; entries = []; committed = last;
        return true;
      };
      const chunk = Buffer.allocUnsafe(CHUNK);
      let parts: Buffer[] = [];
      while (offset < stat.size && !signal?.aborted) {
        const n = readSync(fd,chunk,0,Math.min(CHUNK,stat.size-offset),offset);
        if (!n) break;
        let start = 0;
        while (start < n && !signal?.aborted) {
          const end = chunk.subarray(0,n).indexOf(10,start);
          if (end === -1) { parts.push(Buffer.from(chunk.subarray(start,n))); break; }
          const tail = chunk.subarray(start,end);
          const line = (parts.length ? Buffer.concat([...parts,tail]) : tail).toString('utf8');
          parts = []; start = end+1; last = offset+start;
          let raw: unknown;
          try { raw = JSON.parse(line); } catch { if (!header) return added; continue; }
          if (!header) { if (!setHeader(raw)) return added; }
          else {
            const entry = prepare(raw,identity!.cwd);
            if (entry) entries.push(entry);
          }
          if (entries.length === BATCH || last - committed >= 4*CHUNK) {
            if (!flush(-1)) return added;
            await yieldLoop();
          }
        }
        offset += n;
        await yieldLoop();
      }
      if (header && !signal?.aborted) flush(offset === stat.size ? stat.size : -1);
      return added;
    } finally { closeSync(fd); }
  }
}
