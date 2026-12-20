/**
 * Posting rules (docs/PLAN.md §4.3): the one place that says which transactions may exist.
 *
 * Each kind lists the account types its legs may debit (negative amounts) and credit (positive
 * amounts), which principals may post it, and any ownership checks. `checkPosting` refuses
 * anything else. This is where the closed loop is enforced, independently of the callers:
 *
 * - Only `refund` and `dispute` (and reversals of `topup` or `processor_fee`) move value from a
 *   user to `stripe:clearing`, and only the operator or the verified Stripe webhook may post
 *   them. Reversals are the operator's, except that the webhook may reverse a `refund` Stripe
 *   failed (T25), which only returns money to the user.
 * - No kind debits `revenue:` except `service_credit`, which can only pay a user: their balance,
 *   or their allowance for that same service (`hold:<acct>:<service>`).
 *
 * Revenue never leaves the ledger.
 */
import { ACCOUNT_TYPE as T, LEDGER_SERVICE, PAYMENT_PRINCIPAL } from './accounts.js';
import { LedgerError } from './errors.js';


/**
 * Who is posting. `type` is user | service | operator | system; `id` is the DBA account, the
 * service id, the operator's DBA account, or the system component (`payments`, `auto`, `local`).
 * @typedef {{ type: 'user'|'service'|'operator'|'system', id: string }} Principal
 */

/** A principal's logical string form (`<type>:<id>`). */
export function principalKey(principal) {
  return `${principal.type}:${principal.id}`;
}

/** Whether `p` is the logical payment processor principal (or local-dev top-up actor). */
export const isPaymentPrincipal = p => p?.type === 'system' && (p.id === PAYMENT_PRINCIPAL.id || p.id === 'local');

const PROCESSOR = isPaymentPrincipal;
const OPERATOR = p => p.type === 'operator';
const AUTO = p => p.type === 'system' && p.id === 'auto';

function refuse(code, message, details) { throw new LedgerError(403, code, message, details); }

/**
 * Asserts that the one debited account and the one credited account of the given types exist and
 * returns them. Most kinds move between exactly two accounts.
 */
function pair(legs, debitType, creditType) {
  const debit = legs.filter(l => l.amount < 0); const credit = legs.filter(l => l.amount > 0);
  if (debit.length !== 1 || credit.length !== 1 || debit[0].account.type !== debitType || credit[0].account.type !== creditType) {
    refuse('invalid_posting', `Expected one ${debitType} debit and one ${creditType} credit`);
  }
  return { from: debit[0].account, to: credit[0].account };
}

