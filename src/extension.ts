// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema, type Static } from 'typebox';
import { Value } from 'typebox/value';
import { join } from 'node:path';
import { TEXT_CAP, resolveIdentity } from './core/storage.ts';
import { Notes } from './core/notes.ts';
import { Traces } from './core/traces.ts';

const id = Type.String({pattern:'^rec_[0-9a-f]{8}$'});
const short = Type.String({minLength:1,maxLength:1024});
const body = Type.String({minLength:1,maxLength:64000});
const kind = Type.Union([Type.Literal('decision'),Type.Literal('gotcha'),Type.Literal('reference'),Type.Literal('handoff')]);
const scope = Type.Union([Type.Literal('project'),Type.Literal('workspace'),Type.Literal('global')]);
const status = Type.Union([Type.Literal('active'),Type.Literal('resolved'),Type.Literal('archived'),Type.Literal('superseded'),Type.Literal('all')]);
const filters = {scope:Type.Optional(scope),limit:Type.Optional(Type.Integer({minimum:1,maximum:30}))};
const search = Type.Object({...filters,query:Type.Optional(Type.String({maxLength:1024})),noteKind:Type.Optional(kind),status:Type.Optional(status),touchedPath:Type.Optional(short),since:Type.Optional(short)});
const noteRead = Type.Object({id,offset:Type.Optional(Type.Integer({minimum:0})),limit:Type.Optional(Type.Integer({minimum:1,maximum:8000}))});
const offset = Type.Optional(Type.Integer({minimum:0,maximum:Number.MAX_SAFE_INTEGER}));
const traceRead = Type.Object({...filters,sessionId:short,entryId:Type.Optional(short),before:Type.Optional(Type.Integer({minimum:0,maximum:15})),after:Type.Optional(Type.Integer({minimum:0,maximum:15})),offset,nestedOffset:offset,toolOffset:offset});
const save = Type.Object({noteKind:kind,title:short,body,scope:Type.Optional(scope),files:Type.Optional(Type.Array(short,{maxItems:32})),tags:Type.Optional(Type.Array(short,{maxItems:32})),request:Type.Optional(short),supersedes:Type.Optional(Type.Union([id,Type.Array(id,{maxItems:32})]))});
const update = Type.Union([
  Type.Object({id,action:Type.Union([Type.Literal('resolve'),Type.Literal('archive'),Type.Literal('reopen'),Type.Literal('purge')])}),
  Type.Object({id,action:Type.Literal('promote'),scope:Type.Union([Type.Literal('workspace'),Type.Literal('global')])}),
  Type.Object({sessionId:short,action:Type.Literal('purge'),scope:Type.Optional(Type.Union([Type.Literal('project'),Type.Literal('workspace')]))}),
]);
const output = <T extends TSchema>(data:T) => Type.Union([Type.Object({ok:Type.Literal(true),data}),Type.Object({ok:Type.Literal(false),error:Type.String()})]);
const strings = Type.Array(Type.String());
const nullable = <T extends TSchema>(schema:T) => Type.Union([schema,Type.Null()]);
const noteFields = {
  kind:Type.Literal('note'), id, noteKind:kind, title:Type.String(), scope,
  status:Type.Union([Type.Literal('active'),Type.Literal('resolved'),Type.Literal('archived'),Type.Literal('superseded')]),
  createdAt:Type.String(),updatedAt:Type.String(),tags:strings,files:strings,supersedes:strings,supersededBy:strings,
  freshness:Type.Union([Type.Literal('verified'),Type.Literal('modified'),Type.Literal('missing'),Type.Literal('unanchored')]),
  modifiedFiles:strings,missingFiles:strings,
  anchor:Type.Object({sessionId:nullable(Type.String()),leafEntryId:nullable(Type.String()),cwd:nullable(Type.String()),projectRoot:nullable(Type.String()),
    vcs:nullable(Type.Object({kind:Type.Union([Type.Literal('jj'),Type.Literal('git')]),revision:Type.String()})),
    fileStamps:Type.Array(Type.Object({path:Type.String(),size:nullable(Type.Number()),mtimeMs:nullable(Type.Number()),sha256Prefix:nullable(Type.String())}))}),
};
const noteHandle=Type.Object(noteFields);
const noteDetail=Type.Object({...noteFields,body:Type.String(),offset:Type.Integer(),totalLength:Type.Integer(),truncated:Type.Boolean()});
const traceFields={kind:Type.Literal('trace'),sessionId:Type.String(),entryId:Type.String(),timestamp:Type.String(),
  role:Type.String(),onActiveBranch:Type.Boolean(),incompleteNested:Type.Boolean(),
  parentId:nullable(Type.String()),parentSession:nullable(Type.String()),projectRoot:Type.String(),
  goals:strings,goalCount:Type.Integer(),touchCount:Type.Integer(),
  toolName:Type.Optional(Type.String()),toolCallId:Type.Optional(Type.String()),isError:Type.Optional(Type.Boolean()),
  fromId:Type.Optional(Type.String()),firstKeptEntryId:Type.Optional(Type.String()),
  touches:Type.Array(Type.Object({path:Type.String(),operation:Type.String()}))};
