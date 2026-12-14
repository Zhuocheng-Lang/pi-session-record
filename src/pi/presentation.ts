// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

export function freshnessLabel(value: string): string {
  switch (value) {
    case 'verified': return 'anchor files unchanged';
    case 'modified': return 'anchor files modified';
    case 'missing': return 'anchor files missing';
    case 'unanchored': return 'no file anchor';
    case 'unchecked': return 'anchor not checked';
    default: return value;
  }
}
