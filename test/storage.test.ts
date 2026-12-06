// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveIdentity, openIndex, tokenize, candidates, migrateTermCounts, changeTermCounts } from '../src/core/storage.ts';

function temp(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(),'session-record-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  return tmp;
}
test('realpath, longest segment prefix, project markers and workspace fallback',t=>{
  const tmp=temp(t), school=join(tmp,'school'), privateDir=join(school,'private');
  const project=join(school,'work'), deep=join(project,'a','b'), nested=join(project,'a');
  for(const p of [privateDir,deep,join(tmp,'schoolish')]) mkdirSync(p,{recursive:true});
  symlinkSync(deep,join(tmp,'alias'));
  writeFileSync(join(tmp,'config.json'),JSON.stringify({realms:{school,private:privateDir}}));
  assert.equal(resolveIdentity(join(tmp,'alias'),tmp).projectRoot,project);
  assert.equal(resolveIdentity(privateDir,tmp).realm,'private');
  assert.equal(resolveIdentity(join(tmp,'schoolish'),tmp).realm,'default');
  writeFileSync(join(nested,'go.mod'),'module example');
  assert.equal(resolveIdentity(deep,tmp).projectRoot,nested);
  writeFileSync(join(tmp,'package.json'),'{}');
  assert.equal(resolveIdentity(privateDir,tmp).projectRoot,privateDir);
  mkdirSync(join(tmp,'realms','private'),{recursive:true});
  symlinkSync(join(tmp,'realms','private'),join(tmp,'realms','school'));
  assert.throws(()=>resolveIdentity(deep,tmp),/Invalid record storage directory/);
  assert.equal(resolveIdentity(privateDir,tmp).realm,'private');
});

test('WAL and private storage; distinct counts bound the FTS recall and rerank',t=>{
  const tmp=temp(t), dir=join(tmp,'realm'); const db=openIndex(dir);
  t.after(()=>db.close());
  assert.equal(statSync(dir).mode&0o777,0o700);
  assert.equal(statSync(join(dir,'index.sqlite')).mode&0o777,0o600);
  assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode,'wal');
  assert.equal(db.prepare('PRAGMA busy_timeout').get()?.timeout,5000);
  db.exec("CREATE VIRTUAL TABLE f USING fts5(chars,grams, tokenize = 'unicode61 tokenchars ''_''')");
  migrateTermCounts(db,'f');
  const insert=db.prepare('INSERT INTO f VALUES (?,?)');
  for(const s of ['缓存缓存','cache缓存 snake_case','缓存','cachePath']) {
    const terms=tokenize(s); insert.run(terms.chars,terms.grams); changeTermCounts(db,'f',terms,1);
  }
  assert.deepEqual([...candidates(db,'f','缓存 snake_case',1)!.keys()],[2]);
  assert.deepEqual([...candidates(db,'f','缓存',1)!.keys()],[3]);
  assert.deepEqual([...candidates(db,'f','path',1)!.keys()],[4]);
  assert.equal(db.prepare("SELECT doc FROM f_terms WHERE col='chars' AND term='缓'").get()?.doc,3);
  changeTermCounts(db,'f',tokenize('缓存'),-1);
  db.exec('DELETE FROM f WHERE rowid=3');
  const read=openIndex(dir,true);
  try {
    assert.throws(()=>read.exec('DELETE FROM f'));
    assert.deepEqual([...candidates(read,'f','缓存',1)!.keys()],[2]);
  } finally {read.close();}
});
