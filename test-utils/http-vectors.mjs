/** Implementation-neutral HTTP vector runner; adapters own isolated identity, storage and payments. */
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

/** Loads a portable suite without importing a ledger implementation. */
export function readHttpVectors(files) {
  const vectors = files.flatMap(file => {
    const suite = JSON.parse(readFileSync(new URL(`../spec/vectors/${file}`, import.meta.url), 'utf8'));
    if (suite.format !== 'tally-http-v1') throw new Error(`Unsupported HTTP vector format: ${file}`);
    return suite.vectors;
  });
  if (new Set(vectors.map(v => v.id)).size !== vectors.length) throw new Error('Duplicate HTTP vector ids');
  return vectors;
}

function substitute(value, vars) {
  if (typeof value === 'string') {
    const whole = /^\{\{([\w-]+)\}\}$/.exec(value);
    const get = name => { if (!vars.has(name)) throw new Error(`Unknown variable ${name}`); return vars.get(name); };
    return whole ? get(whole[1]) : value.replace(/\{\{([\w-]+)\}\}/g, (_, name) => String(get(name)));
  }
  if (Array.isArray(value)) return value.map(v => substitute(v, vars));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, vars)])) : value;
}

function compare(expected, actual, path = 'response') {
  const bad = text => [`${path}: ${text}`];
  if (expected === null || typeof expected !== 'object') return expected === actual ? [] : bad(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  if ('$type' in expected) {
    const ok = expected.$type === 'integer' ? Number.isSafeInteger(actual) : expected.$type === 'string' && typeof actual === 'string' && actual.length > 0;
    return ok ? [] : bad(`expected ${expected.$type}`);
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return bad('array length differs');
    return expected.flatMap((item, i) => compare(item, actual[i], `${path}[${i}]`));
  }
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return bad('expected object');
  return Object.entries(expected).flatMap(([key, value]) => compare(value, actual[key], `${path}.${key}`));
}

const at = (value, path) => path.split('.').reduce((v, key) => v?.[key], value);

function envelope(actual, origin, label) {
  const failures = [];
  if (!actual.headers?.['content-type']?.startsWith('application/json')) failures.push(`${label}: missing JSON content type`);
  if (!actual.headers?.['cache-control']?.toLowerCase().split(',').map(s => s.trim()).includes('no-store')) failures.push(`${label}: response must not be cached`);
  if (actual.status >= 400 && (typeof actual.body?.error !== 'string' || !actual.body.error || typeof actual.body?.code !== 'string')) failures.push(`${label}: invalid error envelope`);
  if (actual.status === 402 && actual.body?.topup_url !== `${origin}/?topup=1`) failures.push(`${label}: missing balance-refusal topup_url`);
  return failures;
}

/** Runs one HTTP scenario, returning diagnostics rather than interpreting implementation internals. */
export async function runHttpVector(vector, adapter) {
  let scenario;
  const failures = [], vars = new Map(), saved = new Map();
  try {
    scenario = await adapter.createScenario(vector.setup ?? {});
    vars.set('origin', scenario.origin);
    vars.set('site', scenario.site);
    for (const [i, step] of vector.steps.entries()) {
      const label = `${vector.id} step ${i + 1}`;
      const input = substitute(step, vars);
      let actual;
      if (step.request) {
        const request = input.request;
        if (!('key' in request) && request.method !== 'GET') request.key = `${vector.id}-${i}`;
        actual = await scenario.send(request);
        // These headers and error fields are part of the HTTP contract, not per-fixture boilerplate.
        failures.push(...envelope(actual, scenario.origin, label));
      } else if (step.parallel) {
        actual = await Promise.all(input.parallel.map((request, n) => scenario.send({ ...request, key: request.key ?? `${vector.id}-${i}-${n}` })));
        for (const [n, response] of actual.entries()) failures.push(...envelope(response, scenario.origin, `${label}[${n}]`));
      } else if (step.control) actual = await scenario.control(input.control);
      else throw new Error(`${label}: missing request or control`);
      if ('expect' in step) failures.push(...compare(input.expect, actual, label));
      for (const field of input.absent ?? []) if (at(actual, field) !== undefined) failures.push(`${label}: ${field} must be absent`);
      for (const text of input.forbid ?? []) if (JSON.stringify(actual.body).includes(text)) failures.push(`${label}: response disclosed forbidden text ${JSON.stringify(text)}`);
      for (const [name, path] of Object.entries(step.capture ?? {})) {
        const value = at(actual, path);
        if (!((typeof value === 'string' && value.length) || Number.isSafeInteger(value))) throw new Error(`${label}: invalid capture ${name}`);
        vars.set(name, value);
      }
      if (step.save) saved.set(step.save, structuredClone(actual));
      if (step.same_as) {
        const previous = saved.get(step.same_as);
        if (!previous) throw new Error(`${label}: unknown saved response ${step.same_as}`);
        for (const path of step.same_fields ?? ['status', 'body']) {
          if (!isDeepStrictEqual(at(previous, path), at(actual, path))) failures.push(`${label}: replay changed ${path}`);
        }
      }
      if (failures.length) break;
    }
  } catch (error) { failures.push(`${vector.id}: ${error.message}`); }
  finally { try { await scenario?.close?.(); } catch (error) { failures.push(`${vector.id}: cleanup failed: ${error.message}`); } }
  return failures;
}
