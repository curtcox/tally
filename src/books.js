/**
 * `GET /v1/books` (task published-books; PRINCIPLES §4.3.3, §4.3.4): the aggregate books of tally
 * and the services it keeps, and the reserve against its target. The model is in
 * docs/business/reserve.md, the reviews in docs/business/reviews.md.
 *
 * A figure nobody has verified is null, never zero, and so is any total that needs it.
 */
import { annualFixedCosts, FIXED_COSTS, monthlyShare } from './fixed-costs.js';
import { ledger } from './ledger-client.js';
import { mulDivCeil } from './ledger/money.js';

export const BOOKS_FORMAT = 'tally-books/1';

/** Owner-approved floors, 2026-12-15 (docs/RESERVE_RECOMMENDATION.md). */
export const CHARGEBACK_FLOOR = 1_100_000_000;
export const INCIDENT_FLOOR = 500_000_000;

/**
 * The most the services can still owe for work already paid for, per mille of what they settled
 * (owner, 2026-12-15): 0.92 of revenue is kept, and every price leaves a margin of at least 15%
 * (PRINCIPLES §4.2, §4.2.1), so the work behind it costs at most 0.92 × 0.85 = 0.782 of the price.
 */
export const OBLIGATIONS_PER_MILLE = 782;

/** Operator-owned cash the owner confirmed at a review: `{ microdollars, confirmed_on }`, or null. */
export const RESERVE_HELD = Object.freeze({ microdollars: 0, confirmed_on: '2026-12-15' });

/**
 * Usage charges on Cloudflare's invoices beyond the fixed plan, by calendar month, as reconciled
 * (docs/business/reserve.md): `{ 'YYYY-MM': microdollars }`. A month not listed is unverified.
 */
export const USAGE_COSTS = Object.freeze({});

/**
 * The reserve target. `settled` is what services settled in all closed months, or null before the
 * first has closed; the target is then null, with the total of the known parts beside it.
 */
export function reserveTarget(settled = null) {
  const parts = {
    // Each service's own bills are in its own reserve, so only the shared ones count here.
    shared_fixed_costs_12_months_microdollars: annualFixedCosts('tally'),
    service_obligations_microdollars: settled === null ? null : mulDivCeil(settled, OBLIGATIONS_PER_MILLE, 1000),
    chargeback_buffer_microdollars: CHARGEBACK_FLOOR,
    incident_buffer_microdollars: INCIDENT_FLOOR
  };
  const values = Object.values(parts);
  const known = values.reduce((n, v) => n + (v ?? 0), 0);
  return { target_microdollars: values.includes(null) ? null : known, known_parts_microdollars: known, parts };
}

function reserveSummary(settled, held) {
  return {
    ...reserveTarget(settled),
    held_microdollars: held?.microdollars ?? null,
    held_status: held ? 'confirmed_by_operator' : 'unverified',
    held_confirmed_on: held?.confirmed_on ?? null
  };
}

/** The `tally-books/1` document from the ledger's closed months. */
export function buildBooks(months, { operator = null, usage = USAGE_COSTS, settled = null, held = RESERVE_HELD } = {}) {
  const shared = monthlyShare(annualFixedCosts('tally')); const all = monthlyShare(annualFixedCosts());
  return {
    format: BOOKS_FORMAT, operator, currency: 'usd', unit: 'microdollars',
    months: months.map(m => {
      const used = Object.hasOwn(usage, m.month) ? usage[m.month] : null;
      return {
        ...m, shared_fixed_costs_microdollars: shared, service_fixed_costs_microdollars: all - shared,
        usage_costs_microdollars: used, surplus_microdollars: used === null ? null : m.revenue_kept_microdollars - all - used
      };
    }),
    fixed_costs: FIXED_COSTS,
    reserve: reserveSummary(settled, held),
    notes: [
      'Months are UTC calendar months, shown after they close. Null means not verified, never zero.',
      'service_revenue_microdollars is what all services settled, less credits they gave back. It is spent credit: unspent user balances and allowances are the users\' money and appear nowhere here.',
      'topup_fees_microdollars is tally\'s own fee on top-ups, which recovers fixed costs.',
      'revenue_kept_microdollars is service revenue plus top-up fees, plus card costs collected less processor fees, less refunds and disputes that no balance covered.',
      'Fixed costs are today\'s yearly bills divided by twelve, also for past months.',
      'usage_costs_microdollars is what the infrastructure invoice charged beyond the fixed plan, once reconciled.',
      'service_obligations_microdollars is an upper bound on prepaid work still owed: 78.2% of all the services settled in closed months. It leaves out work sold before tally opened on 2026-12-12.',
      'The reserve target leaves out each service\'s own bills, which are in its own reserve. target_microdollars is null until every part is known.'
    ]
  };
}

export async function books({ env }) {
  const { months, settled_microdollars: settled } = await ledger(env, 'monthly_books');
  return buildBooks(months, { operator: env.APP_ORIGIN ?? null, settled: months.length ? settled : null });
}
