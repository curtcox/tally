#!/usr/bin/env node
/**
 * Architecture checks with a ratcheting complexity baseline (docs/ARCH_TOOLING_SURVEY.md).
 *
 *   node scripts/check-arch.mjs                    check import cycles and complexity ratchet (CI)
 *   node scripts/check-arch.mjs --client           check packages/client/src only (client:release)
 *   node scripts/check-arch.mjs --update-baseline  lower or drop baseline entries after simplifying
 *   node scripts/check-arch.mjs --write-baseline   grandfather current complexity hotspots (initial setup)
 *   node scripts/check-arch.mjs --pre-push <remote> <url> < refs   (run by .githooks/pre-push)
 *
 * Zero new dependencies: runs ESLint's built-in `complexity` rule programmatically and checks
 * static relative imports for cycles. The baseline may only shrink, never grow.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, posix, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ESLint } from 'eslint';
import globals from 'globals';

export const BASELINE_PATH = 'scripts/arch-baseline.json';
export const COMPLEXITY_LIMIT = 10;
export const DEFAULT_ROOTS = ['src', 'packages/client/src'];
export const CLIENT_ROOTS = ['packages/client/src'];

const ZERO_SHA = /^0+$/;
const UPDATE_HINT = 'npm run check:arch -- --update-baseline';
const COMPLEXITY_MSG = /^(.*?) has a complexity of (\d+)\. Maximum allowed is \d+\.$/;
const IMPORT_RE = /(?:^|[;\n])\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/g;

function toPosix(path) {
  return path.split('\\').join('/');
}

/** Collects non-vendor, non-test `.js` files under `roots` as POSIX repo-relative paths. */
export function collectSources(roots = DEFAULT_ROOTS, cwd = process.cwd()) {
  const out = [];
  const walk = dir => {
    const abs = resolve(cwd, dir);
    if (!existsSync(abs)) return;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const rel = posix.join(toPosix(dir), entry.name);
      if (entry.isDirectory()) {
        if (rel === 'src/vendor' || rel.endsWith('/vendor')) continue;
        walk(rel);
      } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
        out.push(rel);
      }
    }
  };
  for (const root of roots) walk(root);
  return out.sort();
}

/** Strips JS comments so commented-out imports are ignored by static cycle analysis. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** Returns all unique directed import cycles across `files` (each cycle is a path array ending where it began). */
export function findImportCycles(files, cwd = process.cwd()) {
  const fileSet = new Set(files);
  const edges = new Map();
  for (const file of files) {
    const text = stripComments(readFileSync(resolve(cwd, file), 'utf8'));
    const deps = [];
    for (const match of text.matchAll(IMPORT_RE)) {
      const target = posix.normalize(posix.join(dirname(file), match[1]));
      if (fileSet.has(target)) deps.push(target);
    }
    edges.set(file, [...new Set(deps)].sort());
  }

  const state = new Map(); // 0/undef = unvisited, 1 = on stack, 2 = done
  const stack = [];
  const seen = new Set();
  const cycles = [];

  const visit = node => {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      const nextState = state.get(next);
      if (nextState === 1) {
        const loop = stack.slice(stack.indexOf(next));
        const min = loop.reduce((best, item) => (item < best ? item : best), loop[0]);
        const idx = loop.indexOf(min);
        const canonical = [...loop.slice(idx), ...loop.slice(0, idx), min];
        const key = canonical.join(' -> ');
        if (!seen.has(key)) { seen.add(key); cycles.push(canonical); }
      } else if (!nextState) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const file of files) {
    if (!state.get(file)) visit(file);
  }
  return cycles;
}

/** Extracts a stable function label from ESLint's complexity message. */
export function parseComplexityMessage(message) {
  const match = COMPLEXITY_MSG.exec(message);
  if (!match) return null;
  const [, subject, raw] = match;
  const named = /'([^']+)'/.exec(subject);
  return { name: named ? named[1] : subject.toLowerCase().replace(/\s+/g, '-'), complexity: Number(raw) };
}

