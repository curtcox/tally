import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { formEncode, verifyWebhook, safeEqual } from './stripe.js';

let t;
beforeEach(async () => { t = await makeEnv(); });
const statement = acct => t.user(acct, 'GET', '/v1/statement').then(r => r.body);

describe('Stripe helpers', () => {
  it('form-encodes nested values the way Stripe expects', () => {
    expect(formEncode({ a: 1, line_items: [{ price_data: { unit_amount: 500 } }], metadata: { k: 'v' } }).toString())
      .toBe('a=1&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=500&metadata%5Bk%5D=v');
  });

  it('verifies webhook signatures, refusing a wrong secret, a stale timestamp and a changed body', async () => {
    const event = { id: 'evt_1', type: 'ping' };
    const good = await t.stripe.webhook(event);
    expect(await verifyWebhook(t.env, await good.text(), good.headers.get('Stripe-Signature'))).toEqual(event);
    const wrong = await t.stripe.webhook(event, { secret: 'whsec_other' });
    await expect(verifyWebhook(t.env, await wrong.text(), wrong.headers.get('Stripe-Signature'))).rejects.toThrow(/did not verify/);
    const stale = await t.stripe.webhook(event, { timestamp: Math.floor(Date.now() / 1000) - 301 });
    await expect(verifyWebhook(t.env, await stale.text(), stale.headers.get('Stripe-Signature'))).rejects.toThrow(/did not verify/);
    const changed = await t.stripe.webhook(event);
    await expect(verifyWebhook(t.env, '{"id":"evt_2"}', changed.headers.get('Stripe-Signature'))).rejects.toThrow(/did not verify/);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('top-ups', () => {
  it('creates a Checkout Session with credit and card cost as separate items, and books it on the webhook', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    expect(r.status).toBe(200);
    // $10.00 credit → (1000 + 30) / 0.971 rounded up = 1061¢ charged, 61¢ card cost.
    expect(r.body).toMatchObject({ checkout_url: expect.stringContaining('checkout.stripe.test'), credit_microdollars: 10_000_000, card_cost_microdollars: 610_000 });
    const session = t.stripe.sessions.get(r.body.session_id);
    expect(session.amount_total).toBe(1061);
    expect(session.metadata).toMatchObject({ product: 'tally', account: 'alice' });
    expect((await statement('alice')).balance_microdollars).toBe(0);

    const hook = await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id)));
    expect(hook.status).toBe(200);
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    // Card cost to fees, Stripe's actual fee out of fees; clearing holds what Stripe will pay out.
    expect(t.ledger.book.balance('stripe:fees')).toBe(610_000 - 590_000);
    expect(t.ledger.book.balance('stripe:clearing')).toBe(-(10_610_000 - 590_000));
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('a redelivered or async-succeeded event books nothing twice', async () => {
    const id = await t.topup('alice');
    await t.send(await t.stripe.webhook(t.stripe.completed(id)));
    await t.send(await t.stripe.webhook({ ...t.stripe.completed(id), type: 'checkout.session.async_payment_succeeded' }));
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    expect(t.ledger.book.row("SELECT COUNT(*) AS n FROM txns WHERE kind = 'processor_fee'").n).toBe(1);
  });

  it.each([null, { balance_transaction: null }, { balance_transaction: 'txn_pending' }])('retries an unavailable async-capture fee without crediting twice (%j)', async latest => {
    const checkout = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    let pending = true;
    t.env.STRIPE_FETCH = (url, init) => pending && new URL(url).pathname.startsWith('/v1/payment_intents/')
      ? Response.json({ latest_charge: latest }) : t.stripe.fetch(url, init);
    const deliver = () => t.stripe.webhook(t.stripe.completed(checkout.body.session_id)).then(request => t.send(request));
    expect(await deliver()).toMatchObject({ status: 503, body: { code: 'processor_fee_pending', definitive: false } });
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    expect((await deliver()).status).toBe(503);
    pending = false;
    expect((await deliver()).status).toBe(200);
    expect((await deliver()).status).toBe(200);
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    expect(t.ledger.book.row("SELECT COUNT(*) AS n FROM txns WHERE kind = 'topup'").n).toBe(1);
    expect(t.ledger.book.row("SELECT COUNT(*) AS n FROM txns WHERE kind = 'processor_fee'").n).toBe(1);
    expect(t.ledger.book.balance('stripe:fees')).toBe(20_000);
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('accepts an explicitly zero processing fee', async () => {
    t.stripe.feeCents = 0;
    await t.topup('alice');
    expect(t.ledger.book.balance('stripe:fees')).toBe(610_000);
    expect(t.ledger.book.row("SELECT COUNT(*) AS n FROM txns WHERE kind = 'processor_fee'").n).toBe(0);
  });

  it('ignores unpaid sessions and other products, and never credits more than was paid', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id, { payment_status: 'unpaid' })));
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id, { metadata: { product: 'hashbin', account: 'alice' } })));
    expect((await statement('alice')).balance_microdollars).toBe(0);
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id, { amount_total: 500 })));
    expect((await statement('alice')).balance_microdollars).toBe(5_000_000);
  });

  it('refuses an unsigned webhook', async () => {
    const r = await t.call('POST', '/webhooks/stripe', { body: { type: 'checkout.session.completed' } });
    expect(r).toMatchObject({ status: 400, body: { code: 'invalid_signature' } });
  });

  it('enforces the limits, the first-week cap, whole cents, the launch gate and the return origin', async () => {
    const topup = (credit, extra = {}) => t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: credit, ...extra } });
    expect((await topup(4_990_000)).body.code).toBe('invalid_amount');
    expect((await topup(20_000_000)).status).toBe(200);
    expect((await topup(20_010_000)).body).toMatchObject({ code: 'invalid_amount', maximum_microdollars: 20_000_000 });
    expect((await topup(10_000_001)).body.code).toBe('invalid_amount');
    expect((await topup(10_000_000, { return_url: 'https://evil.test/' })).body.code).toBe('invalid_return_url');
    t.env.RETURN_ORIGINS = 'https://cronly.org';
    expect((await topup(10_000_000, { return_url: 'https://cronly.org/billing' })).status).toBe(200);
    t.env.LAUNCH_APPROVED = 'false';
    expect((await topup(10_000_000)).status).toBe(503);
  });

  it('passes the same Checkout Session back for a retried request', async () => {
    const a = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 }, key: 'k' });
    const b = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 }, key: 'k' });
    expect(b.body.session_id).toBe(a.body.session_id);
  });
});