const tracePreview={...traceFields,snippet:Type.String()};
const traceHandle=Type.Object({...tracePreview,hits:Type.Array(Type.Object(tracePreview))});
const traceDetail=Type.Object({sessionId:Type.String(),entryId:Type.Optional(Type.String()),found:Type.Boolean(),
  parentSession:nullable(Type.String()),omittedEntries:Type.Optional(Type.Integer({minimum:0})),
  entries:Type.Array(Type.Object({...traceFields,focused:Type.Boolean(),text:Type.String(),
    textNextOffset:nullable(Type.Integer()),nestedCalls:Type.Optional(Type.Unknown()),nestedCallsChunk:Type.Optional(Type.String()),nestedCallsNextOffset:nullable(Type.Integer()),
    toolCalls:Type.Optional(Type.Array(Type.Record(Type.String(),Type.Unknown()))),toolCallsChunk:Type.Optional(Type.String()),toolCallsNextOffset:nullable(Type.Integer())}))});
const results=Type.Object({notes:Type.Array(noteHandle),traces:Type.Array(traceHandle),omitted:Type.Optional(Type.Integer({minimum:0}))});
const updateResult=Type.Union([noteDetail,Type.Object({id,purged:Type.Literal(true)}),Type.Object({purged:Type.Integer()})]);
const format = (data:unknown) => JSON.stringify(data) ?? 'null';

