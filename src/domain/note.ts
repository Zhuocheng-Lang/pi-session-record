// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

export const kinds = ['decision', 'gotcha', 'reference', 'handoff'] as const;
export const scopes = ['project', 'workspace', 'global'] as const;
export const statuses = ['active', 'resolved', 'archived', 'superseded'] as const;
export const idPattern = /^rec_[a-f0-9]{8}$/;

export type Scope = typeof scopes[number];
export type Status = typeof statuses[number];
export type NoteKind = typeof kinds[number];
export type Session = { sessionId: string; leafEntryId?: string | null };
export type Stamp = { path: string; size: number | null; mtimeMs: number | null; sha256Prefix: string | null };
export type Evidence = { sessionId: string; entryId: string };
export type Provenance = {
  author: 'agent' | 'human' | 'unknown';
  approvedBy: 'human' | 'none' | 'unknown';
  evidence: Evidence[];
};
export type Anchor = {
  sessionId: string | null; leafEntryId: string | null; cwd: string | null; projectRoot: string | null;
  vcs: { kind: 'jj' | 'git'; revision: string } | null; fileStamps: Stamp[];
};
export type Meta = {
  id: string; noteKind: NoteKind; title: string; files: string[]; tags: string[];
  scope: Scope; status: Status; createdAt: string; updatedAt: string; supersedes: string[];
  requestKey?: string; provenance?: Provenance; anchor: Anchor;
};
export type Note = Meta & { body: string };
export type NoteParams = {
  id?: string; query?: string; noteKind?: string; title?: string; body?: string;
  files?: string[]; tags?: string[]; scope?: string; status?: string; touchedPath?: string;
  since?: string | number; request?: string; supersedes?: string | string[]; action?: string;
  limit?: number; offset?: number; length?: number;
};
export type Broken = { id: string; reason: string };
export type NoteMetrics = {
  directoryEntries: number; fileStats: number; hashedBytes: number;
  writeTransactions: number; writeTransactionMs: number;
};
export const emptyNoteMetrics = (): NoteMetrics => ({
  directoryEntries: 0, fileStats: 0, hashedBytes: 0, writeTransactions: 0, writeTransactionMs: 0,
});
