/**
 * A fake Stripe for tests, used as `env.STRIPE_FETCH`. It records every request, answers Checkout
 * Sessions, PaymentIntents (with a balance transaction fee) and Refunds, and signs webhook events
 * the way Stripe does. Set `fail` to `{ path, status }` to make one endpoint refuse. Saved cards
 * (auto-recharge): customers made at Checkout, their card, and off-session PaymentIntents, which
 * end in `rechargeStatus` (default `succeeded`).
 */
import { hmacHex } from '../src/payments/stripe.js';

export const WEBHOOK_SECRET = 'whsec_test_not_secret';

export function fakeStripe() {
  const checkoutForms = new Map();
  const calls = []; const sessions = new Map(); const refunds = new Map(); const intents = new Map(); const customers = new Set(); let n = 0;
  const stripe = {
    calls, sessions, refunds, intents, customers, fail: null, rechargeStatus: 'succeeded',
    /** The fee Stripe reports for a charge, in cents (2.9% + 30¢ of the default top-up). */
    feeCents: 59,
    async fetch(url, init = {}) {
      const u = new URL(url); const form = new URLSearchParams(init.body ?? '');
      const call = { method: init.method, path: u.pathname, query: u.searchParams, form, headers: init.headers ?? {} };
      calls.push(call);
      if (stripe.fail && u.pathname.startsWith(stripe.fail.path)) {
        return Response.json({ error: { code: stripe.fail.code ?? 'refused', message: 'refused' } }, { status: stripe.fail.status });
      }
      if (u.pathname === '/v1/checkout/sessions' && init.method === 'POST') {
        const key = call.headers['Idempotency-Key'];
        if (key?.length > 255) return Response.json({ error: { code: 'idempotency_key_too_long' } }, { status: 400 });
        if (checkoutForms.has(key) && checkoutForms.get(key) !== form.toString()) {
          return Response.json({ error: { type: 'idempotency_error', code: 'idempotency_mismatch' } }, { status: 400 });
        }
        const existing = [...sessions.values()].find(s => s.idempotency_key === key);
        if (existing) return Response.json(existing);
        checkoutForms.set(key, form.toString());
        const id = `cs_test_${++n}`;
        const amounts = [...form.entries()].filter(([k]) => /line_items\[\d+\]\[price_data\]\[unit_amount\]/.test(k)).map(([, v]) => Number(v));
        const metadata = Object.fromEntries([...form.entries()].filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
        const customer = form.get('customer') ?? (form.get('customer_creation') === 'always' ? `cus_test_${++n}` : null);
        if (customer) customers.add(customer);
        const session = { id, customer, url: `https://checkout.stripe.test/${id}`, idempotency_key: key, amount_total: amounts.reduce((a, b) => a + b, 0), metadata, payment_intent: `pi_${id}`, payment_status: 'unpaid', success_url: form.get('success_url') };
        sessions.set(id, session);
        return Response.json(session);
      }
      if (u.pathname === '/v1/payment_methods') {
        return Response.json({ data: customers.has(u.searchParams.get('customer')) ? [{ id: 'pm_card_visa' }] : [] });
      }
      if (u.pathname === '/v1/payment_intents' && init.method === 'POST') {
        const key = call.headers['Idempotency-Key'];
        if (intents.has(key)) return Response.json(intents.get(key));
        const amount = Number(form.get('amount')); const status = stripe.rechargeStatus;
        const metadata = Object.fromEntries([...form.entries()].filter(([k]) => /^metadata\[/.test(k)).map(([k, v]) => [k.slice(9, -1), v]));
        const intent = { id: `pi_rch_${++n}`, status, amount, amount_received: status === 'succeeded' ? amount : 0, customer: form.get('customer'), metadata };
        intents.set(key, intent);
        return Response.json(intent);
      }
      if (u.pathname.startsWith('/v1/customers/') && init.method === 'DELETE') {
        const id = decodeURIComponent(u.pathname.split('/').pop());
        customers.delete(id);
        return Response.json({ id, deleted: true });
      }
      if (u.pathname.startsWith('/v1/payment_intents/')) {
        const id = decodeURIComponent(u.pathname.split('/').pop());
        return Response.json({ id, latest_charge: { id: `ch_${id}`, balance_transaction: { id: `txn_${id}`, fee: stripe.feeCents } } });
      }
      if (u.pathname === '/v1/refunds' && init.method === 'POST') {
        const key = call.headers['Idempotency-Key'];
        if (refunds.has(key)) return Response.json(refunds.get(key));
        const refund = { id: `re_${++n}`, status: 'succeeded', amount: Number(form.get('amount')), payment_intent: form.get('payment_intent'), metadata: { tally_refund_id: form.get('metadata[tally_refund_id]') } };
        refunds.set(key, refund);
        return Response.json(refund);
      }
      return Response.json({ error: { code: 'resource_missing' } }, { status: 404 });
    },
    /** Simulates expiry of processor keys without deleting the Checkout objects themselves. */
    forgetCheckoutKeys() { checkoutForms.clear(); for (const session of sessions.values()) delete session.idempotency_key; },
    /** A webhook request for `event`, signed with WEBHOOK_SECRET (or `secret`). */
    async webhook(event, { secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000), origin = 'https://tally.test' } = {}) {
      const body = JSON.stringify(event);
      const signature = await hmacHex(secret, `${timestamp}.${body}`);
      return new Request(`${origin}/webhooks/stripe`, { method: 'POST', body, headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}`, 'Content-Type': 'application/json' } });
    },
    /** A `payment_intent.*` event for an intent the fake made, as it is now or with `overrides`. */
    intentEvent(type, intent, overrides = {}) {
      return { id: `evt_${++n}`, type, data: { object: { ...intent, ...overrides } } };
    },
    /** The `checkout.session.completed` event for a session the fake created, now paid. */
    completed(sessionId, overrides = {}) {
      const s = sessions.get(sessionId);
      return { id: `evt_${++n}`, type: 'checkout.session.completed', data: { object: { ...s, payment_status: 'paid', ...overrides } } };
    }
  };
  return stripe;
}
