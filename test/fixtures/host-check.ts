// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Value } from 'typebox/value';
import extension from '../../src/extension.ts';

export default function(pi:ExtensionAPI) {
  const tools=new Map<string,any>();
  const commands=new Map<string,any>();
  const hooks=new Map<string,any>();
  const api = new Proxy(pi,{get(target,key,receiver){
    if(key==='registerTool') return (tool:any)=>{tools.set(tool.name,tool);pi.registerTool(tool);};
    if(key==='registerCommand') return (name:string, command:any)=>{commands.set(name,command);pi.registerCommand(name,command);};
    if(key==='on') return (event:any, handler:any)=>{hooks.set(event,handler);pi.on(event,handler);};
    return Reflect.get(target,key,receiver);
  }});
  extension(api);
  pi.on('session_start',async (_event,ctx)=>{
    try {
      const ephemeral = !ctx.sessionManager.getSessionFile();
      if(ephemeral) assert.equal(existsSync(join(process.env.PI_CODING_AGENT_DIR!,'session-record')),false);
      assert.deepEqual([...tools.keys()],['record_search','record_read','record_save','record_update']);
      assert.deepEqual([...hooks.keys()].sort(),['agent_end','session_shutdown','session_start','session_tree','turn_end','turn_start']);
      assert.equal(tools.get('record_search').annotations.readOnlyHint,true);
      assert.equal(tools.get('record_read').annotations.idempotentHint,true);
      const call=async (name:string,p:object,fakeCtx=ctx)=>{
        const tool=tools.get(name);
        assert(Value.Check(tool.parameters,p),name+' input');
        const result=await tool.execute('smoke',p,undefined,undefined,fakeCtx);
        assert(Value.Check(tool.outputSchema,result.structuredContent),name+' output '+JSON.stringify(result.structuredContent));
        assert.equal(result.content[0].type,'text');
        assert.equal(result.details.operation,name);
        return result;
      };
      let result=await call('record_search',{query:'烟雾 cachePath'});
      assert.equal(result.structuredContent.ok,true);
      assert.equal(result.structuredContent.data.traces.length,ephemeral?0:1);
      if(!ephemeral){
        const [hit]=result.structuredContent.data.traces;
        const result2=await call('record_read',{sessionId:hit.sessionId,entryId:hit.entryId});
        assert.equal(result2.structuredContent.data.found,true);
        assert.match(result2.structuredContent.data.entries[0].text,/cachePath/);
        assert.equal(result2.structuredContent.data.entries[0].focused,true);
        assert.ok(result2.content[0].text.length<=12000);
        assert.match(result2.content[0].text,/cachePath/);
      }
      result=await call('record_save',{title:'上下文 cachePath',body:'The handoff body',noteKind:'handoff',request:'smoke'});
      assert.equal(result.structuredContent.ok,true);
      const { id }=result.structuredContent.data;
      result=await call('record_search',{query:'cachePath',noteKind:'handoff'});
      assert.equal(result.structuredContent.data.notes[0].id,id);
      result=await call('record_update',{id,action:'purge'},{...ctx,hasUI:false});
      assert.equal(result.isError,true);
      result=await call('record_update',{id,action:'purge'},{...ctx,hasUI:true,ui:{...ctx.ui,confirm:async()=>false}});
      assert.equal(result.isError,true);
      result=await call('record_read',{id});
      assert.equal(result.structuredContent.data.body,'The handoff body');
      result=await call('record_update',{id,action:'purge'},{...ctx,hasUI:true,ui:{...ctx.ui,confirm:async()=>true}});
      assert.equal(result.structuredContent.data.purged,true);
      const command=commands.get('record');
      assert(command);
      let editorText='', statusText:string|undefined, viewed='', seenNotice='';
      const commandCtx={...ctx,hasUI:true,sessionManager:ctx.sessionManager,ui:{...ctx.ui,
        select:async (_title:string,options:string[])=>options[0],
        input:async()=> 'Command handoff',
        editor:async (title:string,initial?:string)=>{
          if(title==='Save note') return 'Created by command';
          if(title==='Edit note Markdown') return initial!.replace('The handoff body','Edited by command');
          viewed=initial??'';
        },
        setEditorText:(text:string)=>{editorText=text;},
        setStatus:(_key:string,text:string|undefined)=>{statusText=text;},
        notify:(text:string)=>{seenNotice=text;},
      }};
      // Restore a fresh handoff after the confirmed purge.
      const handoff=await call('record_save',{title:'Command handoff',body:'The handoff body',noteKind:'handoff'});
      const handoffId=handoff.structuredContent.data.id;
      await command.handler('edit '+handoffId,commandCtx);
      assert.equal(statusText,'handoff 1');
      await command.handler('pickup',commandCtx);
      assert.equal(editorText,'Edited by command');
      await command.handler('search Command',commandCtx);
      assert.match(viewed,/Edited by command/);
      await command.handler('save',commandCtx);
      assert.match(seenNotice,/Created by command/);
      await command.handler('stats',commandCtx);
      assert.match(seenNotice,/"notes":2/);
      await command.handler('sync',commandCtx);
      assert.match(seenNotice,/History sync/);
      await command.handler('rebuild',commandCtx);
      assert.match(seenNotice,/Rebuilt session record indexes/);
      const index=join(process.env.PI_CODING_AGENT_DIR!,'session-record','realms','default','index.sqlite');
      renameSync(index,index+'.saved');
      writeFileSync(index,'not a database',{mode:0o600});
      let warnings=0;
      const brokenCtx={...commandCtx,ui:{...commandCtx.ui,notify:(_message:string,level:string)=>{if(level==='warning') warnings++;}}};
      try {
        await hooks.get('turn_end')({},brokenCtx);
        await hooks.get('turn_end')({},brokenCtx);
        assert.equal(warnings,1);
      } finally {unlinkSync(index);renameSync(index+'.saved',index);}
      console.error('SESSION_RECORD_SMOKE_OK');
    } catch(error){console.error(error);}
  });
}
