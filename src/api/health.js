/**
 * `GET /health`: is the Worker up, and which build is it. `?deep=1` (operator only, checked in
 * src/index.js) also checks the books: they sum to zero, every running balance is consistent, no
 * constrained balance is negative and no lease exceeds its hold.
 */
import { ledger } from '../ledger-client.js';

export const VERSION = '0.1.0';

export async function health({ env, principal }) {
  const base = { ok: true, version: VERSION, sha: env.GIT_SHA ?? null };
  if (!principal) return base;
  const check = await ledger(env, 'check', { principal });
  return { ...base, ok: check.ok, books: check };
}

/**
 * `POST /v1/dev/topups` (local mode only): credits the caller as if Stripe had confirmed a
 * payment, so the whole flow runs without Stripe.
 */
export function devTopup({ env, principal, body, idempotency }) {
  return ledger(env, 'topup', {
    principal: { type: 'system', id: 'local' }, session_id: `dev_${principal.id}_${idempotency.idempotency_key}`,
    account: principal.id, credit_microdollars: body.credit_microdollars, card_cost_microdollars: 0
  });
}
