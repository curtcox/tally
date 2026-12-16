/**
 * What tally charges, and what that is based on: the one checked-in source for its prices
 * (PRINCIPLES §4.1.6, §4.2.4). The ledger computes card costs from CARD_COST, and `GET /v1/prices`
 * publishes this file. Integers only: src/ledger/ uses it.
 */

/**
 * The card processor's fee, which the payer covers on top of the credit (DECISIONS T3): Stripe's
 * list price for a US card, 2.9% + 30¢. Checked against Stripe's published pricing when it changes.
 * Stripe takes 1.5% more for a card issued abroad; tally absorbs that (DECISIONS T28).
 */
export const CARD_COST = Object.freeze({ processor: 'stripe', per_mille: 29, fixed_cents: 30 });

/**
 * The top-up fee that recovers fixed costs (DECISIONS T27; docs/FIXED_COSTS.md): 5% of the credit,
 * rounded up to a cent, at most $5.00. Charged only where the deployment has a product to show it
 * under at Checkout (`STRIPE_TOPUP_FEE_PRODUCT_ID`), so no deployment starts charging by upgrading.
 */
export const TOPUP_FEE = Object.freeze({ per_mille: 50, max_cents: 500 });
const NO_FEE = Object.freeze({ per_mille: 0, max_cents: 0 });

/** The fee rule in force for this deployment. */
export const topupFeeRule = (env = {}) => (env.STRIPE_TOPUP_FEE_PRODUCT_ID ? TOPUP_FEE : NO_FEE);
