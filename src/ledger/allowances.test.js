import { beforeEach, describe, expect, it } from 'vitest';
import { makeLedger, user, service, OPERATOR } from '../../test-utils/ledger.js';

const HOUR = 3600_000;
let L;
beforeEach(() => {
  L = makeLedger();
  L.register('cronly', { lease_ttl_ms: HOUR, withdrawal_grace_ms: 10 * 60_000 });
  L.register('hashbin');
  L.topup('alice', 10_000_000);
});

const lease = (want, acct = 'alice', svc = 'cronly') => L.write('lease', { principal: service(svc), account: acct, want_microdollars: want });
const settle = (items, svc = 'cronly') => L.op('settle', { principal: service(svc), items });
let n = 0;
const item = (amount, extra = {}) => ({ settlement_id: `s${++n}`, account: 'alice', amount_microdollars: amount, ...extra });

describe('allocate', () => {
  it('moves the owner\'s balance into a hold, and refuses more than the balance', () => {
    const r = L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_000_000 });
    expect(r).toMatchObject({ held_microdollars: 3_000_000, leased_microdollars: 0 });
    expect(L.balance('user:alice')).toBe(7_000_000);
    expect(() => L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 7_000_001 })).toThrow(/Not enough funds/);
    expect(() => L.write('allocate', { principal: user('alice'), service: 'nosuch', amount_microdollars: 1 })).toThrow(/not a service/);
    expect(() => L.write('allocate', { principal: service('cronly'), service: 'cronly', amount_microdollars: 1 })).toThrow(/Only user/);
  });
});

describe('leases and settlement', () => {
  beforeEach(() => L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_000_000 }));

  it('grants a lease up to the hold, extends it, and never shrinks it on sync', () => {
    expect(lease(1_000_000)).toMatchObject({ held_microdollars: 3_000_000, leased_microdollars: 1_000_000, lease_expires_at: L.clock.now() + HOUR });
    expect(lease(5_000_000).leased_microdollars).toBe(3_000_000);
    expect(lease(10).leased_microdollars).toBe(3_000_000);
  });

  it('settles at most what is leased, moving the hold to the service\'s revenue', () => {
    lease(1_000_000);
    const [r] = settle([item(400_000, { lease_want_microdollars: 1_000_000 })]).results;
    expect(r).toMatchObject({ accepted_microdollars: 400_000, rejected_microdollars: 0, held_microdollars: 2_600_000, leased_microdollars: 1_000_000 });
    expect(L.balance('revenue:cronly')).toBe(400_000);
    // Past the lease: only the leased part is accepted. The service absorbs the rest; it is never owed.
    const [over] = settle([item(1_500_000)]).results;
    expect(over).toMatchObject({ accepted_microdollars: 1_000_000, rejected_microdollars: 500_000 });
    expect(L.check()).toEqual({ ok: true, problems: [] });
  });

  it('a settlement with no lease is refused in full, never charged', () => {
    const [r] = settle([item(100)]).results;
    expect(r).toMatchObject({ accepted_microdollars: 0, rejected_microdollars: 100 });
    expect(L.balance('revenue:cronly')).toBe(0);
  });

  it('is idempotent per settlement id, and one bad item does not undo the others', () => {
    lease(1_000_000);
    const a = item(100); const bad = { ...item(1), account: 'not valid!' };
    const first = settle([a, bad, item(200)]).results;
    expect(first[0].accepted_microdollars).toBe(100);
    expect(first[1]).toMatchObject({ code: 'invalid_account', status: 400 });
    expect(first[2].accepted_microdollars).toBe(200);
    const again = settle([a]).results[0];
    expect(again).toMatchObject({ accepted_microdollars: 100, replayed: true });
    expect(L.balance('revenue:cronly')).toBe(300);
    expect(settle([{ ...a, amount_microdollars: 101 }]).results[0]).toMatchObject({ code: 'idempotency_key_reused' });
  });

  it('no posting but a settlement can take leased funds, not even an operator reversal', () => {
    const first = L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 1_000_000 });
    lease(3_000_000); // hold 4M, leased 3M: 1M is free
    expect(L.write('reversal', { principal: OPERATOR, txn_id: first.txn_id }).entries).toHaveLength(2);
    const second = L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 1_000_000 });
    lease(3_500_000); // hold 4M, leased 3.5M: only 0.5M is free
    expect(() => L.write('reversal', { principal: OPERATOR, txn_id: second.txn_id })).toThrow(/is leased to cronly/);
    expect(L.check().ok).toBe(true);
  });

  it('only the hold\'s own service can settle it', () => {
    lease(1_000_000);
    L.write('lease', { principal: service('hashbin'), account: 'alice', want_microdollars: 1 });
    settle([item(500)], 'hashbin');
    expect(L.balance('revenue:hashbin')).toBe(0);
    expect(L.balance('hold:alice:cronly')).toBe(3_000_000);
  });
});