describe('refunds and disputes', () => {
  let session;
  beforeEach(async () => { session = await t.topup('alice'); });

  it('the operator refunds to the original payment; the posting comes first', async () => {
    const r = await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ account: 'alice', balance_microdollars: 6_000_000, stripe_status: 'succeeded' });
    const call = t.stripe.calls.find(c => c.path === '/v1/refunds');
    expect(call.form.get('amount')).toBe('400');
    expect(call.form.get('payment_intent')).toBe(`pi_${session}`);
    expect(call.headers['Idempotency-Key']).toBe(r.body.refund_id);
    // Stripe's charge.refunded for our own refund is not booked again.
    await t.send(await t.stripe.webhook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunds: { data: [{ id: call.id ?? 're_x', status: 'succeeded', amount: 400, metadata: { tally_refund_id: r.body.refund_id } }] } } } }));
    expect((await statement('alice')).balance_microdollars).toBe(6_000_000);
    expect((await statement('alice')).refundable_microdollars).toBe(6_000_000);
  });

  it('a definitive Stripe refusal reverses the posting', async () => {
    t.stripe.fail = { path: '/v1/refunds', status: 400, code: 'charge_already_refunded' };
    const r = await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 }, key: 'rf' });
    expect(r).toMatchObject({ status: 502, body: { code: 'refund_refused', stripe_code: 'charge_already_refunded' } });
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    // Retrying the same request replays the posting, and Stripe refuses again; nothing is reversed twice.
    expect((await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 }, key: 'rf' })).body.code).toBe('refund_refused');
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('an unreachable Stripe leaves the posting for a retry with the same key', async () => {
    t.stripe.fail = { path: '/v1/refunds', status: 503 };
    expect((await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 }, key: 'rf' })).body.code).toBe('payment_processor_error');
    expect((await statement('alice')).balance_microdollars).toBe(6_000_000);
    t.stripe.fail = null;
    const retried = await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 }, key: 'rf' });
    expect(retried.body).toMatchObject({ replayed: true, stripe_status: 'succeeded' });
    expect(t.stripe.refunds.size).toBe(1);
    expect((await statement('alice')).balance_microdollars).toBe(6_000_000);
  });

  it('refunds only whole cents and never more than was paid', async () => {
    expect((await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 1 } })).body.code).toBe('invalid_amount');
    expect((await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 10_010_000 } })).body.code).toBe('exceeds_payment');
  });

  it('books a dashboard refund once, taking what it can from the balance', async () => {
    const event = { type: 'refund.created', data: { object: { id: 're_dash', status: 'succeeded', amount: 300, payment_intent: `pi_${session}`, metadata: {} } } };
    await t.send(await t.stripe.webhook(event));
    await t.send(await t.stripe.webhook({ ...event, type: 'refund.updated' }));
    expect((await statement('alice')).balance_microdollars).toBe(7_000_000);
  });

  it('a refund of ours that Stripe fails later puts the money back, once (B3)', async () => {
    const r = await t.operator('POST', '/v1/admin/refunds', { body: { payment_id: session, amount_microdollars: 4_000_000 } });
    expect((await statement('alice')).balance_microdollars).toBe(6_000_000);
    const failed = { id: 're_late', status: 'failed', amount: 400, payment_intent: `pi_${session}`, failure_reason: 'expired_or_canceled_card', metadata: { tally_refund_id: r.body.refund_id } };
    const hook = await t.send(await t.stripe.webhook({ type: 'refund.failed', data: { object: failed } }));
    expect(hook.body.result).toMatchObject({ refund_id: r.body.refund_id, reverses: r.body.txn_id });
    // The same news again, as refund.updated and inside charge.refunded, posts nothing more.
    await t.send(await t.stripe.webhook({ type: 'refund.updated', data: { object: failed } }));
    await t.send(await t.stripe.webhook({ type: 'charge.refunded', data: { object: { payment_intent: `pi_${session}`, refunds: { data: [failed] } } } }));
    const s = await statement('alice');
    expect(s).toMatchObject({ balance_microdollars: 10_000_000, refundable_microdollars: 10_000_000 });
    expect(s.history[0]).toMatchObject({ kind: 'reversal', amount_microdollars: 4_000_000 });
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('a dashboard refund that fails after it was booked is undone, loss included', async () => {
    await t.registerService('cronly');
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 9_000_000 } })).status).toBe(200);
    const done = { id: 're_dash2', status: 'succeeded', amount: 300, payment_intent: `pi_${session}`, metadata: {} };
    await t.send(await t.stripe.webhook({ type: 'refund.created', data: { object: done } }));
    const fees = () => t.ledger.call('trial_balance', { principal: { type: 'operator', id: 'owner' } }).accounts.find(a => a.id === 'stripe:fees').balance;
    const lossBooked = fees();
    expect((await statement('alice')).balance_microdollars).toBe(0); // 1,000,000 recovered, 2,000,000 lost
    await t.send(await t.stripe.webhook({ type: 'refund.updated', data: { object: { ...done, status: 'canceled' } } }));
    expect(fees()).toBe(lossBooked + 2_000_000); // the loss booked to stripe:fees is taken back
    expect((await statement('alice')).balance_microdollars).toBe(1_000_000); // and what was recovered
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it('ignores a failed refund tally never booked, and a status that is not a failure', async () => {
    const pending = { id: 're_pend', status: 'failed', amount: 300, payment_intent: `pi_${session}`, metadata: {} };
    expect((await t.send(await t.stripe.webhook({ type: 'refund.failed', data: { object: pending } }))).body.result).toEqual({ ignored: 'unknown_refund' });
    expect((await t.send(await t.stripe.webhook({ type: 'refund.failed', data: { object: { ...pending, status: 'succeeded' } } }))).body.result).toEqual({ ignored: 'not_a_failed_refund' });
    expect((await statement('alice')).balance_microdollars).toBe(10_000_000);
  });

  it('books a dispute and freezes transfers', async () => {
    await t.send(await t.stripe.webhook({ type: 'charge.dispute.created', data: { object: { id: 'dp_1', amount: 1061, payment_intent: `pi_${session}`, balance_transactions: [{ fee: 1500 }] } } }));
    const s = await statement('alice');
    expect(s.balance_microdollars).toBe(0);
    expect(t.ledger.call('check').ok).toBe(true);
    expect((await t.user('alice', 'POST', '/v1/transfers', { body: { to: 'owner', amount_microdollars: 1_000_000 } })).status).not.toBe(200);
  });
});

