// A user's own export (STATUS B9): complete, one snapshot, and nobody else's data.
import { describe, expect, it } from 'vitest';
import { makeLedger, service, user, OPERATOR, STRIPE } from '../../test-utils/ledger.js';
import { EXPORTED_TABLES, NOT_EXPORTED } from './user-export.js';

const take = (L, acct, args = {}) => L.op('export_account', { principal: user(acct), ...args });

/** Every page for `acct`, following next_cursor. */
function pages(L, acct, limit) {
  const out = []; let cursor = null;
  do { const page = take(L, acct, { cursor, limit }); out.push(page); cursor = page.next_cursor; } while (cursor);
  return out;
}

function busyLedger() {
  const L = makeLedger(); L.register('cronly'); L.register('hashbin');
  L.topup('alice', 20_000_000, 61_000, 'cs_a'); L.topup('bob', 10_000_000, 0, 'cs_b');
  L.clock.advance?.(0);
  L.write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 4_000_000 });
  L.write('set_rule', { principal: user('alice'), service: 'cronly', refill_to: 4_000_000, when_below: 1_000_000, max_per_month: 8_000_000 });
  L.write('lease', { principal: service('cronly'), account: 'alice', want_microdollars: 1_000_000 });
  L.op('settle', { principal: service('cronly'), items: [{ settlement_id: 's-a', account: 'alice', amount_microdollars: 400_000 }] });
  L.write('move', { principal: user('alice'), from: 'cronly', to: 'hashbin', amount_microdollars: 3_500_000 });
  L.write('refund_create', { principal: OPERATOR, refund_id: 'tr_1', payment_id: 'cs_a', amount_microdollars: 1_000_000 });
  L.op('failed_refund', { principal: STRIPE, tally_refund_id: 'tr_1' });
  L.op('save_card', { principal: STRIPE, account: 'alice', customer: 'cus_alice' });
  L.write('set_recharge', { principal: user('alice'), below_microdollars: 5_000_000, amount_microdollars: 10_000_000 });
  L.op('agent_topup', { principal: user('alice'), key: 'ag', credit_microdollars: 5_000_000, agent: 'robot' });
  L.write('freeze', { principal: OPERATOR, account: 'alice', frozen: true, reason: 'dispute dp_1' });
  return L;
}

describe('user export', () => {
  it('holds the whole account', () => {
    const L = busyLedger();
    const e = take(L, 'alice');
    expect(e).toMatchObject({ format: 'tally-user-export', version: 1, account: 'alice', next_cursor: null });
    expect(e.state).toMatchObject({
      balance_microdollars: L.balance('user:alice'), frozen: 'dispute dp_1',
      saved_card: { stripe_customer: 'cus_alice' },
      recharge_rule: { below_microdollars: 5_000_000, amount_microdollars: 10_000_000, status: 'active' },
      payments: [{ id: 'cs_a', credit_microdollars: 20_000_000, card_cost_microdollars: 61_000, unrefunded_microdollars: 20_000_000 }],
      refunds: [{ id: 'tr_1', payment_id: 'cs_a', amount_microdollars: 1_000_000, reversed: true }],
      agent_topups: [{ credit_microdollars: 5_000_000, agent: 'robot' }]
    });
    expect(e.state.holds.map(h => h.service)).toEqual(['cronly', 'hashbin']);
    expect(e.state.holds[0]).toMatchObject({ leased_microdollars: 600_000, rule: { refill_to_microdollars: 4_000_000 }, lease_expires_at: expect.stringMatching(/Z$/) });
    // 3.6M held, 0.6M of it leased: 3.0M of the 3.5M moved at once.
    expect(e.state.withdrawals).toMatchObject([{ from: 'cronly', to: 'hashbin', remaining_microdollars: 500_000, status: 'pending' }]);
  });

  it('the history replays to the balances it states', () => {
    const L = busyLedger();
    const e = take(L, 'alice');
    const replayed = {};
    for (const t of e.history) for (const x of t.entries) {
      replayed[x.account] = (replayed[x.account] ?? 0) + x.amount_microdollars;
      expect(replayed[x.account]).toBe(x.balance_after_microdollars);
    }
    expect(replayed).toEqual({ 'user:alice': e.state.balance_microdollars, ...Object.fromEntries(e.state.holds.map(h => [`hold:alice:${h.service}`, h.held_microdollars])) });
  });

  it('pages make one snapshot while postings arrive; only the first has the state', () => {
    const L = busyLedger();
    const whole = take(L, 'alice').history;
    const first = take(L, 'alice', { limit: 2 });
    L.topup('alice', 5_000_000);
    const rest = []; let cursor = first.next_cursor;
    while (cursor) { const p = take(L, 'alice', { cursor, limit: 2 }); rest.push(p); cursor = p.next_cursor; }
    expect([first, ...rest].flatMap(p => p.history)).toEqual(whole);
    expect(rest.length).toBeGreaterThan(1);
    expect(rest.every(p => p.state === undefined && p.as_of_seq === first.as_of_seq)).toBe(true);
    expect(pages(L, 'alice', 3).flatMap(p => p.history).length).toBe(whole.length + 1);
  });

  it('never shows anyone else: prefixes, other holds, the sender, the operator', () => {
    const L = busyLedger();
    L.topup('alic', 1_000_000); L.topup('alice2', 1_000_000); L.topup('alice-x', 1_000_000);
    L.write('allocate', { principal: user('alice-x'), service: 'cronly', amount_microdollars: 500_000 });
    L.clock.advance(8 * 86_400_000);
    L.write('transfer', { principal: user('bob'), to: 'alice', amount_microdollars: 2_000_000, memo: 'lunch' });
    L.write('opening', { principal: OPERATOR, service: 'cronly', account: 'alice', amount_microdollars: 1_000 });
    const alice = take(L, 'alice'); const text = JSON.stringify(alice);
    expect(text).not.toMatch(/alice2|alice-x|user:alic"|bob|revenue:|stripe:(clearing|fees)/);
    expect(new Set(alice.history.flatMap(t => t.entries.map(x => x.account)))).toEqual(new Set(['user:alice', 'hold:alice:cronly', 'hold:alice:hashbin']));
    expect(alice.history.find(t => t.kind === 'transfer')).toMatchObject({ posted_by: 'another user', memo: 'lunch' });
    expect(alice.history.find(t => t.kind === 'opening').posted_by).toBe('operator');
    // The sender named the recipient, so the sender's export does.
    expect(take(L, 'bob').history.find(t => t.kind === 'transfer')).toMatchObject({ posted_by: 'you', to: 'alice' });
  });

  it('is for users only, and refuses a bad cursor or limit', () => {
    const L = busyLedger();
    const code = args => { try { take(L, 'alice', args); return 'ok'; } catch (e) { return e.code; } };
    expect(code({ cursor: 'nonsense' })).toBe('invalid_cursor');
    expect(code({ cursor: '5.x' })).toBe('invalid_cursor');
    expect(code({ limit: 0 })).toBe('invalid_limit');
    expect(() => L.op('export_account', { principal: service('cronly') })).toThrow(/user/);
    expect(take(L, 'newbie')).toMatchObject({ state: { balance_microdollars: 0, holds: [], payments: [] }, history: [], next_cursor: null });
  });

  it('accounts for every table in the schema', () => {
    const tables = makeLedger().book.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(r => r.name);
    expect(tables.sort()).toEqual([...Object.keys(EXPORTED_TABLES), ...Object.keys(NOT_EXPORTED)].sort());
  });
});
