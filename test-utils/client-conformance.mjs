/** Portable client-meter vectors: only public factories, methods and an opaque storage adapter. */
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const suite = JSON.parse(readFileSync(new URL('../spec/vectors/client-meter.json', import.meta.url), 'utf8'));
if (suite.format !== 'tally-client-meter-v1') throw new Error('Unknown client conformance format');
export const CLIENT_VECTORS = suite.vectors;
if (new Set(CLIENT_VECTORS.map(v => v.id)).size !== CLIENT_VECTORS.length) throw new Error('Duplicate client vector id');

function storageFrom(snapshot = new Map()) {
  let rows = structuredClone(snapshot);
  return {
    async get(key) { return structuredClone(rows.get(key)); },
    async put(key, value) { rows.set(key, structuredClone(value)); },
    async delete(key) { return rows.delete(key); },
    async list({ prefix = '' } = {}) {
      return new Map([...rows].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => [key, structuredClone(value)]));
    },
    snapshot: () => structuredClone(rows),
    restore(snapshot) { rows = structuredClone(snapshot); }
  };
}

function match(expected, actual, bindings, path = 'result') {
  const wrong = message => [`${path}: ${message}`];
  if (typeof expected === 'string' && expected.startsWith('$')) {
    if (bindings.has(expected)) return isDeepStrictEqual(bindings.get(expected), actual) ? [] : wrong(`changed opaque id ${expected}`);
    if (typeof actual !== 'string' || !actual.length) return wrong(`expected nonempty opaque id ${expected}`);
    bindings.set(expected, actual);
    return [];
  }
  if (expected === null || typeof expected !== 'object') {
    return expected === actual ? [] : wrong(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  if ('$unorderedBy' in expected) {
    if (!Array.isArray(actual) || actual.length !== expected.items.length) return wrong('unordered array length differs');
    const key = expected.$unorderedBy;
    if (new Set(actual.map(item => item?.[key])).size !== actual.length) return wrong(`duplicate ${key}`);
    return expected.items.flatMap(item => match(item, actual.find(a => a?.[key] === item[key]), bindings, `${path}[${item[key]}]`));
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return wrong('array length differs');
    return expected.flatMap((item, i) => match(item, actual[i], bindings, `${path}[${i}]`));
  }
  if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return wrong('expected an object');
  return Object.entries(expected).flatMap(([key, value]) => match(value, actual[key], bindings, `${path}.${key}`));
}

function resolve(value, bindings) {
  if (typeof value === 'string' && value.startsWith('$')) {
    if (!bindings.has(value)) throw new Error(`Unbound opaque id ${value}`);
    return bindings.get(value);
  }
  if (Array.isArray(value)) return value.map(v => resolve(v, bindings));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, bindings)])) : value;
}

/**
 * Runs a vector against an adapter exporting createMeter(options) and localMeter(options).
 * Returns diagnostic strings, empty on success. No client or Worker implementation is imported.
 */
