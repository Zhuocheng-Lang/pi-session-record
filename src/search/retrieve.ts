// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import type { DatabaseSync } from 'node:sqlite';
import { tableName } from '../storage/sqlite.ts';
import { distinct, tokenize } from './tokenize.ts';

type Terms = ReturnType<typeof tokenize>;
export type QueryToken = { column: keyof Terms; term: string };
export type CandidateRow = Record<string, unknown> & { rowid: number | bigint; chars: unknown; grams: unknown };

export function queryTokens(query: string): QueryToken[] {
  return Object.entries(tokenize(query.slice(0, 2048))).flatMap(([column, value]) =>
    [...distinct(value)].map(term => ({ column: column as keyof Terms, term })));
}

function matchExpression(tokens: readonly QueryToken[]): string {
  return tokens.map(token => token.column + ':"' + token.term.replaceAll('"', '""') + '"').join(' OR ');
}

/** Match all query terms with OR semantics after applying the record store's eligibility predicates. */
export function matchingRows(db: DatabaseSync, table: string, query: string, options: {
  join?: string; select?: string; where?: string; params?: Record<string, string | number | null>;
} = {}): CandidateRow[] {
  table = tableName(table);
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const where = options.where ? ' AND (' + options.where + ')' : '';
  const select = options.select ? ',' + options.select : '';
  return db.prepare('SELECT ' + table + '.rowid AS rowid,' + table + '.chars AS chars,' + table + '.grams AS grams' + select +
    ' FROM ' + table + (options.join ? ' ' + options.join : '') + ' WHERE ' + table + ' MATCH $match' + where)
    .all({ ...options.params, $match: matchExpression(tokens) }) as CandidateRow[];
}

export function scoreCandidate(row: Pick<CandidateRow, 'chars' | 'grams'>, tokens: readonly QueryToken[]): number {
  const fields = { chars: distinct(String(row.chars)), grams: distinct(String(row.grams)) };
  let score = 0;
  for (const token of tokens) if (fields[token.column].has(token.term)) score += token.column === 'grams' ? 2 : 1;
  return score;
}

/** Unfiltered retrieval for ranking tests. Record stores always supply visibility predicates to matchingRows. */
export function candidates(db: DatabaseSync, table: string, query: string, limit: number): Map<number, number> | undefined {
  if (!query.trim()) return undefined;
  const tokens = queryTokens(query);
  const ranked = matchingRows(db, table, query).map(row => ({ row, score: scoreCandidate(row, tokens) }))
    .sort((a, b) => b.score - a.score || Number(b.row.rowid) - Number(a.row.rowid)).slice(0, limit);
  return new Map(ranked.map(({ row, score }) => [Number(row.rowid), score]));
}