export default function(pi:ExtensionAPI) {
  let current: { identity:ReturnType<typeof resolveIdentity>; notes:Notes; traces:Traces } | undefined;
  let warned = false;
  function store(ctx:ExtensionContext) {
    if (!current) {
      const identity = resolveIdentity(ctx.cwd,join(getAgentDir(),'session-record'));
      const notes = new Notes(identity);
      try { current = {identity,notes,traces:new Traces(identity)}; }
      catch(error) { notes.close?.(); throw error; }
    }
    return current;
  }
  function warn(ctx:ExtensionContext,error:unknown) {
    if (warned) return;
    warned = true;
    const message='Session records: '+String(error).slice(0,512);
    if(ctx.hasUI) ctx.ui.notify(message,'warning');
    else console.error(message);
  }
  const refresh = (ctx:ExtensionContext) => {
    if (!ctx.hasUI) return;
    const {notes} = store(ctx);
    const count = notes.handoffCount();
    ctx.ui.setStatus('session-record',count ? 'handoff '+count : undefined);
  };
  function sync(ctx:ExtensionContext) {
    try {
      if (!current && !ctx.sessionManager.getSessionFile()) { refresh(ctx); return []; }
      const {notes,traces} = store(ctx);
      if (ctx.sessionManager.getSessionFile()) traces.sync(ctx.sessionManager);
      const broken = notes.sync();
      refresh(ctx);
      return broken;
    } catch (error) { warn(ctx,error); return []; }
  }
  pi.on('session_start',(_event,ctx)=>{warned=false; sync(ctx);});
  pi.on('turn_end',(_event,ctx)=>{sync(ctx);});
  // Structural edits returned by other turn_end handlers are committed after the handlers return.
  pi.on('turn_start',(_event,ctx)=>syncTrace(ctx));
  pi.on('agent_end',(_event,ctx)=>syncTrace(ctx));
  function syncTrace(ctx:ExtensionContext) {
    if (!ctx.sessionManager.getSessionFile()) return;
    try { store(ctx).traces.sync(ctx.sessionManager); } catch(error) { warn(ctx,error); }
  }
  pi.on('session_tree',(_event,ctx)=>{sync(ctx);});
  pi.on('session_shutdown',(_event,ctx)=>{
    try { sync(ctx); } finally {
      try { current?.traces.close?.(); } catch(error) { warn(ctx,error); }
      try { current?.notes.close?.(); } catch(error) { warn(ctx,error); }
      current=undefined;
    }
  });
  function tool<P extends TSchema,O extends TSchema>(name:string, description:string, parameters:P, schema:O, execute:(p:Static<P>,ctx:ExtensionContext)=>unknown) {
    const reading=name==='record_search'||name==='record_read';
    const outputSchema=output(schema);
    pi.registerTool({name,label:name,description,parameters,outputSchema,
      annotations:{readOnlyHint:reading,idempotentHint:reading,destructiveHint:name==='record_update',openWorldHint:false},
      async execute(_id,p,_signal,_onUpdate,ctx){
      try {
        const data = await execute(p as Static<P>,ctx);
        const structuredContent={ok:true as const,data};
        if (!Value.Check(outputSchema,structuredContent)) throw Error('Invalid record result');
        const text = format(data);
        // Every tool bounds itself below the cap. If one ever does not, the model gets a sentence it
        // can act on instead of a JSON string cut in half, and scripts keep `structuredContent`.
        const visible = text.length>TEXT_CAP ? format({ok:false,error:'Result exceeded '+TEXT_CAP+' characters; narrow the request'}) : text;
        return {content:[{type:'text',text:visible}],structuredContent,details:{operation:name}};
      } catch (error) {
        const message = String(error).slice(0,512);
        return {content:[{type:'text',text:message}],structuredContent:{ok:false as const,error:message},details:{operation:name,error:message},isError:true};
      }
    }});
  }
  tool('record_search','Search visible active notes and historical trace handles. Workspace traces require explicit workspace scope. Handles stay compact (one goal, three touched paths, no byte stamps) and omitted reports those the text cap left out.',search,results,(p,ctx)=>{
    const {notes,traces}=store(ctx);
    const noteHits=notes.search(p), traceHits=p.noteKind || p.scope==='global' ? [] : traces.search(p);
    // Notes and traces share one text cap. Drop the weakest traces first, then notes, and say how
    // many handles were left out, so the JSON the model reads stays valid instead of being cut.
    const keptNotes=[...noteHits], keptTraces=[...traceHits];
    let hits=keptTraces.reduce((n,t)=>n+t.hits.length,0);
    const size=()=>JSON.stringify({notes:keptNotes,traces:keptTraces}).length;
    while (size()>TEXT_CAP-400) {
      const last=keptTraces.at(-1);
      if (last && last.hits.length>1) keptTraces.splice(-1,1,{...last,hits:last.hits.slice(0,-1)});
      else if (keptTraces.length) keptTraces.pop();
      else if (keptNotes.length) keptNotes.pop();
      else break;
      hits=keptTraces.reduce((n,t)=>n+t.hits.length,0);
    }
    const omitted=noteHits.length-keptNotes.length + (traceHits.reduce((n,t)=>n+t.hits.length,0)-hits);
    return {...(omitted>0?{omitted}:{}),notes:keptNotes,traces:keptTraces};
  });
  tool('record_read','Read a bounded note slice or a session branch window. The focused entry comes first with paged text and tool evidence; other window entries carry counts and a 240-character preview, and omittedEntries reports what the text cap left out. Read a context entry by its entryId to page it. Use offset, nestedOffset, and toolOffset with the returned next offsets.',Type.Union([noteRead,traceRead]),Type.Union([noteDetail,traceDetail]),(p,ctx)=>{
    const {notes,traces}=store(ctx);
    return 'id' in p ? notes.read(p) : traces.read(p);
  });
  function anchor(ctx:ExtensionContext) {
    return {sessionId:ctx.sessionManager.getSessionId(),leafEntryId:ctx.sessionManager.getLeafId()};
  }
  tool('record_save','Explicitly persist an engineering note. Global notes must not contain identity-sensitive information.',save,noteDetail,(p,ctx)=>{
    const result=store(ctx).notes.save(p,anchor(ctx)); refresh(ctx); return result;
  });
  tool('record_update','Change a note lifecycle or visibility. Purge requires interactive confirmation.',update,updateResult,async(p,ctx)=>{
    if (p.action==='purge' && (!ctx.hasUI || !await ctx.ui.confirm('Permanently purge record?', 'Delete '+('id' in p?p.id:p.sessionId)+'?'))) throw Error('Purge requires human confirmation');
    const {notes,traces}=store(ctx);
    const result='id' in p ? notes.update(p) : {purged:traces.purge(p.sessionId,p.scope)};
    refresh(ctx); return result;
  });
  pi.registerCommand('record',{description:'Search, pick up, save, edit, sync, rebuild, or inspect session records',async handler(args,ctx){
    if (!ctx.hasUI) return;
    try {
      const {identity,notes,traces}=store(ctx);
      const [verb,...words]=args.trim().split(/\s+/);
      const action=verb || await ctx.ui.select('Session records',['search','pickup','save','edit','sync','stats','rebuild']);
      const target=words.join(' ');
      switch(action){
        case 'sync': {
          const broken=sync(ctx);
          const dir=join(getAgentDir(),'sessions');
          const sessionDir=ctx.sessionManager.getSessionDir();
          const imported=await traces.importHistory(dir) + (sessionDir===dir ? 0 : await traces.importHistory(sessionDir));
          ctx.ui.notify('History sync: '+format({imported,broken}),broken.length?'warning':'info'); break;
        }
        case 'rebuild': notes.rebuild(); traces.rebuild(); ctx.ui.notify('Rebuilt session record indexes','info'); break;
        case 'stats': ctx.ui.notify(format({realm:identity.realm,projectRoot:identity.projectRoot,notes:notes.stats(),traces:traces.stats()}),'info'); break;
        case 'save': {
          const noteKind=await ctx.ui.select('Note kind',['decision','gotcha','reference','handoff']);
          if(!noteKind) break;
          const title=await ctx.ui.input('Title'); if(!title?.trim()) break;
          const body=await ctx.ui.editor('Save note'); if(!body?.trim()) break;
          ctx.ui.notify(format(notes.save({noteKind:noteKind as Static<typeof kind>,title,body},anchor(ctx))),'info'); refresh(ctx); break;
        }
        case 'edit': {
          const id=target || await ctx.ui.input('Note ID'); if(!id) break;
          const initial=notes.editSource(id);
          const source=await ctx.ui.editor('Edit note Markdown',initial);
          if(source!==undefined && source!==initial) { notes.editSource(id,source); refresh(ctx); }
          break;
        }
        case 'pickup':
        case 'search': {
          const query=action==='search' ? target || await ctx.ui.input('Search session records') : undefined;
          if(action==='search' && query===undefined) break;
          // A pending project handoff is what the footer counts, so it is listed before the wider ones.
          const hits=notes.search(action==='pickup'?{noteKind:'handoff',limit:30}:{query,limit:30})
            .sort((a,b)=>(a.scope==='project'?0:1)-(b.scope==='project'?0:1));
          const traceHits=action==='search'?traces.search({query,limit:15}):[];
          const labels=[...hits.map((n)=>n.id+' ['+n.scope+'] '+n.title+' · '+n.freshness),...traceHits.map((t)=>t.sessionId+' '+t.entryId)];
          if (!labels.length) { ctx.ui.notify('No matching records','info'); break; }
          const selected=await ctx.ui.select('Session records',labels); if(!selected) break;
          const i=labels.indexOf(selected);
          if(i<hits.length){
            const note=notes.read({id:hits[i].id});
            if(!note) throw Error('Note no longer exists');
            if(action==='pickup') {
              let content=note.body;
              while(content.length<Math.min(note.totalLength,64000)) {
                const next=notes.read({id:note.id,offset:content.length});
                if(!next?.body) break;
                content+=next.body;
              }
              // A handoff anchored to files that moved or vanished is still usable, but never silently.
              const stale=[...note.missingFiles,...note.modifiedFiles];
              if(stale.length) ctx.ui.notify('Handoff anchor changed: '+stale.slice(0,3).join(', '),'warning');
              ctx.ui.setEditorText(content.slice(0,64000));
              if(note.totalLength>64000) ctx.ui.notify('Handoff clipped at 64,000 characters','warning');
            } else await ctx.ui.editor('View note (changes discarded)',format(note));
          } else {
            const {sessionId,entryId}=traceHits[i-hits.length];
            await ctx.ui.editor('View trace (changes discarded)',format(traces.read({sessionId,entryId})));
          }
          break;
        }
      }
    } catch(error) {warn(ctx,error);}
  }});
}
