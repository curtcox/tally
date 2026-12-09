/**
 * Service routes (service key). The principal names the service; it can only touch its own
 * `hold:*:<service>` and `revenue:<service>` (the posting rules enforce this again).
 */
import { ledger } from '../ledger-client.js';
import { assert } from '../ledger/errors.js';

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
  ledger(env, 'service_credit', { principal, account: body.account, amount_microdollars: body.amount_microdollars, reason: typeof body.reason === 'string' ? body.reason : undefined, ...idempotency });

export const account = ({ env, principal, params }) => ledger(env, 'account_view', { principal, account: params.account });
