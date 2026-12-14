// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { TEXT_CAP, openIndex, resolveIdentity } from '../src/core/storage.ts';
import { Traces } from '../src/core/traces.ts';
import { Notes } from '../src/core/notes.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(),'session-trace-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const school = join(root,'school'), personal = join(root,'personal');
  const a = join(school,'a'), b = join(school,'b'), privateProject = join(personal,'a');
  const base = join(root,'records'), history = join(root,'jsonl','nested');
  for (const dir of [a,b,privateProject,base,history]) mkdirSync(dir,{recursive:true});
  writeFileSync(join(base,'config.json'),JSON.stringify({ realms:{ school,personal } }));
  const identity = resolveIdentity(a,base), traces = new Traces(identity);
  return { a,b,privateProject,base,history,identity,traces };
}
const msg = (id: string, parentId: string | null, role: string, content: unknown,
  extra: { toolName?: string; isError?: boolean; nestedCalls?: unknown } = {}) => ({
  type:'message', id,parentId, timestamp:'2026-03-02T00:00:00Z', message:{role,content,...extra},
});
const edit = (id: string, parentId: string, targetId: string, replacement: unknown) => ({type:'context_edit',id,parentId,targetId,replacement});
const lines = (...records: unknown[]) => records.map(x=>JSON.stringify(x)+'\n').join('');

test('live sync records branch-scoped projections and tool evidence once', t => {
  const { a,traces,identity } = fixture(t);
  const root = msg('u',null,'user','缓存索引 buildCache');
  const assistant = msg('a','u','assistant',[
    {type:'text',text:'active choice'},
    {type:'toolCall',name:'codemode',arguments:{code:'// @options: {}\r\n  // goal: repair snake_case\r\ntext(1)'}},
    {type:'toolCall',name:'read',arguments:{path:'./src/../direct.ts'}},
  ]);
  const tool = msg('t','a','toolResult','tool execution failed',{toolName:'codemode',isError:true,nestedCalls:{ complete:true,calls:[
    {name:'edit',arguments:{path:'./nested.ts'},status:'ok'},
    {name:'read',argumentsBytes:10000,status:'ok'},
  ] }});
  const other = msg('b','u','assistant','abandoned choice');
  const compaction = {type:'compaction',id:'c',parentId:'t',summary:'compacted history',firstKeptEntryId:'a'};
  const branch = {type:'branch_summary',id:'s',parentId:'c',summary:'branch evidence',fromId:'b'};
  const entries: unknown[] = [root,assistant,tool,other,compaction,branch];
  let file: string | undefined, leaf = 's';
  const manager = { getSessionFile:()=>file,getSessionId:()=> 'live',getLeafId:()=>leaf,
    getHeader:()=>({parentSession:'/host/previous.jsonl'}),getEntries:()=>entries };
  assert.equal(traces.sync(manager),0);
  assert.deepEqual(traces.search({}),[]);
  assert.equal(existsSync(identity.root),false);
  file = join(a,'live.jsonl');
  assert.equal(traces.sync(manager),6);
  assert.equal(traces.sync(manager),0);
  assert.deepEqual(traces.stats(),{sessions:1,traces:6});
  assert.equal(traces.search({query:'缓存'})[0].entryId,'u');
  assert.equal(traces.search({query:'cache'})[0].entryId,'u');
  assert.equal(traces.search({query:'snake_case'})[0].snippet,'repair snake_case');
  assert.equal(traces.search({query:'choice'})[0].entryId,'a');
  assert.equal(traces.search({query:'choice'})[0].hits[1].onActiveBranch,false);
  assert.equal(traces.search({touchedPath:'direct.ts'})[0].entryId,'a');
  assert.equal(traces.search({touchedPath:'nested.ts'})[0].incompleteNested,true);
  assert.deepEqual(traces.search({query:'failed',since:'2027-01-01'}),[]);
  assert.deepEqual(traces.search({query:'failed',scope:'global'}),[]);
  const window = traces.read({sessionId:'live',entryId:'a',before:1,after:3});
  assert.equal(window.parentSession,'/host/previous.jsonl');
  assert.deepEqual(window.entries.map(x=>x.entryId),['a','u','t','c','s']);
  assert.deepEqual(window.entries.map(x=>x.focused),[true,false,false,false,false]);
  assert.equal(window.entries[2].isError,true);
  assert.equal(window.entries[2].nestedCalls,undefined);
  assert.equal(window.entries[2].nestedCallsNextOffset,0);
  assert.deepEqual(traces.read({sessionId:'live',entryId:'t'}).entries[0].nestedCalls,tool.message.nestedCalls);
  assert.equal(window.entries[3].firstKeptEntryId,'a');
  assert.equal(window.entries[4].fromId,'b');
  entries.push(edit('hide','s','t',null)); leaf = 'hide';
  traces.sync(manager);
  assert.equal(traces.read({sessionId:'live',entryId:'t'}).found,false);
  assert.deepEqual(traces.search({query:'failed'}),[]);
  assert.deepEqual(traces.search({touchedPath:'nested.ts'}),[]);
  assert.deepEqual(traces.read({sessionId:'live',entryId:'a',before:0,after:3}).entries.map(x=>x.entryId),['a','c','s']);
  traces.rebuild();
  assert.deepEqual(traces.search({query:'failed'}),[]);
  entries.push(edit('replace','hide','t',{content:[{type:'text',text:'replacement'}]})); leaf = 'replace';
  traces.sync(manager);
  assert.equal(traces.search({query:'failed'})[0].entryId,'t');
  leaf = 'b'; traces.sync(manager);
  assert.equal(traces.search({query:'choice'})[0].entryId,'b');
  assert.deepEqual(traces.read({sessionId:'live',entryId:'u',before:0,after:3}).entries.map(x=>x.entryId),['u','b']);
  assert.deepEqual(traces.read({sessionId:'live',entryId:'t',before:1,after:1,limit:1}).entries.map(x=>x.entryId),['t']);
  assert.equal(traces.purge('live','global'),0);
  assert.equal(traces.purge('live'),6);
  assert.equal(traces.sync(manager),0);
  traces.rebuild();
  assert.deepEqual(traces.search({query:'缓存'}),[]);
  assert.deepEqual(traces.stats(),{sessions:0,traces:0});
});

