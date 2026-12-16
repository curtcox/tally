import { beforeEach, describe, expect, it } from 'vitest';
import { Book } from './book.js';
import { registerService } from './services.js';
import { SqliteStorage, testClock } from '../../test-utils/sqlite-storage.js';

const STRIPE = { type: 'system', id: 'stripe' };
const OPERATOR = { type: 'operator', id: 'owner' };
const AUTO = { type: 'system', id: 'auto' };
const user = id => ({ type: 'user', id });
const service = id => ({ type: 'service', id });

let book; let storage;
beforeEach(() => {
  storage = new SqliteStorage(); book = new Book(storage.sql, testClock().now); book.migrate();
  registerService(book, { id: 'cronly', name: 'Cronly' });
  registerService(book, { id: 'hashbin', name: 'Hashbin' });
  for (const a of ['alice', 'bob']) {
    book.ensureAccount(`user:${a}`);
    book.ensureAccount(`hold:${a}:cronly`); book.ensureAccount(`hold:${a}:hashbin`);
  }
});

/** Funds alice with a $10 top-up (card cost 76¢ on top). */
function topup(acct = 'alice', credit = 10_000_000, cardCost = 760_000) {
  return book.post({ kind: 'topup', principal: STRIPE, legs: [
    { account: 'stripe:clearing', amount: -(credit + cardCost) },
    { account: `user:${acct}`, amount: credit }, { account: 'stripe:fees', amount: cardCost }
  ] });
}
const move = (kind, principal, from, to, amount) => book.post({ kind, principal, legs: [{ account: from, amount: -amount }, { account: to, amount }] });
const totals = () => book.row('SELECT COALESCE(SUM(amount), 0) AS total FROM entries').total;

describe('Book.post: shared invariants', () => {
  it('records balanced entries with running balances', () => {
    const t = topup();
    expect(t.txn_id).toBe('txn_1');
    expect(book.balance('user:alice')).toBe(10_000_000);
    expect(book.balance('stripe:clearing')).toBe(-10_760_000);
    expect(book.balance('stripe:fees')).toBe(760_000);
    expect(totals()).toBe(0);
  });

  it('refuses unbalanced, empty, non-integer and unknown-account postings', () => {
    expect(() => book.post({ kind: 'transfer', principal: user('alice'), legs: [{ account: 'user:alice', amount: -1 }, { account: 'user:bob', amount: 2 }] })).toThrow(/sum to zero/);
    expect(() => book.post({ kind: 'transfer', principal: user('alice'), legs: [{ account: 'user:alice', amount: 0 }] })).toThrow(/at least two/);
    expect(() => book.post({ kind: 'transfer', principal: user('alice'), legs: [{ account: 'user:alice', amount: -0.5 }, { account: 'user:bob', amount: 0.5 }] })).toThrow(/integers/);
    expect(() => move('transfer', user('alice'), 'user:alice', 'user:carol', 1)).toThrow(/No such account/);
    expect(() => book.post({ kind: 'mint', principal: OPERATOR, legs: [{ account: 'user:alice', amount: 1 }, { account: 'stripe:fees', amount: -1 }] })).toThrow(/Unknown transaction kind/);
  });

  it('nets legs on the same account', () => {
    topup();
    const t = book.post({ kind: 'transfer', principal: user('alice'), legs: [
      { account: 'user:alice', amount: -5 }, { account: 'user:alice', amount: -5 }, { account: 'user:bob', amount: 10 }
    ] });
    expect(t.entries).toHaveLength(2);
    expect(book.balance('user:bob')).toBe(10);
  });

  it('never lets a constrained balance go negative, and changes nothing when it refuses', () => {
    topup();
    const before = book.rows('SELECT * FROM entries');
    expect(() => move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 10_000_001))
      .toThrow(expect.objectContaining({ status: 402, code: 'insufficient_funds' }));
    expect(book.rows('SELECT * FROM entries')).toEqual(before);
  });

  it('may only post to accounts that exist; holds need an active service', () => {
    expect(() => book.ensureAccount('hold:alice:nosuch')).toThrow(/not a service/);
    expect(() => book.ensureAccount('revenue:cronly2')).toThrow(/No such account/);
    expect(() => book.ensureAccount('user:has space')).toThrow(/Not a ledger account/);
    registerService(book, { id: 'cronly', status: 'suspended' });
    expect(() => book.ensureAccount('hold:bob2:cronly')).toThrow(/not a service/);
  });
});

