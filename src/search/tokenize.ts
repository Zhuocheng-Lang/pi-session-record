// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

/** Keep Han characters/bigrams and both full and camel/snake-split code identifiers. */
export function tokenize(value: string) {
  const chars: string[] = [], grams: string[] = [];
  const words = value.normalize('NFKC').match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu) ?? [];
  for (const word of words) {
    if (/^\p{Script=Han}/u.test(word)) {
      const letters = [...word];
      chars.push(...letters);
      for (let i = 1; i < letters.length; i++) grams.push(letters[i - 1] + letters[i]);
    } else {
      grams.push(word.toLowerCase());
      chars.push(...word.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
        .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[ _]+/).filter(Boolean));
    }
  }
  return { chars: chars.join(' '), grams: grams.join(' ') };
}

export const distinct = (value: string) => new Set(value.split(' ').filter(Boolean));
