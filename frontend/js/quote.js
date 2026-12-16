/** What a top-up will cost, from `GET /v1/prices` (its `topup`), in integer micro-dollars. */
const CENT = 10_000;
const ceilDiv = (a, b) => Math.trunc((a + b - 1) / b);

/** `{ fee, card, total }` for `credit` micro-dollars, or null unless it is a positive number of whole cents. */
export function quote(credit, { topup_fee: rule, card_cost: cost }) {
  if (!Number.isSafeInteger(credit) || credit <= 0 || credit % CENT) return null;
  const cents = Math.trunc(credit / CENT);
  const fee = rule ? Math.min(ceilDiv(cents * rule.per_mille, 1000), Math.trunc(rule.maximum_microdollars / CENT)) : 0;
  const total = ceilDiv((cents + fee + cost.fixed_cents) * 1000, 1000 - cost.per_mille);
  return { fee: fee * CENT, card: (total - cents - fee) * CENT, total: total * CENT };
}
