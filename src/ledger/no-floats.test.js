/**
 * Money is integer micro-dollars (AGENTS.md). This scans the ledger's source for the usual ways a
 * float sneaks in. Division is allowed only in money.js, which does it with BigInt and explicit
 * rounding. Comments are ignored. A legitimate non-money use belongs in money.js or needs a
 * `// not money` comment on its line.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = new URL('.', import.meta.url).pathname;
const SOURCES = readdirSync(DIR).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'));

const FORBIDDEN = [
  [/\bparseFloat\b/, 'parseFloat'],
  [/\.toFixed\(/, 'toFixed'],
  [/\bMath\.(round|floor|ceil|trunc)\b/, 'Math rounding (use ceilDiv/floorDiv)'],
  [/\d\.\d/, 'a decimal literal'],
  [/[^/*]\/(?![/*=])\s*[\w(]/, 'division']
];

function code(line) {
  return line.replace(/\/\/.*$/, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''").replace(/\/(?:[^/\\\n]|\\.)+\/[gimsuy]*/g, 'RE');
}

describe('no floats in the ledger', () => {
  it('finds the ledger sources', () => expect(SOURCES).toContain('book.js'));

  for (const file of SOURCES) {
    it(file, () => {
      let inBlock = false; const problems = [];
      readFileSync(join(DIR, file), 'utf8').split('\n').forEach((raw, i) => {
        let line = raw;
        if (inBlock) { if (!line.includes('*/')) return; line = line.slice(line.indexOf('*/') + 2); inBlock = false; }
        line = line.replace(/\/\*.*?\*\//g, '');
        if (line.includes('/*')) { inBlock = true; line = line.slice(0, line.indexOf('/*')); }
        if (/^\s*\*/.test(line) || raw.includes('// not money')) return;
        for (const [pattern, what] of FORBIDDEN) {
          if (file === 'money.js' && what === 'division') continue;
          if (pattern.test(code(line))) problems.push(`${file}:${i + 1} ${what}: ${raw.trim()}`);
        }
      });
      expect(problems).toEqual([]);
    });
  }
});
