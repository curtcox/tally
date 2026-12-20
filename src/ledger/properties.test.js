/**
 * Property-based tests (docs/DECISIONS.md T22). fast-check generates random sequences of every kind
 * of operation, with random principals, amounts, clock jumps and replays. Each sequence runs
 * against a real LedgerDO on SQLite. Refusals are expected and fine. After every step:
 *
 * - the books sum to zero, and so does every transaction;
 * - every running balance equals the sum of its entries;
 * - no user, hold or revenue balance is negative;
 * - no lease exceeds its hold;
 * - a settlement never takes more than the service's lease (a service is never owed money);
 * - replaying any earlier write with the same idempotency key changes nothing.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { makeLedger, OPERATOR, STRIPE } from '../../test-utils/ledger.js';
import { LedgerError } from './errors.js';

const ACCTS = ['alice', 'bob', 'carol'];
const SERVICES = ['cronly', 'hashbin'];
const acct = fc.constantFrom(...ACCTS);
const svc = fc.constantFrom(...SERVICES);
// Small and large amounts, including boundary values.
const amount = fc.oneof(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 1, max: 5_000_000 }), fc.constant(1_000_000));

const command = fc.oneof(
  fc.record({ t: fc.constant('topup'), acct, amount, card: fc.integer({ min: 0, max: 600_000 }), fee: fc.integer({ min: 0, max: 5_000_000 }) }),
  fc.record({ t: fc.constant('allocate'), acct, svc, amount }),
  fc.record({ t: fc.constant('lease'), acct, svc, want: amount }),
  fc.record({ t: fc.constant('settle'), acct, svc, amount, want: amount, ack: fc.boolean() }),
  fc.record({ t: fc.constant('withdraw'), acct, svc, amount }),
  fc.record({ t: fc.constant('move'), acct, from: svc, to: svc, amount }),
  fc.record({ t: fc.constant('transfer'), acct, to: acct, amount }),
  fc.record({ t: fc.constant('credit'), acct, svc, amount, into: fc.constantFrom(undefined, 'balance', 'allowance', 'spend_only') }),
  fc.record({ t: fc.constant('rule'), acct, svc, refill: amount, below: fc.integer({ min: 0, max: 100 }), cap: amount }),
  fc.record({ t: fc.constant('refund'), pick: fc.nat(), amount }),
  fc.record({ t: fc.constant('external_refund'), pick: fc.nat(), amount }),
  fc.record({ t: fc.constant('dispute'), pick: fc.nat(), amount }),
  fc.record({ t: fc.constant('failed_refund'), pick: fc.nat() }),
  fc.record({ t: fc.constant('opening'), acct, svc, amount }),
  fc.record({ t: fc.constant('reverse'), pick: fc.nat() }),
  fc.record({ t: fc.constant('unfreeze'), acct }),
  fc.record({ t: fc.constant('advance'), ms: fc.oneof(fc.integer({ min: 1, max: 120_000 }), fc.integer({ min: 1, max: 40 * 86_400_000 })) }),
  fc.record({ t: fc.constant('alarm') }),
  fc.record({ t: fc.constant('replay'), pick: fc.nat() })
);

function snapshot(L) {
  return JSON.stringify([L.book.rows('SELECT * FROM entries ORDER BY seq, account_id'), L.book.rows('SELECT * FROM leases ORDER BY account, service'), L.book.rows('SELECT * FROM withdrawals ORDER BY id')]);
}

function run(commands) {
  const L = makeLedger({ TRANSFER_HOLD_DAYS: '1', TRANSFER_MIN_MICRODOLLARS: '1' });
  for (const s of SERVICES) L.register(s, { lease_ttl_ms: 3_600_000, withdrawal_grace_ms: 60_000 });
  const writes = []; const payments = []; let n = 0;
  const user = id => ({ type: 'user', id }); const service = id => ({ type: 'service', id });
  const write = (op, args) => {
    const call = { op, args: { idempotency_key: `k${++n}`, request_hash: JSON.stringify(args), ...args } };
    const result = L.object.call(call.op, call.args);
    writes.push({ call, result });
    return result;
  };
  const pickPayment = i => payments[i % Math.max(payments.length, 1)];

  for (const c of commands) {
    const before = { lease: c.acct && c.svc ? L.book.row('SELECT leased FROM leases WHERE account = ? AND service = ?', c.acct, c.svc)?.leased ?? 0 : 0 };
    try {
      switch (c.t) {
        case 'topup': { const id = `cs_${++n}`; L.object.call('topup', { principal: STRIPE, session_id: id, payment_intent: `pi_${id}`, account: c.acct, credit_microdollars: c.amount, card_cost_microdollars: c.card, topup_fee_microdollars: c.fee }); payments.push(id); break; }
        case 'allocate': write('allocate', { principal: user(c.acct), service: c.svc, amount_microdollars: c.amount }); break;
        case 'lease': write('lease', { principal: service(c.svc), account: c.acct, want_microdollars: c.want }); break;
        case 'settle': {
          const [r] = L.object.call('settle', { principal: service(c.svc), items: [{ settlement_id: `s${++n}`, account: c.acct, amount_microdollars: c.amount, lease_want_microdollars: c.want, ack_withdrawal: c.ack }] }).results;
          if (r.accepted_microdollars !== undefined) expect(r.accepted_microdollars).toBeLessThanOrEqual(before.lease);
          break;
        }
        case 'withdraw': write('withdraw', { principal: user(c.acct), service: c.svc, amount_microdollars: c.amount }); break;
        case 'move': write('move', { principal: user(c.acct), from: c.from, to: c.to, amount_microdollars: c.amount }); break;
        case 'transfer': write('transfer', { principal: user(c.acct), to: c.to, amount_microdollars: c.amount }); break;
        case 'credit': write('service_credit', { principal: service(c.svc), account: c.acct, amount_microdollars: c.amount, ...(c.into === 'spend_only' ? { into: 'allowance', spend_only: true } : { into: c.into }) }); break;
        case 'rule': write('set_rule', { principal: user(c.acct), service: c.svc, refill_to: c.refill, when_below: Math.min(c.below, c.refill), max_per_month: c.cap }); break;
        case 'refund': if (payments.length) write('refund_create', { principal: OPERATOR, refund_id: `rf_${++n}`, payment_id: pickPayment(c.pick), amount_microdollars: c.amount }); break;
        case 'external_refund': if (payments.length) L.object.call('external_refund', { principal: STRIPE, stripe_refund_id: `re_${++n}`, payment_intent: `pi_${pickPayment(c.pick)}`, amount_microdollars: c.amount }); break;
        case 'failed_refund': { // Stripe fails a booked refund later (B3, T25); repeats post nothing
          const ids = L.book.rows('SELECT id FROM refunds ORDER BY id').map(r => r.id);
          if (ids.length) L.object.call('failed_refund', { principal: STRIPE, tally_refund_id: ids[c.pick % ids.length], status: 'failed' });
          break;
        }
        case 'dispute': if (payments.length) L.object.call('dispute', { principal: STRIPE, dispute_id: `dp_${++n}`, payment_intent: `pi_${pickPayment(c.pick)}`, amount_microdollars: c.amount, fee_microdollars: 15_000_000 }); break;
        case 'opening': write('opening', { principal: OPERATOR, service: c.svc, account: c.acct, amount_microdollars: c.amount }); break;
        case 'reverse': { const max = L.book.row('SELECT MAX(seq) AS m FROM txns').m; if (max) write('reversal', { principal: OPERATOR, txn_id: `txn_${(c.pick % max) + 1}` }); break; }
        case 'unfreeze': write('freeze', { principal: OPERATOR, account: c.acct, frozen: false }); break;
        case 'advance': L.clock.advance(c.ms); break;
        case 'alarm': L.object.alarm(); break;
        case 'replay': {
          if (!writes.length) break;
          const { call, result } = writes[c.pick % writes.length];
          const state = snapshot(L);
          const again = L.object.call(call.op, call.args);
          expect(again).toEqual({ ...result, replayed: true });
          expect(snapshot(L)).toBe(state);
          break;
        }
      }
    } catch (error) {
      if (!(error instanceof LedgerError) || error.status >= 500) throw error;
    }
    const check = L.object.call('check');
    if (!check.ok) throw new Error(`after ${JSON.stringify(c)}: ${check.problems.join('; ')}`);
  }
  return L;
}

describe('ledger properties', () => {
  it('books always balance, nothing goes negative, leases bound settlements, and replays change nothing', () => {
    fc.assert(fc.property(fc.array(command, { minLength: 1, maxLength: 60 }), commands => { run(commands); }), { numRuns: 300 });
  });

  it('long sequences keep every invariant', () => {
    fc.assert(fc.property(fc.array(command, { minLength: 200, maxLength: 400 }), commands => { run(commands); }), { numRuns: 15 });
  });

  it('only money that was not spend-only credit ever leaves an allowance unspent', () => {
    // An operator reversal undoes postings outside these flows, so it is left out here.
    const flow = command.filter(c => c.t !== 'reverse');
    fc.assert(fc.property(fc.array(flow, { minLength: 20, maxLength: 120 }), commands => {
      const L = run(commands);
      for (const a of ACCTS) for (const s of SERVICES) {
        const total = where => L.book.row(`SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq WHERE e.account_id = ? AND ${where}`, `hold:${a}:${s}`).total;
        const out = -total("t.kind IN ('withdraw', 'hold_move') AND e.amount < 0");
        const ordinary = total("e.amount > 0 AND (t.meta IS NULL OR json_extract(t.meta, '$.spend_only') IS NULL)");
        expect(out).toBeLessThanOrEqual(ordinary);
      }
    }), { numRuns: 150 });
  });

  it('revenue equals exactly what was settled less service credits and reversals', () => {
    fc.assert(fc.property(fc.array(command, { minLength: 1, maxLength: 80 }), commands => {
      const L = run(commands);
      for (const s of SERVICES) {
        const flows = L.book.row(`SELECT COALESCE(SUM(e.amount), 0) AS total FROM entries e JOIN txns t ON t.seq = e.seq WHERE e.account_id = ? AND t.kind IN ('settle', 'service_credit', 'reversal')`, `revenue:${s}`).total;
        expect(L.balance(`revenue:${s}`)).toBe(flows);
      }
      // tally's own revenue is exactly the fees of payments that were not reversed.
      const fees = L.book.row('SELECT COALESCE(SUM(p.topup_fee), 0) AS total FROM payments p JOIN txns t ON t.seq = p.txn_seq WHERE NOT EXISTS (SELECT 1 FROM txns x WHERE x.reverses = t.id)').total;
      expect(L.balance('revenue:tally')).toBe(fees);
    }), { numRuns: 100 });
  });
});