test('live headers determine realm ownership and large evidence can be paged', t => {
  const { a,b,privateProject,identity,traces } = fixture(t);
  const source = '原始内容'.repeat(1600);
  const nestedCalls = {complete:true,calls:[{name:'bash',arguments:{command:'echo '+ 'x'.repeat(6000)},status:'ok'}]};
  const entries = [msg('a',null,'assistant',[{type:'toolCall',name:'bash',arguments:{command:'echo ok'}}]),
    msg('b','a','toolResult',source,{nestedCalls}),
    msg('c','b','toolResult','opaque result',{toolName:'bash',nestedCalls:{complete:true,calls:[]}}),
    msg('d','c','toolResult','dropped metadata',{nestedCalls:{complete:false,calls:[]}})];
  let cwd = privateProject;
  const manager = { getSessionFile:()=>join(a,'live.jsonl'),getSessionId:()=> 'live',getLeafId:()=> 'd',
    getHeader:()=>({cwd}),getEntries:()=>entries };
  assert.equal(traces.sync(manager),0);
  assert.equal(existsSync(identity.root),false);
  cwd = b;
  assert.equal(traces.sync(manager),4);
  assert.deepEqual(traces.search({}),[]);
  const scope = 'workspace' as const;
  const first = traces.read({sessionId:'live',entryId:'b',scope,before:1,after:2});
  assert.deepEqual(first.entries.map(e=>e.entryId),['b','a','c','d']);
  assert.ok(first.entries.every(e=>e.incompleteNested));
  const context=first.entries[1];
  assert.equal(context.focused,false);
  assert.equal(context.toolCalls,undefined);
  assert.equal(context.toolCallsNextOffset,0);
  assert.equal(context.text,'');
  assert.equal(context.textNextOffset,null);
  assert.deepEqual(traces.read({sessionId:'live',entryId:'a',scope,before:0,after:0}).entries[0].toolCalls,
    [{type:'toolCall',name:'bash',arguments:{command:'echo ok'}}]);
  assert.equal(traces.search({query:'echo ok',scope})[0].entryId,'a');
  const p = first.entries[0];
  assert.equal(p.textNextOffset,4096);
  assert.equal(p.nestedCallsNextOffset,4096);
  assert.equal(p.nestedCalls,undefined);
  const second = traces.read({sessionId:'live',entryId:'b',scope,before:0,after:0,
    offset:p.textNextOffset!,nestedOffset:p.nestedCallsNextOffset!}).entries[0];
  assert.equal(p.text!+second.text!,source);
  assert.deepEqual(JSON.parse(p.nestedCallsChunk!+second.nestedCallsChunk!),nestedCalls);
  assert.equal(second.textNextOffset,null);
  assert.equal(second.nestedCallsNextOffset,null);
});

