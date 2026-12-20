/**
 * Stripe over its REST API with `fetch` (docs/DECISIONS.md T21). tally is the only component that
 * talks to Stripe. Tests replace the transport with `env.STRIPE_FETCH` (test-utils/fake-stripe.js).
 *
 * This file does no money arithmetic beyond whole cents ↔ micro-dollars. The card cost comes from
 * src/ledger/money.js.
 */
import { safeEqual, hmacHex } from '../crypto.js';
export { safeEqual, hmacHex } from '../crypto.js';
import { LedgerError } from '../ledger/errors.js';
import { centsToMicro } from '../ledger/money.js';

const API = 'https://api.stripe.com/v1';
/** Webhook timestamps older than this are refused (Stripe's own default tolerance). */
export const WEBHOOK_TOLERANCE_S = 300;
const TIMEOUT_MS = 10_000;

/** Stripe's form encoding, with nested keys (`a[b][0][c]=…`). */
export function formEncode(value, prefix = '', out = new URLSearchParams()) {
  if (value === undefined || value === null) return out;
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) formEncode(v, prefix ? `${prefix}[${k}]` : k, out);
  } else out.append(prefix, String(value));
  return out;
}

function buildStripeRequest(env, method, path, { form, idempotencyKey, query } = {}) {
  const url = `${API}${path}${query ? `?${formEncode(query)}` : ''}`;
  const headers = { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Stripe-Version': '2024-06-20' };
  if (form) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return {
    url,
    init: { method, headers, body: form ? formEncode(form).toString() : undefined, signal: AbortSignal.timeout(TIMEOUT_MS) }
  };
}

async function readJson(res) {
  try { return await res.json(); } catch { return null; }
}

function isDefinitiveStatus(status) {
  return status >= 400 && status < 500 && status !== 429 && status !== 409;
}

/**
 * One Stripe API call. Returns the parsed body. Throws a LedgerError carrying `stripe_status` and
 * `definitive`. A 4xx is definitive (Stripe refused, and retrying will not help). A 5xx, a 429 or
 * a network failure is not.
 */
export async function stripeRequest(env, method, path, options = {}) {
  if (!env.STRIPE_SECRET_KEY) throw new LedgerError(503, 'payments_unavailable', 'Payments are not configured');
  const transport = env.STRIPE_FETCH ?? ((...args) => globalThis.fetch(...args));
  const { url, init } = buildStripeRequest(env, method, path, options);
  let res;
  try {
    res = await transport(url, init);
  } catch {
    throw new LedgerError(502, 'payments_unavailable', 'Could not reach the payment processor', { definitive: false });
  }
  const body = await readJson(res);
  if (res.ok && body) return body;
  // Stripe's message can name the request; never echo the key. Only its code is passed on.
  throw new LedgerError(502, 'payment_processor_error', 'The payment processor refused the request', {
    stripe_status: res.status, stripe_code: body?.error?.code ?? null, definitive: isDefinitiveStatus(res.status)
  });
}

function checkoutMetadata({ account, creditCents, cardCostCents, feeCents, allocateService, startedBy, saveCard }) {
  const metadata = {
    product: 'tally', account,
    credit_microdollars: centsToMicro(creditCents),
    card_cost_microdollars: centsToMicro(cardCostCents)
  };
  if (feeCents > 0) metadata.topup_fee_microdollars = centsToMicro(feeCents);
  // A paid sign-up (T14): the webhook moves the credit into this service's allowance.
  if (allocateService) metadata.allocate_service = allocateService;
  // An agent browser started it (task B7): its name goes on the booked top-up's memo.
  if (startedBy) metadata.started_by = startedBy;
  // Save the card for auto-recharge (task B1): the webhook records the customer.
  if (saveCard) metadata.save_card = '1';
  return metadata;
}

function checkoutLineItems(env, { creditCents, cardCostCents, feeCents }) {
  const line = (product, cents) => ({ quantity: 1, price_data: { currency: 'usd', product, unit_amount: cents } });
  const items = [line(env.STRIPE_CREDIT_PRODUCT_ID, creditCents)];
  if (cardCostCents > 0) items.push(line(env.STRIPE_CARD_COST_PRODUCT_ID, cardCostCents));
  if (feeCents > 0) items.push(line(env.STRIPE_TOPUP_FEE_PRODUCT_ID, feeCents));
  return items;
}

function returnUrlWith(returnUrl, status) {
  return `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}topup=${status}`;
}

/**
 * Creates a Checkout Session for a top-up. Credit, card cost (T3) and any top-up fee (T27) are
 * separate line items. Without a fee the form is exactly what it was before fees existed, so
 * Stripe still accepts a retry of an older request under its idempotency key.
 * Metadata on the session and on its PaymentIntent lets the webhook book the payment, and lets
 * later charge events (refunds, disputes) find it.
 */
export async function createCheckoutSession(env, { account, creditCents, cardCostCents, feeCents = 0, returnUrl, idempotencyKey, allocateService, startedBy, saveCard = false, customer = null }) {
  const metadata = checkoutMetadata({ account, creditCents, cardCostCents, feeCents, allocateService, startedBy, saveCard });
  // A saved card is kept on a Stripe customer: the user's existing one, or a new one.
  const saving = saveCard ? (customer ? { customer } : { customer_creation: 'always' }) : {};
  const paymentIntentData = saveCard ? { metadata, setup_future_usage: 'off_session' } : { metadata };
  const session = await stripeRequest(env, 'POST', '/checkout/sessions', {
    idempotencyKey,
    form: {
      mode: 'payment', client_reference_id: account,
      success_url: returnUrlWith(returnUrl, 'done'),
      cancel_url: returnUrlWith(returnUrl, 'cancelled'),
      line_items: checkoutLineItems(env, { creditCents, cardCostCents, feeCents }),
      ...saving, metadata, payment_intent_data: paymentIntentData
    }
  });
  return { id: session.id, url: session.url };
}

/**
 * Charges a saved card off-session for an auto-recharge (task B1): `credit` plus `cardCost` and
 * any fee, in cents, to the customer's newest card. The recharge id is the idempotency key, so sending it
 * again never charges twice. Returns the PaymentIntent, or `{ status: 'no_card' }`.
 */
export async function chargeSavedCard(env, { rechargeId, account, customer, creditCents, cardCostCents, feeCents = 0 }) {
  const methods = await stripeRequest(env, 'GET', '/payment_methods', { query: { customer, type: 'card', limit: 1 } });
  const method = methods?.data?.[0]?.id;
  if (!method) return { status: 'no_card' };
  const metadata = { product: 'tally', account, recharge_id: rechargeId, credit_microdollars: centsToMicro(creditCents), card_cost_microdollars: centsToMicro(cardCostCents), ...(feeCents > 0 ? { topup_fee_microdollars: centsToMicro(feeCents) } : {}) };
  return stripeRequest(env, 'POST', '/payment_intents', {
    idempotencyKey: `recharge:${rechargeId}`,
    form: { amount: creditCents + cardCostCents + feeCents, currency: 'usd', customer, payment_method: method, off_session: 'true', confirm: 'true', description: 'tally auto-recharge', metadata }
  });
}

/** Deletes a Stripe customer and so its saved cards (auto-recharge turned off). Past payments stay. */
export function deleteCustomer(env, customer) {
  return stripeRequest(env, 'DELETE', `/customers/${encodeURIComponent(customer)}`);
}

/** Stripe's processing fee for a PaymentIntent's charge: `{ id, fee_cents }`, or null. */
export async function processorFee(env, paymentIntentId) {
  const intent = await stripeRequest(env, 'GET', `/payment_intents/${encodeURIComponent(paymentIntentId)}`, { query: { expand: ['latest_charge.balance_transaction'] } });
  const txn = intent?.latest_charge?.balance_transaction;
  // automatic_async capture can finish before Stripe publishes the balance transaction. Return
  // a retryable webhook error: the credit is already idempotently booked, and a later delivery
  // must still book the fee rather than silently treating an unavailable fee as zero.
  if (!txn || typeof txn !== 'object' || typeof txn.id !== 'string' || !Number.isSafeInteger(txn.fee) || txn.fee < 0) {
    throw new LedgerError(503, 'processor_fee_pending', 'The payment processing fee is not available yet', { definitive: false });
  }
  return txn.fee > 0 ? { id: txn.id, fee_cents: txn.fee } : null;
}

/** Asks Stripe to refund `cents` of a PaymentIntent, keyed by tally's refund id. */
export function createStripeRefund(env, { paymentIntent, cents, refundId }) {
  return stripeRequest(env, 'POST', '/refunds', {
    idempotencyKey: refundId,
    form: { payment_intent: paymentIntent, amount: cents, metadata: { tally_refund_id: refundId } }
  });
}

/**
 * Verifies a `Stripe-Signature` header (`t=…,v1=…`) over the raw body, and returns the parsed
 * event. Throws 400 for anything that does not verify.
 */
export async function verifyWebhook(env, rawBody, header, nowSeconds = Math.floor(Date.now() / 1000)) {
  const refuse = () => new LedgerError(400, 'invalid_signature', 'Webhook signature did not verify');
  if (!env.STRIPE_WEBHOOK_SECRET || typeof header !== 'string') throw refuse();
  const parts = header.split(',').map(p => p.split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isSafeInteger(t) || !signatures.length || Math.abs(nowSeconds - t) > WEBHOOK_TOLERANCE_S) throw refuse();
  const expected = await hmacHex(env.STRIPE_WEBHOOK_SECRET, `${t}.${rawBody}`);
  if (!signatures.some(s => safeEqual(s, expected))) throw refuse();
  try { return JSON.parse(rawBody); } catch { throw refuse(); }
}
