// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { relative } from 'node:path';
import { normalizePath } from '../domain/identity.ts';
import { tokenize } from '../search/tokenize.ts';

export type Touch = { path: string; operation: 'read' | 'write' | 'edit' };
export type Trace = {
  role: string; text: string; goals: string[]; touches: Touch[]; incompleteNested: boolean;
  nestedCalls?: unknown; toolCalls?: Record<string, unknown>[]; toolCallId?: string;
  isError?: boolean; toolName?: string; fromId?: string; firstKeptEntryId?: string;
};
export type Entry = {
  id: string; parentId: string | null; timestamp: number; target: string | null; omit: number | null;
  body?: string; touches?: Touch[]; tokens?: ReturnType<typeof tokenize>;
};

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}
export function str(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }
function content(value: unknown): string {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.map(object).filter(block => block.type === 'text')
    .map(block => str(block.text) ?? '').join('\n') : '';
}
export function timestamp(value: unknown): number {
  return typeof value === 'number' && Math.abs(value) <= 8.64e15 ? Math.trunc(value) : Date.parse(str(value) ?? '');
}

/** Convert a Pi tree entry into evidence without invoking a model or assuming tool success. */
export function prepare(raw: unknown, cwd: string): Entry | undefined {
  const source = object(raw), id = str(source.id);
  if (!id) return;
  const message = object(source.message);
  const entry: Entry = {
    id, parentId: str(source.parentId) ?? null,
    timestamp: timestamp(source.timestamp ?? message.timestamp) || 0,
    target: source.type === 'context_edit' ? str(source.targetId) ?? null : null,
    omit: source.type === 'context_edit' ? Number(source.replacement === null) : null,
  };
  const role = source.type === 'message' ? str(message.role) : str(source.type);
  if (!['user', 'assistant', 'toolResult', 'compaction', 'branch_summary'].includes(role ?? '')) return entry;
  const trace: Trace = {
    role: role!, text: content(message.content ?? source.summary), goals: [], touches: [], incompleteNested: false,
  };
  const touches = new Set<string>(), commands: string[] = [];
  function call(name: unknown, args: unknown) {
    if (name === 'bash' || name === 'shell_start') {
      trace.incompleteNested = true;
      const command = str(object(args).command);
      if (command) commands.push(command);
    }
    const { path, code } = object(args);
    if (name === 'codemode' && typeof code === 'string') {
      for (const match of code.matchAll(/^[\t ]*\/\/[\t ]*goal:[\t ]*([^\r\n]+)$/gm)) trace.goals.push(match[1].trim());
    }
    if ((name === 'read' || name === 'write' || name === 'edit') && typeof path === 'string' && path) {
      const normalized = normalizePath(cwd, path), key = JSON.stringify([name, normalized]);
      if (!touches.has(key)) trace.touches.push({ operation: name, path: normalized });
      touches.add(key);
    }
  }
  if (role === 'assistant' && Array.isArray(message.content)) {
    const calls = message.content.map(object).filter(block => block.type === 'toolCall');
    if (calls.length) trace.toolCalls = calls;
    for (const block of calls) call(block.name, block.arguments);
  }
  if (role === 'toolResult') {
    trace.toolName = str(message.toolName);
    trace.toolCallId = str(message.toolCallId);
    trace.isError = message.isError === true;
    if (message.toolName === 'bash') trace.incompleteNested = true;
    if (message.nestedCalls != null) {
      trace.nestedCalls = message.nestedCalls;
      const nested = object(message.nestedCalls);
      trace.incompleteNested ||= nested.complete === false;
      if (Array.isArray(nested.calls)) for (const item of nested.calls.map(object)) {
        call(item.name, item.arguments);
        if (item.arguments == null && typeof item.argumentsBytes === 'number' && item.argumentsBytes > 0) {
          trace.incompleteNested = true;
        }
      }
    }
  }
  if (role === 'branch_summary') trace.fromId = str(source.fromId);
  if (role === 'compaction') trace.firstKeptEntryId = str(source.firstKeptEntryId);
  entry.body = JSON.stringify(trace);
  entry.touches = trace.touches;
  entry.tokens = tokenize([trace.text, ...trace.goals, ...commands,
    ...trace.touches.map(touch => relative(cwd, touch.path))].join('\n'));
  return entry;
}
