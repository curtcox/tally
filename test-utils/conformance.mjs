/** Runs the service protocol's vectors (spec/service-protocol.md) through `send`. */
import { readFileSync } from 'node:fs';

export const VECTORS = JSON.parse(readFileSync(new URL('../spec/vectors/service-protocol.json', import.meta.url), 'utf8')).vectors;

/** Every field in `expected` that `actual` does not match, as "path: got X". */
function mismatches(expected, actual, path = '') {
  if (expected === null || typeof expected !== 'object') return expected === actual ? [] : [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  return Object.entries(expected).flatMap(([k, v]) => mismatches(v, actual?.[k], `${path}.${k}`));
}

/**
 * Runs one vector. `register(service)` makes the service known; `send({ as, method, path, body, key })`
 * returns `{ status, body }`. Returns the failures (empty when it passes).
 */
export async function runVector(vector, run, { register, send }) {
  const names = Object.fromEntries(['u', 'svc', 's1', 's2', 'k1'].map(n => [n, n === 'svc' ? `v${run}` : `${n}-${run}`]));
  const steps = JSON.parse(JSON.stringify(vector.steps).replace(/\$(svc|u|s1|s2|k1)\b/g, (_, n) => names[n]));
  await register(names.svc);
  for (const [i, step] of steps.entries()) {
    const key = step.key ?? (step.method === 'GET' ? '' : `${run}-step-${i}`);
    const actual = await send({ ...step, key });
    const wrong = mismatches(step.expect, actual);
    for (const path of step.absent ?? []) {
      const parts = path.split('.'); const last = parts.pop();
      const parent = parts.reduce((value, part) => value?.[part], actual);
      if (parent && Object.hasOwn(parent, last)) wrong.push(`${path}: must be absent`);
    }
    if (wrong.length) return wrong.map(w => `${vector.id} step ${i + 1} ${step.method} ${step.path} ${w}`);
  }
  return [];
}

/** Headers for a step's `as` in local mode. */
export function localAuth(as) {
  const [kind, id] = as.split(':');
  return kind === 'user' ? { Authorization: `LocalDev ${id}` } : kind === 'service' ? { Authorization: `LocalService ${id}` } : {};
}
