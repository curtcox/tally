/**
 * Service routes (service key). The principal names the service; it can only touch its own
 * `hold:*:<service>` and `revenue:<service>` (the posting rules enforce this again).
 */
import { ledger, sha256Hex } from '../ledger-client.js';
import { assert } from '../ledger/errors.js';
import { cardCostCents, centsToMicro, floorDiv, MICRO_PER_CENT } from '../ledger/money.js';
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
export async function signup({ env, principal, body, idempotency }) {
  assert(env.LAUNCH_APPROVED === 'true', 503, 'topups_closed', 'Top-ups are not open yet');
  const cents = topupCents(env, body.credit_microdollars, true);
  const card = cardCostCents(cents);
  const prepared = await ledger(env, 'prepare_signup', { principal, account: body.account, ...idempotency,
    export_key: `signup:${await sha256Hex(`${principal.id}:${idempotency.idempotency_key}`)}`,
    checkout: { credit_microdollars: centsToMicro(cents), card_cost_microdollars: centsToMicro(card),
      return_url: checkReturnUrl(env, body.return_url), save_card: false, customer: null, started_by: null,
      processor_key: `signup:${principal.id}:${body.account}:${cents}` } });
  if (prepared.response) return prepared.response;
  const plan = prepared.checkout_plan;
  const session = await createCheckoutSession(env, { account: plan.account,
    creditCents: floorDiv(plan.credit_microdollars, MICRO_PER_CENT), cardCostCents: floorDiv(plan.card_cost_microdollars, MICRO_PER_CENT),
    returnUrl: plan.return_url, allocateService: plan.allocate_service, idempotencyKey: plan.processor_key });
  return ledger(env, 'complete_signup', { principal, ...idempotency, response: {
    checkout_url: session.url, session_id: session.id, account: plan.account,
    credit_microdollars: plan.credit_microdollars, card_cost_microdollars: plan.card_cost_microdollars
  } });
}
