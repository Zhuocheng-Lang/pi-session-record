// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { distinct, tokenize } from '../search/tokenize.ts';

type Terms = ReturnType<typeof tokenize>;

export function openIndex(dir: string, readonly = false): DatabaseSync {
  const path = join(dir, 'index.sqlite');
  if (readonly) {
    if (!lstatSync(dir).isDirectory() || !lstatSync(path).isFile()) throw Error('Invalid index path');
  } else {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) throw Error('Invalid index directory');
    chmodSync(dir, 0o700);
    if (!existsSync(path)) {
      try { closeSync(openSync(path, 'ax', 0o600)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    if (!lstatSync(path).isFile()) throw Error('Invalid index file');
    chmodSync(path, 0o600);
  }
  const db = new DatabaseSync(path, { readOnly: readonly });
  try {
    db.exec('PRAGMA busy_timeout=5000;');
    if (!readonly) db.exec('PRAGMA journal_mode=WAL;');
    return db;
  } catch (error) { db.close(); throw error; }
}

export function tableName(table: string) {
  if (!/^\w+$/.test(table)) throw Error('Invalid FTS table');
  return table;
}

export function migrateTermCounts(db: DatabaseSync, table: string) {
  const counts = tableName(table) + '_terms';
  if (db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(counts)) return;
  db.exec('SAVEPOINT term_counts');
  try {
    const exists = db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(counts);
    if (!exists) {
      db.exec('CREATE TABLE ' + counts + '(col TEXT, term TEXT, doc INTEGER NOT NULL, PRIMARY KEY(col,term)) WITHOUT ROWID');
      for (const row of db.prepare('SELECT chars,grams FROM ' + table).iterate()) {
        changeTermCounts(db, table, { chars: String(row.chars), grams: String(row.grams) }, 1);
      }
    }
    db.exec('RELEASE term_counts');
  } catch (error) { db.exec('ROLLBACK TO term_counts; RELEASE term_counts'); throw error; }
}

export function changeTermCounts(db: DatabaseSync, table: string, terms: Terms, delta: 1 | -1) {
  const counts = tableName(table) + '_terms';
  const change = db.prepare('INSERT INTO ' + counts +
    ' VALUES (?,?,?) ON CONFLICT(col,term) DO UPDATE SET doc=doc+excluded.doc');
  const trim = delta < 0 ? db.prepare('DELETE FROM ' + counts + ' WHERE col=? AND term=? AND doc<=0') : undefined;
  for (const [column, value] of Object.entries(terms)) {
    for (const term of distinct(value)) { change.run(column, term, delta); trim?.run(column, term); }
  }
}
