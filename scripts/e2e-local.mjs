#!/usr/bin/env node
/**
 * End to end against a real local Worker (`wrangler dev --local`, wrangler.local.toml): top-up
 * (local dev route) → allowance → local metering with @tally/client → settlement → statement, then
 * the operator's deep health check. CI runs it; so can you: `npm run test:e2e`.
 * Set TALLY_E2E_URL to test a Worker that is already running instead.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { VECTORS, localAuth, runVector } from '../test-utils/conformance.mjs';
import { createMeter, memoryStorage } from '../packages/client/src/index.js';
import { runLocalUserVectors } from '../test-utils/local-user-conformance.mjs';

const PORT = Number(process.env.TALLY_E2E_PORT ?? 8790);
const BASE = process.env.TALLY_E2E_URL ?? `http://localhost:${PORT}`;
const OPERATOR = { Authorization: 'LocalDev local-operator', 'X-Operator-Key': 'local-operator-key-not-secret-0000' };
const run = `e2e-${Date.now()}`;
const user = `user-${run}`;

function assert(condition, message, detail) {
  if (!condition) throw new Error(`${message}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
}

async function call(method, path, { body, headers = {}, key = method === 'GET' ? null : `${run}-${Math.random()}` } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...headers }
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, body: data, headers: Object.fromEntries(res.headers) };
}

async function waitForHealth(timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`tally did not start at ${BASE}`);
}

async function main() {
  let dev = null;
  if (!process.env.TALLY_E2E_URL) {
    dev = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.local.toml', '--local', '--port', String(PORT), '--var', `APP_ORIGIN:${BASE}`, '--persist-to', `.wrangler/e2e-${run}`], {
      stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' }
    });
    let log = '';
    dev.stdout.on('data', d => { log += d; }); dev.stderr.on('data', d => { log += d; });
    dev.on('exit', code => { if (code) console.error(log.slice(-4000)); });
  }
  try {
    await waitForHealth();
    const service = `e2e${Date.now().toString(36)}`.slice(0, 20);
    const reg = await call('POST', '/v1/admin/services', { body: { id: service, name: 'e2e', settings: { settle_count: 10 } }, headers: OPERATOR });
    assert(reg.status === 200 && reg.body.service_key, 'register service', reg);

    const topup = await call('POST', '/v1/dev/topups', { body: { credit_microdollars: 20_000_000 }, headers: { Authorization: `LocalDev ${user}` } });
    assert(topup.status === 200, 'top-up', topup);
    const allocate = await call('POST', `/v1/allowances/${service}`, { body: { amount_microdollars: 5_000_000 }, headers: { Authorization: `LocalDev ${user}` } });
    assert(allocate.status === 200, 'allowance', allocate);

    let ledgerCalls = 0;
    const meter = createMeter({ service, storage: memoryStorage(), policy: { leaseWant: 100_000 }, ledger: { key: reg.body.service_key, origin: BASE, fetch: request => { ledgerCalls++; return fetch(request); } } });
    for (let i = 0; i < 25; i++) assert((await meter.authorize(user, 1_200)).ok, `action ${i}`);
    assert(ledgerCalls === 1, 'one lease call for 25 actions', ledgerCalls);
    const flushed = await meter.flush();
    assert(flushed.sent === 1 && flushed.failed === 0, 'settlement', flushed);

    // The service protocol's conformance vectors (spec/service-protocol.md).
    for (const [i, vector] of VECTORS.entries()) {
      const failures = await runVector(vector, `${Date.now().toString(36)}${i}`, {
        register: id => call('POST', '/v1/admin/services', { body: { id, name: id }, headers: OPERATOR }),
        send: ({ as, method, path, body, key }) => call(method, path, { body, key, headers: localAuth(as) })
      });
      assert(failures.length === 0, 'conformance', failures);
    }
    const userCases = await runLocalUserVectors(BASE, call, OPERATOR);
    console.log(`✓ ${userCases} core user-route vectors against workerd`);

    const statement = await call('GET', '/v1/statement', { headers: { Authorization: `LocalDev ${user}` } });
    assert(statement.status === 200 && statement.body.balance_microdollars === 15_000_000, 'statement balance', statement.body);
    const hold = statement.body.holds.find(h => h.service === service);
    assert(hold?.held_microdollars === 4_970_000, 'hold after settlement', hold);
    assert(['topup', 'allocate', 'settle'].every(k => statement.body.history.some(h => h.kind === k)), 'history', statement.body.history);

    const health = await call('GET', '/health?deep=1', { headers: OPERATOR });
    assert(health.status === 200 && health.body.ok === true, 'books balance', health.body);
    const page = await fetch(`${BASE}/`);
    assert(page.ok && (await page.text()).includes('<title>tally'), 'statement page is served');
    console.log('✓ e2e: top-up → allowance → metering → settlement → statement, books balanced');
  } finally {
    // npx → wrangler → workerd: stop the whole process group, or workerd keeps the port.
    if (dev) {
      try { process.kill(-dev.pid, 'SIGTERM'); } catch { dev.kill('SIGTERM'); }
      rmSync(`.wrangler/e2e-${run}`, { recursive: true, force: true });
    }
  }
}

main().then(() => process.exit(0), error => { console.error(`✗ e2e failed: ${error.message}`); process.exit(1); });