export const RULES = Object.freeze({
  topup: {
    debit: [T.clearing], credit: [T.user, T.fees, T.revenue],
    allowed: PROCESSOR,
    check(legs) {
      // The top-up fee (T27) is tally's; a payment never credits a service's revenue.
      if (legs.some(l => l.account.type === T.revenue && l.account.service !== LEDGER_SERVICE)) refuse('invalid_posting', 'A top-up fee goes only to tally');
      const users = legs.filter(l => l.account.type === T.user);
      if (users.length !== 1) refuse('invalid_posting', 'A top-up credits exactly one user');
    }
  },
  processor_fee: {
    debit: [T.fees], credit: [T.clearing],
    allowed: p => PROCESSOR(p) || OPERATOR(p)
  },
  allocate: {
    debit: [T.user], credit: [T.hold],
    allowed: p => p.type === 'user' || AUTO(p) || OPERATOR(p),
    check(legs, principal) {
      const { from, to } = pair(legs, T.user, T.hold);
      if (from.owner !== to.owner) refuse('not_your_account', 'An allowance is funded from its owner\'s own balance');
      if (principal.type === 'user' && principal.id !== from.owner) refuse('not_your_account', 'You can only fund your own allowances');
    }
  },
  withdraw: {
    debit: [T.hold], credit: [T.user],
    allowed: p => p.type === 'user' || p.type === 'service' || AUTO(p) || OPERATOR(p),
    check(legs, principal) {
      const { from, to } = pair(legs, T.hold, T.user);
      if (from.owner !== to.owner) refuse('not_your_account', 'A withdrawal returns funds to the hold\'s owner');
      if (principal.type === 'user' && principal.id !== from.owner) refuse('not_your_account', 'You can only withdraw from your own allowances');
      if (principal.type === 'service' && principal.id !== from.service) refuse('wrong_service', 'A service can only release its own holds');
    }
  },
  hold_move: {
    debit: [T.hold], credit: [T.hold],
    allowed: p => p.type === 'user' || AUTO(p) || OPERATOR(p),
    check(legs, principal) {
      const { from, to } = pair(legs, T.hold, T.hold);
      if (from.owner !== to.owner || from.service === to.service) refuse('invalid_posting', 'Moves are between two of one owner\'s own holds');
      if (principal.type === 'user' && principal.id !== from.owner) refuse('not_your_account', 'You can only move your own allowances');
    }
  },
  settle: {
    debit: [T.hold], credit: [T.revenue],
    allowed: p => p.type === 'service' || OPERATOR(p),
    check(legs, principal) {
      const { from, to } = pair(legs, T.hold, T.revenue);
      if (from.service !== to.service) refuse('wrong_service', 'A hold settles only to its own service\'s revenue');
      if (principal.type === 'service' && principal.id !== from.service) refuse('wrong_service', 'A service can only settle its own holds');
    }
  },
  service_credit: {
    debit: [T.revenue], credit: [T.user, T.hold],
    allowed: p => p.type === 'service' || OPERATOR(p),
    check(legs, principal) {
      const into = legs.find(l => l.amount > 0)?.account.type === T.hold ? T.hold : T.user;
      const { from, to } = pair(legs, T.revenue, into);
      if (principal.type === 'service' && principal.id !== from.service) refuse('wrong_service', 'A service can only credit users from its own revenue');
      // Credit paid into an allowance stays with the service that gave it (a funded invite).
      if (into === T.hold && to.service !== from.service) refuse('wrong_service', 'A service can only credit its own allowances');
    }
  },
  transfer: {
    debit: [T.user], credit: [T.user],
    allowed: p => p.type === 'user' || OPERATOR(p),
    check(legs, principal) {
      const { from, to } = pair(legs, T.user, T.user);
      if (from.owner === to.owner) refuse('invalid_posting', 'A transfer needs two different accounts');
      if (principal.type === 'user' && principal.id !== from.owner) refuse('not_your_account', 'You can only transfer from your own balance');
    }
  },
  refund: {
    // The shortfall of a refund made in Stripe's dashboard after the credit was spent is a loss.
    debit: [T.user, T.fees], credit: [T.clearing],
    allowed: p => PROCESSOR(p) || OPERATOR(p),
    check(legs) {
      if (legs.filter(l => l.account.type === T.user).length > 1) refuse('invalid_posting', 'A refund debits at most one user');
    }
  },
  dispute: {
    debit: [T.user, T.fees], credit: [T.clearing],
    allowed: PROCESSOR,
    check(legs) {
      if (legs.filter(l => l.account.type === T.user).length > 1) refuse('invalid_posting', 'A dispute debits at most one user');
    }
  },
  opening: {
    debit: [T.opening], credit: [T.user],
    allowed: OPERATOR,
    check(legs) { pair(legs, T.opening, T.user); }
  }
});

/** The kinds a caller may name; `reversal` is posted only through `Book.reverse`. */
export const KINDS = Object.freeze([...Object.keys(RULES), 'reversal']);

function checkReversal(principal, legs, reversing) {
  // The verified Stripe webhook may reverse a refund Stripe failed after accepting it (T25): that
  // only returns the money to the user's balance. Every other reversal is the operator's.
  if (!OPERATOR(principal) && !(PROCESSOR(principal) && reversing === 'refund')) refuse('forbidden', 'Only the operator may post reversals');
  const original = RULES[reversing];
  if (!original) refuse('invalid_posting', 'Unknown kind to reverse');
  for (const leg of legs) {
    const allowed = leg.amount < 0 ? original.credit : original.debit;
    if (!allowed.includes(leg.account.type)) refuse('invalid_posting', `A ${reversing} reversal cannot touch ${leg.account.type} accounts`);
  }
}

function checkLegTypes(kind, rule, legs) {
  for (const leg of legs) {
    const allowed = leg.amount < 0 ? rule.debit : rule.credit;
    if (!allowed.includes(leg.account.type)) {
      refuse('invalid_posting', `${kind} cannot ${leg.amount < 0 ? 'debit' : 'credit'} ${leg.account.type} accounts`);
    }
  }
}

/**
 * Checks a posting against its rule. `legs` are `{ account: parseAccount(id), amount }` with
 * accounts already netted (one leg per account). For a reversal, pass the original kind as
 * `reversing`: the legs must then debit the original's credit types and credit its debit types.
 * Throws LedgerError 403 on any violation.
 * @param {string} kind
 * @param {Principal} principal
 * @param {{ account: ReturnType<typeof import('./accounts.js').parseAccount>, amount: number }[]} legs
 * @param {string} [reversing]
 */
export function checkPosting(kind, principal, legs, reversing) {
  if (kind === 'reversal') { checkReversal(principal, legs, reversing); return; }
  const rule = RULES[kind];
  if (!rule) throw new LedgerError(400, 'unknown_kind', `Unknown transaction kind: ${String(kind).slice(0, 40)}`);
  if (!rule.allowed(principal)) refuse('forbidden', `${principal.type} principals may not post ${kind}`);
  checkLegTypes(kind, rule, legs);
  rule.check?.(legs, principal);
}
