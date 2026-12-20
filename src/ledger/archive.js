/**
 * Monthly archive files in R2 (task B2, T20). This is a copy only: nothing is deleted from the
 * book, and the append-only rules stay absolute. Each closed month (UTC) becomes one file holding
 * its transactions in the journal format of the operator export (export.js), oldest first. The
 * files cover contiguous seq ranges, and each names the SHA-256 of the one before, so the chain
 * shows a file was changed or left out. The chain's head is kept here, in `archives`.
 *
 * The Worker hashes and uploads (src/archive/r2.js); these functions only choose the range and
 * record the result, synchronously.
 */
import { assert } from './errors.js';
import { exportBook } from './export.js';

/** A month is archived once it has been closed this long, so a late clock cannot add to it. */
export const ARCHIVE_GRACE_MS = 3_600_000;
export const ARCHIVE_PAGE = 2000;

/** `YYYY-MM` of a time (ms), and the start of the next month. */
function monthOf(ms) {
  const d = new Date(ms);
  return { month: d.toISOString().slice(0, 7), end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

/** The chain's head: the last file recorded, or the start. */
export function archiveHead(book) {
  return book.row('SELECT month, last_seq, sha256 FROM archives ORDER BY last_seq DESC LIMIT 1') ?? { month: null, last_seq: 0, sha256: null };
}

/**
 * The next month to archive: the month of the oldest transaction not yet archived, once it is
 * closed. Its range runs from there to the last transaction posted before the month ended.
 * Returns null when there is nothing closed to archive.
 */
export function nextArchive(book) {
  const head = archiveHead(book);
  const first = book.row('SELECT seq, created_at FROM txns WHERE seq > ? ORDER BY seq LIMIT 1', head.last_seq);
  if (!first) return null;
  const { month, end } = monthOf(first.created_at);
  if (book.now() < end + ARCHIVE_GRACE_MS) return null;
  const last = book.row('SELECT MAX(seq) AS seq, COUNT(*) AS n FROM txns WHERE seq > ? AND created_at < ?', head.last_seq, end);
  return { month, first_seq: head.last_seq + 1, last_seq: last.seq, txn_count: last.n, prev_sha256: head.sha256 };
}

/** One page of a month's transactions after seq `after`, in the export's journal format. */
export function archivePage(book, { last_seq, after }) {
  assert(Number.isSafeInteger(last_seq) && Number.isSafeInteger(after) && after >= 0 && after < last_seq, 400, 'invalid_range', 'Not an archive range');
  return exportBook(book, { part: 'journal', cursor: `${last_seq}.${after}`, limit: ARCHIVE_PAGE });
}

function matchesNextArchive(next, { month, first_seq, last_seq, txn_count, prev_sha256 }) {
  return Boolean(next) && next.month === month && next.first_seq === first_seq &&
    next.last_seq === last_seq && next.txn_count === txn_count && next.prev_sha256 === prev_sha256;
}

function isDuplicateHead(head, month, last_seq, sha256) {
  return head.month === month && head.last_seq === last_seq && head.sha256 === sha256;
}

/**
 * Records an uploaded file. It must be the next link: the range `nextArchive` gives now, and
 * `prev_sha256` must be the head's hash. A repeat of the head itself is a duplicate.
 */
export function recordArchive(book, { month, first_seq, last_seq, txn_count, prev_sha256 = null, sha256, bytes, key }) {
  assert(typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256), 400, 'invalid_archive', 'sha256 must be a hex SHA-256');
  if (isDuplicateHead(archiveHead(book), month, last_seq, sha256)) return { duplicate: true, month, sha256 };
  assert(matchesNextArchive(nextArchive(book), { month, first_seq, last_seq, txn_count, prev_sha256 }),
    409, 'archive_out_of_order', 'That file is not the next link in the archive chain');
  assert(Number.isSafeInteger(bytes) && bytes > 0 && typeof key === 'string' && key.length > 0, 400, 'invalid_archive', 'bytes and key are required');
  book.exec('INSERT INTO archives (month, first_seq, last_seq, txn_count, prev_sha256, sha256, bytes, key, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    month, first_seq, last_seq, txn_count, prev_sha256, sha256, bytes, key, book.now());
  return { duplicate: false, month, sha256 };
}

/** Every recorded file, oldest first. */
export function listArchives(book) {
  return book.rows('SELECT month, first_seq, last_seq, txn_count, prev_sha256, sha256, bytes, key, archived_at FROM archives ORDER BY last_seq')
    .map(r => ({ ...r, archived_at: new Date(r.archived_at).toISOString() }));
}
