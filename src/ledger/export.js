/**
 * The operator's export of the whole book (PLAN §5, task B4), in pages. Every page names
 * `as_of_seq`, the last transaction the export covers, and its cursor carries it on, so pages read
 * over many calls make one consistent snapshot while new postings keep arriving:
 *
 * - `balances`: every account (id, type, owner, service) with its balance as of `as_of_seq`, by id.
 *   Summed over all pages they come to zero.
 * - `journal`: every transaction up to `as_of_seq`, oldest first, with its entries. Replaying it
 *   from zero gives the balances.
 *
 * It is read-only and operator-only: it holds every user's account id and balance, so it never
 * goes in git (AGENTS.md).
 */
import { assert } from './errors.js';

export const EXPORT_PAGE = Object.freeze({ balances: { size: 1000, max: 5000 }, journal: { size: 500, max: 2000 } });

/** The newest transaction's seq, or 0 for an empty book. */
export const lastSeq = book => book.row('SELECT COALESCE(MAX(seq), 0) AS seq FROM txns').seq;

/** Cursors are `<as_of_seq>.<position>`; the seq has no dot, so the position may. */
export function readCursor(cursor) {
  if (cursor === null || cursor === undefined || cursor === '') return null;
  const text = String(cursor); const dot = text.indexOf('.');
  const asOf = Number(text.slice(0, dot));
  assert(dot > 0 && Number.isSafeInteger(asOf) && asOf >= 0, 400, 'invalid_cursor', 'Use the next_cursor of the previous page');
  return { asOf, position: text.slice(dot + 1) };
}

function pageSize(part, limit) {
  const { size, max } = EXPORT_PAGE[part];
  if (limit === undefined || limit === null) return size;
  assert(Number.isSafeInteger(limit) && limit > 0, 400, 'invalid_limit', 'limit must be a positive integer');
  return Math.min(limit, max);
}

function resolveAsOf(book, at, asOfSeq) {
  const asOf = at ? at.asOf : asOfSeq ?? lastSeq(book);
  assert(Number.isSafeInteger(asOf) && asOf >= 0, 400, 'invalid_as_of', 'as_of_seq must be a transaction seq');
  return Math.min(asOf, lastSeq(book));
}

/**
 * One page of the export.
 * @param {import('./book.js').Book} book
 * @param {{ part: 'balances'|'journal', cursor?: string|null, limit?: number, as_of_seq?: number }} options
 */
export function exportBook(book, { part, cursor = null, limit, as_of_seq } = {}) {
  assert(part === 'balances' || part === 'journal', 400, 'invalid_part', 'part is balances or journal');
  const size = pageSize(part, limit);
  const at = readCursor(cursor);
  const asOf = resolveAsOf(book, at, as_of_seq);
  return part === 'balances' ? balancesPage(book, asOf, at?.position ?? '', size) : journalPage(book, asOf, at ? Number(at.position) : 0, size);
}

function balancesPage(book, asOf, after, size) {
  const rows = book.rows(
    `SELECT a.id, a.type, a.owner, a.service,
            COALESCE((SELECT balance_after FROM entries e WHERE e.account_id = a.id AND e.seq <= ? ORDER BY e.seq DESC LIMIT 1), 0) AS balance
       FROM accounts a WHERE a.id > ? ORDER BY a.id LIMIT ?`, asOf, after, size + 1);
  const page = rows.slice(0, size);
  return {
    part: 'balances', as_of_seq: asOf,
    accounts: page.map(r => ({ id: r.id, type: r.type, owner: r.owner, service: r.service, balance_microdollars: r.balance })),
    next_cursor: rows.length > size ? `${asOf}.${page[page.length - 1].id}` : null
  };
}

function journalPage(book, asOf, after, size) {
  assert(Number.isSafeInteger(after) && after >= 0, 400, 'invalid_cursor', 'Use the next_cursor of the previous page');
  const txns = book.rows('SELECT seq, id, kind, principal, reverses, memo, meta, created_at FROM txns WHERE seq > ? AND seq <= ? ORDER BY seq LIMIT ?', after, asOf, size + 1);
  const page = txns.slice(0, size);
  const entries = new Map(page.map(t => [t.seq, []]));
  if (page.length) {
    for (const e of book.rows('SELECT seq, account_id, amount, balance_after FROM entries WHERE seq >= ? AND seq <= ? ORDER BY seq, account_id', page[0].seq, page[page.length - 1].seq)) {
      entries.get(e.seq)?.push({ account: e.account_id, amount_microdollars: e.amount, balance_after_microdollars: e.balance_after });
    }
  }
  return {
    part: 'journal', as_of_seq: asOf,
    txns: page.map(t => ({
      seq: t.seq, id: t.id, kind: t.kind, principal: t.principal, reverses: t.reverses, memo: t.memo,
      meta: t.meta ? JSON.parse(t.meta) : null, created_at: new Date(t.created_at).toISOString(), entries: entries.get(t.seq)
    })),
    next_cursor: txns.length > size ? `${asOf}.${page[page.length - 1].seq}` : null
  };
}
