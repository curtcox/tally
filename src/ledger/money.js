/**
 * Integer money. Every amount is a safe integer number of micro-dollars (µ$; $1 = 1,000,000 µ$).
 * Division and scaling go through BigInt so no amount ever passes through a float
 * (docs/DECISIONS.md T3). Nothing in src/ledger/ may use parseFloat, toFixed or `/` on money;
 * src/ledger/no-floats.test.js scans for them.
 */
import { assert } from './errors.js';
import { CARD_COST } from '../prices.js';

export const MICRO_PER_CENT = 10_000;
export const MICRO_PER_DOLLAR = 1_000_000;

/** True for a positive safe integer. */
export function isAmount(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/** Throws 400 invalid_amount unless `value` is a positive safe integer. */
export function assertAmount(value, field = 'amount_microdollars') {
  assert(isAmount(value), 400, 'invalid_amount', `${field} must be a positive integer number of micro-dollars`, { field });
  return value;
}

/** Throws unless `value` is a non-negative safe integer (0 allowed). */
export function assertNonNegative(value, field) {
  assert(Number.isSafeInteger(value) && value >= 0, 400, 'invalid_amount', `${field} must be a non-negative integer`, { field });
  return value;
}

function toSafe(big) {
  const n = Number(big);
  assert(Number.isSafeInteger(n), 400, 'amount_too_large', 'Amount exceeds the largest safe integer');
  return n;
}

/** ceil(a / b) for non-negative safe integers a and positive b, exactly. */
export function ceilDiv(a, b) {
  assert(Number.isSafeInteger(a) && a >= 0 && Number.isSafeInteger(b) && b > 0, 500, 'invalid_division', 'ceilDiv needs non-negative integers');
  return toSafe((BigInt(a) + BigInt(b) - 1n) / BigInt(b));
}

/** floor(a / b) for non-negative safe integers a and positive b, exactly. */
export function floorDiv(a, b) {
  assert(Number.isSafeInteger(a) && a >= 0 && Number.isSafeInteger(b) && b > 0, 500, 'invalid_division', 'floorDiv needs non-negative integers');
  return toSafe(BigInt(a) / BigInt(b));
}

/** ceil(a × num / den), exactly, for non-negative safe integers. */
export function mulDivCeil(a, num, den) {
  assert([a, num, den].every(Number.isSafeInteger) && a >= 0 && num >= 0 && den > 0, 500, 'invalid_division', 'mulDivCeil needs non-negative integers');
  return toSafe((BigInt(a) * BigInt(num) + BigInt(den) - 1n) / BigInt(den));
}

/** Sum of safe integers, checked: throws when the total is not a safe integer. */
export function sum(values) {
  let total = 0n;
  for (const v of values) { assert(Number.isSafeInteger(v), 500, 'invalid_amount', 'Not an integer amount'); total += BigInt(v); }
  return toSafe(total);
}

/** Cents to micro-dollars. */
export function centsToMicro(cents) {
  assert(Number.isSafeInteger(cents) && cents >= 0, 400, 'invalid_amount', 'cents must be a non-negative integer');
  return toSafe(BigInt(cents) * BigInt(MICRO_PER_CENT));
}

/**
 * The card payment cost added on top of `creditCents` (DECISIONS T3): what makes Stripe's 2.9% + 30¢
 * come out of the payer rather than the credit. The siblings' `grossUp(c) = ceil((c + 30) / 0.971)`,
 * computed exactly in integers.
 */
export function cardCostCents(creditCents) {
  assert(Number.isSafeInteger(creditCents) && creditCents > 0, 400, 'invalid_amount', 'credit must be a positive number of cents');
  return ceilDiv((creditCents + CARD_COST.fixed_cents) * 1000, 1000 - CARD_COST.per_mille) - creditCents;
}

/**
 * What is charged on top of `creditCents`, in cents: tally's fee under `rule` (src/prices.js
 * `topupFeeRule`), and the card cost of collecting the credit and the fee together.
 */
export function topupCharges(creditCents, rule) {
  const wanted = mulDivCeil(creditCents, rule.per_mille, 1000);
  const fee = Math.min(wanted, rule.max_cents);
  return { fee, card: cardCostCents(creditCents + fee) };
}
