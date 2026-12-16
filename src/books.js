/**
 * `GET /v1/books` (task published-books; PRINCIPLES §4.3.3, §4.3.4): the aggregate books of tally
 * and the services it keeps, and the reserve against its target. The model is in
 * docs/business/reserve.md, the reviews in docs/business/reviews.md.
 *
 * A figure nobody has verified is null, never zero, and so is any total that needs it.
 */
import { annualFixedCosts, FIXED_COSTS, monthlyShare } from './fixed-costs.js';
import { ledger } from './ledger-client.js';

export const BOOKS_FORMAT = 'tally-books/1';

/** Owner-approved floors, 2026-12-15 (docs/RESERVE_RECOMMENDATION.md). */
export const CHARGEBACK_FLOOR = 1_100_000_000;
export const INCIDENT_FLOOR = 500_000_000;

/**
 * What the services still owe for work already paid for, once every service has stated it:
 * `{ microdollars, confirmed_on }`. Null until then.
 */
export const SERVICE_OBLIGATIONS = null;

/** Operator-owned cash the owner confirmed at a review: `{ microdollars, confirmed_on }`, or null. */
export const RESERVE_HELD = null;

/**
 * Usage charges on Cloudflare's invoices beyond the fixed plan, by calendar month, as reconciled
 * (docs/business/reserve.md): `{ 'YYYY-MM': microdollars }`. A month not listed is unverified.
 */
export const USAGE_COSTS = Object.freeze({});

/** The reserve target: null while a part is unknown, with the total of the known parts beside it. */
export function reserveTarget(obligations = SERVICE_OBLIGATIONS) {
  const parts = {
    // Each service's own bills are in its own reserve, so only the shared ones count here.
    shared_fixed_costs_12_months_microdollars: annualFixedCosts('tally'),
    service_obligations_microdollars: obligations?.microdollars ?? null,
    chargeback_buffer_microdollars: CHARGEBACK_FLOOR,
    incident_buffer_microdollars: INCIDENT_FLOOR
  };
  const values = Object.values(parts);
  const known = values.reduce((n, v) => n + (v ?? 0), 0);
  return { target_microdollars: values.includes(null) ? null : known, known_parts_microdollars: known, parts };
}

/** The `tally-books/1` document from the ledger's closed months. */
export function buildBooks(months, { operator = null, usage = USAGE_COSTS, obligations = SERVICE_OBLIGATIONS, held = RESERVE_HELD } = {}) {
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
    reserve: { ...reserveTarget(obligations), held_microdollars: held?.microdollars ?? null, held_status: held ? 'confirmed_by_operator' : 'unverified', held_confirmed_on: held?.confirmed_on ?? null },
    notes: [
      'Months are UTC calendar months, shown after they close. Null means not verified, never zero.',
      'service_revenue_microdollars is what all services settled, less credits they gave back. It is spent credit: unspent user balances and allowances are the users\' money and appear nowhere here.',
      'revenue_kept_microdollars is service revenue plus card costs collected less processor fees, less refunds and disputes that no balance covered.',
      'Fixed costs are today\'s yearly bills divided by twelve, also for past months.',
      'usage_costs_microdollars is what the infrastructure invoice charged beyond the fixed plan, once reconciled.',
      'The reserve target leaves out each service\'s own bills, which are in its own reserve. target_microdollars is null until every part is known.'
    ]
  };
}

export const books = async ({ env }) => buildBooks((await ledger(env, 'monthly_books')).months, { operator: env.APP_ORIGIN ?? null });
