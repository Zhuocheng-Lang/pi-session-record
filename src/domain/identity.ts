// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

import { existsSync, lstatSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';

export type Identity = { cwd: string; realm: string; projectRoot: string; root: string; global: string };
export const agentDir = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent');

const contains = (parent: string, child: string) => {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
};
const configError = (config: string, reason: string) =>
  Error('Invalid session-record config at ' + config + ': ' + reason);

function realms(config: string): Record<string, string | string[]> {
  if (!existsSync(config)) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(config, 'utf8')); }
  catch (error) { throw configError(config, error instanceof Error ? error.message : String(error)); }
  const value = (parsed as { realms?: unknown } | null)?.realms;
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw configError(config, '"realms" must map a realm name to a path or an array of paths');
  }
  return value as Record<string, string | string[]>;
}

export function resolveIdentity(input: string, base = join(agentDir(), 'session-record')): Identity {
  base = resolve(base);
  const cwd = realpathSync(input), config = join(base, 'config.json');
  const configured = realms(config);
  let realm = 'default', boundary = '';
  for (const [name, paths] of Object.entries(configured)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw configError(config, 'invalid realm name: ' + name);
    for (const path of [paths].flat()) {
      if (typeof path !== 'string' || !isAbsolute(path)) {
        throw configError(config, 'realm path must be absolute: ' + name);
      }
      if (!existsSync(path)) continue;
      const prefix = realpathSync(path);
      if (contains(prefix, cwd) && prefix.length >= boundary.length) {
        if (prefix === boundary && name !== realm) throw configError(config, 'conflicting realm prefixes: ' + name);
        realm = name;
        boundary = prefix;
      }
    }
  }
  const markers = ['.jj', '.git', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', '.pi/session-record.json'];
  let projectRoot = boundary ? join(boundary, relative(boundary, cwd).split(sep)[0]) : cwd;
  for (let at = cwd; !boundary || contains(boundary, at); at = dirname(at)) {
    if (markers.some(marker => existsSync(join(at, marker)))) { projectRoot = at; break; }
    if (at === dirname(at) || at === boundary) break;
  }
  const root = join(base, 'realms', realm), global = join(base, 'global');
  for (const directory of [base, join(base, 'realms'), root, global]) {
    try { if (!lstatSync(directory).isDirectory()) throw Error('Invalid record storage directory: ' + directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return { cwd, realm, projectRoot, root, global };
}

export function normalizePath(cwd: string, path: string): string {
  let at = resolve(cwd, path);
  const tail: string[] = [];
  for (;;) {
    try { return join(realpathSync(at), ...tail); }
    catch {
      const parent = dirname(at);
      if (parent === at) return resolve(cwd, path);
      tail.unshift(relative(parent, at));
      at = parent;
    }
  }
}
