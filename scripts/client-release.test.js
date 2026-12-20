import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, releaseClient, verifyClientRelease } from './client-release.mjs';

let repo;
const write = (path, text) => writeFileSync(join(repo, path), text);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const commit = () => { git('add', '.'); git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'); };

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'tally-client-release-'));
  mkdirSync(join(repo, 'packages/client/src'), { recursive: true });
  write('packages/client/package.json', JSON.stringify({ name: '@tally/client', version: '1.2.3' }));
  write('packages/client/src/index.js', 'export const version = 1;\n');
  write('packages/client/src/index.d.ts', 'export declare const version: number;\n');
  write('packages/client/src/index.test.js', 'not distributed\n');
  git('init', '-q');
  git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
  git('config', 'tag.gpgSign', 'false');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

it('requires a matching version and exact distributed bytes, excluding tests', () => {
  releaseClient('--prepare', repo);
  expect(Object.keys(verifyClientRelease(repo).files)).toEqual(['index.d.ts', 'index.js']);
  write('packages/client/src/index.test.js', 'test-only change\n');
  expect(() => verifyClientRelease(repo)).not.toThrow();
  write('packages/client/src/index.js', 'export const version = 2;\n');
  expect(() => verifyClientRelease(repo)).toThrow(/differs from release.json/);
});

it('tags only a clean committed release and never replaces an existing tag', () => {
  releaseClient('--prepare', repo);
  expect(() => releaseClient('--tag', repo)).toThrow(/clean checkout/);
  commit();
  releaseClient('--tag', repo);
  const first = git('rev-parse', 'refs/tags/client-v1.2.3');
  expect(git('cat-file', '-t', first)).toBe('tag');
  expect(git('rev-parse', 'client-v1.2.3^{commit}')).toBe(git('rev-parse', 'HEAD'));
  expect(releaseClient('--tag', repo)).toContain('already exists unchanged');
  write('packages/client/src/index.js', 'export const version = 2;\n');
  expect(() => releaseClient('--prepare', repo)).toThrow(/already exists with a different manifest/);
  expect(git('rev-parse', 'refs/tags/client-v1.2.3')).toBe(first);
  write('packages/client/package.json', JSON.stringify({ name: '@tally/client', version: '1.2.4' }));
  releaseClient('--prepare', repo);
  expect(verifyClientRelease(repo).tag).toBe('client-v1.2.4');
});

it('rejects a tag whose source bytes disagree with its manifest', () => {
  releaseClient('--prepare', repo);
  write('packages/client/src/index.js', 'tampered tagged bytes\n');
  commit(); git('tag', '-a', 'client-v1.2.3', '-m', 'bad fixture');
  write('packages/client/src/index.js', 'export const version = 1;\n');
  expect(() => verifyClientRelease(repo)).toThrow(/does not contain the declared bytes/);
});

it('syncs identical output across unrelated commits and preserves the target on source drift', () => {
  mkdirSync(join(repo, 'scripts'));
  for (const name of ['client-release.mjs', 'sync-client.mjs']) copyFileSync(join(ROOT, 'scripts', name), join(repo, 'scripts', name));
  releaseClient('--prepare', repo); commit(); releaseClient('--tag', repo);
  const run = target => spawnSync(process.execPath, ['scripts/sync-client.mjs', target], { cwd: repo, encoding: 'utf8' });
  const a = join(repo, 'vendor-a'), b = join(repo, 'vendor-b');
  expect(run(a).status).toBe(0);
  write('unrelated.md', 'docs only\n'); commit();
  expect(run(b).status).toBe(0);
  expect(readdirSync(a)).toEqual(['README.md', 'index.d.ts', 'index.js']);
  for (const name of readdirSync(a)) expect(readFileSync(join(a, name))).toEqual(readFileSync(join(b, name)));
  const before = readFileSync(join(b, 'README.md'));
  write('packages/client/src/index.js', 'unreleased change\n');
  expect(run(b).status).toBe(1);
  expect(readFileSync(join(b, 'README.md'))).toEqual(before);
  expect(readFileSync(join(b, 'index.js'), 'utf8')).toBe('export const version = 1;\n');
});

it('runs architecture checks on packages/client during release operations', () => {
  write('packages/client/src/index.js', "import { x } from '../../../src/config.js';\nexport const version = x;\n");
  expect(() => releaseClient('--prepare', repo)).toThrow(/architecture checks failed/);

  write('packages/client/src/a.js', "import { b } from './b.js';\nexport const a = b;\n");
  write('packages/client/src/b.js', "import { a } from './a.js';\nexport const b = a;\n");
  write('packages/client/src/index.js', 'export const version = 1;\n');
  expect(() => releaseClient('--prepare', repo)).toThrow(/Circular import/);
});
