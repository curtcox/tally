// The operator's export (STATUS B4): pages that make one snapshot, even while postings arrive.
import { describe, expect, it } from 'vitest';
import { makeLedger, service, user, OPERATOR } from '../../test-utils/ledger.js';

function busyLedger() {
  const L = makeLedger(); L.register('cronly');
  for (const u of ['alice', 'bob', 'carol']) {
    L.topup(u, 10_000_000, 61_000);
    L.write('allocate', { principal: user(u), service: 'cronly', amount_microdollars: 2_000_000 });
    L.write('lease', { principal: service('cronly'), account: u, want_microdollars: 1_000_000 });
  }
  L.op('settle', { principal: service('cronly'), items: [{ settlement_id: 's-a', account: 'alice', amount_microdollars: 400_000 }] });
  return L;
}

/** Every page of one part, following next_cursor. */
function all(L, part, options = {}) {
  const pages = []; let cursor = null;
  do {
    const page = L.op('export_book', { principal: OPERATOR, part, cursor, ...options });
    pages.push(page); cursor = page.next_cursor;
  } while (cursor);
  return pages;
}

describe('export', () => {
  it('balances sum to zero and match the trial balance', () => {
    const L = busyLedger();
    const pages = all(L, 'balances', { limit: 3 });
    expect(pages.length).toBeGreaterThan(2);
    const accounts = pages.flatMap(p => p.accounts);
    expect(new Set(accounts.map(a => a.id)).size).toBe(accounts.length);
    expect(accounts.reduce((n, a) => n + a.balance_microdollars, 0)).toBe(0);
    expect(accounts.find(a => a.id === 'revenue:cronly')).toMatchObject({ type: 'revenue', service: 'cronly', balance_microdollars: 400_000 });
    expect(accounts.length).toBe(L.op('trial_balance', { principal: OPERATOR }).accounts.length + 6); // three users, three holds
  });

  it('the journal replays to the balances, every transaction summing to zero', () => {
    const L = busyLedger();
    const txns = all(L, 'journal', { limit: 4 }).flatMap(p => p.txns);
    expect(txns.map(t => t.seq)).toEqual([...txns.map(t => t.seq)].sort((a, b) => a - b));
    const replayed = new Map();
    for (const t of txns) {
      expect(t.entries.reduce((n, e) => n + e.amount_microdollars, 0)).toBe(0);
      for (const e of t.entries) {
        replayed.set(e.account, (replayed.get(e.account) ?? 0) + e.amount_microdollars);
        expect(replayed.get(e.account)).toBe(e.balance_after_microdollars);
      }
    }
    for (const a of all(L, 'balances').flatMap(p => p.accounts)) expect(replayed.get(a.id) ?? 0).toBe(a.balance_microdollars);
    expect(txns.find(t => t.kind === 'topup').meta).toMatchObject({ payment: expect.any(String) });
  });

  it('stays one snapshot while new postings arrive between pages', () => {
    const L = busyLedger();
    const first = L.op('export_book', { principal: OPERATOR, part: 'balances', limit: 2 });
    L.topup('dave', 5_000_000);
    L.op('settle', { principal: service('cronly'), items: [{ settlement_id: 's-b', account: 'bob', amount_microdollars: 300_000 }] });
    const rest = []; let cursor = first.next_cursor;
    while (cursor) { const p = L.op('export_book', { principal: OPERATOR, part: 'balances', cursor, limit: 2 }); rest.push(p); cursor = p.next_cursor; }
    const accounts = [first, ...rest].flatMap(p => p.accounts);
    expect(rest.every(p => p.as_of_seq === first.as_of_seq)).toBe(true);
    expect(accounts.reduce((n, a) => n + a.balance_microdollars, 0)).toBe(0);
    expect(accounts.find(a => a.id === 'revenue:cronly').balance_microdollars).toBe(400_000); // not 700,000
    expect(accounts.find(a => a.id === 'user:dave')?.balance_microdollars ?? 0).toBe(0);

    const journal = all(L, 'journal', { as_of_seq: first.as_of_seq }).flatMap(p => p.txns);
    expect(journal.at(-1).seq).toBe(first.as_of_seq);
  });

  it('refuses a bad part, cursor or limit, and only the operator may read it', () => {
    const L = busyLedger();
    const code = args => { try { L.op('export_book', { principal: OPERATOR, ...args }); return 'ok'; } catch (e) { return e.code; } };
    expect(code({ part: 'everything' })).toBe('invalid_part');
    expect(code({ part: 'journal', cursor: 'nonsense' })).toBe('invalid_cursor');
    expect(code({ part: 'journal', cursor: '5.x' })).toBe('invalid_cursor');
    expect(code({ part: 'balances', limit: 0 })).toBe('invalid_limit');
    expect(code({ part: 'balances', as_of_seq: -1 })).toBe('invalid_as_of');
    expect(() => L.op('export_book', { principal: user('alice'), part: 'balances' })).toThrow(/operator/);
    expect(L.op('export_book', { principal: OPERATOR, part: 'journal', limit: 100_000 }).txns.length).toBeLessThanOrEqual(2000);
  });

  it('is empty but well-formed for a new book', () => {
    const L = makeLedger();
    expect(L.op('export_book', { principal: OPERATOR, part: 'journal' })).toEqual({ part: 'journal', as_of_seq: 0, txns: [], next_cursor: null });
  });
});
