/**
 * End to end, in process: a user tops up through Stripe Checkout (fake Stripe, signed webhook),
 * gives a service an allowance, the service meters actions locally with @tally/client and settles
 * in a batch, and the user's statement shows all of it. The books balance at every step.
 * scripts/e2e-local.mjs runs the same flow against `wrangler dev --local`.
 */
import { describe, expect, it } from 'vitest';
import worker from '../src/index.js';
import { makeEnv } from '../test-utils/env.js';
import { createMeter, memoryStorage } from '../packages/client/src/index.js';

describe('top-up → allowance → local metering → settlement → statement', () => {
  it('works end to end, and the books balance throughout', async () => {
    const t = await makeEnv();
    const books = () => t.ledger.call('check');

    // The operator registers the service and hands it its key.
    const key = await t.registerService('cronly', { settle_count: 10 });

    // Top-up: Checkout, then Stripe's signed webhook books it.
    const checkout = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 20_000_000 } });
    expect(checkout.status).toBe(200);
    expect((await t.user('alice', 'GET', '/v1/statement')).body.balance_microdollars).toBe(0);
    await t.send(await t.stripe.webhook(t.stripe.completed(checkout.body.session_id)));
    expect((await t.user('alice', 'GET', '/v1/statement')).body.balance_microdollars).toBe(20_000_000);
    expect(books().ok).toBe(true);

    // Allowance: Alice gives cronly $5, and an auto-refill rule.
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 5_000_000 } })).status).toBe(200);
    expect((await t.user('alice', 'PUT', '/v1/allowances/cronly/rule', { body: { refill_to: 1_000_000, when_below: 100_000, max_per_month: 10_000_000 } })).status).toBe(200);

    // Local metering: 25 actions at 1,200 µ$ each. One lease call, then local writes only.
    const calls = [];
    const meter = createMeter({
      service: 'cronly', storage: memoryStorage(), policy: { leaseWant: 100_000 },
      ledger: { key, origin: 'https://tally.test', fetch: request => { calls.push(new URL(request.url).pathname); return worker.fetch(request, t.env); } }
    });
    let due = false;
    for (let i = 0; i < 25; i++) {
      const r = await meter.authorize('alice', 1_200);
      expect(r.ok).toBe(true);
      due ||= r.settle_due;
    }
    expect(due).toBe(true);
    expect(calls).toEqual(['/v1/service/leases']);

    // Settlement: one batch moves the consumption from the hold to cronly's revenue.
    expect(await meter.flush()).toMatchObject({ sent: 1, failed: 0 });
    expect(t.ledger.book.balance('revenue:cronly')).toBe(30_000);
    expect(books().ok).toBe(true);

    // Statement: balance, the hold with its lease and rule, and the history.
    const statement = (await t.user('alice', 'GET', '/v1/statement')).body;
    expect(statement).toMatchObject({ account: 'alice', balance_microdollars: 15_000_000, refundable_microdollars: 15_000_000 });
    const hold = statement.holds.find(h => h.service === 'cronly');
    expect(hold).toMatchObject({ held_microdollars: 4_970_000, rule: { refill_to: 1_000_000, when_below: 100_000 } });
    expect(hold.leased_microdollars).toBeGreaterThan(0);
    expect(statement.history.map(h => h.kind)).toEqual(expect.arrayContaining(['topup', 'allocate', 'settle']));
    expect(books().ok).toBe(true);
  });
});
