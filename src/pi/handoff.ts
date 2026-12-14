// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { Notes } from '../core/notes.ts';
import { freshnessLabel } from './presentation.ts';

const PAGE = 30;
const WIDER_SCOPE_PAGE = 100;
const MORE = 'More project handoffs';
const PREVIOUS = 'Previous project handoffs';
const WIDER = 'Show workspace and global handoffs';
const BACK = 'Back to project handoffs';

function wholeBody(notes: Notes, id: string) {
  const first = notes.read({ id });
  let body = first.body;
  while (body.length < Math.min(first.totalLength, 64000)) {
    const next = notes.read({ id, offset: body.length });
    if (!next.body) break;
    body += next.body;
  }
  return { note: first, body };
}

/** Each wider scope is selected inside its own page, so newer project handoffs cannot crowd it out. */
function widerHandoffs(notes: Notes) {
  return [
    ...notes.search({ noteKind: 'handoff', scope: 'workspace', limit: WIDER_SCOPE_PAGE }),
    ...notes.search({ noteKind: 'handoff', scope: 'global', limit: WIDER_SCOPE_PAGE }),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/** Pick from the same project-only set as the footer. Cancellation never mutates the editor. */
export async function pickupHandoff(ctx: ExtensionContext, notes: Notes): Promise<void> {
  if (!ctx.hasUI) return;
  let offset = 0;
  let wider: ReturnType<typeof widerHandoffs> | undefined;
  for (;;) {
    // The wider list is read once per visit, so paging through it stays internally consistent.
    const page = wider
      ? { notes: wider.slice(offset, offset + PAGE), total: wider.length,
          nextOffset: offset + PAGE < wider.length ? offset + PAGE : null }
      : notes.handoffs({ offset, limit: PAGE });
    const labels = page.notes.map(note => note.id + ' [' + note.scope + '] ' + note.title + ' · ' + freshnessLabel(note.freshness));
    const options = [...labels];
    if (page.nextOffset !== null) options.push(MORE);
    if (offset > 0) options.push(PREVIOUS);
    options.push(wider ? BACK : WIDER);
    const selected = await ctx.ui.select(
      (wider ? 'Workspace and global handoffs' : 'Project handoffs') +
        ' (' + (offset + 1) + '-' + (offset + page.notes.length) + ' of ' + page.total + ')',
      options,
    );
    if (!selected) return;
    if (selected === MORE) { offset = page.nextOffset!; continue; }
    if (selected === PREVIOUS) { offset = Math.max(0, offset - PAGE); continue; }
    if (selected === WIDER) { wider = widerHandoffs(notes); offset = 0; continue; }
    if (selected === BACK) { wider = undefined; offset = 0; continue; }
    const index = labels.indexOf(selected);
    if (index < 0) return;
    const { note, body } = wholeBody(notes, page.notes[index].id);
    const stale = [...note.missingFiles, ...note.modifiedFiles];
    if (stale.length) ctx.ui.notify('Handoff anchor changed: ' + stale.slice(0, 3).join(', '), 'warning');
    const draft = ctx.ui.getEditorText();
    if (draft && !await ctx.ui.confirm('Replace editor draft?',
      'The editor contains ' + draft.length + ' characters. Replace them with this handoff?')) return;
    ctx.ui.setEditorText(body.slice(0, 64000));
    if (note.totalLength > 64000) ctx.ui.notify('Handoff clipped at 64,000 characters', 'warning');
    return;
  }
}
