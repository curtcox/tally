/**
 * The loss budget (STATUS B11; PRINCIPLES §4.3.1–4.3.2). `stripe:fees` holds the card costs
 * collected less processing fees, dashboard-refund losses and chargebacks, so a negative balance
 * is what payments have cost in all. Past the budget, tally stops taking new money: top-ups,
 * sign-ups and recharges. Spending, withdrawals, refunds and payments already under way continue.
 */
import { FEES } from './accounts.js';
import { LedgerError } from './errors.js';

/** The budget, the net loss so far and whether the budget is used up. */
export function lossBudget(book, limits) {
  const net = book.balance(FEES);
  const loss = net < 0 ? -net : 0;
  return { budget_microdollars: limits.LOSS_BUDGET_MICRODOLLARS, loss_microdollars: loss, reached: loss > limits.LOSS_BUDGET_MICRODOLLARS };
}

/** Throws 503 when the budget is used up. */
export function assertWithinBudget(book, limits) {
  if (lossBudget(book, limits).reached) throw new LedgerError(503, 'loss_budget_reached', 'Top-ups are paused; your balance still works');
}
