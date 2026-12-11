// GET /v1/export over HTTP (STATUS B9): access, paging and limits.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { grants } from '../../test-utils/dba-issuer.js';

let t;
beforeEach(async () => { t = await makeEnv(); await t.topup('alice', 10_000_000); await t.topup('alice', 5_000_000); await t.topup('bob', 7_000_000); });

describe('GET /v1/export', () => {
  it('gives callers their own account, page by page', async () => {
    const first = await t.user('alice', 'GET', '/v1/export?limit=1');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ format: 'tally-user-export', account: 'alice', state: { balance_microdollars: 15_000_000 } });
    const next = await t.user('alice', 'GET', `/v1/export?limit=1&cursor=${first.body.next_cursor}`);
    expect(next.body.next_cursor).toBeNull();
    expect([...first.body.history, ...next.body.history].map(x => x.entries[0].balance_after_microdollars)).toEqual([10_000_000, 15_000_000]);
  });

  it('cannot be pointed at someone else, even with their cursor', async () => {
    const alice = await t.user('alice', 'GET', '/v1/export?limit=1');
    const bob = await t.user('bob', 'GET', `/v1/export?account=alice&cursor=${alice.body.next_cursor}`);
    expect(bob.body.account).toBe('bob');
    expect(JSON.stringify(bob.body)).not.toContain('alice');
  });

  it('needs a user with tally:statement:read, and a sane limit', async () => {
    expect((await t.call('GET', '/v1/export')).status).toBe(401);
    expect((await t.user('alice', 'GET', '/v1/export', { grants: grants(['tally:topup']) })).status).toBe(403);
    expect((await t.user('alice', 'GET', '/v1/export?limit=lots')).body.code).toBe('invalid_limit');
    expect((await t.user('alice', 'GET', '/v1/export?limit=-1')).body.code).toBe('invalid_limit');
  });
});
