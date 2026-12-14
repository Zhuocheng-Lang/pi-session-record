// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

/** Characters the host caps a tool's model-visible text at. */
export const TEXT_CAP = 12000;

/** Keep the longest prefix of items whose rendering stays inside a model text budget. */
export function fit<T>(items: readonly T[], render: (items: readonly T[]) => unknown, budget = TEXT_CAP - 400): T[] {
  let kept = items.length;
  while (kept > 1 && JSON.stringify(render(items.slice(0, kept))).length > budget) kept--;
  return items.slice(0, kept) as T[];
}
