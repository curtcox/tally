/**
 * The ledger's SQL schema (docs/PLAN.md §4.1), run in LedgerDO's SQLite storage.
 *
 * History tables (`accounts`, `txns`, `entries`, `idempotency`, `payments`, `refunds`) are
 * append-only. Triggers refuse every UPDATE and DELETE, so no code path, including a buggy one,
 * can edit what was posted. Mistakes are corrected with reversing or compensating entries.
 *
 * Operational tables (`services`, `leases`, `spend_only`, `withdrawals`, `allowance_rules`, `account_flags`)
 * hold configuration and state, never money. A balance changes only by appending entries.
 */
import { ACCOUNT_TYPE, CLEARING, FEES, LEDGER_SERVICE, TOPUP_FEES } from './accounts.js';

const HISTORY = ['accounts', 'txns', 'entries', 'idempotency', 'payments', 'refunds', 'archives'];

/**
 * The single owning module for every table in `SCHEMA`. Writes to a table (and reads of non-core
 * state tables) stay inside its owning module; `src/ledger/sql-boundary.test.js` enforces this.
 */
export const TABLE_OWNERS = Object.freeze({
  accounts: 'src/ledger/book.js',
  txns: 'src/ledger/book.js',
  entries: 'src/ledger/book.js',
  idempotency: 'src/ledger/book.js',
  payments: 'src/ledger/payments.js',
  refunds: 'src/ledger/payments.js',
  services: 'src/ledger/services.js',
  leases: 'src/ledger/allowances.js',
  spend_only: 'src/ledger/spend-only.js',
  withdrawals: 'src/ledger/allowances.js',
  allowance_rules: 'src/ledger/allowances.js',
  agent_topups: 'src/ledger/agent-topups.js',
  archives: 'src/ledger/archive.js',
  saved_cards: 'src/ledger/recharge.js',
  recharge_rules: 'src/ledger/recharge.js',
  recharge_attempts: 'src/ledger/recharge.js',
  account_flags: 'src/ledger/transfers.js'
});

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
     id TEXT PRIMARY KEY, type TEXT NOT NULL, owner TEXT, service TEXT, created_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  // seq is the global posting order; id is its public name. `reverses` is UNIQUE so a
  // transaction can be reversed at most once.
  `CREATE TABLE IF NOT EXISTS txns (
     seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, principal TEXT NOT NULL,
     reverses TEXT UNIQUE, memo TEXT, meta TEXT, created_at INTEGER NOT NULL
   )`,
  // One entry per account per transaction; balance_after is the account's running balance, so
  // reading a balance is one indexed lookup of the latest entry.
  `CREATE TABLE IF NOT EXISTS entries (
     account_id TEXT NOT NULL, seq INTEGER NOT NULL, amount INTEGER NOT NULL CHECK (amount <> 0),
     balance_after INTEGER NOT NULL, PRIMARY KEY (account_id, seq)
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS entries_by_seq ON entries (seq)',
  'CREATE INDEX IF NOT EXISTS txns_by_kind ON txns (kind, created_at)',
  `CREATE TABLE IF NOT EXISTS idempotency (
     principal TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, response TEXT NOT NULL,
     created_at INTEGER NOT NULL, PRIMARY KEY (principal, key)
   ) WITHOUT ROWID`,
  // A Stripe Checkout payment that credited a user: what refunds are measured against.
  `CREATE TABLE IF NOT EXISTS payments (
     id TEXT PRIMARY KEY, owner TEXT NOT NULL, payment_intent TEXT UNIQUE, credit INTEGER NOT NULL,
     card_cost INTEGER NOT NULL, txn_seq INTEGER NOT NULL, created_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS payments_by_owner ON payments (owner, created_at)',
  `CREATE TABLE IF NOT EXISTS refunds (
     id TEXT PRIMARY KEY, payment_id TEXT NOT NULL, owner TEXT NOT NULL, amount INTEGER NOT NULL,
     stripe_refund_id TEXT UNIQUE, txn_seq INTEGER NOT NULL, created_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS refunds_by_payment ON refunds (payment_id)',
  `CREATE TABLE IF NOT EXISTS services (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, key_hash TEXT, status TEXT NOT NULL,
     settle_count INTEGER NOT NULL, settle_amount INTEGER NOT NULL, settle_max_age_ms INTEGER NOT NULL,
     lease_ttl_ms INTEGER NOT NULL, withdrawal_grace_ms INTEGER NOT NULL,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  'CREATE UNIQUE INDEX IF NOT EXISTS services_by_key ON services (key_hash)',
  // Spend authority a service holds on one user's hold (§4.4). Not money: the hold is.
  `CREATE TABLE IF NOT EXISTS leases (
     account TEXT NOT NULL, service TEXT NOT NULL, leased INTEGER NOT NULL CHECK (leased >= 0),
     expires_at INTEGER NOT NULL, PRIMARY KEY (account, service)
   ) WITHOUT ROWID`,
  // How much of a hold is spend-only credit (spend-only.js, T30), and what was spent of it and since.
  `CREATE TABLE IF NOT EXISTS spend_only (
     account TEXT NOT NULL, service TEXT NOT NULL, locked INTEGER NOT NULL CHECK (locked >= 0),
     locked_spent INTEGER NOT NULL CHECK (locked_spent >= 0), own_spent INTEGER NOT NULL CHECK (own_spent >= 0),
     PRIMARY KEY (account, service)
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS withdrawals (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, service TEXT NOT NULL, target TEXT NOT NULL,
     remaining INTEGER NOT NULL CHECK (remaining >= 0), requested_at INTEGER NOT NULL,
     due_at INTEGER, status TEXT NOT NULL
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS withdrawals_pending ON withdrawals (status, account, service)',
  `CREATE TABLE IF NOT EXISTS allowance_rules (
     account TEXT NOT NULL, service TEXT NOT NULL, refill_to INTEGER NOT NULL, when_below INTEGER NOT NULL,
     max_per_month INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (account, service)
   ) WITHOUT ROWID`,
  // Top-ups agent browsers started (agent-topups.js): a daily limit, not money.
  `CREATE TABLE IF NOT EXISTS agent_topups (
     account TEXT NOT NULL, key TEXT NOT NULL, credit INTEGER NOT NULL CHECK (credit > 0), agent TEXT,
     started_at INTEGER NOT NULL, PRIMARY KEY (account, key)
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS agent_topups_by_time ON agent_topups (account, started_at)',
  // Monthly archive files in R2 (archive.js): the hash chain's links, append-only like the book.
  `CREATE TABLE IF NOT EXISTS archives (
     month TEXT PRIMARY KEY, first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL UNIQUE, txn_count INTEGER NOT NULL,
     prev_sha256 TEXT, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, key TEXT NOT NULL, archived_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  // Auto-recharge (recharge.js): saved cards, rules and the attempt log. Settings, not money.
  `CREATE TABLE IF NOT EXISTS saved_cards (
     account TEXT PRIMARY KEY, customer TEXT NOT NULL, saved_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS recharge_rules (
     account TEXT PRIMARY KEY, below INTEGER NOT NULL CHECK (below >= 0), amount INTEGER NOT NULL CHECK (amount > 0),
     status TEXT NOT NULL, reason TEXT, updated_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS recharge_attempts (
     id TEXT PRIMARY KEY, account TEXT NOT NULL, credit INTEGER NOT NULL CHECK (credit > 0), card_cost INTEGER NOT NULL,
     status TEXT NOT NULL, code TEXT, started_at INTEGER NOT NULL, finished_at INTEGER
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS recharge_attempts_by_account ON recharge_attempts (account, started_at)',
  'CREATE INDEX IF NOT EXISTS recharge_attempts_pending ON recharge_attempts (status, started_at)',
  `CREATE TABLE IF NOT EXISTS account_flags (
     account TEXT PRIMARY KEY, frozen INTEGER NOT NULL, reason TEXT, updated_at INTEGER NOT NULL
   ) WITHOUT ROWID`,
  ...HISTORY.flatMap(table => [
    `CREATE TRIGGER IF NOT EXISTS ${table}_append_only_update BEFORE UPDATE ON ${table}
       BEGIN SELECT RAISE(ABORT, 'append-only: ${table} rows cannot be updated'); END`,
    `CREATE TRIGGER IF NOT EXISTS ${table}_append_only_delete BEFORE DELETE ON ${table}
       BEGIN SELECT RAISE(ABORT, 'append-only: ${table} rows cannot be deleted'); END`
  ])
];

/** Columns added after a table first shipped. Existing rows take the default; none is rewritten. */
const ADDED_COLUMNS = [['payments', 'topup_fee'], ['recharge_attempts', 'topup_fee']];

/** Creates the schema (idempotent) and the system accounts every book has. */
export function migrate(sql, now, accountId = id => id) {
  for (const statement of SCHEMA) sql.exec(statement);
  for (const [table, column] of ADDED_COLUMNS) {
    if (sql.exec(`PRAGMA table_info(${table})`).toArray().some(c => c.name === column)) continue;
    sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
  }
  sql.exec('INSERT OR IGNORE INTO accounts (id, type, owner, service, created_at) VALUES (?, ?, NULL, ?, ?)', TOPUP_FEES, ACCOUNT_TYPE.revenue, LEDGER_SERVICE, now);
  for (const [id, type] of [[CLEARING, ACCOUNT_TYPE.clearing], [FEES, ACCOUNT_TYPE.fees]]) {
    sql.exec('INSERT OR IGNORE INTO accounts (id, type, owner, service, created_at) VALUES (?, ?, NULL, NULL, ?)', accountId(id), type, now);
  }
}
