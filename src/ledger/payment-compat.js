/**
 * Storage-boundary compatibility map between logical payment identifiers (`payments:*`,
 * `system:payments`) and the deployed append-only book's original stored identifiers (`stripe:*`,
 * `system:stripe`). Only `src/ledger/book.js` translates across this boundary; rules, accounts
 * and ops see logical names only.
 */
import { CLEARING, FEES, PAYMENT_PRINCIPAL } from './accounts.js';

const STORED_ACCOUNTS = Object.freeze({ [CLEARING]: 'stripe:clearing', [FEES]: 'stripe:fees' });
const LOGICAL_ACCOUNTS = Object.freeze({ 'stripe:clearing': CLEARING, 'stripe:fees': FEES });

/** Resolves only the two exact system aliases to their stored ids; everything else stays literal. */
export const storedAccountId = id => Object.hasOwn(STORED_ACCOUNTS, id) ? STORED_ACCOUNTS[id] : id;

/** Translates the two legacy stored system account ids back to logical names. */
export const logicalAccountId = id => Object.hasOwn(LOGICAL_ACCOUNTS, id) ? LOGICAL_ACCOUNTS[id] : id;

/** Translates the legacy `system:stripe` principal to the logical `system:payments` principal. */
export const logicalPrincipal = p => p?.type === 'system' && p.id === 'stripe' ? PAYMENT_PRINCIPAL : p;

/** Maps a principal to its stable stored key (`system:payments` -> `system:stripe`). */
export function storedPrincipalKey(principal) {
  const id = principal.type === 'system' && principal.id === PAYMENT_PRINCIPAL.id ? 'stripe' : principal.id;
  return `${principal.type}:${id}`;
}
