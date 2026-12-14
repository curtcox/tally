import { expect, it } from 'vitest';
import { makeLedger, service, user } from '../../test-utils/ledger.js';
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
