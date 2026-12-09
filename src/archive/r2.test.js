// Monthly archive files in R2, chained by SHA-256 (STATUS B2, T20). A copy: the book keeps every row.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { fakeR2 } from '../../test-utils/fake-r2.js';
import { ARCHIVE_FORMAT, runArchive } from './r2.js';
import { ARCHIVE_CRON } from '../index.js';
import { readFileSync } from 'node:fs';

const ARCHIVE = { type: 'system', id: 'archive' };
let t;
beforeEach(async () => { t = await makeEnv({ ARCHIVE: fakeR2() }); });

const at = iso => { const ms = Date.parse(iso); t.ledger.now = () => ms; };
const file = key => {
  const lines = new TextDecoder().decode(t.env.ARCHIVE.objects.get(key).bytes).trim().split('\n').map(l => JSON.parse(l));
  return { header: lines[0], txns: lines.slice(1) };
};

/** Top-ups (each with its processing fee: two transactions) in January and February 2026, then March. */
async function threeMonths() {
  at('2026-01-10T12:00:00Z'); await t.topup('alice', 10_000_000); await t.topup('bob', 5_000_000);
  at('2026-02-05T12:00:00Z'); await t.topup('alice', 7_000_000);
  at('2026-03-15T12:00:00Z'); await t.topup('carol', 6_000_000);
}

describe('monthly archive', () => {
  it('writes each closed month once, in order, each file naming the hash of the one before', async () => {
    await threeMonths();
    const run = await runArchive(t.env);
    expect(run.written.map(w => [w.month, w.txn_count])).toEqual([['2026-01', 4], ['2026-02', 2]]);
    const jan = file('journal/2026-01.ndjson'); const feb = file('journal/2026-02.ndjson');
    expect(jan.header).toEqual({ format: ARCHIVE_FORMAT, month: '2026-01', first_seq: 1, last_seq: jan.txns[3].seq, txn_count: 4, prev_sha256: null });
    expect(jan.txns[0]).toMatchObject({ kind: 'topup', entries: expect.arrayContaining([expect.objectContaining({ account: 'user:alice', amount_microdollars: 10_000_000 })]) });
    expect(feb.header).toMatchObject({ first_seq: jan.header.last_seq + 1, prev_sha256: run.written[0].sha256 });
    // March is still open; a second run writes nothing. The book keeps every row.
    expect(t.env.ARCHIVE.objects.has('journal/2026-03.ndjson')).toBe(false);
    expect(await runArchive(t.env)).toEqual({ written: [] });
    expect((await t.operator('GET', '/v1/admin/export?part=journal')).body.txns).toHaveLength(8);

    const report = await t.operator('GET', '/v1/admin/archives?verify=1');
    expect(report.body).toMatchObject({ verified: true, ok: true, problems: [] });
    expect(report.body.archives.map(a => a.month)).toEqual(['2026-01', '2026-02']);
    expect((await t.user('alice', 'GET', '/v1/admin/archives')).status).toBe(403);
  });

  it('waits an hour after a month closes', async () => {
    at('2026-01-31T23:59:00Z'); await t.topup('alice', 10_000_000);
    at('2026-02-01T00:59:59Z');
    expect(await runArchive(t.env)).toEqual({ written: [] });
    at('2026-02-01T01:00:00Z');
    expect((await runArchive(t.env)).written).toHaveLength(1);
  });

  it('catches up at most three months a run', async () => {
    for (const m of ['01', '02', '03', '04', '05']) { at(`2026-${m}-10T00:00:00Z`); await t.topup('alice', 5_000_000); }
    at('2026-06-10T00:00:00Z');
    expect((await runArchive(t.env)).written.map(w => w.month)).toEqual(['2026-01', '2026-02', '2026-03']);
    expect((await runArchive(t.env)).written.map(w => w.month)).toEqual(['2026-04', '2026-05']);
  });

  it('verify finds a changed, missing or out-of-chain file', async () => {
    await threeMonths(); await runArchive(t.env);
    const jan = t.env.ARCHIVE.objects.get('journal/2026-01.ndjson');
    jan.bytes = new TextEncoder().encode(new TextDecoder().decode(jan.bytes).replace('10000000', '90000000'));
    t.env.ARCHIVE.objects.delete('journal/2026-02.ndjson');
    expect((await t.operator('GET', '/v1/admin/archives?verify=1')).body).toMatchObject({
      ok: false, problems: [{ month: '2026-01', problem: 'hash_mismatch' }, { month: '2026-02', problem: 'missing' }]
    });
  });

  it('the chain records only the next link, and its rows are append-only', async () => {
    await threeMonths();
    const { next } = t.ledger.call('archive_next', { principal: ARCHIVE });
    const link = { ...next, sha256: 'a'.repeat(64), bytes: 10, key: 'journal/x' };
    expect(() => t.ledger.call('archive_record', { principal: ARCHIVE, ...link, prev_sha256: 'b'.repeat(64) })).toThrow(/next link/);
    expect(() => t.ledger.call('archive_record', { principal: { type: 'user', id: 'alice' }, ...link })).toThrow(/payment processor|forbidden|Only/);
    t.ledger.call('archive_record', { principal: ARCHIVE, ...link });
    expect(t.ledger.call('archive_record', { principal: ARCHIVE, ...link })).toMatchObject({ duplicate: true });
    expect(() => t.ledger.book.sql.exec("UPDATE archives SET sha256 = 'x'")).toThrow(/append-only/);
    expect(() => t.ledger.book.sql.exec('DELETE FROM archives')).toThrow(/append-only/);
  });

  it('does nothing without a bucket or before the first closed month; the cron matches wrangler.toml', async () => {
    expect(await runArchive({ ...t.env, ARCHIVE: undefined })).toEqual({ skipped: 'no_bucket' });
    expect(await runArchive(t.env)).toEqual({ written: [] });
    expect(readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8')).toContain(`"${ARCHIVE_CRON}"`);
  });
});
