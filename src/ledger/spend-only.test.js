import { beforeEach, describe, expect, it } from 'vitest';
import { makeLedger, user, service, OPERATOR } from '../../test-utils/ledger.js';

// T30: credit a service pays into its allowance that can be spent there and never taken out.

const HOLD = 'hold:alice:subetha';
let L; let n = 0;
const lease = want => L.write('lease', { principal: service('subetha'), account: 'alice', want_microdollars: want });
const settle = (amount, extra = {}) => L.op('settle', { principal: service('subetha'), items: [{ settlement_id: `so${++n}`, account: 'alice', amount_microdollars: amount, ...extra }] }).results[0];
const credit = (amount, extra = { spend_only: true }) => L.write('service_credit', { principal: service('subetha'), account: 'alice', amount_microdollars: amount, into: 'allowance', reason: 'sale', ...extra });
const giveBack = amount => credit(amount, {});
const withdraw = amount => L.write('withdraw', { principal: user('alice'), service: 'subetha', amount_microdollars: amount });
const allocate = amount => L.write('allocate', { principal: user('alice'), service: 'subetha', amount_microdollars: amount });
const locked = () => L.op('account_view', { principal: service('subetha'), account: 'alice' }).spend_only_microdollars ?? 0;

beforeEach(() => {
  L = makeLedger();
  L.register('subetha', { lease_ttl_ms: 3_600_000, withdrawal_grace_ms: 60_000 }); L.register('cronly');
  // A buyer's purchase gives subetha the revenue to pay from.
  L.topup('buyer', 1000); L.write('allocate', { principal: user('buyer'), service: 'subetha', amount_microdollars: 1000 });
  L.write('lease', { principal: service('subetha'), account: 'buyer', want_microdollars: 1000 });
  L.op('settle', { principal: service('subetha'), items: [{ settlement_id: `so${++n}`, account: 'buyer', amount_microdollars: 1000 }] });
  L.topup('alice', 1000);
});

describe('spend-only credit', () => {
  it('cannot be withdrawn or moved, while the user\'s own money beside it can', () => {
    allocate(100); credit(75);
    expect(locked()).toBe(75);
    expect(() => withdraw(101)).toThrow(/only be spent at subetha/);
    expect(() => L.write('move', { principal: user('alice'), from: 'subetha', to: 'cronly', amount_microdollars: 101 })).toThrow(/only be spent at subetha/);
    expect(withdraw(100)).toMatchObject({ moved_microdollars: 100, held_microdollars: 75, withdrawal_pending: false });
    expect(() => withdraw(1)).toThrow(/only be spent/);
    expect(L.check()).toEqual({ ok: true, problems: [] });
  });

  it('is not refundable against top-ups already spent', () => {
    allocate(1000); lease(1000); settle(1000); credit(75);
    expect(L.op('statement', { principal: user('alice') })).toMatchObject({ balance_microdollars: 0, refundable_microdollars: 0 });
    expect(() => withdraw(75)).toThrow(/only be spent/);
  });

  it('is spent before the user\'s own money', () => {
    allocate(100); credit(75); lease(175);
    expect(settle(50)).toMatchObject({ accepted_microdollars: 50 });
    expect(locked()).toBe(25);
    settle(50);
    expect(locked()).toBe(0);
    expect(L.balance(HOLD)).toBe(75);
    expect(withdraw(75)).toMatchObject({ pending_microdollars: 75 }); // all of it leased: waits, then moves
    settle(0, { ack_withdrawal: true });
    expect(L.balance(HOLD)).toBe(0);
  });

  it('stays spend-only when a service reserves it and gives it back', () => {
    credit(75); lease(75); settle(75);
    expect(locked()).toBe(0);
    giveBack(75);
    expect(locked()).toBe(75);
    expect(() => withdraw(1)).toThrow(/only be spent/);
  });

  it('gives back the user\'s own money first, since it was spent last', () => {
    allocate(100); credit(75); lease(175); settle(175);
    giveBack(100);
    expect(locked()).toBe(0);
    giveBack(75);
    expect(locked()).toBe(75);
    settle(0, { ack_withdrawal: true });
    expect(withdraw(100)).toMatchObject({ moved_microdollars: 100 });
    expect(L.check().ok).toBe(true);
  });

  it('does not mark ordinary credit for someone who never had any', () => {
    giveBack(40);
    expect(locked()).toBe(0);
    expect(withdraw(40)).toMatchObject({ moved_microdollars: 40 });
  });

  it('never leaves a withdrawal waiting for money it cannot have', () => {
    allocate(100); lease(100); withdraw(100); credit(75);
    L.clock.advance(3_600_000 + 60_001);
    L.object.alarm();
    expect(L.balance(HOLD)).toBe(75);
    expect(lease(75)).toMatchObject({ leased_microdollars: 75, withdrawal_pending: false });
  });

  it('stops an operator reversal from reaching it, but the credit itself can be reversed', () => {
    const funded = allocate(100); lease(175); const sale = credit(75); lease(175); settle(60);
    settle(40); settle(0, { ack_withdrawal: true }); // 75 left, all the user's own
    credit(20);
    expect(() => L.write('reversal', { principal: OPERATOR, txn_id: funded.txn_id })).toThrow(/Not enough funds|only be spent/);
    const last = credit(10);
    expect(locked()).toBe(30);
    L.write('reversal', { principal: OPERATOR, txn_id: last.txn_id });
    expect(locked()).toBe(20);
    expect(() => L.write('reversal', { principal: OPERATOR, txn_id: last.txn_id })).toThrow(/already reversed/);
    expect(locked()).toBe(20);
    expect(sale.txn_id).toMatch(/^txn_/);
    expect(L.check().ok).toBe(true);
  });

  it('gives the mark back when a settlement of it is reversed', () => {
    credit(75); lease(75); const s = settle(75);
    L.write('reversal', { principal: OPERATOR, txn_id: s.txn_id });
    expect(locked()).toBe(75);
  });

  it('goes only into the allowance, and shows in the statement and the export', () => {
    expect(() => credit(1, { into: 'balance', spend_only: true })).toThrow(/goes into the allowance/);
    expect(() => credit(1, { spend_only: 'yes' })).toThrow(/true or false/);
    credit(75);
    expect(L.op('statement', { principal: user('alice') }).holds[0]).toMatchObject({ service: 'subetha', spend_only_microdollars: 75 });
  });
});
