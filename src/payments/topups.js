/**
 * Checks shared by the routes that open a top-up Checkout: the user's own top-up and a service's
 * paid sign-up (T14).
 */
import { LedgerError, assert } from '../ledger/errors.js';
import { MICRO_PER_CENT, centsToMicro, floorDiv } from '../ledger/money.js';
import { limits } from '../config.js';

const int = (value, name) => {
  assert(Number.isSafeInteger(value), 400, 'invalid_amount', `${name} must be an integer number of micro-dollars`);
  return value;
};

/** The origins a Checkout return may go to: tally itself and any in RETURN_ORIGINS. */
function returnOrigins(env) {
  return new Set([env.APP_ORIGIN, ...String(env.RETURN_ORIGINS ?? '').split(',').map(s => s.trim())].filter(Boolean));
}

/** A Checkout return URL on tally or a registered service's origin (`fallback` when absent). */
export function checkReturnUrl(env, value, fallback = `${env.APP_ORIGIN}/`) {
  let url;
  try { url = new URL(value ?? fallback); } catch { url = null; }
  assert(url && returnOrigins(env).has(url.origin), 400, 'invalid_return_url', 'return_url must be on tally or a registered service');
  return url.href;
}

/**
 * Checks a top-up's credit against the deposit limits (PLAN §4.5) and returns it in whole cents.
 * A new account (in its first week, or not open yet) may add at most the first-week cap.
 */
export function topupCents(env, value, newAccount) {
  const credit = int(value, 'credit_microdollars');
  assert(credit > 0 && credit % MICRO_PER_CENT === 0, 400, 'invalid_amount', 'credit_microdollars must be a positive whole number of cents');
  const cents = floorDiv(credit, MICRO_PER_CENT);
  const lim = limits(env);
  const max = newAccount ? Math.min(lim.DEPOSIT_MAX_CENTS, lim.NEW_ACCOUNT_DEPOSIT_CAP_CENTS) : lim.DEPOSIT_MAX_CENTS;
  if (cents < lim.DEPOSIT_MIN_CENTS || cents > max) {
    throw new LedgerError(400, 'invalid_amount', newAccount ? 'New accounts can add at most the first-week limit per payment' : 'That top-up is outside the allowed range', {
      minimum_microdollars: centsToMicro(lim.DEPOSIT_MIN_CENTS), maximum_microdollars: centsToMicro(max)
    });
  }
  return cents;
}