test('a window leads with the focused entry and keeps context inside the model text cap', t => {
  const { a,traces } = fixture(t);
  const body='y'.repeat(4000);
  const entries=Array.from({length:9},(_,i)=>msg('e'+i,i?'e'+(i-1):null,i%2?'assistant':'user',body));
  const header={type:'session',id:'window',cwd:a};
  traces.sync({getSessionFile:()=>join(a,'window.jsonl'),getSessionId:()=>'window',getHeader:()=>header,
    getEntries:()=>entries,getLeafId:()=>'e8'});
  const window=traces.read({sessionId:'window',entryId:'e4'});
  assert.deepEqual(window.entries.map(e=>e.entryId),['e4','e3','e2','e1','e5','e6','e7']);
  assert.equal(window.entries[0].focused,true);
  assert.equal(window.entries[0].text,body);
  assert.ok(window.entries.slice(1).every(e=>!e.focused && e.text!.length===240 && e.textNextOffset===240));
  assert.ok(JSON.stringify(window).length < 12000);
  assert.equal(traces.read({sessionId:'window',entryId:'e0',offset:240,before:0,after:0}).entries[0].text,body.slice(240));
});

test('history tails committed bytes, resolves identity, and isolates projects and realms', async t => {
  const { a,b,privateProject,base,history,identity,traces } = fixture(t);
  const path = join(history,'other.jsonl'), foreign = join(history,'private.jsonl');
  const h = {type:'session',id:'history',cwd:b,parentSession:'/host/source.jsonl'};
  const u = msg('u',null,'user','workspaceTopic');
  const reply = lines(msg('x','u','assistant','tail_追加'));
  const bytes = Buffer.from(reply), split = bytes.indexOf(Buffer.from('追加')) + 1;
  writeFileSync(path,Buffer.concat([Buffer.from(lines(h,u)),bytes.subarray(0,split)]));
  writeFileSync(foreign,lines({type:'session',id:'private',cwd:privateProject},msg('p',null,'user','secret')));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(await traces.importHistory(history),0);
  assert.equal(existsSync(resolveIdentity(privateProject,base).root),false);
  assert.deepEqual(traces.search({query:'secret',scope:'workspace'}),[]);
  assert.deepEqual(traces.search({query:'workspaceTopic'}),[]);
  assert.equal(traces.read({sessionId:'history'}).found,false);
  assert.equal(traces.read({sessionId:'history',scope:'workspace'}).entries[0].entryId,'u');
  appendFileSync(path,bytes.subarray(split));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(traces.search({query:'追加',scope:'workspace'})[0].entryId,'x');
  assert.equal(traces.read({sessionId:'history',scope:'workspace'}).parentSession,'/host/source.jsonl');
  const db = openIndex(identity.root,true);
  try {
    assert.equal(db.prepare('SELECT offset FROM trace_tail WHERE file=?').get(path)?.offset,Buffer.byteLength(lines(h,u)+reply));
    assert.equal(db.prepare('SELECT count(*) AS n FROM trace_tail').get()?.n,1);
  } finally { db.close(); }
  renameSync(path,path+'.old');
  writeFileSync(path,lines({type:'session',id:'rotated',cwd:a},msg('y',null,'user','rotation')));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(traces.search({query:'rotation'})[0].sessionId,'rotated');
  writeFileSync(path,lines({type:'session',id:'short',cwd:a},msg('z',null,'user','short')));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(traces.search({query:'short'})[0].sessionId,'short');
  assert.equal(traces.purge('history'),0);
  assert.equal(traces.purge('history','workspace'),2);
  appendFileSync(path,lines(msg('new','z','assistant','new data')));
  writeFileSync(join(history,'replay.jsonl'),lines(h,u));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(traces.read({sessionId:'history',scope:'workspace'}).found,false);
});

