import { beforeEach, describe, expect, it } from 'vitest';
import { makeLedger, user, OPERATOR, STRIPE } from '../../test-utils/ledger.js';

const DAY = 86_400_000;
let L;
beforeEach(() => { L = makeLedger(); L.register('cronly'); });

describe('top-ups', () => {
  it('credits the user, books the card cost and the gross, once per payment', () => {
    const r = L.topup('alice', 5_000_000, 460_000, 'cs_1');
    expect(r).toMatchObject({ duplicate: false, balance_microdollars: 5_000_000 });
    expect(L.topup('alice', 5_000_000, 460_000, 'cs_1')).toMatchObject({ duplicate: true });
    expect(L.balance('stripe:clearing')).toBe(-5_460_000);
    expect(L.balance('stripe:fees')).toBe(460_000);
    expect(L.check().ok).toBe(true);
  });

  it('only the payment processor posts top-ups', () => {
    expect(() => L.op('topup', { principal: user('alice'), session_id: 'x', account: 'alice', credit_microdollars: 1, card_cost_microdollars: 0 })).toThrow(/payment processor/);
    expect(() => L.op('topup', { principal: OPERATOR, session_id: 'x', account: 'alice', credit_microdollars: 1, card_cost_microdollars: 0 })).toThrow(/payment processor/);
  });

  it('books Stripe\'s actual fee once per balance transaction', () => {
    L.topup('alice', 5_000_000, 460_000);
    L.op('processor_fee', { principal: STRIPE, fee_id: 'txn_bt1', fee_microdollars: 459_000 });
    L.op('processor_fee', { principal: STRIPE, fee_id: 'txn_bt1', fee_microdollars: 459_000 });
    expect(L.balance('stripe:fees')).toBe(1_000);
  });
});

describe('refunds (T6)', () => {
  beforeEach(() => { L.topup('alice', 10_000_000, 0, 'cs_a'); L.topup('alice', 5_000_000, 0, 'cs_b'); });
  const refund = (payment_id, amount) => L.write('refund_create', { principal: OPERATOR, refund_id: `rf_${Math.random()}`, payment_id, amount_microdollars: amount });

  it('refunds to the original payment, at most its credit and the free balance', () => {
    expect(refund('cs_b', 4_000_000)).toMatchObject({ payment_intent: 'pi_cs_b', balance_microdollars: 11_000_000 });
    expect(() => refund('cs_b', 1_000_001)).toThrow(/unrefunded credit/);
    L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 10_500_000 });
    expect(() => refund('cs_a', 600_000)).toThrow(/Not enough funds/);
    expect(L.op('statement', { principal: user('alice') }).refundable_microdollars).toBe(500_000);
  });

  it('a refund Stripe refused is reversed, and its credit becomes refundable again', () => {
    const r = refund('cs_b', 5_000_000);
    L.op('refund_failed', { principal: OPERATOR, txn_id: r.txn_id, refund_id: r.refund_id });
    expect(L.balance('user:alice')).toBe(15_000_000);
    expect(refund('cs_b', 5_000_000).balance_microdollars).toBe(10_000_000);
  });

  it('only the operator starts refunds; opening balances are not refundable (T16)', () => {
    expect(() => L.write('refund_create', { principal: user('alice'), refund_id: 'r', payment_id: 'cs_a', amount_microdollars: 1 })).toThrow(/Only operator/);
    L.write('opening', { principal: OPERATOR, service: 'cronly', account: 'bob', amount_microdollars: 2_000_000 });
    expect(L.op('statement', { principal: user('bob') }).refundable_microdollars).toBe(0);
  });

  it('books dashboard refunds once, taking a shortfall as a loss', () => {
    L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 14_000_000 });
    const r = L.op('external_refund', { principal: STRIPE, stripe_refund_id: 're_1', payment_intent: 'pi_cs_a', amount_microdollars: 3_000_000 });
    expect(r).toMatchObject({ recovered_microdollars: 1_000_000, loss_microdollars: 2_000_000 });
    expect(L.op('external_refund', { principal: STRIPE, stripe_refund_id: 're_1', payment_intent: 'pi_cs_a', amount_microdollars: 3_000_000 })).toEqual({ duplicate: true });
    expect(L.balance('user:alice')).toBe(0);
    expect(L.balance('hold:alice:cronly')).toBe(14_000_000);
    expect(L.check().ok).toBe(true);
  });
});

