/**
 * The posting engine. A Book wraps LedgerDO's SQL storage (`ctx.storage.sql`, or the node:sqlite
 * adapter in tests) and is the only code that appends transactions.
 *
 * Every public LedgerDO operation runs inside one `transactionSync`, so a posting, its idempotency
 * record and any operational state change either all land or none do. A Durable Object runs one
 * request at a time and these methods never await, so operations are serialisable.
 */
import { assert, LedgerError } from './errors.js';
import { ACCOUNT_TYPE, CONSTRAINED, parseAccount } from './accounts.js';
import { getLease } from './allowances.js';
import { checkPosting } from './rules.js';
import { isActiveService } from './services.js';
import { spendOnly } from './spend-only.js';
import { sum } from './money.js';
import { migrate } from './schema.js';
import { logicalAccountId, logicalPrincipal, storedAccountId, storedPrincipalKey } from './payment-compat.js';

/** Most bytes a memo may have; longer ones are cut. */
const MEMO_MAX = 280;

export class Book {
  /**
   * @param {{ exec: (query: string, ...bindings: unknown[]) => Iterable<object> & { toArray(): object[], one(): object } }} sql
   * @param {() => number} now milliseconds since the epoch
   */
  constructor(sql, now = () => Date.now()) {
    this.sql = sql; this.now = now;
  }

  /** Creates the schema. Safe to call on every start. */
  migrate() { migrate(this.sql, this.now(), storedAccountId); }

  /** Normalizes a legacy stored principal (`system:stripe`) to its logical form at entry. */
  normalizePrincipal(principal) { return logicalPrincipal(principal); }

  /** Runs a write statement against SQLite storage. Table-owning state modules call this, not `book.sql`. */
  exec(query, ...bindings) { return this.sql.exec(query, ...bindings); }
  rows(query, ...bindings) { return this.sql.exec(query, ...bindings).toArray(); }
  row(query, ...bindings) { return this.rows(query, ...bindings)[0] ?? null; }

  /** Service ids for every hold account owned by `acct`, sorted by account id. */
  holdServices(acct) {
    // Range scan on the primary key: 'hold:<acct>:' up to ';' (the character after ':'), so
    // `_` and `-` in account ids are matched literally.
    return this.rows('SELECT service FROM accounts WHERE id >= ? AND id < ? ORDER BY id', `hold:${acct}:`, `hold:${acct};`).map(r => r.service);
  }

  /** Stored idempotency response JSON for `(principal, key)`, or null. */
  idempotencyResponse(principal, key) {
    const row = this.row('SELECT response FROM idempotency WHERE principal = ? AND key = ?', storedPrincipalKey(logicalPrincipal(principal)), key);
    return row ? JSON.parse(row.response) : null;
  }

  /** The account row (with logical id), or null. */
  account(id) {
    const row = this.row('SELECT id, type, owner, service, created_at FROM accounts WHERE id = ?', storedAccountId(id));
    return row ? { ...row, id: logicalAccountId(row.id) } : null;
  }

  /**
   * Creates a `user:` or `hold:` account if it does not exist yet. Revenue and opening accounts
   * exist only for registered services (`createServiceAccounts`); a hold needs an active service.
   */
  ensureAccount(id) {
    const existing = this.account(id);
    if (existing) return existing;
    const parsed = parseAccount(logicalAccountId(id));
    assert(parsed.type === ACCOUNT_TYPE.user || parsed.type === ACCOUNT_TYPE.hold, 404, 'unknown_account', `No such account: ${id}`);
    if (parsed.type === ACCOUNT_TYPE.hold) {
      assert(isActiveService(this, parsed.service), 404, 'unknown_service', `${parsed.service} is not a service on this ledger`);
    }
    const created_at = this.now();
    this.sql.exec('INSERT INTO accounts (id, type, owner, service, created_at) VALUES (?, ?, ?, ?, ?)', storedAccountId(parsed.id), parsed.type, parsed.owner, parsed.service, created_at);
    return { ...parsed, created_at };
  }

