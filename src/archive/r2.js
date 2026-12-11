/**
 * The Worker's side of the monthly archive (STATUS B2, T20): a copy of each closed month in R2,
 * chained by SHA-256 (src/ledger/archive.js). A daily cron run writes the months that are due.
 * The operator lists the chain and checks every file against it (`GET /v1/admin/archives`).
 *
 * A file is NDJSON: a header line, then one line per transaction in the operator export's journal
 * format. The header is
 * `{ format, month, first_seq, last_seq, txn_count, prev_sha256 }`. It holds account ids, so the
 * bucket is private, like the export.
 */
import { ledger } from '../ledger-client.js';
import { LedgerError } from '../ledger/errors.js';

/** The daily archive run's schedule; it must match wrangler.toml. */
export const ARCHIVE_CRON = '17 3 * * *';
export const ARCHIVE_FORMAT = 'tally-archive/1';
const ARCHIVE = Object.freeze({ type: 'system', id: 'archive' });
/** Months written per run at most, so a backlog catches up over a few days without a long run. */
const MONTHS_PER_RUN = 3;

async function sha256Hex(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The file for one due month, built from the book's pages. */
async function buildFile(env, next) {
  const lines = [JSON.stringify({ format: ARCHIVE_FORMAT, month: next.month, first_seq: next.first_seq, last_seq: next.last_seq, txn_count: next.txn_count, prev_sha256: next.prev_sha256 })];
  let after = next.first_seq - 1;
  while (after < next.last_seq) {
    const page = await ledger(env, 'archive_page', { principal: ARCHIVE, last_seq: next.last_seq, after });
    if (!page.txns.length) break;
    for (const txn of page.txns) lines.push(JSON.stringify(txn));
    after = page.txns[page.txns.length - 1].seq;
  }
  if (lines.length - 1 !== next.txn_count) throw new LedgerError(500, 'archive_incomplete', 'The month read back with a different number of transactions');
  return new TextEncoder().encode(`${lines.join('\n')}\n`);
}

/** One archive run: writes up to MONTHS_PER_RUN due months. Returns what it wrote. */
export async function runArchive(env) {
  if (!env.ARCHIVE) return { skipped: 'no_bucket' };
  const written = [];
  for (let i = 0; i < MONTHS_PER_RUN; i++) {
    const { next } = await ledger(env, 'archive_next', { principal: ARCHIVE });
    if (!next) break;
    const body = await buildFile(env, next);
    const sha256 = await sha256Hex(body);
    const key = `journal/${next.month}.ndjson`;
    await env.ARCHIVE.put(key, body, {
      httpMetadata: { contentType: 'application/x-ndjson' },
      customMetadata: { sha256, prev_sha256: next.prev_sha256 ?? '', first_seq: String(next.first_seq), last_seq: String(next.last_seq) }
    });
    await ledger(env, 'archive_record', { principal: ARCHIVE, ...next, sha256, bytes: body.byteLength, key });
    written.push({ month: next.month, txn_count: next.txn_count, sha256 });
  }
  return { written };
}

/**
 * The chain as recorded, and with `verify` each file read back from R2: its hash must match the
 * record, its header must name the previous file's hash and its seq range, and the ranges must
 * follow on with no gap.
 */
export async function archiveReport(env, principal, verify) {
  const { archives } = await ledger(env, 'archives', { principal });
  if (!verify) return { archives };
  const problems = []; let prev = null; let lastSeq = 0;
  for (const a of archives) {
    if (a.prev_sha256 !== prev || a.first_seq !== lastSeq + 1) problems.push({ month: a.month, problem: 'chain_broken' });
    const object = env.ARCHIVE ? await env.ARCHIVE.get(a.key) : null;
    if (!object) problems.push({ month: a.month, problem: 'missing' });
    else {
      const body = new Uint8Array(await object.arrayBuffer());
      const header = JSON.parse(new TextDecoder().decode(body).split('\n', 1)[0] || '{}');
      if (await sha256Hex(body) !== a.sha256) problems.push({ month: a.month, problem: 'hash_mismatch' });
      else if (header.prev_sha256 !== a.prev_sha256 || header.first_seq !== a.first_seq || header.last_seq !== a.last_seq) problems.push({ month: a.month, problem: 'header_mismatch' });
    }
    prev = a.sha256; lastSeq = a.last_seq;
  }
  return { archives, verified: true, ok: problems.length === 0, problems };
}
