/**
 * Account ids and types (docs/PLAN.md §4.2). An id encodes its type and owner, so a posting rule can
 * be checked from the ids alone:
 *
 *   user:<acct>             a DBA identity's free balance            constrained (never < 0)
 *   hold:<acct>:<service>   that identity's allowance for a service  constrained
 *   revenue:<service>       a first-party service's revenue          constrained
 *   revenue:tally           tally's own top-up fees (T27)            constrained
 *   stripe:clearing         money collected through Stripe           may go negative
 *   stripe:fees             card costs collected less fees and losses
 *   opening:<service>       migration contra account                 may go negative
 */
import { assert, LedgerError } from './errors.js';
import { PAYMENT_ACCOUNTS, storedAccountId } from './payment-compat.js';

/** A DBA account id (`acct`): 1–128 of [A-Za-z0-9_-] (DBA spec/credential.md). */
export const ACCT_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** A service id: lowercase letters, digits and hyphens, starting with a letter. */
export const SERVICE_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export const CLEARING = PAYMENT_ACCOUNTS.clearing;
export const FEES = PAYMENT_ACCOUNTS.fees;

/** Account types whose balance may never go negative. */
export const CONSTRAINED = new Set(['user', 'hold', 'revenue']);

export function isAcct(value) { return typeof value === 'string' && ACCT_PATTERN.test(value); }
export function isService(value) { return typeof value === 'string' && SERVICE_PATTERN.test(value); }

/** Throws 400 invalid_account unless `acct` is a DBA account id. */
export function assertAcct(acct, field = 'account') {
  assert(isAcct(acct), 400, 'invalid_account', `${field} must be a devicebasedauth.org account id`, { field });
  return acct;
}

/** Throws 400 invalid_service unless `service` is a well-formed service id. */
export function assertServiceId(service, field = 'service') {
  assert(isService(service), 400, 'invalid_service', `${field} must be a service id`, { field });
  return service;
}

export const userAccount = acct => `user:${assertAcct(acct)}`;
export const holdAccount = (acct, service) => `hold:${assertAcct(acct)}:${assertServiceId(service)}`;
export const revenueAccount = service => `revenue:${assertServiceId(service)}`;
/** tally's own id. No service may register it: only top-up fees reach `revenue:tally`. */
export const LEDGER_SERVICE = 'tally';
/** devicebasedauth.org's service id: it issues the identities accounts belong to (T10, T29). */
export const IDENTITY_SERVICE = 'dba';
export const TOPUP_FEES = `revenue:${LEDGER_SERVICE}`;
export const openingAccount = service => `opening:${assertServiceId(service)}`;

/**
 * Parses an account id into `{ id, type, owner, service }`. Throws on anything else, so an
 * unknown kind of account can never be posted to.
 */
export function parseAccount(id) {
  const parts = typeof id === 'string' ? id.split(':') : [];
  const [type] = parts;
  if (storedAccountId(id) === storedAccountId(CLEARING)) return { id, type: 'clearing', owner: null, service: null };
  if (storedAccountId(id) === storedAccountId(FEES)) return { id, type: 'fees', owner: null, service: null };
  if (type === 'user' && parts.length === 2 && isAcct(parts[1])) return { id, type, owner: parts[1], service: null };
  if (type === 'hold' && parts.length === 3 && isAcct(parts[1]) && isService(parts[2])) return { id, type, owner: parts[1], service: parts[2] };
  if ((type === 'revenue' || type === 'opening') && parts.length === 2 && isService(parts[1])) return { id, type, owner: null, service: parts[1] };
  throw new LedgerError(400, 'invalid_account', `Not a ledger account id: ${String(id).slice(0, 200)}`);
}
