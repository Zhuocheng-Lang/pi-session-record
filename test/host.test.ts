// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

for (const ephemeral of [true,false]) test('Pi RPC smoke ('+(ephemeral?'no-session':'persistent')+')',t=>{
  const tmp=mkdtempSync(join(tmpdir(),'pi-session-record-host-'));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const repo=join(tmp,'project'), agent=join(tmp,'agent'), session=join(tmp,'session.jsonl');
  mkdirSync(repo); mkdirSync(agent);
  const timestamp=new Date().toISOString();
  writeFileSync(session,[{type:'session',version:3,id:'92910d9c-3451-4b22-9efc-3b777e29fda1',timestamp,cwd:repo},
    {type:'message',id:'abcd1234',parentId:null,timestamp,message:{role:'user',content:'烟雾 cachePath',timestamp:Date.parse(timestamp)}}].map(e=>JSON.stringify(e)).join('\n')+'\n');
  const extension=fileURLToPath(new URL('./fixtures/host-check.ts',import.meta.url));
  const child=spawnSync('pi',['--offline','--no-extensions','--no-mcp','--no-skills','--no-context-files','--no-approve','--mode','rpc','-e',extension,
    ...(ephemeral?['--no-session']:['--session',session])],{cwd:repo,env:{...process.env,PI_CODING_AGENT_DIR:agent},input:'{"id":"commands","type":"get_commands"}\n',encoding:'utf8',timeout:15000});
  if ((child.error as NodeJS.ErrnoException|undefined)?.code==='ENOENT') {t.skip('Pi CLI not installed');return;}
  assert.equal(child.status,0,child.stderr||String(child.error));
  assert.match(child.stderr,/SESSION_RECORD_SMOKE_OK/);
  assert.match(child.stdout,/"name":"record"/);
});
