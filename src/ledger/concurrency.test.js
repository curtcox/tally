/**
 * Concurrency: many requests in flight at once against one LedgerDO, through its HTTP interface.
 * Each request awaits its body before its operation runs, so `Promise.all` interleaves them the way
 * simultaneous requests reach a Durable Object. Every operation then runs alone in one SQLite
 * transaction. These tests check that racing settlements, withdrawals, transfers and retries
 * never overspend, never double-post, and always leave the books balanced.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { makeLedger, user, service } from '../../test-utils/ledger.js';

let L; let n = 0;
const k = () => `ck${++n}`;
const write = (op, args) => L.fetch(op, { idempotency_key: k(), request_hash: JSON.stringify(args), ...args });

beforeEach(() => {
  L = makeLedger({ TRANSFER_HOLD_DAYS: '0', TRANSFER_MIN_MICRODOLLARS: '1' });
  L.register('cronly'); L.register('hashbin');
  for (const a of ['alice', 'bob', 'carol']) L.topup(a, 10_000_000);
});

describe('concurrent settlements on one hold', () => {
  beforeEach(async () => {
    expect((await write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_000_000 })).status).toBe(200);
    expect((await write('lease', { principal: service('cronly'), account: 'alice', want_microdollars: 3_000_000 })).status).toBe(200);
  });

  it('accept exactly the lease between them, no matter how they interleave', async () => {
    const replies = await Promise.all(Array.from({ length: 50 }, (_, i) =>
      L.fetch('settle', { principal: service('cronly'), items: [{ settlement_id: `race-${i}`, account: 'alice', amount_microdollars: 100_000 }] })));
    const accepted = replies.reduce((total, r) => total + r.body.results[0].accepted_microdollars, 0);
    expect(accepted).toBe(3_000_000);
    expect(L.balance('hold:alice:cronly')).toBe(0);
    expect(L.balance('revenue:cronly')).toBe(3_000_000);
    expect(L.check().ok).toBe(true);
  });

  it('retries of the same settlement in flight together count once', async () => {
    const replies = await Promise.all(Array.from({ length: 20 }, () =>
      L.fetch('settle', { principal: service('cronly'), items: [{ settlement_id: 'same', account: 'alice', amount_microdollars: 700_000 }] })));
    expect(replies.every(r => r.body.results[0].accepted_microdollars === 700_000)).toBe(true);
    expect(replies.filter(r => r.body.results[0].replayed).length).toBe(19);
    expect(L.balance('revenue:cronly')).toBe(700_000);
    expect(L.check().ok).toBe(true);
  });

  it('race a withdrawal without either taking leased funds twice', async () => {
    const settles = Array.from({ length: 10 }, (_, i) =>
      L.fetch('settle', { principal: service('cronly'), items: [{ settlement_id: `w-${i}`, account: 'alice', amount_microdollars: 400_000, ack_withdrawal: i === 9 }] }));
    const withdrawal = write('withdraw', { principal: user('alice'), service: 'cronly', amount_microdollars: 3_000_000 });
    await Promise.all([...settles, withdrawal]);
    const revenue = L.balance('revenue:cronly');
    expect(revenue).toBeLessThanOrEqual(3_000_000);
    // Whatever the service did not settle went back to Alice or is still in the hold, waiting.
    expect(revenue + L.balance('hold:alice:cronly') + L.balance('user:alice')).toBe(10_000_000);
    expect(L.check().ok).toBe(true);
  });

  it('two services settling their own holds for one user do not interfere', async () => {
    await write('allocate', { principal: user('alice'), service: 'hashbin', amount_microdollars: 2_000_000 });
    await write('lease', { principal: service('hashbin'), account: 'alice', want_microdollars: 2_000_000 });
    await Promise.all(Array.from({ length: 30 }, (_, i) => {
      const svc = i % 2 ? 'cronly' : 'hashbin';
      return L.fetch('settle', { principal: service(svc), items: [{ settlement_id: `${svc}-${i}`, account: 'alice', amount_microdollars: 150_000 }] });
    }));
    expect(L.balance('revenue:cronly')).toBe(15 * 150_000);
    expect(L.balance('revenue:hashbin')).toBe(2_000_000);
    expect(L.check().ok).toBe(true);
  });
});

describe('concurrent transfers on one account', () => {
  it('never overdraw the sender, and money is conserved', async () => {
    const replies = await Promise.all(Array.from({ length: 40 }, (_, i) =>
      write('transfer', { principal: user('alice'), to: i % 2 ? 'bob' : 'carol', amount_microdollars: 600_000 })));
    const ok = replies.filter(r => r.status === 200).length;
    expect(ok).toBe(16); // 16 × 0.6M fits in 10M, the 17th would not
    expect(replies.filter(r => r.status === 402).every(r => r.body.code === 'transfer_limit' && r.body.available_microdollars < 600_000)).toBe(true);
    expect(replies.every(r => r.status === 200 || r.status === 402)).toBe(true);
    expect(L.balance('user:alice')).toBe(10_000_000 - ok * 600_000);
    expect(L.balance('user:alice') + L.balance('user:bob') + L.balance('user:carol')).toBe(30_000_000);
    expect(L.check().ok).toBe(true);
  });

  it('crossing transfers between the same users settle correctly', async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => {
      const [from, to] = [['alice', 'bob'], ['bob', 'carol'], ['carol', 'alice']][i % 3];
      return write('transfer', { principal: user(from), to, amount_microdollars: 1_000_000 });
    }));
    // Each user sent 10M and received 10M; some may have been refused mid-race, but never overdrawn.
    expect(L.balance('user:alice') + L.balance('user:bob') + L.balance('user:carol')).toBe(30_000_000);
    expect(L.check().ok).toBe(true);
  });

  it('the same idempotency key sent concurrently posts once', async () => {
    const args = { principal: user('alice'), to: 'bob', amount_microdollars: 2_500_000, idempotency_key: 'one', request_hash: 'h' };
    const replies = await Promise.all(Array.from({ length: 10 }, () => L.fetch('transfer', args)));
    expect(replies.every(r => r.status === 200 && r.body.txn_id === replies[0].body.txn_id)).toBe(true);
    expect(L.balance('user:bob')).toBe(12_500_000);
  });

  it('a transfer racing an allocation spends each micro-dollar once', async () => {
    const replies = await Promise.all([
      write('allocate', { principal: user('alice'), service: 'cronly', amount_microdollars: 7_000_000 }),
      write('transfer', { principal: user('alice'), to: 'bob', amount_microdollars: 7_000_000 })
    ]);
    expect(replies.map(r => r.status).sort()).toEqual([200, 402]);
    expect(L.balance('user:alice')).toBe(3_000_000);
    expect(L.check().ok).toBe(true);
  });
});
