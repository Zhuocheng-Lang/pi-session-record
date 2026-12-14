// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type TSchema, type Static } from 'typebox';
import { Value } from 'typebox/value';
import {
  kind, noteDetail, noteRead, output, results, save, search, traceDetail, traceRead, update, updateResult,
} from './pi/schemas.ts';
import { join } from 'node:path';
import { resolveIdentity } from './domain/identity.ts';
import { TEXT_CAP } from './pi/text.ts';
import { Notes } from './core/notes.ts';
import { Traces } from './core/traces.ts';
import { pickupHandoff } from './pi/handoff.ts';
import { freshnessLabel } from './pi/presentation.ts';
import { reviewPublication } from './pi/publish.ts';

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
  function sync(ctx:ExtensionContext, fullNotes = false) {
    try {
      if (!current && !fullNotes && !ctx.sessionManager.getSessionFile()) { refresh(ctx); return []; }
      const {notes,traces} = store(ctx);
      if (ctx.sessionManager.getSessionFile()) traces.sync(ctx.sessionManager);
      const broken = notes.sync({ full: fullNotes });
      refresh(ctx);
      return broken;
    } catch (error) { warn(ctx,error); return []; }
  }
  pi.on('session_start',(_event,ctx)=>{warned=false; sync(ctx, true);});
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
  tool('record_save','Explicitly persist an engineering note. Global scope requires interactive review and creates a shared record without local file anchors.',save,noteDetail,async(p,ctx)=>{
    const { notes } = store(ctx);
    if (p.scope === 'global') {
      if (p.files?.length) throw Error('Global notes cannot anchor local files');
      const approved = await reviewPublication(ctx, { target: 'global', sourceId: null,
        noteKind: p.noteKind, title: p.title, tags: p.tags ?? [], body: p.body });
      if (!approved) throw Error('Global publication cancelled; nothing written');
    }
    const result = notes.save(p, anchor(ctx));
    refresh(ctx);
    return result;
  });
  tool('record_update','Change a note lifecycle or visibility. Purge requires interactive confirmation.',update,updateResult,async(p,ctx)=>{
    if (p.action==='purge' && (!ctx.hasUI || !await ctx.ui.confirm('Permanently purge record?', 'Delete '+('id' in p?p.id:p.sessionId)+'?'))) throw Error('Purge requires human confirmation');
    const {notes,traces}=store(ctx);
    let result;
    if ('id' in p && p.action === 'promote' && p.scope === 'global') {
      const approved = await reviewPublication(ctx, notes.publicationPreview(p.id));
      if (!approved) throw Error('Global publication cancelled; nothing written');
      result = notes.publish(p.id);
    } else result = 'id' in p ? notes.update(p) : { purged: traces.purge(p.sessionId, p.scope) };
    refresh(ctx); return result;
  });
  pi.registerCommand('record',{description:'Search, pick up, save, publish, edit, sync, rebuild, or inspect session records',async handler(args,ctx){
    if (!ctx.hasUI) return;
    try {
      const {identity,notes,traces}=store(ctx);
      const [verb,...words]=args.trim().split(/\s+/);
      const action=verb || await ctx.ui.select('Session records',['search','pickup','save','publish','edit','sync','stats','rebuild']);
      const target=words.join(' ');
      switch(action){
        case 'sync': {
          const broken=sync(ctx, true);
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
          ctx.ui.notify(format(notes.save({noteKind:noteKind as Static<typeof kind>,title,body},anchor(ctx),{author:'human'})),'info'); refresh(ctx); break;
        }
        case 'publish': {
          const id = target || await ctx.ui.input('Note ID to publish');
          if (!id) break;
          if (await reviewPublication(ctx, notes.publicationPreview(id))) {
            ctx.ui.notify(format(notes.publish(id)), 'info');
          }
          break;
        }
        case 'edit': {
          const id=target || await ctx.ui.input('Note ID'); if(!id) break;
          const initial=notes.editSource(id);
          const source=await ctx.ui.editor('Edit note Markdown',initial);
          if(source!==undefined && source!==initial) { notes.editSource(id,source); refresh(ctx); }
          break;
        }
        case 'pickup': await pickupHandoff(ctx, notes); break;
        case 'search': {
          const query = target || await ctx.ui.input('Search session records');
          if (query === undefined) break;
          const hits = notes.search({ query, limit: 30 })
            .sort((a, b) => (a.scope === 'project' ? 0 : 1) - (b.scope === 'project' ? 0 : 1));
          const traceHits = traces.search({ query, limit: 15 });
          const labels = [
            ...hits.map(note => note.id + ' [' + note.scope + '] ' + note.title + ' · ' + freshnessLabel(note.freshness)),
            ...traceHits.map(trace => trace.sessionId + ' ' + trace.entryId),
          ];
          if (!labels.length) { ctx.ui.notify('No matching records', 'info'); break; }
          const selected = await ctx.ui.select('Session records', labels);
          if (!selected) break;
          const index = labels.indexOf(selected);
          if (index < hits.length) {
            const note = notes.read({ id: hits[index].id });
            await ctx.ui.editor('View note (changes discarded)', format(note));
          } else {
            const { sessionId, entryId } = traceHits[index - hits.length];
            await ctx.ui.editor('View trace (changes discarded)', format(traces.read({ sessionId, entryId })));
          }
          break;
        }
        default: throw Error('Unknown /record action: ' + action);
      }
    } catch(error) {warn(ctx,error);}
  }});
}