describe('disputes (T18)', () => {
  it('takes what the balance covers, books the rest and the fee as a loss, and freezes transfers', () => {
    L.topup('alice', 10_000_000, 0, 'cs_a'); L.topup('bob', 1_000_000);
    L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 6_000_000 });
    const r = L.op('dispute', { principal: STRIPE, dispute_id: 'dp_1', payment_intent: 'pi_cs_a', amount_microdollars: 10_000_000, fee_microdollars: 15_000_000 });
    expect(r).toMatchObject({ recovered_microdollars: 4_000_000, loss_microdollars: 21_000_000 });
    expect(L.op('dispute', { principal: STRIPE, dispute_id: 'dp_1', payment_intent: 'pi_cs_a', amount_microdollars: 10_000_000, fee_microdollars: 15_000_000 })).toMatchObject({ replayed: true });
    expect(L.balance('user:alice')).toBe(0);
    expect(L.op('statement', { principal: user('alice') }).frozen).toBe(true);
    L.clock.advance(8 * DAY); L.topup('alice', 2_000_000); L.clock.advance(8 * DAY);
    expect(() => L.write('transfer', { principal: user('alice'), to: 'bob', amount_microdollars: 1_000_000 })).toThrow(/paused/);
    L.write('freeze', { principal: OPERATOR, account: 'alice', frozen: false });
    expect(L.write('transfer', { principal: user('alice'), to: 'bob', amount_microdollars: 1_000_000 }).balance_microdollars).toBe(1_000_000);
    expect(L.check().ok).toBe(true);
  });
});

describe('transfers (T7)', () => {
  const send = (amount, to = 'bob', from = 'alice') => L.write('transfer', { principal: user(from), to, amount_microdollars: amount });
  beforeEach(() => { L.topup('alice', 600_000_000); L.topup('bob', 1_000_000); });

  it('credit topped up in the last 7 days cannot leave', () => {
    expect(() => send(1_000_000)).toThrow(expect.objectContaining({ code: 'transfer_limit', details: expect.objectContaining({ available_microdollars: 0 }) }));
    L.clock.advance(7 * DAY);
    expect(send(1_000_000).balance_microdollars).toBe(599_000_000);
  });

  it('enforces the minimum, the daily limit and an existing recipient', () => {
    L.clock.advance(7 * DAY);
    expect(() => send(999_999)).toThrow(/below the minimum/);
    expect(() => send(1_000_000, 'carol')).toThrow(/no tally account/);
    expect(() => send(1_000_000, 'alice')).toThrow(/yourself/);
    send(499_000_000);
    expect(() => send(1_000_001)).toThrow(/more than you can transfer/);
    send(1_000_000);
    L.clock.advance(DAY);
    send(50_000_000);
    expect(L.balance('user:bob')).toBe(551_000_000);
  });

  it('limits are variables', () => {
    const M = makeLedger({ TRANSFER_HOLD_DAYS: '0', TRANSFER_MIN_MICRODOLLARS: '1' });
    M.topup('alice', 10); M.topup('bob', 1);
    expect(M.write('transfer', { principal: user('alice'), to: 'bob', amount_microdollars: 1 }).balance_microdollars).toBe(9);
  });
});

describe('statement', () => {
  it('shows balance, holds, payments and paged history across the balance and holds', () => {
    L.topup('alice', 10_000_000, 0, 'cs_s');
    L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 1_000_000 });
    for (let i = 0; i < 3; i++) L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 1 });
    const first = L.op('statement', { principal: user('alice'), limit: 3 });
    expect(first).toMatchObject({ account: 'alice', balance_microdollars: 8_999_997, frozen: false, holds: [{ service: 'cronly', held_microdollars: 1_000_003 }] });
    expect(first.history).toHaveLength(3);
    expect(first.payments[0]).toMatchObject({ id: 'cs_s', refundable: 10_000_000 });
    const rest = L.op('statement', { principal: user('alice'), limit: 50, cursor: first.next_cursor });
    expect(rest.next_cursor).toBeNull();
    expect([...first.history, ...rest.history].map(h => h.kind).filter(k => k === 'topup')).toHaveLength(1);
    expect(first.history.length + rest.history.length).toBe(9);
    // Other people's entries never appear, even with look-alike ids.
    L.topup('alice2', 1); L.topup('alic', 1);
    expect(L.op('statement', { principal: user('alice'), limit: 200 }).history).toHaveLength(9);
  });
});
