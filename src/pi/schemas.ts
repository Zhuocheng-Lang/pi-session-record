// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { Type, type TSchema } from 'typebox';

export const id = Type.String({pattern:'^rec_[0-9a-f]{8}$'});
export const short = Type.String({minLength:1,maxLength:1024});
export const body = Type.String({minLength:1,maxLength:64000});
export const kind = Type.Union([Type.Literal('decision'),Type.Literal('gotcha'),Type.Literal('reference'),Type.Literal('handoff')]);
export const scope = Type.Union([Type.Literal('project'),Type.Literal('workspace'),Type.Literal('global')]);
export const status = Type.Union([Type.Literal('active'),Type.Literal('resolved'),Type.Literal('archived'),Type.Literal('superseded'),Type.Literal('all')]);
export const filters = {scope:Type.Optional(scope),limit:Type.Optional(Type.Integer({minimum:1,maximum:30}))};
export const search = Type.Object({...filters,query:Type.Optional(Type.String({maxLength:1024})),noteKind:Type.Optional(kind),status:Type.Optional(status),touchedPath:Type.Optional(short),since:Type.Optional(short)});
export const noteRead = Type.Object({id,offset:Type.Optional(Type.Integer({minimum:0})),limit:Type.Optional(Type.Integer({minimum:1,maximum:8000}))});
export const offset = Type.Optional(Type.Integer({minimum:0,maximum:Number.MAX_SAFE_INTEGER}));
export const traceRead = Type.Object({...filters,sessionId:short,entryId:Type.Optional(short),before:Type.Optional(Type.Integer({minimum:0,maximum:15})),after:Type.Optional(Type.Integer({minimum:0,maximum:15})),offset,nestedOffset:offset,toolOffset:offset});
export const save = Type.Object({noteKind:kind,title:short,body,scope:Type.Optional(scope),files:Type.Optional(Type.Array(short,{maxItems:32})),tags:Type.Optional(Type.Array(short,{maxItems:32})),request:Type.Optional(short),supersedes:Type.Optional(Type.Union([id,Type.Array(id,{maxItems:32})]))});
export const update = Type.Union([
  Type.Object({id,action:Type.Union([Type.Literal('resolve'),Type.Literal('archive'),Type.Literal('reopen'),Type.Literal('purge')])}),
  Type.Object({id,action:Type.Literal('promote'),scope:Type.Union([Type.Literal('workspace'),Type.Literal('global')])}),
  Type.Object({sessionId:short,action:Type.Literal('purge'),scope:Type.Optional(Type.Union([Type.Literal('project'),Type.Literal('workspace')]))}),
]);
export const output = <T extends TSchema>(data:T) => Type.Union([Type.Object({ok:Type.Literal(true),data}),Type.Object({ok:Type.Literal(false),error:Type.String()})]);
export const strings = Type.Array(Type.String());
export const nullable = <T extends TSchema>(schema:T) => Type.Union([schema,Type.Null()]);
export const provenance = Type.Object({
  author: Type.Union([Type.Literal('agent'), Type.Literal('human'), Type.Literal('unknown')]),
  approvedBy: Type.Union([Type.Literal('human'), Type.Literal('none'), Type.Literal('unknown')]),
  evidence: Type.Array(Type.Object({ sessionId: Type.String(), entryId: Type.String() })),
});
const noteFields = {
  kind:Type.Literal('note'), id, noteKind:kind, title:Type.String(), scope,
  status:Type.Union([Type.Literal('active'),Type.Literal('resolved'),Type.Literal('archived'),Type.Literal('superseded')]),
  createdAt:Type.String(),updatedAt:Type.String(),tags:strings,files:strings,supersedes:strings,supersededBy:strings,
  provenance,
  freshness:Type.Union([Type.Literal('verified'),Type.Literal('modified'),Type.Literal('missing'),Type.Literal('unanchored'),Type.Literal('unchecked')]),
  modifiedFiles:strings,missingFiles:strings,
  anchor:Type.Object({sessionId:nullable(Type.String()),leafEntryId:nullable(Type.String()),cwd:nullable(Type.String()),projectRoot:nullable(Type.String()),
    vcs:nullable(Type.Object({kind:Type.Union([Type.Literal('jj'),Type.Literal('git')]),revision:Type.String()})),
    fileStamps:Type.Array(Type.Object({path:Type.String(),size:nullable(Type.Number()),mtimeMs:nullable(Type.Number()),sha256Prefix:nullable(Type.String())}))}),
};
export const noteHandle =Type.Object(noteFields);
export const noteDetail =Type.Object({...noteFields,body:Type.String(),offset:Type.Integer(),totalLength:Type.Integer(),truncated:Type.Boolean()});
export const traceFields ={kind:Type.Literal('trace'),sessionId:Type.String(),entryId:Type.String(),timestamp:Type.String(),
  role:Type.String(),onActiveBranch:Type.Boolean(),incompleteNested:Type.Boolean(),
  parentId:nullable(Type.String()),parentSession:nullable(Type.String()),projectRoot:Type.String(),
  goals:strings,goalCount:Type.Integer(),touchCount:Type.Integer(),
  toolName:Type.Optional(Type.String()),toolCallId:Type.Optional(Type.String()),isError:Type.Optional(Type.Boolean()),
  fromId:Type.Optional(Type.String()),firstKeptEntryId:Type.Optional(Type.String()),
  touches:Type.Array(Type.Object({path:Type.String(),operation:Type.String()}))};
export const tracePreview ={...traceFields,snippet:Type.String()};
export const traceHandle =Type.Object({...tracePreview,hits:Type.Array(Type.Object(tracePreview))});
export const traceDetail =Type.Object({sessionId:Type.String(),entryId:Type.Optional(Type.String()),found:Type.Boolean(),
  parentSession:nullable(Type.String()),omittedEntries:Type.Optional(Type.Integer({minimum:0})),
  entries:Type.Array(Type.Object({...traceFields,focused:Type.Boolean(),text:Type.String(),
    textNextOffset:nullable(Type.Integer()),nestedCalls:Type.Optional(Type.Unknown()),nestedCallsChunk:Type.Optional(Type.String()),nestedCallsNextOffset:nullable(Type.Integer()),
    toolCalls:Type.Optional(Type.Array(Type.Record(Type.String(),Type.Unknown()))),toolCallsChunk:Type.Optional(Type.String()),toolCallsNextOffset:nullable(Type.Integer())}))});
export const results =Type.Object({notes:Type.Array(noteHandle),traces:Type.Array(traceHandle),omitted:Type.Optional(Type.Integer({minimum:0}))});
export const updateResult =Type.Union([noteDetail,Type.Object({id,purged:Type.Literal(true)}),Type.Object({purged:Type.Integer()})]);
