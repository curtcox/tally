/**
 * Operator routes: the owner's DBA credential plus the operator key (src/auth/principal.js).
 */
import { archiveReport } from '../archive/r2.js';
import { ledger, sha256Hex } from '../ledger-client.js';
import { LedgerError, assert } from '../ledger/errors.js';
import { MICRO_PER_CENT, assertAmount } from '../ledger/money.js';
import { newServiceKey } from '../auth/principal.js';
import { paymentProvider } from '../payments/provider.js';
import { paymentReference } from '../payments/ledger.js';

export const opening = ({ env, principal, body, idempotency }) =>
  ledger(env, 'opening', { principal, service: body.service, account: body.account, amount_microdollars: body.amount_microdollars, memo: body.memo, local_ref: body.local_ref, ...idempotency });

export const reversal = ({ env, principal, body, idempotency }) =>
  ledger(env, 'reversal', { principal, txn_id: body.txn_id, memo: body.memo, ...idempotency });

export const freeze = ({ env, principal, body, idempotency }) =>
  ledger(env, 'freeze', { principal, account: body.account, frozen: body.frozen === true, reason: body.reason, ...idempotency });

export const books = async ({ env, principal }) => ({ ...await ledger(env, 'trial_balance', { principal }), check: await ledger(env, 'check', { principal }) });

export const txn = ({ env, principal, params }) => ledger(env, 'txn', { principal, txn_id: params.id });

/**
 * One page of the book's export (task B4): `?part=balances|journal`, then `cursor` from the
 * previous page. `limit` sets the page size; `as_of_seq` starts an export at an earlier point.
 */
/** The monthly archive chain in R2 (task B2); `?verify=1` reads every file back and checks it. */
export const archives = ({ env, principal, url }) => archiveReport(env, principal, url.searchParams.get('verify') === '1');

export function exportBook({ env, principal, url }) {
  const q = url.searchParams;
  const int = name => {
    if (!q.has(name)) return undefined;
    const value = Number(q.get(name));
    // Checked here: NaN would reach the ledger as null, which means "not given".
    assert(Number.isSafeInteger(value), 400, name === 'limit' ? 'invalid_limit' : 'invalid_as_of', `${name} must be an integer`);
    return value;
  };
  return ledger(env, 'export_book', { principal, part: q.get('part'), cursor: q.get('cursor'), limit: int('limit'), as_of_seq: int('as_of_seq') });
}

export const services = ({ env, principal }) => ledger(env, 'list_services', { principal });

/**
 * Registers a service or updates it. With `rotate_key: true` (or for a new service) a new key is
 * made, only its hash is stored, and the key is returned this once. Not idempotent on purpose:
 * a retry rotates again, which the operator sees in the response.
 */
export async function registerService({ env, principal, body }) {
  const id = body.id;
  const existing = (await ledger(env, 'list_services', { principal })).services.find(s => s.id === id);
  const rotate = !existing || body.rotate_key === true;
  const key = rotate && typeof id === 'string' ? newServiceKey(id) : null;
  const service = await ledger(env, 'register_service', {
    principal, id, name: body.name, status: body.status, settings: body.settings ?? {}, ...(key ? { keyHash: await sha256Hex(key) } : {})
  });
  return { service, ...(key ? { service_key: key, note: 'Store this key now; tally keeps only its hash.' } : {}) };
}

/**
 * Refunds part of a payment to its original card (T6). tally posts the refund first, then asks
 * Stripe, using the refund id as Stripe's idempotency key. If Stripe definitively refuses, the
 * posting is reversed. If Stripe cannot be reached, retry with the same Idempotency-Key: the
 * posting replays and the Stripe call is safe to repeat.
 */
export async function refund({ env, principal, body, idempotency }) {
  const amount = assertAmount(body.amount_microdollars, 'amount_microdollars');
  assert(amount % MICRO_PER_CENT === 0, 400, 'invalid_amount', 'amount_microdollars must be a positive whole number of cents');
  const refundId = `tr_${(await sha256Hex(`${principal.id}:${idempotency.idempotency_key}`)).slice(0, 24)}`;
  const provider = paymentProvider(env);
  await provider.ready();
  const posted = await ledger(env, 'refund_create', { principal, refund_id: refundId, payment_id: body.payment_id, amount_microdollars: amount, ...idempotency });
  try {
    const result = await provider.refund({ payment_id: paymentReference(posted), amount_microdollars: amount, refund_id: refundId });
    return { ...posted, processor_refund_id: result.id, processor_status: result.status, ...provider.legacyRefund?.(result) };
  } catch (error) {
    if (!(error instanceof LedgerError) || !error.details?.definitive) throw error;
    try { await ledger(env, 'refund_failed', { principal, txn_id: posted.txn_id, refund_id: refundId }); } catch (again) {
      if (again.code !== 'already_reversed') throw again;
    }
    throw new LedgerError(502, 'refund_refused', 'The payment processor refused the refund; the posting was reversed', { processor_code: error.details.processor_code ?? null, ...provider.legacyFailure?.(error), txn_id: posted.txn_id });
  }
}
