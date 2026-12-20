/**
 * Limits that are variables rather than code (docs/DECISIONS.md T7, T18; deposit limits as on the
 * sibling sites). Each can be overridden by a Worker variable of the same name.
 */
const DEFAULTS = Object.freeze({
  TRANSFER_MIN_MICRODOLLARS: 1_000_000,
  TRANSFER_DAILY_MICRODOLLARS: 500_000_000,
  TRANSFER_HOLD_DAYS: 7,
  DISPUTE_FEE_MICRODOLLARS: 15_000_000,
  DEPOSIT_MIN_CENTS: 500,
  DEPOSIT_MAX_CENTS: 100_000,
  NEW_ACCOUNT_DEPOSIT_CAP_CENTS: 2_000,
  NEW_ACCOUNT_DAYS: 7,
  // Credit an agent browser may start per account in any 24 hours (task B7; DBA OA §13.3: $50).
  AGENT_TOPUP_DAILY_MICRODOLLARS: 50_000_000,
  // How recent the operator's sign-in must be: a DBA confirmation issued this many seconds ago at most (task B6).
  OPERATOR_RECENT_SECONDS: 900,
  // Auto-recharge charges per account in any 24 hours, paid or not (task B1; Q12: at most 3 a day).
  RECHARGE_DAILY_COUNT: 3,
  // The most card fees, refund losses and chargebacks may cost in all before top-ups stop (task B11).
  // The owner confirmed the existing $500 cutoff on 2026-12-13.
  LOSS_BUDGET_MICRODOLLARS: 500_000_000
});

export const DAY_MS = 86_400_000;

/** Whether card top-ups, paid sign-ups and auto-recharge are open in this deployment. */
export const topupsOpen = (env = {}) => env.LAUNCH_APPROVED === 'true';

/** The effective limits for this deployment: defaults, overridden by integer env variables. */
export function limits(env = {}) {
  const out = {};
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    const raw = env[name]; const value = raw === undefined || raw === '' ? fallback : Number(raw);
    out[name] = Number.isSafeInteger(value) && value >= 0 ? value : fallback;
  }
  return Object.freeze(out);
}