/** Measures functions exceeding `limit` across `files` as a Map of `file::name` -> complexity. */
export async function measureComplexity(files, { cwd = process.cwd(), limit = COMPLEXITY_LIMIT } = {}) {
  if (!files.length) return new Map();
  const eslint = new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: [{
      files: ['**/*.js'],
      languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
      rules: { complexity: ['warn', limit] }
    }]
  });
  const results = await eslint.lintFiles(files);
  const measured = new Map();
  for (const result of results) {
    const file = toPosix(relative(cwd, result.filePath));
    for (const msg of result.messages) {
      if (msg.ruleId !== 'complexity') continue;
      const parsed = parseComplexityMessage(msg.message);
      if (!parsed) continue;
      const key = `${file}::${parsed.name}`;
      const existing = measured.get(key) ?? 0;
      if (parsed.complexity > existing) measured.set(key, parsed.complexity);
    }
  }
  return measured;
}

/**
 * Checks measured complexities against `limit` and `baseline` (filtered to `scopeFiles` if provided).
 * @param {Map<string, number>} measured `file::name` -> complexity (> limit)
 * @param {Record<string, number>} baseline `file::name` -> grandfathered complexity
 * @param {{ limit?: number, scopeFiles?: Set<string>|null }} [options]
 */
export function checkComplexity(measured, baseline, { limit = COMPLEXITY_LIMIT, scopeFiles = null } = {}) {
  const tooComplex = [];
  const grew = [];
  const stale = [];
  for (const [key, value] of measured) {
    if (value <= limit) continue;
    const allowed = baseline[key];
    if (allowed === undefined) tooComplex.push({ key, value, limit });
    else if (value > allowed) grew.push({ key, value, allowed, limit });
  }
  for (const [key, allowed] of Object.entries(baseline)) {
    const file = key.split('::')[0];
    if (scopeFiles && !scopeFiles.has(file)) continue;
    const value = measured.get(key);
    if (value === undefined || value <= limit) stale.push({ key, allowed, value: value ?? null, reason: 'fixed' });
    else if (value < allowed) stale.push({ key, allowed, value, reason: 'shrank' });
  }
  return { tooComplex, grew, stale };
}

/** Returns a tightened baseline (entries lowered or removed, never added or raised). */
export function tightenBaseline(measured, baseline, limit = COMPLEXITY_LIMIT) {
  const next = {};
  for (const [key, allowed] of Object.entries(baseline)) {
    const value = measured.get(key);
    if (value !== undefined && value > limit) next[key] = Math.min(value, allowed);
  }
  return sortKeys(next);
}

/** Grandfathers every current function above `limit` at its measured complexity. */
export function grandfatherAll(measured, limit = COMPLEXITY_LIMIT) {
  const next = {};
  for (const [key, value] of measured) {
    if (value > limit) next[key] = value;
  }
  return sortKeys(next);
}

/** Baseline entries a push adds or raises compared with what the remote already has. */
export function findLoosening(before, after) {
  return Object.entries(after)
    .filter(([key, value]) => before[key] === undefined || value > before[key])
    .map(([key, value]) => ({ key, before: before[key], after: value }));
}

function sortKeys(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => a.localeCompare(b)));
}

function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function parseBaseline(text) {
  const parsed = JSON.parse(text);
  return parsed.complexity || {};
}

