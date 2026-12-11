/**
 * What tally charges, and what that is based on: the one checked-in source for its prices
 * (PRINCIPLES §4.1.6, §4.2.4). The ledger computes card costs from CARD_COST, and `GET /v1/prices`
 * publishes this file. Integers only: src/ledger/ uses it.
 */

/**
 * The card processor's fee, which the payer covers on top of the credit (DECISIONS T3): Stripe's
 * list price for a US card, 2.9% + 30¢. Checked against Stripe's published pricing when it changes.
 */
export const CARD_COST = Object.freeze({ processor: 'stripe', per_mille: 29, fixed_cents: 30 });