describe('append-only storage', () => {
  it('refuses UPDATE and DELETE on every history table', () => {
    topup();
    book.idempotent(user('alice'), 'k', 'h', () => ({ ok: true }));
    for (const [table, where] of [['entries', 'seq = 1'], ['txns', 'seq = 1'], ['accounts', "id = 'user:alice'"], ['idempotency', "key = 'k'"]]) {
      expect(() => storage.sql.exec(`UPDATE ${table} SET created_at = 0 WHERE ${where}`.replace('SET created_at = 0', table === 'entries' ? 'SET amount = 1' : 'SET created_at = 0'))).toThrow(/append-only/);
      expect(() => storage.sql.exec(`DELETE FROM ${table} WHERE ${where}`)).toThrow(/append-only/);
    }
    expect(() => storage.sql.exec("INSERT INTO entries (account_id, seq, amount, balance_after) VALUES ('user:bob', 99, 0, 0)")).toThrow(/CHECK/);
  });
});

describe('posting rules, one per kind', () => {
  it('topup: only Stripe (or local dev) credits a user from clearing', () => {
    expect(() => book.post({ kind: 'topup', principal: OPERATOR, legs: [{ account: 'stripe:clearing', amount: -1 }, { account: 'user:alice', amount: 1 }] })).toThrow(/may not post topup/);
    expect(() => book.post({ kind: 'topup', principal: user('alice'), legs: [{ account: 'stripe:clearing', amount: -1 }, { account: 'user:alice', amount: 1 }] })).toThrow(/may not post/);
    expect(() => book.post({ kind: 'topup', principal: STRIPE, legs: [{ account: 'stripe:clearing', amount: -2 }, { account: 'user:alice', amount: 1 }, { account: 'user:bob', amount: 1 }] })).toThrow(/exactly one user/);
    expect(() => book.post({ kind: 'topup', principal: STRIPE, legs: [{ account: 'stripe:clearing', amount: -1 }, { account: 'revenue:cronly', amount: 1 }] })).toThrow(/fee goes only to tally/);
    expect(book.post({ kind: 'topup', principal: { type: 'system', id: 'local' }, legs: [{ account: 'stripe:clearing', amount: -1 }, { account: 'user:alice', amount: 1 }] }).txn_id).toBeTruthy();
  });

  it('processor_fee: fees to clearing only', () => {
    topup();
    move('processor_fee', STRIPE, 'stripe:fees', 'stripe:clearing', 59_000);
    expect(book.balance('stripe:fees')).toBe(701_000);
    expect(() => move('processor_fee', STRIPE, 'user:alice', 'stripe:clearing', 1)).toThrow(/cannot debit user/);
    expect(() => move('processor_fee', service('cronly'), 'stripe:fees', 'stripe:clearing', 1)).toThrow(/may not post/);
  });

  it('allocate: owner (or their auto rule) funds their own hold', () => {
    topup();
    move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('allocate', AUTO, 'user:alice', 'hold:alice:cronly', 1000);
    expect(book.balance('hold:alice:cronly')).toBe(2000);
    expect(() => move('allocate', user('bob'), 'user:alice', 'hold:alice:cronly', 1)).toThrow(/own allowances/);
    expect(() => move('allocate', user('alice'), 'user:alice', 'hold:bob:cronly', 1)).toThrow(/owner's own balance/);
    expect(() => move('allocate', service('cronly'), 'user:alice', 'hold:alice:cronly', 1)).toThrow(/may not post/);
  });

  it('withdraw: back to the owner, by the owner or the hold\'s own service', () => {
    topup(); move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('withdraw', user('alice'), 'hold:alice:cronly', 'user:alice', 100);
    move('withdraw', service('cronly'), 'hold:alice:cronly', 'user:alice', 100);
    expect(book.balance('hold:alice:cronly')).toBe(800);
    expect(() => move('withdraw', service('hashbin'), 'hold:alice:cronly', 'user:alice', 1)).toThrow(/own holds/);
    expect(() => move('withdraw', user('alice'), 'hold:alice:cronly', 'user:bob', 1)).toThrow(/hold's owner/);
    expect(() => move('withdraw', user('bob'), 'hold:alice:cronly', 'user:alice', 1)).toThrow(/own allowances/);
  });

  it('hold_move: between two of one owner\'s holds', () => {
    topup(); move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('hold_move', user('alice'), 'hold:alice:cronly', 'hold:alice:hashbin', 400);
    expect(book.balance('hold:alice:hashbin')).toBe(400);
    expect(() => move('hold_move', user('alice'), 'hold:alice:cronly', 'hold:bob:cronly', 1)).toThrow(/own holds/);
    expect(() => move('hold_move', service('cronly'), 'hold:alice:cronly', 'hold:alice:hashbin', 1)).toThrow(/may not post/);
  });

  it('settle: a service moves only its own holds to only its own revenue', () => {
    topup(); move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('settle', service('cronly'), 'hold:alice:cronly', 'revenue:cronly', 600);
    expect(book.balance('revenue:cronly')).toBe(600);
    expect(() => move('settle', service('hashbin'), 'hold:alice:cronly', 'revenue:cronly', 1)).toThrow(/own holds/);
    expect(() => move('settle', service('cronly'), 'hold:alice:cronly', 'revenue:hashbin', 1)).toThrow(/own service's revenue/);
    expect(() => move('settle', service('cronly'), 'user:alice', 'revenue:cronly', 1)).toThrow(/cannot debit user/);
    expect(() => move('settle', user('alice'), 'hold:alice:cronly', 'revenue:cronly', 1)).toThrow(/may not post/);
    expect(() => move('settle', service('cronly'), 'hold:alice:cronly', 'revenue:cronly', 401)).toThrow(/Not enough funds/);
  });

  it('service_credit: revenue goes only to users, never to clearing', () => {
    topup(); move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('settle', service('cronly'), 'hold:alice:cronly', 'revenue:cronly', 1000);
    move('service_credit', service('cronly'), 'revenue:cronly', 'user:bob', 300);
    expect(book.balance('user:bob')).toBe(300);
    expect(() => move('service_credit', service('hashbin'), 'revenue:cronly', 'user:bob', 1)).toThrow(/its own revenue/);
    expect(() => move('service_credit', service('cronly'), 'revenue:cronly', 'stripe:clearing', 1)).toThrow(/cannot credit clearing/);
    expect(() => move('service_credit', service('cronly'), 'revenue:cronly', 'user:bob', 701)).toThrow(/Not enough funds/);
  });

  it('service_credit: into the same service\'s allowance, never another\'s', () => {
    topup(); move('allocate', user('alice'), 'user:alice', 'hold:alice:cronly', 1000);
    move('settle', service('cronly'), 'hold:alice:cronly', 'revenue:cronly', 1000);
    move('service_credit', service('cronly'), 'revenue:cronly', 'hold:bob:cronly', 400);
    expect(book.balance('hold:bob:cronly')).toBe(400);
    expect(() => move('service_credit', service('cronly'), 'revenue:cronly', 'hold:bob:hashbin', 1)).toThrow(/its own allowances/);
    expect(() => move('service_credit', OPERATOR, 'revenue:cronly', 'hold:bob:hashbin', 1)).toThrow(/its own allowances/);
  });

  it('transfer: user to a different user, by the sender', () => {
    topup();
    move('transfer', user('alice'), 'user:alice', 'user:bob', 2_000_000);
    expect(book.balance('user:bob')).toBe(2_000_000);
    expect(() => move('transfer', user('bob'), 'user:alice', 'user:bob', 1)).toThrow(/your own balance/);
    expect(() => move('transfer', user('alice'), 'user:alice', 'user:alice', 1)).toThrow(/at least two|different/);
    expect(() => move('transfer', user('alice'), 'user:alice', 'hold:bob:cronly', 1)).toThrow(/cannot credit hold/);
    expect(() => move('transfer', service('cronly'), 'user:alice', 'user:bob', 1)).toThrow(/may not post/);
  });

  it('refund: user balance back to clearing, only by the operator or Stripe', () => {
    topup();
    move('refund', OPERATOR, 'user:alice', 'stripe:clearing', 1_000_000);
    move('refund', STRIPE, 'user:alice', 'stripe:clearing', 1_000_000);
    expect(book.balance('user:alice')).toBe(8_000_000);
    expect(() => move('refund', user('alice'), 'user:alice', 'stripe:clearing', 1)).toThrow(/may not post/);
    expect(() => move('refund', OPERATOR, 'revenue:cronly', 'stripe:clearing', 1)).toThrow(/cannot debit revenue/);
    expect(() => move('refund', OPERATOR, 'hold:alice:cronly', 'stripe:clearing', 1)).toThrow(/cannot debit hold/);
  });

  it('dispute: Stripe debits the user and books the shortfall as a loss', () => {
    topup();
    book.post({ kind: 'dispute', principal: STRIPE, legs: [
      { account: 'user:alice', amount: -10_000_000 }, { account: 'stripe:fees', amount: -760_000 }, { account: 'stripe:clearing', amount: 10_760_000 }
    ] });
    expect(book.balance('user:alice')).toBe(0);
    expect(() => book.post({ kind: 'dispute', principal: OPERATOR, legs: [{ account: 'user:alice', amount: -1 }, { account: 'stripe:clearing', amount: 1 }] })).toThrow(/may not post/);
  });

  it('opening: only the operator, from a service\'s opening account to a user', () => {
    move('opening', OPERATOR, 'opening:cronly', 'user:alice', 4_425_000);
    expect(book.balance('opening:cronly')).toBe(-4_425_000);
    expect(() => move('opening', service('cronly'), 'opening:cronly', 'user:alice', 1)).toThrow(/may not post/);
    expect(() => move('opening', OPERATOR, 'opening:cronly', 'revenue:cronly', 1)).toThrow(/cannot credit revenue/);
  });

  it('reversal: exact negation, operator only, once, never of a reversal, never into negative', () => {
    topup(); const t = move('transfer', user('alice'), 'user:alice', 'user:bob', 1_000_000);
    expect(() => book.reverse(t.txn_id, user('alice'))).toThrow(/operator/);
    const r = book.reverse(t.txn_id, OPERATOR, 'sent to the wrong person');
    expect(book.balance('user:bob')).toBe(0);
    expect(book.txn(r.txn_id)).toMatchObject({ kind: 'reversal', reverses: t.txn_id, memo: 'sent to the wrong person' });
    expect(() => book.reverse(t.txn_id, OPERATOR)).toThrow(/already reversed/);
    expect(() => book.reverse(r.txn_id, OPERATOR)).toThrow(/cannot be reversed/);
    const spent = topup('bob', 1000, 0); move('transfer', user('bob'), 'user:bob', 'user:alice', 1000);
    expect(() => book.reverse(spent.txn_id, OPERATOR)).toThrow(/Not enough funds/);
  });

  it('reversal by Stripe: only of a refund, which puts the money back (T25)', () => {
    topup();
    const refund = move('refund', OPERATOR, 'user:alice', 'stripe:clearing', 1_000_000);
    const t = move('transfer', user('alice'), 'user:alice', 'user:bob', 1_000_000);
    expect(() => book.reverse(t.txn_id, STRIPE)).toThrow(/operator/);
    expect(() => book.reverse(t.txn_id, AUTO)).toThrow(/operator/);
    const before = book.balance('user:alice');
    book.reverse(refund.txn_id, STRIPE, 'Stripe failed the refund');
    expect(book.balance('user:alice')).toBe(before + 1_000_000);
    expect(() => book.reverse(refund.txn_id, STRIPE)).toThrow(/already reversed/);
  });
});

describe('Book.idempotent', () => {
  it('runs once per key, replays the response, and refuses a key reused for another request', () => {
    topup(); let runs = 0;
    const op = () => { runs++; return move('transfer', user('alice'), 'user:alice', 'user:bob', 10); };
    const first = book.idempotent(user('alice'), 'key-1', 'hash-a', op);
    const again = book.idempotent(user('alice'), 'key-1', 'hash-a', op);
    expect(runs).toBe(1); expect(again).toEqual({ ...first, replayed: true });
    expect(book.balance('user:bob')).toBe(10);
    expect(() => book.idempotent(user('alice'), 'key-1', 'hash-b', op)).toThrow(expect.objectContaining({ status: 409, code: 'idempotency_key_reused' }));
    // Keys are per principal.
    book.idempotent(user('bob'), 'key-1', 'hash-b', () => ({}));
    expect(() => book.idempotent(user('alice'), '', 'h', op)).toThrow(/Idempotency-Key/);
  });
});
