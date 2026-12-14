// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Anchor, Provenance, Session } from '../domain/note.ts';

export function revision(root: string): Anchor['vcs'] {
  const commands = [
    ['jj', ['log', '-r', '@', '--no-graph', '-T', 'commit_id']],
    ['git', ['rev-parse', 'HEAD']],
  ] as const;
  for (const [kind, args] of commands) {
    if (!existsSync(join(root, '.' + kind))) continue;
    try {
      return { kind, revision: execFileSync(kind, [...args], {
        cwd: root, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() };
    } catch { /* A missing executable or unborn repository has no revision. */ }
  }
  return null;
}

export function provenance(author: 'agent' | 'human', session: Session): Provenance {
  return {
    author, approvedBy: author === 'human' ? 'human' : 'none',
    evidence: session.leafEntryId ? [{ sessionId: session.sessionId, entryId: session.leafEntryId }] : [],
  };
}

export const unknownProvenance = (): Provenance => ({ author: 'unknown', approvedBy: 'unknown', evidence: [] });
