// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { existsSync, realpathSync, readFileSync, mkdirSync, chmodSync, openSync, closeSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

export type Identity = {cwd:string; realm:string; projectRoot:string; root:string; global:string};
export const agentDir = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');
/** Characters the host caps a tool's model-visible text at. */
export const TEXT_CAP = 12000;
const contains = (parent:string, child:string) => { const r = relative(parent, child); return r !== '..' && !r.startsWith('..'+sep) && !isAbsolute(r); };
const configError = (config:string, reason:string) => Error('Invalid session-record config at ' + config + ': ' + reason);
/** Read the realm map. A malformed file names itself instead of surfacing a bare JSON or type error. */
function realms(config:string): Record<string,string|string[]> {
  if (!existsSync(config)) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(config,'utf8')); }
  catch(error) { throw configError(config, error instanceof Error ? error.message : String(error)); }
  const value = (parsed as {realms?:unknown} | null)?.realms;
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw configError(config, '"realms" must map a realm name to a path or an array of paths');
  return value as Record<string,string|string[]>;
}
export function resolveIdentity(input:string, base = join(agentDir(), 'session-record')):Identity {
  base = resolve(base);
  const cwd = realpathSync(input), config = join(base, 'config.json');
  const configured = realms(config);
  let realm = 'default', boundary = '';
  for (const [name, paths] of Object.entries(configured)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw configError(config, 'invalid realm name: ' + name);
    for (const path of [paths].flat()) {
      if (typeof path !== 'string' || !isAbsolute(path)) throw configError(config, 'realm path must be absolute: ' + name);
      if (!existsSync(path)) continue;
      const prefix = realpathSync(path);
      if (contains(prefix,cwd) && prefix.length >= boundary.length) {
        if (prefix === boundary && name !== realm) throw configError(config, 'conflicting realm prefixes: ' + name);
        realm = name; boundary = prefix;
      }
    }
  }
  const markers = ['.jj','.git','package.json','pyproject.toml','Cargo.toml','go.mod','.pi/session-record.json'];
  let projectRoot = boundary ? join(boundary,relative(boundary,cwd).split(sep)[0]) : cwd;
  for (let at = cwd; !boundary || contains(boundary,at); at = dirname(at)) {
    if (markers.some(marker => existsSync(join(at,marker)))) { projectRoot = at; break; }
    if (at === dirname(at) || at === boundary) break;
  }
  const root = join(base,'realms',realm), global = join(base,'global');
  for (const directory of [base,join(base,'realms'),root,global]) {
    try { if (!lstatSync(directory).isDirectory()) throw Error('Invalid record storage directory: '+directory); }
    catch(error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return {cwd, realm, projectRoot, root, global};
}
export function normalizePath(cwd:string,p:string):string {
  let at = resolve(cwd,p); const tail:string[] = [];
  for (;;) {
    try { return join(realpathSync(at),...tail); } catch { const parent = dirname(at); if (parent === at) return resolve(cwd,p); tail.unshift(relative(parent,at)); at = parent; }
  }
}
export function openIndex(dir:string,readonly=false):DatabaseSync {
  const path = join(dir,'index.sqlite');
  if (readonly) {
    if (!lstatSync(dir).isDirectory() || !lstatSync(path).isFile()) throw Error('Invalid index path');
  } else {
    mkdirSync(dir,{recursive:true,mode:0o700});
    if (!lstatSync(dir).isDirectory()) throw Error('Invalid index directory');
    chmodSync(dir,0o700);
    if (!existsSync(path)) {
      try { closeSync(openSync(path,'ax',0o600)); }
      catch(error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    if (!lstatSync(path).isFile()) throw Error('Invalid index file');
    chmodSync(path,0o600);
  }
  const db = new DatabaseSync(path,{readOnly:readonly});
  // No table declares a foreign key, so only the busy timeout and the WAL are set.
  try { db.exec('PRAGMA busy_timeout=5000;'); if (!readonly) db.exec('PRAGMA journal_mode=WAL;'); return db; }
  catch (error) { db.close(); throw error; }
}
export function tokenize(s:string) {
  const chars:string[] = [], grams:string[] = [];
  for (const word of s.normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu) ?? []) {
    if (/^\p{Script=Han}/u.test(word)) {
      const letters = [...word]; chars.push(...letters);
      for(let i=1;i<letters.length;i++) grams.push(letters[i-1]+letters[i]);
    } else {
      grams.push(word.toLowerCase());
      chars.push(...word.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu,'$1 $2').replace(/([\p{Ll}\p{N}])(\p{Lu})/gu,'$1 $2').toLowerCase().split(/[ _]+/).filter(Boolean));
    }
  }
  return {chars:chars.join(' '),grams:grams.join(' ')};
}
type Terms = ReturnType<typeof tokenize>;
const distinct = (value:string) => new Set(value.split(' ').filter(Boolean));

/** Keep the longest prefix of `items` whose rendering stays inside a model text budget. */
export function fit<T>(items: readonly T[], render: (items: readonly T[]) => unknown, budget = TEXT_CAP - 400): T[] {
  let kept = items.length;
  while (kept > 1 && JSON.stringify(render(items.slice(0, kept))).length > budget) kept--;
  return items.slice(0, kept) as T[];
}
function tableName(table:string) {
  if (!/^\w+$/.test(table)) throw Error('Invalid FTS table');
  return table;
}
export function migrateTermCounts(db:DatabaseSync, table:string) {
  const counts = tableName(table)+'_terms';
  if (db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(counts)) return;
  db.exec('SAVEPOINT term_counts');
  try {
    const exists = db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(counts);
    if (!exists) {
      db.exec('CREATE TABLE '+counts+'(col TEXT, term TEXT, doc INTEGER NOT NULL, PRIMARY KEY(col,term)) WITHOUT ROWID');
      for (const row of db.prepare('SELECT chars,grams FROM '+table).iterate()) changeTermCounts(db,table,{chars:String(row.chars),grams:String(row.grams)},1);
    }
    db.exec('RELEASE term_counts');
  } catch(error) { db.exec('ROLLBACK TO term_counts; RELEASE term_counts'); throw error; }
}
export function changeTermCounts(db:DatabaseSync,table:string,terms:Terms,delta:1|-1) {
  const counts=tableName(table)+'_terms';
  const change=db.prepare('INSERT INTO '+counts+' VALUES (?,?,?) ON CONFLICT(col,term) DO UPDATE SET doc=doc+excluded.doc');
  const trim=delta<0 ? db.prepare('DELETE FROM '+counts+' WHERE col=? AND term=? AND doc<=0') : undefined;
  for (const [col,value] of Object.entries(terms)) for(const term of distinct(value)) { change.run(col,term,delta); trim?.run(col,term); }
}
export function candidates(db:DatabaseSync,table:string,query:string,K:number):Map<number,number>|undefined {
  if (!query.trim()) return undefined;
  if (!/^\w+$/.test(table)) throw Error('Invalid FTS table');
  const tokens = Object.entries(tokenize(query.slice(0,2048))).flatMap(([column,value]) => [...new Set(value.split(' ').filter(Boolean))].map(term=>({column,term,match:column+':"'+term+'"'})));
  const scores = new Map<number,number>();
  if (!tokens.length) return scores;
  const counts = table+'_terms';
  const frequency = db.prepare('SELECT doc FROM '+counts+' WHERE term=? AND col=?');
  const ranked = tokens.map(t=>({...t,n:Number(frequency.get(t.term,t.column)?.doc ?? 0)})).filter(t=>t.n).sort((a,b)=>a.n-b.n);
  if (!ranked.length) return scores;
  const rows = db.prepare('SELECT rowid FROM '+table+' WHERE '+table+' MATCH ? ORDER BY rowid DESC LIMIT ?').all(ranked[0].match,K);
  const matches = db.prepare('SELECT chars,grams FROM '+table+' WHERE rowid=?');
  for (const {rowid} of rows) {
    const row = matches.get(rowid);
    if (!row) continue;
    const fields = {chars:distinct(String(row.chars)),grams:distinct(String(row.grams))};
    let score = 0;
    for (const t of ranked) if(fields[t.column as keyof Terms].has(t.term)) score += t.column==='grams'?2:1;
    scores.set(Number(rowid),score);
  }
  return scores;
}
