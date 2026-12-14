// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  idPattern, kinds, scopes, statuses,
  type Meta, type Note, type NoteMetrics, type Provenance,
} from '../domain/note.ts';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
export const notePath = (dir: string, id: string) => join(dir, 'notes', id + '.md');
export const metadata = ({ body: _body, ...meta }: Note) => meta;

/** A malformed source is local to one ID and must not abort reconciliation of its neighbours. */
export class CorruptNote extends Error {
  readonly id: string;
  constructor(id: string, reason: string) {
    super('Invalid note source: ' + reason);
    this.name = 'CorruptNote';
    this.id = id;
  }
}

function validProvenance(value: unknown): boolean {
  if (value === undefined) return true;
  if (value === null || typeof value !== 'object') return false;
  const item = value as Partial<Provenance>;
  return ['agent', 'human', 'unknown'].includes(item.author ?? '') &&
    ['human', 'none', 'unknown'].includes(item.approvedBy ?? '') && Array.isArray(item.evidence) &&
    item.evidence.every(evidence => evidence !== null && typeof evidence === 'object' &&
      typeof evidence.sessionId === 'string' && typeof evidence.entryId === 'string');
}

/** Validate every closed field and every relation before SQLite sees the record. */
function isNote(meta: Partial<Meta>): meta is Meta {
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string');
  const anchor = meta.anchor;
  const stamps = anchor?.fileStamps;
  const validStamp = (value: unknown) => {
    if (value === null || typeof value !== 'object') return false;
    const stamp = value as Partial<Meta['anchor']['fileStamps'][number]>;
    const nullableNumber = (n: unknown) => n === null || typeof n === 'number' && Number.isFinite(n);
    return typeof stamp.path === 'string' && nullableNumber(stamp.size) && nullableNumber(stamp.mtimeMs) &&
      (stamp.sha256Prefix === null || typeof stamp.sha256Prefix === 'string' && /^[a-f0-9]{16}$/.test(stamp.sha256Prefix));
  };
  return typeof meta.id === 'string' && idPattern.test(meta.id) &&
    kinds.includes(meta.noteKind as Meta['noteKind']) && scopes.includes(meta.scope as Meta['scope']) &&
    statuses.includes(meta.status as Meta['status']) && typeof meta.title === 'string' && Boolean(meta.title.trim()) &&
    typeof meta.createdAt === 'string' && Number.isFinite(Date.parse(meta.createdAt)) &&
    typeof meta.updatedAt === 'string' && Number.isFinite(Date.parse(meta.updatedAt)) &&
    strings(meta.files) && strings(meta.tags) && strings(meta.supersedes) &&
    meta.supersedes.every(id => idPattern.test(id) && id !== meta.id) &&
    new Set(meta.supersedes).size === meta.supersedes.length &&
    (meta.requestKey === undefined || typeof meta.requestKey === 'string') && validProvenance(meta.provenance) &&
    typeof anchor === 'object' && anchor !== null &&
    (anchor.sessionId === null || typeof anchor.sessionId === 'string') &&
    (anchor.leafEntryId === null || typeof anchor.leafEntryId === 'string') &&
    (anchor.cwd === null || typeof anchor.cwd === 'string') &&
    (anchor.projectRoot === null || typeof anchor.projectRoot === 'string') &&
    (anchor.vcs === null || typeof anchor.vcs === 'object' && ['jj', 'git'].includes(anchor.vcs.kind) &&
      typeof anchor.vcs.revision === 'string') && Array.isArray(stamps) && stamps.every(validStamp);
}

export function parseNoteSource(contents: string, id: string): Note {
  const header = /^---\r?\n([^\r\n]+)\r?\n---\r?\n\r?\n/.exec(contents);
  if (!header) throw Error('Invalid note metadata: ' + id);
  const meta = JSON.parse(header[1]) as Partial<Meta> | null;
  if (meta?.id !== id) throw Error('Note id does not match filename: ' + id);
  if (!isNote(meta)) throw Error('Invalid note metadata: ' + id);
  return { ...meta, body: contents.slice(header[0].length) };
}

export function noteSource(note: Note) {
  return '---\n' + JSON.stringify(metadata(note)) + '\n---\n\n' + note.body;
}

export function readNoteFile(dir: string, id: string): Note | undefined {
  if (!idPattern.test(id)) throw Error('Invalid note id');
  const path = notePath(dir, id);
  try { if (!lstatSync(join(dir, 'notes')).isDirectory()) throw Error('Invalid notes directory'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  try { if (!lstatSync(path).isFile()) throw new CorruptNote(id, path + ' (not a regular file)'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  let contents: string;
  try { contents = readFileSync(path, 'utf8'); }
  catch (error) { if (missing(error)) return undefined; throw error; }
  try { return parseNoteSource(contents, id); }
  catch (error) {
    throw new CorruptNote(id, path + ' (' + (error instanceof Error ? error.message : String(error)) + ')');
  }
}

export function scanNoteFile(dir: string, id: string): Note | undefined {
  try { return readNoteFile(dir, id); }
  catch (error) { if (error instanceof CorruptNote) return undefined; throw error; }
}

export function flushDirectory(dir: string) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** fsync the temporary file, atomically rename it, then fsync the containing directory. */
export function publishNote(dir: string, note: Note) {
  const folder = join(dir, 'notes');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw Error('Invalid notes directory');
  const temp = join(folder, '.tmp-' + randomBytes(12).toString('hex'));
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, noteSource(note)); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, notePath(dir, note.id));
    flushDirectory(folder);
  } finally { if (existsSync(temp)) unlinkSync(temp); }
}

export function noteIds(dir: string, metrics?: NoteMetrics) {
  const folder = join(dir, 'notes');
  if (!existsSync(folder)) return [];
  if (!lstatSync(folder).isDirectory()) throw Error('Invalid notes directory');
  const entries = readdirSync(folder, { withFileTypes: true });
  if (metrics) metrics.directoryEntries += entries.length;
  return entries.filter(entry => entry.isFile())
    .map(entry => entry.name.endsWith('.md') ? entry.name.slice(0, -3) : '')
    .filter(id => idPattern.test(id)).sort();
}
