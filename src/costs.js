/**
 * What tally's own operations cost Cloudflare, in µ$ (docs/PLAN.md §7). The services price against
 * one settlement's cost, S: it is in each price's worst case as `ceil(p × S / settle_amount)`.
 * OPERATIONS are measured, not guessed: costs.test.js counts the rows each operation writes on the
 * real schema, as Cloudflare bills them (each changed row plus one per index on its table).
 *
 * These are Cloudflare's rates, not money in the ledger, so they may be fractional; that is why
 * this file sits outside `src/ledger/` and its no-floats scan.
 */

/** Cloudflare's rates in µ$, as the siblings use them (DBA `src/utils/cost-policy.js`). */
export const RATES = Object.freeze({ workerRequest: 0.30, workerCpuMs: 0.02, doRequest: 0.15, rowWritten: 1 });

/**
 * Per operation: one Worker request (a service-binding call counted at full price, to be safe),
 * one LedgerDO request, the billed rows it writes, and CPU.
 */
export const OPERATIONS = Object.freeze({
  // One user's item in a settlement batch, renewing the lease: txn 4, two entries 3 each, the lease
  // row twice (settled, then granted) 2 each, the settlement id 2.
  settle: Object.freeze({ workerRequests: 1, doRequests: 1, rowWrites: 16, cpuMs: 2 }),
  // The same item again after a lost answer: its settlement id is found and the answer replayed.
  settle_replay: Object.freeze({ workerRequests: 1, doRequests: 1, rowWrites: 0, cpuMs: 1 }),
  // A lease that refills the hold from the user's auto-allowance rule on the way: the allocation's
  // txn and entries (10), the lease row (2), the idempotency key (2).
  lease: Object.freeze({ workerRequests: 1, doRequests: 1, rowWrites: 14, cpuMs: 2 }),
  // txn 4, two entries 3 each, the idempotency key 2.
  service_credit: Object.freeze({ workerRequests: 1, doRequests: 1, rowWrites: 12, cpuMs: 1 })
});

/** Rows the service writes for a settlement: its meter state and the pending settlement id. */
export const SERVICE_ROWS_PER_SETTLEMENT = 2;

/** Worst-case cost of one operation in µ$ (not rounded). */
export function worstCaseCost(name) {
  const o = OPERATIONS[name];
  if (!o) throw new Error(`unknown operation ${name}`);
  return o.workerRequests * RATES.workerRequest + o.doRequests * RATES.doRequest + o.rowWrites * RATES.rowWritten + o.cpuMs * RATES.workerCpuMs;
}

/**
 * S: one user's settlement with one retry after a lost answer, plus the service's own rows,
 * rounded up to whole µ$.
 */
export function settlementCost() {
  return Math.ceil(worstCaseCost('settle') + worstCaseCost('settle_replay') + SERVICE_ROWS_PER_SETTLEMENT * RATES.rowWritten);
}
