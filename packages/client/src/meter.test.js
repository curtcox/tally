/**
 * The meter against the real tally Worker and ledger (test-utils/env.js): leases, local metering,
 * batched settlement, retries, withdrawals and failing closed.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import worker from '../../../src/index.js';
import { makeEnv } from '../../../test-utils/env.js';
import { createMeter, localMeter, memoryStorage } from './index.js';

let t; let key; let storage; let clock; let down; let ledgerCalls;
const meter = (policy = {}) => createMeter({
  service: 'cronly', storage, now: () => clock, jitter: () => 0, policy,
  ledger: { key, origin: 'https://tally.test', fetch: async request => { ledgerCalls.push(new URL(request.url).pathname); if (down) throw new Error('unreachable'); return worker.fetch(request, t.env); } }
});
const book = () => t.ledger.book;

beforeEach(async () => {
  t = await makeEnv(); storage = memoryStorage(); clock = Date.now(); down = false; ledgerCalls = [];
  key = await t.registerService('cronly', { settle_count: 5, settle_amount: 1_000_000 });
  await t.topup('alice');
  await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 2_000_000 } });
});

describe('metering', () => {
  it('leases once, then meters locally with no ledger call per action', async () => {
    const m = meter({ leaseWant: 100_000 });
    expect(await m.authorize('alice', 1_000)).toMatchObject({ ok: true, settle_due: false });
    expect(ledgerCalls).toEqual(['/v1/service/leases']);
    for (let i = 0; i < 3; i++) await m.authorize('alice', 1_000);
    expect(ledgerCalls).toHaveLength(1);
    expect(await m.state('alice')).toMatchObject({ leased_microdollars: 100_000, consumed_microdollars: 4_000, remaining_microdollars: 96_000 });
    expect(book().balance('revenue:cronly')).toBe(0);
  });

  it('settles when the count is reached, and one settlement renews the lease', async () => {
    const m = meter({ leaseWant: 100_000 });
    let last;
    for (let i = 0; i < 5; i++) last = await m.authorize('alice', 2_000);
    expect(last.settle_due).toBe(true);
    expect(await m.flush()).toMatchObject({ sent: 1, failed: 0 });
    expect(book().balance('revenue:cronly')).toBe(10_000);
    expect(book().balance('hold:alice:cronly')).toBe(1_990_000);
    expect(await m.state('alice')).toMatchObject({ consumed_microdollars: 0, settling_microdollars: 0 });
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('flush settles only what is due unless asked for everything', async () => {
    const m = meter();
    await m.authorize('alice', 1_000);
    expect((await m.flush()).sent).toBe(0);
    expect((await m.flush(undefined, { all: true })).sent).toBe(1);
    expect(book().balance('revenue:cronly')).toBe(1_000);
  });

  it('settles by age, and says when the next flush is due', async () => {
    const m = meter();
    await m.authorize('alice', 1_000);
    const policy = t.ledger.book.row('SELECT settle_max_age_ms FROM services WHERE id = ?', 'cronly').settle_max_age_ms;
    expect(await m.nextFlushAt()).toBe(clock + policy);
    clock += policy;
    expect((await m.flush()).sent).toBe(1);
    expect(await m.nextFlushAt()).toBeNull();
  });

  it('reserves the maximum and commits the actual cost', async () => {
    const m = meter();
    const r = await m.reserve('alice', 40_000);
    expect(r.ok).toBe(true);
    expect((await m.state('alice')).reserved_microdollars).toBe(40_000);
    await m.commit(r, 12_000);
    expect(await m.state('alice')).toMatchObject({ reserved_microdollars: 0, consumed_microdollars: 12_000 });
    const other = await m.reserve('alice', 10_000);
    await m.release(other);
    expect((await m.state('alice')).consumed_microdollars).toBe(12_000);
    expect((await m.commit(other, 0)).code).toBe('unknown_reservation');
    const third = await m.reserve('alice', 5);
    await expect(m.commit(third, 6)).rejects.toThrow(/exceed/);
  });

  it('refunds unsettled consumption locally and reports what was already settled', async () => {
    const m = meter({ leaseWant: 100_000 });
    await m.authorize('alice', 7_000);
    expect(await m.refund('alice', 3_000)).toEqual({ ok: true, refunded_microdollars: 3_000, remainder_microdollars: 0 });
    expect((await m.state('alice')).consumed_microdollars).toBe(4_000);
    await m.flush('alice', { all: true });
    expect(book().balance('revenue:cronly')).toBe(4_000);
    // Settled already: nothing local to give back, so all of it is the caller's to return.
    expect(await m.refund('alice', 1_000)).toEqual({ ok: true, refunded_microdollars: 0, remainder_microdollars: 1_000 });
    await m.authorize('alice', 2_000);
    expect(await m.refund('alice', 5_000)).toEqual({ ok: true, refunded_microdollars: 2_000, remainder_microdollars: 3_000 });
    expect(await m.state('alice')).toMatchObject({ consumed_microdollars: 0, settle_due: false });
  });

  it('takes integer micro-dollars only', async () => {
    const m = meter();
    await expect(m.authorize('alice', 1.5)).rejects.toThrow(/integer/);
    await expect(m.authorize('alice', -1)).rejects.toThrow(/integer/);
  });
});

describe('fails closed', () => {
  it('refuses an action the hold cannot cover', async () => {
    const m = meter();
    expect(await m.authorize('alice', 2_000_001)).toMatchObject({ ok: false, code: 'allowance_exhausted', required_microdollars: 2_000_001 });
    expect(await m.authorize('bob', 1)).toMatchObject({ ok: false, code: 'allowance_exhausted' });
  });

  it('refuses when tally is unreachable and the lease does not cover the action', async () => {
    const m = meter({ leaseWant: 10_000 });
    await m.authorize('alice', 1_000);
    down = true;
    expect((await m.authorize('alice', 5_000)).ok).toBe(true); // still inside the lease
    expect(await m.authorize('alice', 50_000)).toMatchObject({ ok: false, code: 'ledger_unavailable' });
  });

  it('refuses once the lease expires, whatever is left on it', async () => {
    const m = meter({ leaseWant: 100_000 });
    await m.authorize('alice', 1_000);
    down = true;
    clock += 25 * 3600_000;
    expect(await m.authorize('alice', 1)).toMatchObject({ ok: false, code: 'ledger_unavailable' });
  });

  it('a wrong key is unavailable, never free', async () => {
    key = 'tly_cronly_' + 'f'.repeat(64);
    expect(await meter().authorize('alice', 1)).toMatchObject({ ok: false, code: 'ledger_unavailable' });
  });

  it('never consumes more than tally leased: the service is never owed', async () => {
    const m = meter({ leaseWant: 300_000 });
    let served = 0;
    for (let i = 0; i < 100; i++) if ((await m.authorize('alice', 30_000)).ok) served += 30_000;
    await m.flush('alice');
    expect(served).toBe(1_980_000);
    expect(book().balance('revenue:cronly')).toBe(served);
    expect(t.ledger.call('check').ok).toBe(true);
  });
});

describe('settlement retries', () => {
  it('stores the settlement id before sending, and a retry after a failure posts once', async () => {
    const m = meter();
    for (let i = 0; i < 5; i++) await m.authorize('alice', 1_000);
    down = true;
    expect(await m.flush()).toMatchObject({ sent: 0, failed: 1 });
    const [pending] = [...(await storage.list({ prefix: 'tally:s:' })).values()];
    expect(pending).toMatchObject({ amount: 5_000, attempts: 1 });
    expect(await m.nextFlushAt()).toBe(clock + 400);
    expect((await m.state('alice')).settling_microdollars).toBe(5_000);
    down = false;
    expect((await m.flush()).sent).toBe(0); // backoff not over yet
    clock += 400;
    expect((await m.flush()).sent).toBe(1);
    expect(book().balance('revenue:cronly')).toBe(5_000);
    expect((await storage.list({ prefix: 'tally:s:' })).size).toBe(0);
  });

  it('a settlement that reached tally but whose answer was lost is not charged twice', async () => {
    const m = meter();
    for (let i = 0; i < 5; i++) await m.authorize('alice', 1_000);
    const realFetch = worker.fetch;
    let lose = true;
    const lossy = createMeter({
      service: 'cronly', storage, now: () => clock, jitter: () => 0,
      ledger: { key, origin: 'https://tally.test', fetch: async request => { const res = await realFetch(request, t.env); if (lose) { lose = false; throw new Error('connection reset'); } return res; } }
    });
    expect((await lossy.flush()).failed).toBe(1);
    clock += 1_000;
    expect((await lossy.flush()).sent).toBe(1);
    expect(book().balance('revenue:cronly')).toBe(5_000);
  });

  it('batches many users into one request', async () => {
    for (const a of ['bob', 'carol']) {
      await t.topup(a);
      await t.user(a, 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 1_000_000 } });
    }
    const m = meter();
    for (const a of ['alice', 'bob', 'carol']) await m.authorize(a, 7_000);
    ledgerCalls = [];
    expect((await m.flush(undefined, { all: true })).sent).toBe(3);
    expect(ledgerCalls).toEqual(['/v1/service/settlements']);
    expect(book().balance('revenue:cronly')).toBe(21_000);
  });

  it('preserves renewal intent when a lost sync answer is retried after restart', async () => {
    let lose = true;
    const lossy = createMeter({
      service: 'cronly', storage, now: () => clock, jitter: () => 0, policy: { leaseWant: 1_000 },
      ledger: { key, origin: 'https://tally.test', fetch: async request => {
        const res = await worker.fetch(request, t.env);
        if (lose && new URL(request.url).pathname.endsWith('/settlements')) {
          lose = false;
          throw new Error('connection reset after tally committed');
        }
        return res;
      } }
    });
    await lossy.authorize('alice', 800);
    expect((await lossy.authorize('alice', 300)).ok).toBe(true);
    expect(book().balance('revenue:cronly')).toBe(800);
    const restarted = meter({ leaseWant: 1_000 });
    clock += 400;
    expect(await restarted.flush()).toMatchObject({ sent: 1, failed: 0 });
    expect(await restarted.state('alice')).toMatchObject({ consumed_microdollars: 300, settling_microdollars: 0 });
    expect(book().balance('revenue:cronly')).toBe(800);
    await restarted.flush('alice');
    expect(book().balance('revenue:cronly')).toBe(1_100);
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('concurrent actions on one account never overspend the lease', async () => {
    const m = meter({ leaseWant: 10_000 });
    const results = await Promise.all(Array.from({ length: 50 }, () => m.authorize('alice', 50_000)));
    expect(results.filter(r => r.ok).length).toBe(40);
    await m.flush('alice');
    expect(book().balance('revenue:cronly')).toBe(2_000_000);
    expect(t.ledger.call('check').ok).toBe(true);
  });
});

describe('views while a settlement is in flight', () => {
  /** A meter whose settlement answers wait for `release()` after tally has posted them. */
  function slowSettlements() {
    let release; let started;
    const posted = new Promise(r => { started = r; });
    const gate = new Promise(r => { release = r; });
    const m = createMeter({
      service: 'cronly', storage, now: () => clock, jitter: () => 0,
      ledger: { key, origin: 'https://tally.test', fetch: async request => {
        const res = await worker.fetch(request, t.env);
        if (new URL(request.url).pathname === '/v1/service/settlements') { started(); await gate; }
        return res;
      } }
    });
    return { m, posted, release };
  }

  it('a refresh during a flush does not count the settlement twice', async () => {
    const { m, posted, release } = slowSettlements();
    for (let i = 0; i < 5; i++) await m.authorize('alice', 1_000);
    const before = (await m.state('alice')).allowance_microdollars;
    const flushing = m.flush();
    await posted;
    const seen = m.refresh('alice').then(() => m.state('alice'));
    await new Promise(r => setTimeout(r, 0));
    release();
    await flushing;
    expect((await seen).allowance_microdollars).toBe(before);
    expect((await m.state('alice')).allowance_microdollars).toBe(before);
  });

  it('an action during a flush sees the lease once', async () => {
    const { m, posted, release } = slowSettlements();
    for (let i = 0; i < 5; i++) await m.authorize('alice', 1_000);
    const flushing = m.flush();
    await posted;
    const action = m.authorize('alice', 1_000);
    await new Promise(r => setTimeout(r, 0));
    release();
    await flushing;
    expect(await action).toMatchObject({ ok: true });
    const s = await m.state('alice');
    expect(s.settling_microdollars).toBe(0);
    expect(s.consumed_microdollars).toBe(1_000);
  });
});