function readBaselineFile(cwd = process.cwd()) {
  try {
    return parseBaseline(readFileSync(resolve(cwd, BASELINE_PATH), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function readBaselineAt(sha, cwd = process.cwd()) {
  try {
    return parseBaseline(git(['show', `${sha}:${BASELINE_PATH}`], cwd));
  } catch {
    return null;
  }
}

function writeBaseline(complexity, cwd = process.cwd()) {
  const document = {
    comment: `Functions over complexity ${COMPLEXITY_LIMIT} when the architecture check arrived. They may not grow; after simplifying one, run: ${UPDATE_HINT}. See scripts/check-arch.mjs.`,
    limit: COMPLEXITY_LIMIT,
    complexity
  };
  writeFileSync(resolve(cwd, BASELINE_PATH), `${JSON.stringify(document, null, 2)}\n`);
}

function reportProblems({ cycles, tooComplex, grew, stale }) {
  for (const cycle of cycles) console.error(`✗ Circular import: ${cycle.join(' -> ')}`);
  for (const item of tooComplex) console.error(`✗ ${item.key} has complexity ${item.value} (limit ${item.limit}). Simplify it instead of suppressing the rule.`);
  for (const item of grew) console.error(`✗ ${item.key} grew to complexity ${item.value} (ratchet allows ${item.allowed}, limit ${item.limit}).`);
  for (const item of stale) {
    const now = item.reason === 'fixed' ? `is now within the limit (${COMPLEXITY_LIMIT})` : `shrank to ${item.value}`;
    console.error(`✗ ${item.key} ${now} (baseline ${item.allowed}). Lock in the improvement: ${UPDATE_HINT}`);
  }
}

/** Runs both import-cycle detection and the complexity ratchet for `roots`. */
export async function runArchCheck({ roots = DEFAULT_ROOTS, cwd = process.cwd() } = {}) {
  const files = collectSources(roots, cwd);
  const cycles = findImportCycles(files, cwd);
  const measured = await measureComplexity(files, { cwd });
  const baseline = readBaselineFile(cwd);
  const scoped = roots === DEFAULT_ROOTS ? null : new Set(files);
  const complexity = checkComplexity(measured, baseline, { scopeFiles: scoped });
  return { files, cycles, measured, baseline, ...complexity };
}

function exists(sha, cwd) {
  try { git(['cat-file', '-e', `${sha}^{commit}`], cwd); return true; } catch { return false; }
}

function remoteDefaultSha(remote, cwd) {
  try { return git(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/HEAD`], cwd).trim(); } catch { return ''; }
}

async function runPrePush(remote, input, cwd = process.cwd()) {
  let failed = false;
  for (const line of input.split('\n')) {
    const [localRef, localSha, , remoteSha] = line.trim().split(/\s+/);
    if (!localSha || ZERO_SHA.test(localSha)) continue;
    const base = remoteSha && !ZERO_SHA.test(remoteSha) && exists(remoteSha, cwd) ? remoteSha : '';
    const baselineBase = base || remoteDefaultSha(remote, cwd);
    const tipBaseline = readBaselineAt(localSha, cwd) || {};
    const baseBaseline = (baselineBase && readBaselineAt(baselineBase, cwd)) || tipBaseline;
    for (const item of findLoosening(baseBaseline, tipBaseline)) {
      const change = item.before === undefined ? `adds ${item.key} (${item.after})` : `raises ${item.key} from ${item.before} to ${item.after}`;
      console.error(`✗ ${localRef}: ${BASELINE_PATH} ${change}. The complexity ratchet only moves down.`);
      failed = true;
    }
  }
  const tree = await runArchCheck({ cwd });
  if (tree.cycles.length || tree.tooComplex.length || tree.grew.length || tree.stale.length) {
    reportProblems(tree);
    failed = true;
  }
  if (failed) {
    console.error('\nPush rejected by the architecture check. Fix the structure; never raise the baseline.');
    return 1;
  }
  return 0;
}

async function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === '--pre-push') return runPrePush(rest[0] || 'origin', readFileSync(0, 'utf8'));
  if (mode === '--write-baseline') {
    const files = collectSources(DEFAULT_ROOTS);
    const complexity = grandfatherAll(await measureComplexity(files));
    writeBaseline(complexity);
    console.log(`Architecture baseline written with ${Object.keys(complexity).length} grandfathered functions.`);
    return 0;
  }
  if (mode === '--update-baseline') {
    const before = readBaselineFile();
    const files = collectSources(DEFAULT_ROOTS);
    const after = tightenBaseline(await measureComplexity(files), before);
    writeBaseline(after);
    console.log(`Architecture baseline tightened: ${Object.keys(before).length} → ${Object.keys(after).length} ratcheted functions.`);
    return main([]);
  }
  if (mode && mode !== '--client') {
    console.error(`Unknown option ${mode}. See the header of scripts/check-arch.mjs.`);
    return 2;
  }
  const roots = mode === '--client' ? CLIENT_ROOTS : DEFAULT_ROOTS;
  const result = await runArchCheck({ roots });
  const problems = result.cycles.length + result.tooComplex.length + result.grew.length + result.stale.length;
  if (problems) {
    reportProblems(result);
    return 1;
  }
  const ratcheted = mode === '--client'
    ? Object.keys(result.baseline).filter(k => result.files.includes(k.split('::')[0])).length
    : Object.keys(result.baseline).length;
  console.log(`✓ ${result.files.length} source files pass architecture checks (0 import cycles, ${ratcheted} complexity baselines in ${BASELINE_PATH}).`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  process.exitCode = await main(process.argv.slice(2));
}
