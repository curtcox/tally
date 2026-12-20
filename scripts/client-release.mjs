#!/usr/bin/env node
/** Prepares, verifies and tags immutable client releases; never moves an existing tag. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MANIFEST = 'packages/client/release.json';
const SOURCE = 'packages/client/src';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (root, args) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();

/** The version and exact bytes copied by client:sync, independent of unrelated commits. */
export function clientSnapshot(root = ROOT) {
  const pkg = JSON.parse(readFileSync(resolve(root, 'packages/client/package.json'), 'utf8'));
  if (pkg.name !== '@tally/client' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Expected @tally/client with a numeric major.minor.patch version');
  const files = readdirSync(resolve(root, SOURCE))
    .filter(f => (f.endsWith('.js') || f.endsWith('.d.ts')) && !f.endsWith('.test.js')).sort();
  return { format: 'tally-client-release-v1', name: pkg.name, version: pkg.version, tag: `client-v${pkg.version}`,
    files: Object.fromEntries(files.map(f => [f, hash(readFileSync(resolve(root, SOURCE, f)))])) };
}

function verifyTag(root, release) {
  let exists;
  try { exists = git(root, ['rev-parse', '--verify', `refs/tags/${release.tag}^{commit}`]); } catch { return false; }
  if (exists) {
    const tagged = JSON.parse(git(root, ['show', `refs/tags/${release.tag}:${MANIFEST}`]));
    if (!isDeepStrictEqual(tagged, release)) throw new Error(`${release.tag} already exists with a different manifest; bump the version`);
    for (const [file, digest] of Object.entries(release.files)) {
      const bytes = execFileSync('git', ['show', `refs/tags/${release.tag}:${SOURCE}/${file}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      if (hash(bytes) !== digest) throw new Error(`${release.tag} does not contain the declared bytes for ${file}`);
    }
  }
  return true;
}

/** Refuses unversioned source drift before a sync can replace a service's vendor directory. */
export function verifyClientRelease(root = ROOT) {
  const release = JSON.parse(readFileSync(resolve(root, MANIFEST), 'utf8'));
  if (!isDeepStrictEqual(release, clientSnapshot(root))) throw new Error('Client source differs from release.json; bump its version and run client:release -- --prepare');
  verifyTag(root, release);
  return release;
}

/** Runs ESLint and architecture checks (cycles + complexity ratchet) on distributed `packages/client/src` files. */
export function verifyClientArchitecture(root = ROOT) {
  const eslintBin = resolve(ROOT, 'node_modules/eslint/bin/eslint.js');
  const checkArch = resolve(ROOT, 'scripts/check-arch.mjs');
  if (!existsSync(eslintBin) || !existsSync(checkArch)) return;
  const jsFiles = readdirSync(resolve(root, SOURCE))
    .filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))
    .sort()
    .map(f => `${SOURCE}/${f}`);
  if (jsFiles.length) {
    try {
      execFileSync(process.execPath, [eslintBin, '--config', resolve(ROOT, 'eslint.config.js'), ...jsFiles], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      throw new Error(`Client lint/architecture checks failed:\n${error.stdout?.toString() || error.stderr?.toString() || error.message}`, { cause: error });
    }
  }
  try {
    execFileSync(process.execPath, [checkArch, '--client'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    throw new Error(`Client architecture checks failed:\n${error.stderr?.toString() || error.stdout?.toString() || error.message}`, { cause: error });
  }
}

/** Executes one release operation. Tagging requires a clean checkout containing the manifest. */
export function releaseClient(mode = '--check', root = ROOT) {
  if (!['--prepare', '--check', '--tag'].includes(mode)) throw new Error('usage: npm run client:release -- [--prepare|--check|--tag]');
  verifyClientArchitecture(root);
  if (mode === '--prepare') {
    const release = clientSnapshot(root);
    verifyTag(root, release);
    writeFileSync(resolve(root, MANIFEST), `${JSON.stringify(release, null, 2)}\n`);
    return `Prepared ${release.tag}; commit and tag it after validation.`;
  }
  const release = verifyClientRelease(root);
  if (mode === '--check') return `Verified ${release.tag} manifest, client bytes and architecture checks.`;
  if (git(root, ['status', '--porcelain'])) throw new Error('Commit the validated release in a clean checkout before tagging');
  if (verifyTag(root, release)) return `${release.tag} already exists unchanged.`;
  git(root, ['tag', '-a', release.tag, '-m', `@tally/client ${release.version}`]);
  return `Created ${release.tag}; push the branch and tag together to publish.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(releaseClient(process.argv[2])); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