  /** Creates `revenue:<service>` and `opening:<service>`; only service registration calls this. */
  createServiceAccounts(service) {
    for (const type of [ACCOUNT_TYPE.revenue, ACCOUNT_TYPE.opening]) {
      this.sql.exec('INSERT OR IGNORE INTO accounts (id, type, owner, service, created_at) VALUES (?, ?, NULL, ?, ?)', `${type}:${service}`, type, service, this.now());
    }
  }

  /** The account's current balance (0 for an account with no entries). */
  balance(id) {
    return this.row('SELECT balance_after FROM entries WHERE account_id = ? ORDER BY seq DESC LIMIT 1', storedAccountId(id))?.balance_after ?? 0;
  }

  /** Nets legs on the same account, drops zero legs and resolves each account row. */
  #netLegs(legs) {
    const netted = new Map();
    for (const leg of legs) {
      assert(Number.isSafeInteger(leg.amount), 500, 'invalid_amount', 'Leg amounts must be integers');
      const account = storedAccountId(leg.account);
      netted.set(account, sum([netted.get(account) ?? 0, leg.amount]));
    }
    return [...netted].filter(([, amount]) => amount !== 0).map(([id, amount]) => {
      const row = this.account(id);
      assert(row, 404, 'unknown_account', `No such account: ${id}`);
      return { id, amount, account: { id: row.id, type: row.type, owner: row.owner, service: row.service } };
    });
  }

  /** Computes `leg`'s balance after posting and enforces non-negative, lease and spend-only guards. */
  #nextBalance(leg, kind) {
    const after = sum([this.balance(leg.id), leg.amount]);
    if (after < 0 && CONSTRAINED.has(leg.account.type)) {
      throw new LedgerError(402, 'insufficient_funds', `Not enough funds in ${leg.id}`, {
        account: leg.id, required_microdollars: -leg.amount, available_microdollars: after - leg.amount
      });
    }
    // Only a settlement may spend leased funds: it lowers the lease by what it takes. Anything
    // else that debits a hold (a withdrawal, a move, an operator reversal of an allocation) must
    // leave the service's lease covered, or the service could be owed money.
    if (leg.amount < 0 && leg.account.type === ACCOUNT_TYPE.hold && kind !== 'settle') {
      const leased = getLease(this, leg.account.owner, leg.account.service).leased;
      if (after < leased) {
        throw new LedgerError(409, 'hold_leased', `${leg.id} is leased to ${leg.account.service}; withdraw it instead`, {
          account: leg.id, leased_microdollars: leased, available_microdollars: Math.max(after - leg.amount - leased, 0)
        });
      }
      // Spend-only credit (T30) leaves a hold the same way: by being spent there.
      const locked = spendOnly(this, leg.account.owner, leg.account.service);
      if (after < locked) {
        throw new LedgerError(409, 'spend_only', `Part of ${leg.id} is credit that can only be spent at ${leg.account.service}`, {
          account: leg.id, spend_only_microdollars: locked, available_microdollars: Math.max(after - leg.amount - locked, 0)
        });
      }
    }
    return after;
  }

  /**
   * Appends one transaction. `legs` are `{ account: id, amount }`; legs on the same account are
   * netted and zero legs dropped. The transaction must sum to zero, satisfy its posting rule and
   * leave every constrained account non-negative. Accounts must already exist.
   * @param {{ kind: string, principal: import('./rules.js').Principal, legs: { account: string, amount: number }[],
   *   memo?: string, meta?: object, reverses?: { id: string, kind: string } }} posting
   * @returns {{ txn_id: string, seq: number, created_at: number, entries: { account: string, amount: number, balance_after: number }[] }}
   */
  post({ kind, principal, legs, memo = null, meta = null, reverses = null }) {
    const actor = logicalPrincipal(principal);
    const final = this.#netLegs(legs);
    assert(final.length >= 2, 400, 'invalid_posting', 'A transaction moves money between at least two accounts');
    assert(sum(final.map(l => l.amount)) === 0, 500, 'unbalanced', 'A transaction must sum to zero');
    checkPosting(kind, actor, final, reverses?.kind);

    const balances = final.map(leg => this.#nextBalance(leg, kind));
    const seq = this.row('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM txns').next;
    const id = `txn_${seq}`; const created_at = this.now();
    this.sql.exec(
      'INSERT INTO txns (seq, id, kind, principal, reverses, memo, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      seq, id, kind, storedPrincipalKey(actor), reverses?.id ?? null,
      memo == null ? null : String(memo).slice(0, MEMO_MAX), meta == null ? null : JSON.stringify(meta), created_at
    );
    const entries = final.map((leg, i) => {
      this.sql.exec('INSERT INTO entries (account_id, seq, amount, balance_after) VALUES (?, ?, ?, ?)', leg.id, seq, leg.amount, balances[i]);
      return { account: leg.id, amount: leg.amount, balance_after: balances[i] };
    });
    return { txn_id: id, seq, created_at, entries };
  }

  /** One transaction with its entries, or null. */
  txn(id) {
    const txn = this.row('SELECT seq, id, kind, principal, reverses, memo, meta, created_at FROM txns WHERE id = ?', id);
    if (!txn) return null;
    const entries = this.rows('SELECT account_id AS account, amount, balance_after FROM entries WHERE seq = ? ORDER BY account_id', txn.seq);
    return { ...txn, meta: txn.meta ? JSON.parse(txn.meta) : null, entries };
  }

  /**
   * Posts the exact negation of transaction `id` (operator only, once per transaction). It is
   * refused if any constrained balance would go negative, for example when a top-up's credit has
   * already been spent. A reversal cannot itself be reversed.
   */
  reverse(id, principal, memo) {
    const original = this.txn(id);
    assert(original, 404, 'unknown_transaction', `No such transaction: ${id}`);
    assert(original.kind !== 'reversal', 409, 'cannot_reverse_reversal', 'A reversal cannot be reversed; post the original again instead');
    assert(!this.row('SELECT 1 AS x FROM txns WHERE reverses = ?', id), 409, 'already_reversed', `${id} was already reversed`);
    return this.post({
      kind: 'reversal', principal, memo, meta: { reverses_kind: original.kind },
      legs: original.entries.map(e => ({ account: e.account, amount: -e.amount })),
      reverses: { id, kind: original.kind }
    });
  }

  /**
   * Runs `fn` once per (principal, key). A repeat with the same request hash returns the stored
   * response with `replayed: true` and posts nothing. A repeat with a different hash is refused
   * with 409. Call it inside the operation's transaction, so a failed `fn` stores nothing and the
   * key can be retried.
   * @template T
   * @param {import('./rules.js').Principal} principal
   * @param {string} key
   * @param {string} requestHash
   * @param {() => T} fn
   * @returns {T & { replayed?: true }}
   */
  idempotent(principal, key, requestHash, fn) {
    assert(typeof key === 'string' && key.length >= 1 && key.length <= 255, 400, 'idempotency_key_required', 'Every write needs an Idempotency-Key of 1–255 characters');
    assert(typeof requestHash === 'string' && requestHash.length > 0, 500, 'request_hash_required', 'Missing request hash');
    const owner = storedPrincipalKey(logicalPrincipal(principal));
    const stored = this.row('SELECT request_hash, response FROM idempotency WHERE principal = ? AND key = ?', owner, key);
    if (stored) {
      assert(stored.request_hash === requestHash, 409, 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request');
      return { ...JSON.parse(stored.response), replayed: true };
    }
    const response = fn();
    this.sql.exec('INSERT INTO idempotency (principal, key, request_hash, response, created_at) VALUES (?, ?, ?, ?, ?)', owner, key, requestHash, JSON.stringify(response), this.now());
    return response;
  }
}
