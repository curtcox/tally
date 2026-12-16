/**
 * First-party services: the only principals with revenue accounts (docs/PLAN.md §4.2). The
 * operator registers them; nothing else creates a `revenue:` account. A service's settlement and
 * lease settings live here and are returned to its client on every sync (docs/DECISIONS.md T8).
 */
import { assert } from './errors.js';
import { assertServiceId, LEDGER_SERVICE } from './accounts.js';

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

/** The active service whose key hashes to `keyHash`, or null. */
export function serviceByKeyHash(book, keyHash) {
  return book.row(`SELECT id, name, status, ${SETTINGS.join(', ')} FROM services WHERE key_hash = ? AND status = 'active'`, keyHash);
}

/** Every registered service (without key hashes). */
export function listServices(book) {
  return book.rows(`SELECT id, name, status, ${SETTINGS.join(', ')}, created_at, updated_at FROM services ORDER BY id`);
}

/**
 * Registers a service or updates its name, settings or key. `keyHash` is the SHA-256 hex digest
 * of its secret key; the key itself is never stored. Creates the service's revenue and opening
 * accounts.
 * @param {import('./book.js').Book} book
 * @param {{ id: string, name?: string, keyHash?: string, status?: 'active'|'suspended', settings?: Partial<typeof SERVICE_DEFAULTS> }} input
 */
export function registerService(book, { id, name, keyHash, status, settings = {} }) {
  assertServiceId(id);
  assert(id !== LEDGER_SERVICE, 400, 'reserved_service', 'That id is the ledger\'s own');
  for (const [field, value] of Object.entries(settings)) {
    assert(SETTINGS.includes(field), 400, 'invalid_setting', `Unknown service setting: ${field}`);
    assert(Number.isSafeInteger(value) && value > 0, 400, 'invalid_setting', `${field} must be a positive integer`);
  }
  assert(status === undefined || status === 'active' || status === 'suspended', 400, 'invalid_status', 'status is active or suspended');
  assert(keyHash === undefined || /^[0-9a-f]{64}$/.test(keyHash), 400, 'invalid_key_hash', 'keyHash must be a SHA-256 hex digest');
  const now = book.now(); const existing = getService(book, id);
  const merged = { ...SERVICE_DEFAULTS, ...(existing ?? {}), ...settings };
  if (existing) {
    book.sql.exec(
      `UPDATE services SET name = ?, status = ?, ${SETTINGS.map(s => `${s} = ?`).join(', ')}, updated_at = ?${keyHash ? ', key_hash = ?' : ''} WHERE id = ?`,
      name ?? existing.name, status ?? existing.status, ...SETTINGS.map(s => merged[s]), now, ...(keyHash ? [keyHash] : []), id
    );
  } else {
    assert(typeof name === 'string' && name.length > 0 && name.length <= 80, 400, 'invalid_name', 'A new service needs a name');
    book.sql.exec(
      `INSERT INTO services (id, name, key_hash, status, ${SETTINGS.join(', ')}, created_at, updated_at) VALUES (?, ?, ?, ?, ${SETTINGS.map(() => '?').join(', ')}, ?, ?)`,
      id, name, keyHash ?? null, status ?? 'active', ...SETTINGS.map(s => merged[s]), now, now
    );
  }
  book.createServiceAccounts(id);
  return getService(book, id);
}