describe('out-of-order Stripe events', () => {
  const eventFor = (type, intent) => ({ type, data: { object: {
    id: type === 'refund.created' ? 're_early' : 'dp_early', payment_intent: intent,
    amount: 1000, status: 'succeeded', metadata: {}, balance_transactions: [{ fee: 1500 }]
  } } });

  it.each(['refund.created', 'charge.dispute.created'])('retries %s arriving before its tally payment, then posts once', async type => {
    const checkout = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    const session = checkout.body.session_id;
    t.env.STRIPE_FETCH = async (url, init) => {
      const response = await t.stripe.fetch(url, init);
      return new URL(url).pathname.startsWith('/v1/payment_intents/')
        ? Response.json({ ...await response.json(), metadata: { product: 'tally' } }) : response;
    };
    const event = eventFor(type, `pi_${session}`);
    const deliver = () => t.stripe.webhook(event).then(request => t.send(request));
    expect(await deliver()).toMatchObject({ status: 503, body: { code: 'payment_pending' } });
    expect((await deliver()).status).toBe(503);
    expect((await t.send(await t.stripe.webhook(t.stripe.completed(session)))).status).toBe(200);
    expect((await deliver()).status).toBe(200);
    expect((await deliver()).status).toBe(200);
    const s = await statement('alice');
    expect(s.balance_microdollars).toBe(0);
    expect(s.history.filter(h => h.kind === (type === 'refund.created' ? 'refund' : 'dispute'))).toHaveLength(1);
    expect(s.frozen).toBe(type === 'charge.dispute.created');
    expect(t.ledger.call('check').ok).toBe(true);
  });

  it.each(['refund.created', 'charge.dispute.created'])('ignores %s for a non-tally payment', async type => {
    const hook = await t.send(await t.stripe.webhook(eventFor(type, 'pi_unrelated')));
    expect(hook).toMatchObject({ status: 200, body: { result: { ignored: 'unknown_payment' } } });
    expect(t.ledger.book.row('SELECT COUNT(*) AS n FROM txns').n).toBe(0);
  });
});