test('historical replay never replaces a live leaf merely because a file is new', async t => {
  const { a,history,traces } = fixture(t);
  const entries = [msg('root',null,'user','opening'),msg('live','root','assistant','live'),
    msg('abandoned','root','assistant','abandoned')];
  const path = join(history,'tree.jsonl');
  const header = {type:'session',id:'tree',cwd:a};
  writeFileSync(path,lines(header,...entries));
  traces.sync({getSessionFile:()=>path,getSessionId:()=>header.id,getHeader:()=>header,
    getEntries:()=>entries,getLeafId:()=> 'live'});
  assert.equal(await traces.importHistory(history),0);
  assert.equal(traces.read({sessionId:header.id}).entryId,'live');
  const after = msg('continued','live','assistant','continuation');
  appendFileSync(path,lines(after));
  assert.equal(await traces.importHistory(history),1);
  assert.equal(traces.read({sessionId:header.id}).entryId,'continued');
});

test('historical batching yields, aborts, resumes, and tolerates concurrent importers', async t => {
  const { a,history,traces } = fixture(t);
  const path = join(history,'big.jsonl');
  const records = Array.from({length:320},(_,i)=>msg(String(i),i ? String(i-1) : null,'user','batch item'));
  writeFileSync(path,lines({type:'session',id:'batch',cwd:a},...records));
  const controller = new AbortController();
  const task = traces.importHistory(history,controller.signal);
  await yieldLoop(); controller.abort();
  const initial = await task;
  assert.ok(initial > 0 && initial < records.length);
  const counts = await Promise.all([traces.importHistory(history),traces.importHistory(history)]);
  assert.equal(initial + counts[0] + counts[1],records.length);
  assert.deepEqual(traces.stats(),{sessions:1,traces:320});
  assert.equal(traces.read({sessionId:'batch'}).entryId,'319');
  assert.equal(await traces.importHistory(history),0);
});

test('a window with heavy per-entry evidence stays inside the model text cap', t => {
  const { a,traces } = fixture(t);
  const goal='Repair the incremental tailer so a rotated session file keeps its committed cursor';
  const paths=Array.from({length:16},(_,i)=>join(a,'packages/session-record/src/core/deferred/layer','module-'+i+'.ts'));
  const entries=Array.from({length:12},(_,i)=>({type:'message',id:'d'+i,parentId:i?'d'+(i-1):null,timestamp:Date.now(),
    message:{role:'assistant',content:[{type:'text',text:'Worked on item '+i+'. '+'x'.repeat(200)},
      {type:'toolCall',name:'codemode',arguments:{code:'// goal: '+goal}},
      ...paths.map(path=>({type:'toolCall',name:'edit',arguments:{path}}))]}}));
  const header={type:'session',id:'dense',cwd:a};
  traces.sync({getSessionFile:()=>join(a,'dense.jsonl'),getSessionId:()=>'dense',getHeader:()=>header,
    getEntries:()=>entries,getLeafId:()=>'d11'});
  const window=traces.read({sessionId:'dense',entryId:'d6',before:15,after:15,limit:30});
  assert.ok(JSON.stringify(window).length<=TEXT_CAP);
  assert.equal(window.entries[0].focused,true);
  assert.ok(window.omittedEntries>0);
  assert.equal(window.entries.length+window.omittedEntries,12);
  // The focused entry keeps its evidence; context entries carry counts only.
  assert.equal(window.entries[0].goals.length,1);
  assert.equal(window.entries[0].touches.length,16);
  assert.ok(window.entries.slice(1).every(entry=>entry.goals.length===0&&entry.touches.length===0));
  assert.equal(window.entries[1].goalCount,1);
  assert.equal(window.entries[1].touchCount,16);
  // A search handle stays compact for the same reason.
  const [handle]=traces.search({query:'Worked'});
  assert.ok(handle.goals.length<=1);
  assert.ok(handle.hits.every(hit=>hit.touches.length<=3&&hit.goalCount===1&&hit.touchCount===16));
});


test('invisible projects cannot monopolize trace candidates', t => {
  const { a,b,traces } = fixture(t);
  const own = [msg('own',null,'user','cache')];
  traces.sync({getSessionFile:()=>join(a,'own.jsonl'),getSessionId:()=> 'own',getHeader:()=>({cwd:a}),
    getEntries:()=>own,getLeafId:()=> 'own'});
  const foreign = Array.from({length:513},(_,i)=>msg('e'+i,i?'e'+(i-1):null,'user','cache invisible '+i));
  traces.sync({getSessionFile:()=>join(b,'foreign.jsonl'),getSessionId:()=> 'foreign',getHeader:()=>({cwd:b}),
    getEntries:()=>foreign,getLeafId:()=> 'e512'});
  assert.deepEqual(traces.search({query:'cache'}).map(hit=>hit.sessionId),['own']);
});