describe('withdrawals', () => {
  it('serves from its lease until it learns of a withdrawal, then settles, acknowledges and lets it run', async () => {
    const m = meter({ leaseWant: 10_000 });
    await m.authorize('alice', 3_000); // lease 10k
    const w = await t.user('alice', 'POST', '/v1/allowances/cronly/withdraw', { body: { amount_microdollars: 2_000_000 } });
    expect(w.body).toMatchObject({ moved_microdollars: 1_990_000, withdrawal_pending: true });
    // Still inside the lease: served without asking tally.
    expect((await m.authorize('alice', 2_000)).ok).toBe(true);
    // Beyond it: the sync settles the 5k used, learns of the withdrawal, acknowledges, and the
    // unused 5k goes back to Alice. Nothing is left to lease, so the action is refused.
    expect(await m.authorize('alice', 20_000)).toMatchObject({ ok: false, code: 'allowance_exhausted' });
    expect(book().balance('revenue:cronly')).toBe(5_000);
    expect(book().balance('hold:alice:cronly')).toBe(0);
    expect((await t.user('alice', 'GET', '/v1/statement')).body.balance_microdollars).toBe(10_000_000 - 5_000);
    expect(await m.state('alice')).toMatchObject({ withdrawal_pending: false, leased_microdollars: 0 });
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('waits for running reservations before acknowledging', async () => {
    const m = meter({ leaseWant: 10_000 });
    const r = await m.reserve('alice', 8_000);
    await t.user('alice', 'POST', '/v1/allowances/cronly/withdraw', { body: { amount_microdollars: 2_000_000 } });
    expect((await m.authorize('alice', 5_000)).ok).toBe(false);
    expect(book().balance('hold:alice:cronly')).toBe(10_000); // the leased part still waits
    await m.commit(r, 6_000);
    await m.flush('alice');
    expect(book().balance('revenue:cronly')).toBe(6_000);
    expect(book().balance('hold:alice:cronly')).toBe(0);
  });
});

describe('local meter inside a transaction', () => {
  it('reserves and commits without calling tally, and answers lease_short until ensure renews', async () => {
    const m = meter({ leaseWant: 100_000 });
    const local = localMeter({ storage, now: () => clock });
    expect(await local.reserve('alice', 5_000, { id: 'run-1' })).toMatchObject({ ok: false, code: 'lease_short', required_microdollars: 5_000 });
    expect(ledgerCalls).toEqual([]);
    expect(await m.ensure('alice', 5_000)).toEqual({ ok: true, remaining_microdollars: 100_000 });
    expect((await m.state('alice')).allowance_microdollars).toBe(2_000_000);
    const r = await local.reserve('alice', 5_000, { id: 'run-1' });
    expect(r).toEqual({ ok: true, id: 'run-1', account: 'alice', amount: 5_000 });
    expect(await local.reserve('alice', 5_000, { id: 'run-1' })).toMatchObject({ duplicate: true, amount: 5_000 });
    expect((await local.state('alice')).reserved_microdollars).toBe(5_000);
    expect(await local.commit({ id: 'run-1', account: 'alice' }, 3_000)).toMatchObject({ ok: true, settle_due: false, flush_at: expect.any(Number) });
    expect(await local.authorize('alice', 1_000)).toMatchObject({ ok: true });
    expect((await local.state('alice')).allowance_microdollars).toBe(1_996_000);
    expect(ledgerCalls).toEqual(['/v1/service/leases']);
    expect((await m.flush(undefined, { all: true })).sent).toBe(1);
    expect(book().balance('revenue:cronly')).toBe(4_000);
  });

  it('a rolled-back transaction leaves the lease untouched', async () => {
    const m = meter();
    await m.ensure('alice', 10_000);
    const before = await m.state('alice');
    const tx = { rows: new Map(), async get(k) { return this.rows.has(k) ? structuredClone(this.rows.get(k)) : storage.get(k); }, async put(k, v) { this.rows.set(k, structuredClone(v)); } };
    expect((await localMeter({ storage: tx, now: () => clock }).authorize('alice', 7_000)).ok).toBe(true);
    expect(await m.state('alice')).toEqual(before); // tx discarded
  });

  it('refuses work while a withdrawal waits, until ensure acknowledges it', async () => {
    const m = meter();
    await m.ensure('alice', 10_000);
    await storage.put('tally:a:alice', { ...(await storage.get('tally:a:alice')), withdrawal_pending: true });
    expect((await localMeter({ storage, now: () => clock }).authorize('alice', 1)).code).toBe('lease_short');
  });

  it('refresh re-reads the hold without growing the lease', async () => {
    const m = meter({ leaseWant: 100_000 });
    await m.ensure('alice', 1_000);
    await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 500_000 } });
    expect(await m.refresh('alice')).toMatchObject({ ok: true, leased_microdollars: 100_000, allowance_microdollars: 2_500_000 });
    down = true;
    expect((await m.refresh('alice')).code).toBe('ledger_unavailable');
  });

  it('a refused renewal that changes nothing writes nothing locally', async () => {
    const m = meter();
    expect((await m.ensure('alice', 5_000_000)).code).toBe('allowance_exhausted'); // leases the whole hold
    const puts = []; const put = storage.put.bind(storage); storage.put = async (k, v) => { puts.push(k); return put(k, v); };
    clock += 1000;
    expect((await m.ensure('alice', 5_000_000)).code).toBe('allowance_exhausted');
    expect(puts).toEqual([]);
  });

  it('ensure reports refusals the way authorize does', async () => {
    const m = meter();
    expect(await m.ensure('alice', 5_000_000)).toMatchObject({ ok: false, code: 'allowance_exhausted' });
    down = true;
    expect(await m.ensure('bob', 1)).toMatchObject({ ok: false, code: 'ledger_unavailable' });
  });
});
