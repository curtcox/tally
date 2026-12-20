import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import {
  BASELINE_PATH, CLIENT_ROOTS, COMPLEXITY_LIMIT, DEFAULT_ROOTS,
  checkComplexity, collectSources, findImportCycles, findLoosening,
  grandfatherAll, parseComplexityMessage, runArchCheck, tightenBaseline
} from './check-arch.mjs';

const tempDirs = [];
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

describe('architecture checks (scripts/check-arch.mjs)', () => {
  it('passes on the repository tree and client scope with zero cycles', async () => {
    const full = await runArchCheck({ roots: DEFAULT_ROOTS });
    expect(full.cycles).toEqual([]);
    expect(full.tooComplex).toEqual([]);
    expect(full.grew).toEqual([]);
    expect(full.stale).toEqual([]);

    const client = await runArchCheck({ roots: CLIENT_ROOTS });
    expect(client.cycles).toEqual([]);
    expect(client.tooComplex).toEqual([]);
    expect(client.grew).toEqual([]);
    expect(client.stale).toEqual([]);
  });

  it('detects direct and transitive import cycles', () => {
    const dir = makeTempDir('tally-cycles-');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/a.js'), "import { b } from './b.js';\nexport const a = b;\n");
    writeFileSync(join(dir, 'src/b.js'), "import { c } from './c.js';\nexport const b = c;\n");
    writeFileSync(join(dir, 'src/c.js'), "import { a } from './a.js';\nexport const c = a;\n");
    const files = collectSources(['src'], dir);
    expect(findImportCycles(files, dir)).toEqual([['src/a.js', 'src/b.js', 'src/c.js', 'src/a.js']]);
  });

  it('enforces complexity limits, ratcheting shrinks and loosening refusal', () => {
    expect(parseComplexityMessage("Function 'foo' has a complexity of 12. Maximum allowed is 10.")).toEqual({ name: 'foo', complexity: 12 });
    const measured = new Map([['src/a.js::newBad', 12], ['src/b.js::grew', 15], ['src/c.js::shrank', 11]]);
    const baseline = { 'src/b.js::grew': 14, 'src/c.js::shrank': 13, 'src/d.js::fixed': 12 };
    expect(checkComplexity(measured, baseline, { limit: COMPLEXITY_LIMIT })).toEqual({
      tooComplex: [{ key: 'src/a.js::newBad', value: 12, limit: 10 }],
      grew: [{ key: 'src/b.js::grew', value: 15, allowed: 14, limit: 10 }],
      stale: [
        { key: 'src/c.js::shrank', allowed: 13, value: 11, reason: 'shrank' },
        { key: 'src/d.js::fixed', allowed: 12, value: null, reason: 'fixed' }
      ]
    });
    expect(tightenBaseline(measured, baseline)).toEqual({ 'src/b.js::grew': 14, 'src/c.js::shrank': 11 });
    expect(grandfatherAll(measured)).toEqual({ 'src/a.js::newBad': 12, 'src/b.js::grew': 15, 'src/c.js::shrank': 11 });
    expect(findLoosening({ a: 12, b: 14 }, { a: 12, b: 15, c: 11 })).toEqual([
      { key: 'b', before: 14, after: 15 },
      { key: 'c', before: undefined, after: 11 }
    ]);
  });

  it('rejects baseline loosening in --pre-push mode', () => {
    const dir = makeTempDir('tally-arch-prepush-');
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    mkdirSync(join(dir, 'src'), { recursive: true });
    mkdirSync(join(dir, 'scripts'), { recursive: true });
    writeFileSync(join(dir, 'src/ok.js'), 'export const ok = 1;\n');
    writeFileSync(join(dir, BASELINE_PATH), JSON.stringify({ limit: 10, complexity: { 'src/a.js::f': 12 } }));
    git('init', '-q');
    git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.test');
    git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
    const baseSha = git('rev-parse', 'HEAD');

    writeFileSync(join(dir, BASELINE_PATH), JSON.stringify({ limit: 10, complexity: { 'src/a.js::f': 13 } }));
    git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'loosen');
    const tipSha = git('rev-parse', 'HEAD');

    const res = spawnSync(process.execPath, [join(process.cwd(), 'scripts/check-arch.mjs'), '--pre-push', 'origin', 'file://test'], {
      cwd: dir, input: `refs/heads/main ${tipSha} refs/heads/main ${baseSha}\n`, encoding: 'utf8'
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('raises src/a.js::f from 12 to 13');
  });

  it('enforces all ESLint architecture boundary and syntax rules without shadowing', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const lintCode = async (filePath, code) => (await eslint.lintText(code, { filePath }))[0].messages.map(m => `${m.ruleId}: ${m.message}`);

    expect(await lintCode('src/ledger/transfers.js', 'export const f = book => book.sql.exec("SELECT 1");')).toEqual(
      expect.arrayContaining([expect.stringContaining('Use Book methods instead of book.sql')])
    );
    expect(await lintCode('src/ledger/transfers.js', 'export const f = x => x.sql.exec("SELECT 1");')).toEqual(
      expect.arrayContaining([expect.stringContaining('Only src/ledger/book.js and src/ledger/schema.js may call .sql.exec')])
    );
    expect(await lintCode('src/api/user.js', 'export const f = env => env.LAUNCH_APPROVED === "true";')).toEqual(
      expect.arrayContaining([expect.stringContaining('Use topupsOpen(env)')])
    );
    expect(await lintCode('src/ledger/transfers.js', 'export const D = 86_400_000;')).toEqual(
      expect.arrayContaining([expect.stringContaining('Import DAY_MS from src/config.js')])
    );
    expect(await lintCode('src/ledger/transfers.js', "import { x } from './payment-compat.js'; export const y = x;")).toEqual(
      expect.arrayContaining([expect.stringContaining('Only src/ledger/book.js may import payment-compat.js')])
    );
    expect(await lintCode('src/ledger/transfers.js', "import { x } from '../api/user.js'; export const y = x;")).toEqual(
      expect.arrayContaining([expect.stringContaining('src/ledger/ is pure ledger code')])
    );
    expect(await lintCode('src/api/user.js', "import { Book } from '../ledger/book.js'; export const y = Book;")).toEqual(
      expect.arrayContaining([expect.stringContaining('API routes call LedgerDO via ledger()')])
    );
    expect(await lintCode('src/durable-objects/ledger-do.js', "import { assertAmount } from '../ledger/money.js'; export const y = assertAmount;")).toEqual(
      expect.arrayContaining([expect.stringContaining('Keep LedgerDO OPS thin')])
    );
    expect(await lintCode('packages/client/src/meter.js', "import { x } from '../../../src/config.js'; export const y = x;")).toEqual(
      expect.arrayContaining([expect.stringContaining('@tally/client must stay self-contained')])
    );
    expect(await lintCode('src/api/user.js', 'export function f(a){if(a){if(a){if(a){if(a){return 1;}}}return 0;}}')).toEqual(
      expect.arrayContaining([expect.stringContaining('max-depth')])
    );
  });
});
