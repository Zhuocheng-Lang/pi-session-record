// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { Meta, NoteMetrics, Stamp } from '../domain/note.ts';

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function stamp(path: string, metrics?: NoteMetrics): Stamp {
  if (metrics) metrics.fileStats++;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { path, size: null, mtimeMs: null, sha256Prefix: null };
    const bytes = readFileSync(path);
    if (metrics) metrics.hashedBytes += bytes.byteLength;
    return { path, size: stat.size, mtimeMs: stat.mtimeMs,
      sha256Prefix: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
  } catch (error) {
    if (!missing(error)) throw error;
    return { path, size: null, mtimeMs: null, sha256Prefix: null };
  }
}

export function freshness(meta: Meta, metrics?: NoteMetrics) {
  const modifiedFiles: string[] = [], missingFiles: string[] = [];
  for (const before of meta.anchor.fileStamps) {
    const now = stamp(before.path, metrics);
    if (now.sha256Prefix === null) missingFiles.push(before.path);
    else if (now.sha256Prefix !== before.sha256Prefix) modifiedFiles.push(before.path);
  }
  let state: 'missing' | 'modified' | 'verified' | 'unanchored';
  if (missingFiles.length) state = 'missing';
  else if (modifiedFiles.length) state = 'modified';
  else state = meta.anchor.fileStamps.length ? 'verified' : 'unanchored';
  return { freshness: state, modifiedFiles, missingFiles };
}

export const uncheckedFreshness = () => ({
  freshness: 'unchecked' as const, modifiedFiles: [] as string[], missingFiles: [] as string[],
});
