/**
 * First-party services: the only principals with revenue accounts (docs/PLAN.md §4.2). The
 * operator registers them; nothing else creates a `revenue:` account. A service's settlement and
 * lease settings live here and are returned to its client on every sync (docs/DECISIONS.md T8).
 */
import { assert } from './errors.js';
import { assertAcct, assertServiceId, holdAccount, LEDGER_SERVICE, openingAccount, revenueAccount, userAccount } from './accounts.js';
import { assertAmount } from './money.js';
import { addSpendOnly, returnedTo } from './spend-only.js';

export const SERVICE_DEFAULTS = Object.freeze({
  settle_count: 1000,
  settle_amount: 10_000,
  settle_max_age_ms: 24 * 3600_000,
  lease_ttl_ms: 24 * 3600_000,
  withdrawal_grace_ms: 10 * 60_000
});

const SETTINGS = Object.keys(SERVICE_DEFAULTS);

/** The service row, or null. */
export function getService(book, id) {
  return book.row(`SELECT id, name, status, ${SETTINGS.join(', ')}, created_at, updated_at FROM services WHERE id = ?`, id);
}

/** Whether `id` is a registered, active service. */
export function isActiveService(book, id) {
  return book.row('SELECT status FROM services WHERE id = ?', id)?.status === 'active';
}

/** The active service whose key hashes to `keyHash`, or null. */
export function serviceByKeyHash(book, keyHash) {
  return book.row(`SELECT id, name, status, ${SETTINGS.join(', ')} FROM services WHERE key_hash = ? AND status = 'active'`, keyHash);
}

/** Every registered service (without key hashes). */
export function listServices(book) {
  return book.rows(`SELECT id, name, status, ${SETTINGS.join(', ')}, created_at, updated_at FROM services ORDER BY id`);
}

function validateServiceInput({ id, keyHash, status, settings }) {
  assertServiceId(id);
  assert(id !== LEDGER_SERVICE, 400, 'reserved_service', 'That id is the ledger\'s own');
  for (const [field, value] of Object.entries(settings)) {
    assert(SETTINGS.includes(field), 400, 'invalid_setting', `Unknown service setting: ${field}`);
    assert(Number.isSafeInteger(value) && value > 0, 400, 'invalid_setting', `${field} must be a positive integer`);
  }
  assert(status === undefined || status === 'active' || status === 'suspended', 400, 'invalid_status', 'status is active or suspended');
  assert(keyHash === undefined || /^[0-9a-f]{64}$/.test(keyHash), 400, 'invalid_key_hash', 'keyHash must be a SHA-256 hex digest');
}

function updateServiceRow(book, existing, { id, name, keyHash, status, merged, now }) {
  book.exec(
    `UPDATE services SET name = ?, status = ?, ${SETTINGS.map(s => `${s} = ?`).join(', ')}, updated_at = ?${keyHash ? ', key_hash = ?' : ''} WHERE id = ?`,
    name ?? existing.name, status ?? existing.status, ...SETTINGS.map(s => merged[s]), now, ...(keyHash ? [keyHash] : []), id
  );
}

function insertServiceRow(book, { id, name, keyHash, status, merged, now }) {
  assert(typeof name === 'string' && name.length > 0 && name.length <= 80, 400, 'invalid_name', 'A new service needs a name');
  book.exec(
    `INSERT INTO services (id, name, key_hash, status, ${SETTINGS.join(', ')}, created_at, updated_at) VALUES (?, ?, ?, ?, ${SETTINGS.map(() => '?').join(', ')}, ?, ?)`,
    id, name, keyHash ?? null, status ?? 'active', ...SETTINGS.map(s => merged[s]), now, now
  );
}

/**
 * Registers a service or updates its name, settings or key. `keyHash` is the SHA-256 hex digest
 * of its secret key; the key itself is never stored. Creates the service's revenue and opening
 * accounts.
 * @param {import('./book.js').Book} book
 * @param {{ id: string, name?: string, keyHash?: string, status?: 'active'|'suspended', settings?: Partial<typeof SERVICE_DEFAULTS> }} input
 */
export function registerService(book, { id, name, keyHash, status, settings = {} }) {
  validateServiceInput({ id, keyHash, status, settings });
  const now = book.now();
  const existing = getService(book, id);
  const merged = { ...SERVICE_DEFAULTS, ...(existing ?? {}), ...settings };
  if (existing) updateServiceRow(book, existing, { id, name, keyHash, status, merged, now });
  else insertServiceRow(book, { id, name, keyHash, status, merged, now });
  book.createServiceAccounts(id);
  return getService(book, id);
}

/**
 * Pays credit from a service's own revenue to a user's balance or, with `into: 'allowance'`, into
 * their allowance for that service. With `spend_only`, the user can spend it there but never
 * withdraw, move or refund it (T30).
 */
export function serviceCredit(book, principal, { account, amount_microdollars, reason, into, spend_only }) {
  assertAcct(account); assertAmount(amount_microdollars);
  assert(into === undefined || into === 'balance' || into === 'allowance', 400, 'invalid_request', 'into is balance or allowance');
  assert(spend_only === undefined || typeof spend_only === 'boolean', 400, 'invalid_request', 'spend_only is true or false');
  assert(!spend_only || into === 'allowance', 400, 'invalid_request', 'Spend-only credit goes into the allowance');
  book.ensureAccount(userAccount(account));
  const to = into === 'allowance' ? holdAccount(account, principal.id) : userAccount(account);
  if (into === 'allowance') book.ensureAccount(to);
  const posted = book.post({
    kind: 'service_credit', principal, memo: reason, ...(spend_only ? { meta: { spend_only: true } } : {}),
    legs: [{ account: revenueAccount(principal.id), amount: -amount_microdollars }, { account: to, amount: amount_microdollars }]
  });
  if (into === 'allowance') (spend_only ? addSpendOnly : returnedTo)(book, account, principal.id, amount_microdollars);
  return { txn_id: posted.txn_id };
}

/** Posts a migration opening balance from `opening:<service>` into `user:<account>`. */
export function recordOpening(book, principal, { service, account, amount_microdollars, memo, local_ref }) {
  assertServiceId(service); assertAcct(account); assertAmount(amount_microdollars);
  assert(getService(book, service), 404, 'unknown_service', 'No such service');
  book.ensureAccount(userAccount(account));
  const posted = book.post({
    kind: 'opening', principal, memo: memo ?? `opening balance from ${service}`, meta: { local_ref: local_ref ?? null },
    legs: [{ account: openingAccount(service), amount: -amount_microdollars }, { account: userAccount(account), amount: amount_microdollars }]
  });
  return { txn_id: posted.txn_id, balance_microdollars: book.balance(userAccount(account)) };
}
