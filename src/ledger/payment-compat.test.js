import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { makeLedger, STRIPE, OPERATOR } from '../../test-utils/ledger.js';
import { CLEARING, FEES, PAYMENT_PRINCIPAL, parseAccount } from './accounts.js';
import { logicalAccountId } from './payment-compat.js';

it('maps neutral payment accounts and actors onto existing history without duplicating system balances', () => {
  const L = makeLedger(); L.topup('alice', 5_000_000, 460_000);
  const before = L.book.rows('SELECT * FROM entries');
  const txns = L.book.rows('SELECT * FROM txns');
  L.op('bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: 'stripe' });
  L.book.migrate();
  expect(L.book.rows('SELECT * FROM entries')).toEqual(before);
  expect(L.book.rows('SELECT * FROM txns')).toEqual(txns);
  expect(L.balance(CLEARING)).toBe(L.balance('stripe:clearing'));
  expect(L.balance(FEES)).toBe(460_000);
  expect(parseAccount(CLEARING).type).toBe('clearing');
  expect(logicalAccountId('stripe:fees')).toBe(FEES);
  expect(L.book.account('stripe:fees')).toMatchObject({ id: FEES, type: 'fees' });
  expect(() => parseAccount('stripe:fees')).toThrow(/Not a ledger account id/);
  expect(L.book.rows("SELECT id FROM accounts WHERE type IN ('clearing', 'fees')")).toEqual([{ id: 'stripe:clearing' }, { id: 'stripe:fees' }]);
  // Mixed old/new names net to one account before rule checks and posting.
  L.book.post({ kind: 'processor_fee', principal: PAYMENT_PRINCIPAL,
    legs: [{ account: FEES, amount: -10_000 }, { account: 'stripe:fees', amount: -10_000 }, { account: CLEARING, amount: 20_000 }] });
  expect(L.balance('stripe:fees')).toBe(440_000);
  expect(L.book.rows('SELECT principal FROM txns')).toEqual([{ principal: 'system:stripe' }, { principal: 'system:stripe' }]);
  expect(L.check().ok).toBe(true);
});

it('binds a new book once and refuses another provider without changing its payment data', () => {
  const L = makeLedger();
  expect(() => L.op('bind_payment_provider', { principal: OPERATOR, provider: 'bank' })).toThrow(/Only the payment adapter/);
  expect(L.op('bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: 'bank' })).toEqual({ provider: 'bank' });
  expect(L.op('bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: 'bank' })).toEqual({ provider: 'bank' });
  expect(() => L.op('bind_payment_provider', { principal: STRIPE, provider: 'stripe' })).toThrow(/different payment provider/);
  expect(L.book.rows('SELECT * FROM txns')).toEqual([]);
  expect(L.book.rows('SELECT * FROM idempotency')).toHaveLength(1);
});

it('treats unmarked existing payments and pending Checkout plans as legacy Stripe state', () => {
  for (const prepare of [L => L.topup('alice'), L => L.op('prepare_checkout', {
    principal: { type: 'user', id: 'alice' }, idempotency_key: 'old-checkout', request_hash: 'old',
    checkout: { credit_microdollars: 5_000_000, card_cost_microdollars: 460_000, processor_key: 'old-key' }
  })]) {
    const L = makeLedger(); prepare(L);
    expect(() => L.op('bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: 'bank' })).toThrow(/legacy provider/);
    expect(L.op('bind_payment_provider', { principal: PAYMENT_PRINCIPAL, provider: 'stripe' })).toEqual({ provider: 'stripe' });
  }
});

it('confines payment-compat imports to the storage boundary (book.js)', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = join(dir, e.name);
    return e.isDirectory() ? walk(full) : full.endsWith('.js') && !full.endsWith('.test.js') ? [full] : [];
  });
  const importers = walk('src').filter(f => f !== 'src/ledger/payment-compat.js' && readFileSync(f, 'utf8').includes('payment-compat.js'));
  expect(importers).toEqual(['src/ledger/book.js']);
});