describe('paid sign-ups (T14)', () => {
  it('opens a top-up for a new account and funds its service allowance when paid', async () => {
    const key = await t.registerService('dba');
    t.env.RETURN_ORIGINS = 'https://devicebasedauth.org';
    const body = { account: 'acct_NEW', credit_microdollars: 5_000_000, return_url: 'https://devicebasedauth.org/signup.html#paid' };
    const r = await t.service(key, 'POST', '/v1/service/signups', { body, headers: { 'Idempotency-Key': 'su-1' } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ account: 'acct_NEW', credit_microdollars: 5_000_000, card_cost_microdollars: 460_000 });
    expect(t.stripe.sessions.get(r.body.session_id).metadata).toMatchObject({ product: 'tally', account: 'acct_NEW', allocate_service: 'dba' });
    // Nothing moves before Stripe confirms the payment.
    expect((await t.service(key, 'GET', '/v1/service/accounts/acct_NEW')).body.held_microdollars).toBe(0);
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id)));
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id)));
    expect((await t.service(key, 'GET', '/v1/service/accounts/acct_NEW')).body.held_microdollars).toBe(5_000_000);
    expect((await statement('acct_NEW')).balance_microdollars).toBe(0);
    expect(t.ledger.call('check').ok).toBe(true);
    // Only for accounts tally has never seen, and within the first-week cap.
    expect((await t.service(key, 'POST', '/v1/service/signups', { body, headers: { 'Idempotency-Key': 'su-2' } })).body.code).toBe('account_exists');
    expect((await t.service(key, 'POST', '/v1/service/signups', { body: { ...body, account: 'acct_OTHER', credit_microdollars: 50_000_000 }, headers: { 'Idempotency-Key': 'su-3' } })).body.code).toBe('invalid_amount');
    expect((await t.service(key, 'POST', '/v1/service/signups', { body: { ...body, account: 'acct_OTHER', return_url: 'https://evil.test/' }, headers: { 'Idempotency-Key': 'su-4' } })).body.code).toBe('invalid_return_url');
  });
});
