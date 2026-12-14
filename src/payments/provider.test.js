import { expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { LedgerError } from '../ledger/errors.js';
import { runRecharges } from './recharge.js';

function bank() {
  const calls = [];
  const adapter = {
    id: 'bank', calls,
    async checkout(plan) { calls.push(['checkout', plan]); return { id: 'bank:session:1', url: 'https://bank.test/pay/1' }; },
    async charge(plan) { calls.push(['charge', plan]); return { id: 'bank:charge:1', status: 'succeeded', amount_microdollars: 5_460_000 }; },
    async processingFee(id) { return { id: `bank:fee:${id}`, amount_microdollars: 450_000 }; },
    async refund(args) { calls.push(['refund', args]); return { id: 'bank:refund:1', status: 'succeeded' }; },
    async forgetCustomer(id) { calls.push(['forget', id]); },
    async ownsPayment() { return false; },
    async readWebhook(request) {
      if (request.headers.get('Bank-Signature') !== 'signed-test-event') throw new LedgerError(400, 'invalid_signature', 'Invalid bank callback');
      return request.json();
    }
  };
  return adapter;
}

it('runs Checkout, paid callbacks, refunds, recharge, forgetting a card and disputes through another adapter', async () => {
  const adapter = bank();
  const t = await makeEnv({ PAYMENTS_PROVIDER: adapter, STRIPE_SECRET_KEY: null,
    STRIPE_FETCH: () => { throw new Error('Must not contact Stripe'); } });
  const checkout = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 5_000_000 } });
  expect(checkout.body.session_id).toBe('bank:session:1');
  expect(t.ledger.book.balance('user:alice')).toBe(0);
  const send = action => t.call('POST', '/webhooks/stripe', { headers: { 'Bank-Signature': 'signed-test-event' }, body: { type: 'bank.test', actions: [action] } });
  const paid = { kind: 'checkout_paid', id: 'bank:session:1', payment_id: 'bank:payment:1', account: 'alice',
    credit_microdollars: 5_000_000, card_cost_microdollars: 460_000, saved_customer: 'bank:customer:1' };
  expect(await send(paid)).toMatchObject({ status: 200 });
  expect((await send(paid)).body.result.duplicate).toBe(true);
  expect(t.ledger.book.rows('SELECT * FROM txns')).toHaveLength(2);
  const refund = await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: 'bank:session:1', amount_microdollars: 1_000_000 } });
  expect(refund.status).toBe(200);
  expect(refund.body).toMatchObject({ processor_refund_id: 'bank:refund:1', processor_status: 'succeeded' });
  expect(refund.body).not.toHaveProperty('stripe_refund_id');
  expect(adapter.calls.find(([name]) => name === 'refund')[1]).toMatchObject({ payment_id: 'bank:payment:1', amount_microdollars: 1_000_000 });
  expect((await t.user('alice', 'PUT', '/v1/recharge', { body: { below_microdollars: 6_000_000, amount_microdollars: 5_000_000 } })).status).toBe(200);
  expect((await runRecharges(t.env))[0].outcome).toBe('succeeded');
  expect(adapter.calls.find(([name]) => name === 'charge')[1]).toMatchObject({ account: 'alice', customer: 'bank:customer:1' });
  expect((await t.user('alice', 'DELETE', '/v1/recharge')).body.card_deleted_at_processor).toBe(true);
  expect(adapter.calls).toContainEqual(['forget', 'bank:customer:1']);
  const dispute = { kind: 'dispute', id: 'bank:dispute:1', payment_id: 'bank:payment:1', amount_microdollars: 1_000_000, fee_microdollars: 20_000 };
  expect((await send(dispute)).status).toBe(200);
  expect((await send(dispute)).body.result.replayed).toBe(true);
  expect((await send({ kind: 'refund', id: 'bank:unrelated', payment_id: 'bank:other', status: 'succeeded', amount_microdollars: 1 })).body.result).toEqual({ ignored: 'unknown_payment' });
  expect(t.ledger.book.balance('user:alice')).toBe(8_000_000);
  expect((await t.operator('GET', '/v1/admin/books')).body.check.ok).toBe(true);
});

it('authenticates callbacks before binding the book and refuses a silent provider switch', async () => {
  const adapter = bank(); const t = await makeEnv({ PAYMENTS_PROVIDER: adapter });
  expect((await t.call('POST', '/webhooks/stripe', { body: { actions: [] } })).status).toBe(400);
  expect(t.ledger.book.rows('SELECT * FROM idempotency')).toEqual([]);
  await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 5_000_000 } });
  delete t.env.PAYMENTS_PROVIDER;
  const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 5_000_000 } });
  expect(r.body.code).toBe('payment_provider_conflict');
  expect(t.stripe.calls).toEqual([]);
});

it('refuses an unknown provider instead of falling back to Stripe', async () => {
  const t = await makeEnv({ PAYMENT_PROVIDER: 'unsupported' });
  const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 5_000_000 } });
  expect(r.status).toBe(503);
  expect(t.stripe.calls).toEqual([]);
});

it('preserves the legacy ignore response for a signed recharge event without a payment object', async () => {
  const t = await makeEnv();
  const r = await t.send(await t.stripe.webhook({ type: 'payment_intent.succeeded', data: { object: null } }));
  expect(r.status).toBe(200);
  expect(r.body.result).toEqual({ ignored: 'not_a_recharge' });
  expect(t.ledger.book.rows('SELECT * FROM txns')).toEqual([]);
});
