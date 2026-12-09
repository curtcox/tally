/**
 * Service routes (service key). The principal names the service; it can only touch its own
 * `hold:*:<service>` and `revenue:<service>` (the posting rules enforce this again).
 */
import { ledger } from '../ledger-client.js';
import { assert } from '../ledger/errors.js';
import { cardCostCents, centsToMicro } from '../ledger/money.js';
import { createCheckoutSession } from '../payments/stripe.js';
import { checkReturnUrl, topupCents } from '../payments/topups.js';

export const lease = ({ env, principal, body, idempotency }) =>
  ledger(env, 'lease', { principal, account: body.account, want_microdollars: body.want_microdollars ?? 0, ...idempotency });

/**
 * A batch of settlements, one per user, each keyed by its own `settlement_id`. The client stores
 * those ids before the first attempt, so a retried batch never posts twice. Each item gets its
 * own result, and one refused item does not undo the others.
 */
export function settlements({ env, principal, body }) {
  const items = Array.isArray(body) ? body : body?.items;
  assert(Array.isArray(items), 400, 'invalid_batch', 'Send { items: [...] }');
  return ledger(env, 'settle', { principal, items });
}

export const credit = ({ env, principal, body, idempotency }) =>
  ledger(env, 'service_credit', { principal, account: body.account, amount_microdollars: body.amount_microdollars, reason: typeof body.reason === 'string' ? body.reason : undefined, into: body.into, ...idempotency });

export const account = ({ env, principal, params }) => ledger(env, 'account_view', { principal, account: params.account });

/**
 * A paid sign-up (DECISIONS T14): the service has reserved a new account id and the payer has no
 * DBA credential yet, so the service opens the top-up for them. The account must not exist in
 * tally yet. When Stripe confirms the payment the webhook credits the new account and moves the
 * whole credit into its allowance for this service, in the same transaction; the service
 * activates the account once it sees that allowance (GET /v1/service/accounts/{account}).
 */
export async function signup({ env, principal, body }) {
  assert(env.LAUNCH_APPROVED === 'true', 503, 'topups_closed', 'Top-ups are not open yet');
  await ledger(env, 'signup_context', { principal, account: body.account });
  const cents = topupCents(env, body.credit_microdollars, true);
  const card = cardCostCents(cents);
  const session = await createCheckoutSession(env, {
    account: body.account, creditCents: cents, cardCostCents: card, returnUrl: checkReturnUrl(env, body.return_url),
    allocateService: principal.id, idempotencyKey: `signup:${principal.id}:${body.account}:${cents}`
  });
  return { checkout_url: session.url, session_id: session.id, account: body.account, credit_microdollars: centsToMicro(cents), card_cost_microdollars: centsToMicro(card) };
}