export async function runClientVector(vector, adapter) {
  const config = { ...suite.defaults, ...vector.config, policy: { ...suite.defaults.policy, ...vector.config?.policy } };
  const bindings = new Map(), checkpoints = new Map(), requests = new Map(), failures = [];
  let storage = storageFrom(), clock = config.now, index = 0, meter, local;
  const frames = vector.ledger ?? [];
  const check = (expected, actual, path) => failures.push(...match(expected, actual, bindings, path));
  const fetcher = async request => {
    const frame = frames[index++], url = new URL(request.url);
    if (!frame) {
      failures.push(`unexpected ledger request ${request.method} ${url.pathname}`);
      throw new Error('Unexpected ledger request');
    }
    const at = `ledger ${index}`;
    check('POST', request.method, `${at}.method`);
    check(config.origin, url.origin, `${at}.origin`);
    check(`Service ${config.key}`, request.headers.get('Authorization'), `${at}.authorization`);
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) failures.push(`${at}: missing JSON content type`);
    if (url.pathname === '/v1/service/leases') {
      const key = request.headers.get('Idempotency-Key');
      if (!key || key.length > 255) failures.push(`${at}: invalid lease Idempotency-Key`);
    }
    const body = await request.json();
    check(frame.request, { path: url.pathname, body, headers: Object.fromEntries(request.headers) }, at);
    if (frame.same_body_as && !isDeepStrictEqual(requests.get(frame.same_body_as), body)) failures.push(`${at}: replay body changed from ${frame.same_body_as}`);
    if (frame.same_items_as) {
      const prior = requests.get(frame.same_items_as)?.items ?? [];
      if (body.items.some(item => !isDeepStrictEqual(prior.find(p => p.settlement_id === item.settlement_id), item))) {
        failures.push(`${at}: replay item changed from ${frame.same_items_as}`);
      }
    }
    if (frame.id) requests.set(frame.id, structuredClone(body));
    if (frame.checkpoint) checkpoints.set(frame.checkpoint, storage.snapshot());
    if (frame.response.transport_error) throw new Error(frame.response.transport_error);
    const reply = frame.response.by_account
      ? { results: body.items.map(item => frame.response.by_account[item.account] ?? null) }
      : frame.response.body;
    return new Response(frame.response.raw ?? JSON.stringify(resolve(reply, bindings)), {
      status: frame.response.status ?? 200, headers: { 'Content-Type': 'application/json' }
    });
  };
  function restart() {
    meter = adapter.createMeter({ service: config.service, storage, now: () => clock, jitter: () => 0,
      policy: config.policy, ledger: { key: config.key, origin: config.origin, fetch: fetcher } });
    local = adapter.localMeter({ storage, now: () => clock, policy: config.policy });
  }
  const localOps = new Set(['authorize', 'reserve', 'commit', 'release', 'refund', 'state']);
  const meterOps = new Set([...localOps, 'ensure', 'refresh', 'flush', 'nextFlushAt']);
  async function execute(step, transaction = null) {
    if (step.op === 'advance') {
      if (!Number.isSafeInteger(step.ms) || step.ms < 0) throw new Error('Invalid clock advance');
      clock += step.ms; return;
    }
    if (step.op === 'restart') {
      if (step.checkpoint) {
        if (!checkpoints.has(step.checkpoint)) throw new Error('Unknown storage checkpoint');
        storage = storageFrom(checkpoints.get(step.checkpoint));
      }
      restart(); return;
    }
    if (step.op === 'parallel') return Promise.all(step.steps.map(child => execute(child)));
    if (step.op === 'transaction') {
      const tx = storageFrom(storage.snapshot());
      const actor = adapter.localMeter({ storage: tx, now: () => clock, policy: config.policy });
      for (const [i, child] of step.steps.entries()) await checked(child, `transaction step ${i + 1}`, actor);
      if (step.commit) storage.restore(tx.snapshot());
      return;
    }
    const isLocal = !!transaction || step.target === 'local';
    if (!(isLocal ? localOps : meterOps).has(step.op)) throw new Error(`Unknown ${isLocal ? 'local' : 'meter'} operation ${step.op}`);
    const actor = transaction || (isLocal ? local : meter);
    return actor[step.op](...resolve(step.args ?? [], bindings));
  }
  async function checked(step, label, transaction) {
    let result, error;
    try { result = await execute(step, transaction); } catch (caught) { error = caught; }
    if (step.expect_error === true) {
      if (!error) failures.push(`${label}: expected rejection`);
    } else if (error) failures.push(`${label}: ${error.message}`);
    else {
      if ('expect' in step) check(step.expect, result, label);
      if (step.expect_counts) check(step.expect_counts, {
        ok: result.filter(r => r?.ok === true).length, refused: result.filter(r => r?.ok === false).length
      }, `${label}.counts`);
    }
  }
  try {
    restart();
    for (const [i, step] of vector.steps.entries()) {
      await checked(step, `${vector.id} step ${i + 1} ${step.op}`);
      if (failures.length) break;
    }
  } catch (error) { failures.push(error.message); }
  if (index < frames.length) failures.push(`${frames.length - index} expected ledger requests were not made`);
  return failures;
}