describe('withdrawals and moves', () => {
  beforeEach(() => L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_000_000 }));
  const withdraw = amount => L.write('withdraw', { principal: user('alice'), service: 'cronly', amount_microdollars: amount });

  it('moves the unleased part at once', () => {
    lease(1_000_000);
    const r = withdraw(2_000_000);
    expect(r).toMatchObject({ moved_microdollars: 2_000_000, pending_microdollars: 0, held_microdollars: 1_000_000 });
    expect(L.balance('user:alice')).toBe(9_000_000);
  });

  it('waits for the leased part until the service acknowledges, and the lease is not extended meanwhile', () => {
    const granted = lease(1_000_000);
    const r = withdraw(3_000_000);
    expect(r).toMatchObject({ moved_microdollars: 2_000_000, pending_microdollars: 1_000_000, withdrawal_pending: true });
    // The service syncs: it learns a withdrawal waits; its lease is not extended or enlarged.
    L.clock.advance(60_000);
    expect(lease(5_000_000)).toMatchObject({ leased_microdollars: 1_000_000, lease_expires_at: granted.lease_expires_at, withdrawal_pending: true });
    // It settles what it consumed and acknowledges; the rest goes back to the user.
    const [s] = settle([item(250_000, { ack_withdrawal: true })]).results;
    expect(s).toMatchObject({ accepted_microdollars: 250_000, held_microdollars: 0, leased_microdollars: 0, withdrawal_pending: false });
    expect(L.balance('user:alice')).toBe(9_750_000);
    expect(L.balance('revenue:cronly')).toBe(250_000);
    expect(L.check().ok).toBe(true);
  });

  it('runs after the lease expires plus grace if the service never acknowledges (alarm)', async () => {
    lease(1_000_000); withdraw(3_000_000);
    expect(await L.storage.getAlarm()).toBeNull();
    await L.object.scheduleWithdrawals();
    expect(await L.storage.getAlarm()).toBe(L.clock.now() + HOUR + 10 * 60_000);
    L.clock.advance(HOUR + 10 * 60_000 - 1); await L.object.alarm();
    expect(L.balance('hold:alice:cronly')).toBe(1_000_000);
    L.clock.advance(1); await L.object.alarm();
    expect(L.balance('hold:alice:cronly')).toBe(0);
    expect(L.balance('user:alice')).toBe(10_000_000);
    // A late settlement finds no lease and is refused: the service absorbs it.
    expect(settle([item(100)]).results[0]).toMatchObject({ accepted_microdollars: 0, rejected_microdollars: 100 });
  });

  it('settlements arriving within the grace period still count', () => {
    lease(1_000_000); withdraw(3_000_000);
    L.clock.advance(HOUR + 5 * 60_000);
    expect(settle([item(300_000)]).results[0].accepted_microdollars).toBe(300_000);
    L.clock.advance(5 * 60_000);
    L.op('check');
    lease(0); // any touch runs due withdrawals
    expect(L.balance('user:alice')).toBe(7_000_000 + 2_000_000 + 700_000);
  });

  it('moves between one\'s own holds the same way', () => {
    lease(1_000_000);
    const r = L.write('move', { principal: user('alice'), from: 'cronly', to: 'hashbin', amount_microdollars: 2_500_000 });
    expect(r).toMatchObject({ moved_microdollars: 2_000_000, pending_microdollars: 500_000 });
    expect(L.balance('hold:alice:hashbin')).toBe(2_000_000);
    settle([item(0, { ack_withdrawal: true })]);
    expect(L.balance('hold:alice:hashbin')).toBe(2_500_000);
    expect(L.balance('hold:alice:cronly')).toBe(500_000);
  });

  it('refuses withdrawing more than is left or from someone else\'s hold', () => {
    expect(() => withdraw(3_000_001)).toThrow(/does not have that much/);
    lease(3_000_000); withdraw(1_000_000);
    expect(() => withdraw(2_000_001)).toThrow(/does not have that much/);
    expect(() => L.write('move', { principal: user('alice'), from: 'cronly', to: 'cronly', amount_microdollars: 1 })).toThrow(/into itself/);
  });
});

describe('auto-allowance rules', () => {
  const rule = r => L.write('set_rule', { principal: user('alice'), service: 'cronly', ...r });

  it('refills the hold when the service asks, up to refill_to, within the monthly cap', () => {
    rule({ refill_to: 2_000_000, when_below: 500_000, max_per_month: 3_000_000 });
    expect(lease(1_000_000)).toMatchObject({ held_microdollars: 2_000_000, leased_microdollars: 1_000_000 });
    expect(L.balance('user:alice')).toBe(8_000_000);
    settle([item(1_000_000, { lease_want_microdollars: 1_000_000 })]);
    // Free part 1,000,000 ≥ when_below and ≥ want: no refill.
    expect(L.balance('hold:alice:cronly')).toBe(1_000_000);
    settle([item(1_000_000, { lease_want_microdollars: 1_000_000 })]);
    // Empty: refill to 2,000,000, but the month's cap leaves only 1,000,000.
    expect(L.balance('hold:alice:cronly')).toBe(1_000_000);
    settle([item(1_000_000, { lease_want_microdollars: 1_000_000 })]);
    expect(L.balance('hold:alice:cronly')).toBe(0);
    // Next month the cap resets.
    L.clock.advance(31 * 24 * 3600_000);
    expect(lease(1).held_microdollars).toBe(2_000_000);
  });

  it('never takes more than the user\'s balance, and can be removed', () => {
    rule({ refill_to: 50_000_000, when_below: 1, max_per_month: 100_000_000 });
    expect(lease(1).held_microdollars).toBe(10_000_000);
    expect(L.balance('user:alice')).toBe(0);
    expect(rule({ refill_to: 0 })).toMatchObject({ rule: null });
    expect(() => rule({ refill_to: 1, when_below: 2, max_per_month: 1 })).toThrow(/when_below/);
  });

  it('a service cannot move money into a hold without a rule', () => {
    expect(lease(1_000_000)).toMatchObject({ held_microdollars: 0, leased_microdollars: 0 });
    expect(L.balance('user:alice')).toBe(10_000_000);
  });
});