test('a focused entry with maximal evidence is trimmed, and its counts stay truthful', t => {
  const { a,traces } = fixture(t);
  const goals=Array.from({length:8},(_,i)=>'// goal: goal '+i+' '+'g'.repeat(240)).join('\n');
  const paths=Array.from({length:16},(_,i)=>join(a,'d'.repeat(400),'file-'+i+'.ts'));
  const entry={type:'message',id:'big',parentId:null,timestamp:Date.now(),
    message:{role:'assistant',content:[{type:'text',text:'t'.repeat(9000)},
      {type:'toolCall',name:'codemode',arguments:{code:goals}},
      ...paths.map(path=>({type:'toolCall',name:'edit',arguments:{path}}))]}};
  traces.sync({getSessionFile:()=>join(a,'big.jsonl'),getSessionId:()=>'big',getHeader:()=>({type:'session',id:'big',cwd:a}),
    getEntries:()=>[entry],getLeafId:()=>'big'});
  const detail=traces.read({sessionId:'big',entryId:'big'});
  const [focused]=detail.entries;
  assert.ok(JSON.stringify(detail).length<=TEXT_CAP);
  assert.equal(focused.goals.length+focused.touches.length<24,true);
  assert.ok(focused.touches.length<16);
  // The totals stay visible after the lists are trimmed.
  assert.equal(focused.goalCount,8);
  assert.equal(focused.touchCount,16);
  assert.equal(focused.text.length,4096);
  assert.equal(focused.textNextOffset,4096);
});

test('rebuilding one index keeps the state the other one owns', async t => {
  const { a, history, identity, traces } = fixture(t);
  const notes = new Notes(identity);
  const session = { sessionId: 'shared', leafEntryId: 'u' };
  traces.sync({ getSessionFile: () => join(a, 'kept.jsonl'), getSessionId: () => 'kept',
    getHeader: () => ({ cwd: a }), getEntries: () => [msg('u', null, 'user', 'fixedToken'), msg('v', 'u', 'assistant', 'kept reply')],
    getLeafId: () => 'v' });
  traces.sync({ getSessionFile: () => join(a, 'gone.jsonl'), getSessionId: () => 'gone',
    getHeader: () => ({ cwd: a }), getEntries: () => [msg('p', null, 'user', 'purgedToken')], getLeafId: () => 'p' });
  assert.equal(traces.purge('gone'), 1);
  writeFileSync(join(history, 'cursor.jsonl'), lines({ type: 'session', id: 'cursor', cwd: a }, msg('c', null, 'user', 'cursorToken')));
  assert.equal(await traces.importHistory(history), 1);
  const note = notes.save({ noteKind: 'decision', title: 'shared store', body: 'noteToken' }, session);
  const state = () => {
    const db = openIndex(identity.root, true);
    try {
      return { tails: Number(db.prepare('SELECT count(*) AS n FROM trace_tail').get()?.n),
        purged: Number(db.prepare('SELECT count(*) AS n FROM trace_purge').get()?.n),
        notes: Number(db.prepare('SELECT count(*) AS n FROM note_meta').get()?.n) };
    } finally { db.close(); }
  };
  const before = state();
  assert.deepEqual(before, { tails: 1, purged: 1, notes: 1 });
  notes.rebuild();
  // Trace rows, the import cursor and the purge tombstone are not derived from Markdown.
  assert.deepEqual(state(), before);
  assert.deepEqual(traces.stats(), { sessions: 2, traces: 3 });
  assert.equal(await traces.importHistory(history), 0, 'the committed cursor still skips a finished file');
  assert.equal(traces.read({ sessionId: 'gone' }).found, false, 'the tombstone still blocks reimport');
  assert.deepEqual(notes.search({ query: 'noteToken' }).map(hit => hit.id), [note.id]);
  traces.rebuild();
  assert.deepEqual(state(), before);
  assert.deepEqual(notes.search({ query: 'noteToken' }).map(hit => hit.id), [note.id]);
  assert.equal(traces.search({ query: 'fixedToken' })[0].entryId, 'u');
});
