// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chapters = ['00-terminology', '01-overview', '02-retrieval-baseline', '03-record-primitives',
  '04-runtime-architecture', '05-durability-and-recovery', '06-proposals'];
let links = 0;

function structure(text: string) {
  return text.split(/\r?\n/).filter(line => /^#{1,6} /.test(line)).map(line => {
    const match = /^(#{1,6}) (\d+)\./.exec(line);
    return (match ? match[1] + ':' + match[2] : /^#+/.exec(line)![0] + ':') ;
  });
}

for (const chapter of chapters) {
  const englishPath = join(root, 'docs/design', chapter + '.md');
  const chinesePath = join(root, 'docs/design/zh-CN', chapter + '.md');
  const english = readFileSync(englishPath, 'utf8'), chinese = readFileSync(chinesePath, 'utf8');
  assert.deepEqual(structure(english), structure(chinese), chapter + ' bilingual heading structure');
  for (const path of [englishPath, chinesePath]) {
    const text = readFileSync(path, 'utf8');
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    assert(frontmatter, path + ' frontmatter');
    assert.match(frontmatter[1], /^kind: (normative|empirical|proposal)$/m);
    assert.match(frontmatter[1], /^applies_to: .+$/m);
    for (const match of frontmatter[1].matchAll(/^  - (.+)$/gm)) {
      assert(existsSync(join(root, match[1])), path + ' missing tracked path ' + match[1]);
    }
    assert.equal((text.match(/^\s*```/gm) ?? []).length % 2, 0, path + ' balanced code blocks');
    for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1];
      if (/^(?:https?:|#|mailto:)/.test(target)) continue;
      const source = target.split('#')[0];
      if (!source) continue;
      links++;
      assert(existsSync(resolve(dirname(path), source)), path + ' broken link ' + target);
    }
  }
}
for (const path of ['docs/design/01-overview.md', 'docs/design/zh-CN/01-overview.md']) {
  const text = readFileSync(join(root, path), 'utf8');
  for (const id of ['R1', 'R2', 'R3', 'R4']) assert(text.includes(id + '.'), path + ' missing ' + id);
  for (let i = 1; i <= 10; i++) assert(text.includes('| C' + i + ' |'), path + ' missing C' + i);
}
console.log('Design documentation OK: 7 bilingual chapters, ' + links + ' relative links, tracked paths, code fences and R/C identifiers.');
