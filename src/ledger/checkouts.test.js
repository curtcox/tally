import { expect, it } from 'vitest';
import { makeLedger, service, user, STRIPE } from '../../test-utils/ledger.js';
import { CHECKOUT_RETRY_MS, checkoutRequests } from './checkouts.js';

const request = (account = 'alice') => ({ principal: user(account), idempotency_key: 'request', request_hash: 'original request',
  checkout: { credit_microdollars: 5_000_000, card_cost_microdollars: 460_000, return_url: 'https://tally.test/',
    save_card: false, customer: null, started_by: null, processor_key: `processor-${account}` } });

it('keeps both cache records append-only, posts no money and exports only the owner\'s data', () => {
  const L = makeLedger();
  const a = request();
  L.op('prepare_checkout', a);
  const first = L.book.rows('SELECT * FROM idempotency');
  const response = { session_id: 'session-original', checkout_url: 'https://checkout.test/session-original' };
  expect(L.op('complete_checkout', { ...a, response })).toEqual(response);
  expect(L.op('complete_checkout', { ...a, response: { session_id: 'must-not-replace' } })).toEqual(response);
  expect(L.book.rows('SELECT * FROM idempotency WHERE principal = ?', 'user:alice')).toEqual(first);
  expect(L.book.rows('SELECT * FROM idempotency')).toHaveLength(2);
  expect(L.book.rows('SELECT * FROM txns')).toEqual([]);
  expect(checkoutRequests(L.book, 'alice')).toMatchObject([{ idempotency_key: 'request', response }]);
  expect(checkoutRequests(L.book, 'bob')).toEqual([]);
  expect(L.check().ok).toBe(true);
});

it('refuses unmatched completion and service principals before recording a result', () => {
  const L = makeLedger(); const a = request();
  expect(() => L.op('complete_checkout', { ...a, response: {} })).toThrow(/No matching/);
  L.op('prepare_checkout', a);
  expect(() => L.op('complete_checkout', { ...a, request_hash: 'other', response: {} })).toThrow(/No matching/);
  expect(() => L.op('prepare_checkout', { ...a, principal: service('demo') })).toThrow(/Only user/);
  expect(() => L.op('complete_checkout', { ...a, principal: service('demo'), response: {} })).toThrow(/Only user/);
  expect(L.book.rows('SELECT * FROM idempotency')).toHaveLength(1);
});

it('replays a completed result beyond the pending retry window but refuses an unknown one at the boundary', () => {
  const L = makeLedger(); const a = request(); const b = request('bob');
  L.op('prepare_checkout', a); L.op('prepare_checkout', b);
  const response = { session_id: 'completed' };
  L.op('complete_checkout', { ...a, response });
  L.clock.advance(CHECKOUT_RETRY_MS - 1);
  expect(L.op('prepare_checkout', b).checkout_plan.account).toBe('bob');
  L.clock.advance(1);
  expect(() => L.op('prepare_checkout', b)).toThrow(/too old/);
  L.clock.advance(10 * CHECKOUT_RETRY_MS);
  expect(L.op('prepare_checkout', a)).toEqual({ response });
});

it('checks signup eligibility only for a new intent and indexes records for the recipient', () => {
  const L = makeLedger(); L.register('demo');
  const a = { ...request(), principal: service('demo'), account: 'alice', export_key: 'owner-index' };
  L.op('prepare_signup', a);
  expect(L.book.rows('SELECT * FROM txns')).toEqual([]);
  L.topup('alice');
  const response = { session_id: 'signup-original' };
  L.op('complete_signup', { ...a, response });
  expect(L.op('prepare_signup', a)).toEqual({ response });
  expect(() => L.op('prepare_signup', { ...a, idempotency_key: 'new', export_key: 'new-index' })).toThrow(/already exists/);
  expect(checkoutRequests(L.book, 'alice')).toMatchObject([{ requested_by: 'service:demo', allocate_service: 'demo', response }]);
  expect(checkoutRequests(L.book, 'demo')).toEqual([]);
  expect(checkoutRequests(L.book, 'bob')).toEqual([]);
});

it('rolls back signup credit and payment records if allowance allocation cannot commit', () => {
  const L = makeLedger(); L.register('demo');
  L.storage.sql.exec("CREATE TRIGGER fail_signup BEFORE INSERT ON entries WHEN NEW.account_id = 'hold:alice:demo' BEGIN SELECT RAISE(ABORT, 'injected allocation failure'); END");
  const paid = { principal: STRIPE, account: 'alice', session_id: 'cs_signup', payment_intent: 'pi_signup',
    credit_microdollars: 5_000_000, card_cost_microdollars: 460_000, allocate_service: 'demo' };
  expect(() => L.op('topup', paid)).toThrow(/injected allocation/);
  expect(L.book.rows('SELECT * FROM txns')).toEqual([]);
  expect(L.book.rows('SELECT * FROM payments')).toEqual([]);
  expect(L.balance('user:alice')).toBe(0);
  L.storage.sql.exec('DROP TRIGGER fail_signup');
  expect(L.op('topup', paid).duplicate).toBe(false);
  expect(L.op('topup', paid).duplicate).toBe(true);
  expect(L.balance('hold:alice:demo')).toBe(5_000_000);
  expect(L.balance('user:alice')).toBe(0);
  expect(L.check().ok).toBe(true);
});
