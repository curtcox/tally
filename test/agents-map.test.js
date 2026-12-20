import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function repoMapSections() {
  const agents = readFileSync('AGENTS.md', 'utf8');
  const match = /## Repository map\s+```[^\n]*\n([\s\S]*?)```/.exec(agents);
  if (!match) throw new Error('Could not find "## Repository map" code block in AGENTS.md');
  const sections = new Map();
  let current = null;
  for (const line of match[1].split('\n')) {
    if (!line.trim()) continue;
    const head = /^(\S+)\s+(.*)$/.exec(line);
    if (head) {
      current = head[1];
      sections.set(current, head[2]);
    } else if (current) {
      sections.set(current, `${sections.get(current)}\n${line}`);
    }
  }
  return sections;
}

describe('AGENTS.md repository map', () => {
  const sections = repoMapSections();

  it('names every source directory and top-level module in src/', () => {
    const missing = [];
    for (const entry of readdirSync('src', { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const key = `src/${entry.name}/`;
        if (![...sections.keys()].some(k => k === key || k.startsWith(key))) missing.push(key);
      } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        const key = `src/${entry.name}`;
        if (!sections.has(key)) missing.push(key);
      }
    }
    expect(missing).toEqual([]);
  });

  it('names every non-vendor module in its directory section, with no stale modules', () => {
    const missing = [];
    const stale = [];
    for (const entry of readdirSync('src', { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'vendor') continue;
      const key = `src/${entry.name}/`;
      const text = sections.get(key) ?? '';
      const actual = readdirSync(join('src', entry.name)).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));
      for (const file of actual) {
        if (!new RegExp(`\\b${file.replace(/\./g, '\\.')}\\b`).test(text)) missing.push(`${key}${file}`);
      }
      for (const m of text.matchAll(/\b([a-z0-9-]+\.js)\b/g)) {
        if (!existsSync(join('src', entry.name, m[1]))) stale.push(`${key}${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
    expect(stale).toEqual([]);
  });
});
