// Measures OPERATIONS (costs.js) against the real schema: each operation's billed row writes,
// counted by test-utils/sqlite-storage.js as Cloudflare bills them (each changed row plus one per
// index on its table). A change that writes more rows fails here, before the services' prices
// (PLAN §7) drift below their floor.
import { describe, expect, it } from 'vitest';
import { makeLedger, service, user, key } from '../test-utils/ledger.js';
import { OPERATIONS, RATES, SERVICE_ROWS_PER_SETTLEMENT, settlementCost, worstCaseCost } from './costs.js';

function measure(L, fn) {
  const before = L.storage.rowsWritten;
  const result = fn();
  return { rows: L.storage.rowsWritten - before, result };
}

/** A ledger where alice has money and a cronly allowance with a lease out. */
function setup(settings = {}) {
  const L = makeLedger(); L.register('cronly', settings);
  L.topup('alice', 10_000_000);
  L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 5_000_000 });
  L.write('lease', { principal: service('cronly'), account: 'alice', want_microdollars: 1_000_000 });
  return L;
}
const settle = (L, items) => L.op('settle', { principal: service('cronly'), items });

describe('OPERATIONS match what the ledger writes', () => {
  it('a settlement (one user, renewing the lease)', () => {
    const L = setup();
    const { rows } = measure(L, () => settle(L, [{ settlement_id: 's1', account: 'alice', amount_microdollars: 300_000, lease_want: 1_000_000 }]));
    expect(rows).toBe(OPERATIONS.settle.rowWrites); // exact, so a saving shows up here too
  });

  it('a settlement per user stays the same in a batch', () => {
    const L = makeLedger(); L.register('cronly');
    const users = ['a1', 'a2', 'a3', 'a4'];
    for (const u of users) {
      L.topup(u, 10_000_000);
      L.write('allocate', { principal: user(u), service: 'cronly', amount_microdollars: 5_000_000 });
      L.write('lease', { principal: service('cronly'), account: u, want_microdollars: 1_000_000 });
    }
    const { rows } = measure(L, () => settle(L, users.map((u, i) => ({ settlement_id: `b${i}`, account: u, amount_microdollars: 200_000, lease_want: 1_000_000 }))));
    expect(rows / users.length).toBe(OPERATIONS.settle.rowWrites);
  });

  it('a retried settlement writes nothing new', () => {
    const L = setup();
    const item = { settlement_id: 'again', account: 'alice', amount_microdollars: 300_000 };
    settle(L, [item]);
    expect(measure(L, () => settle(L, [item])).rows).toBe(OPERATIONS.settle_replay.rowWrites);
  });

  it('a lease, including an auto-allowance refill', () => {
    const L = setup();
    L.write('set_rule', { principal: user('alice'), service: 'cronly', refill_to: 5_000_000, when_below: 1_000_000, max_per_month: 50_000_000 });
    settle(L, [{ settlement_id: 'drain', account: 'alice', amount_microdollars: 1_000_000 }]);
    L.write('withdraw', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_500_000 });
    L.clock.advance(3600_000);
    const hold = L.balance('hold:alice:cronly');
    const { rows } = measure(L, () => L.write('lease', { principal: service('cronly'), account: 'alice', want_microdollars: 1_000_000 }));
    expect(L.balance('hold:alice:cronly')).toBeGreaterThan(hold); // the rule refilled it
    expect(rows).toBe(OPERATIONS.lease.rowWrites);
  });

  it('a service credit', () => {
    const L = setup();
    settle(L, [{ settlement_id: 's', account: 'alice', amount_microdollars: 500_000 }]);
    for (const into of ['balance', 'allowance']) {
      const { rows } = measure(L, () => L.op('service_credit', { principal: service('cronly'), idempotency_key: key(), request_hash: into, account: 'alice', amount_microdollars: 100_000, into }));
      expect(rows).toBe(OPERATIONS.service_credit.rowWrites);
    }
  });
});

describe('the settlement cost services price against (PLAN §7)', () => {
  it('stays within the 21 µ$ the services use for S', () => {
    expect(settlementCost()).toBeLessThanOrEqual(21);
  });

  it('is one settlement, one replayed retry and the service\'s rows', () => {
    expect(RATES.rowWritten).toBe(1);
    expect(settlementCost()).toBe(Math.ceil(worstCaseCost('settle') + worstCaseCost('settle_replay') + SERVICE_ROWS_PER_SETTLEMENT));
    expect(settlementCost()).toBe(19);
  });
});
