/**
 * The Worker's side of LedgerDO: one `POST {op, args}` per operation, like the siblings' RPC to
 * their own objects. A ledger refusal comes back as the same LedgerError it was thrown as.
 */
import { LedgerError } from './ledger/errors.js';

/** The one object that holds the book (docs/DECISIONS.md T1). */
export const BOOK = 'book';

/**
 * Runs a ledger operation.
 * @param {object} env the Worker env (needs `LEDGER`)
 * @param {string} op an operation in src/durable-objects/ledger-do.js `OPS`
 * @param {object} [args]
 */
export async function ledger(env, op, args = {}) {
  const stub = env.LEDGER.get(env.LEDGER.idFromName(BOOK));
  const res = await stub.fetch('https://ledger/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op, args }) });
  let body;
  try { body = await res.json(); } catch { throw new LedgerError(502, 'ledger_unavailable', 'The ledger did not answer'); }
  if (res.ok) return body;
  const { error, code, ...details } = body ?? {};
  throw new LedgerError(res.status, code ?? 'ledger_error', error ?? 'Ledger operation failed', details);
}

/** SHA-256 of a string, as hex. */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
