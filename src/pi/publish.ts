// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

export type PublicationPreview = {
  target: 'global'; sourceId?: string | null; noteKind: string; title: string; tags: string[]; body: string;
};

/** Show the complete shared payload first. Cancelling either step writes nothing. */
export async function reviewPublication(ctx: ExtensionContext, preview: PublicationPreview): Promise<boolean> {
  if (!ctx.hasUI) throw Error('Global publication requires interactive review');
  const reviewed = await ctx.ui.editor('Review global publication (changes discarded)', JSON.stringify(preview, null, 2));
  if (reviewed === undefined) return false;
  return ctx.ui.confirm('Publish an independent global copy?',
    'Review the title, tags and body. The source note, if any, stays unchanged.');
}
