// The account summary for DBA's joined view (STATUS B5; DBA todo/joined_accounts.md §5.2).
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { grants } from '../../test-utils/dba-issuer.js';

const READ = grants(['tally:account:read']);
let t;
beforeEach(async () => { t = await makeEnv(); });

/** A joined-view service token as DBA cuts it: 5 minutes, account:read only. */
async function joinedView({ acct = 'alice', g = READ, service = 'joined-view', lifetime = 300 } = {}) {
  const { token } = await t.dba.accessToken({ acct, grants: g, service, lifetime });
  return { Authorization: `Bearer ${token}` };
}

describe('GET /v1/dba/summary', () => {
  it('gives the joined-view shape: balance, allowances, what services settled, as of now', async () => {
    const key = await t.registerService('cronly');
    await t.topup('alice', 10_000_000);
    await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 3_000_000 } });
    await t.service(key, 'POST', '/v1/service/leases', { body: { account: 'alice', want_microdollars: 1_000_000 } });
    await t.service(key, 'POST', '/v1/service/settlements', { body: [{ settlement_id: 's1', account: 'alice', amount_microdollars: 250_000 }] });

    const r = await t.user('alice', 'GET', '/v1/dba/summary', { grants: READ });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      site: 'tally.devicebasedauth.org', account: 'alice', handle: null, status: 'active',
      balance_microdollars: 7_000_000, held_microdollars: 2_750_000,
      spent_today_microdollars: 250_000, spent_month_microdollars: 250_000,
      caps: { daily_microdollars: null, monthly_microdollars: null },
      refundable: true, refundable_microdollars: 7_000_000,
      allowances: [{ service: 'cronly', held_microdollars: 2_750_000, leased_microdollars: 750_000 }],
      links: { dashboard: 'https://tally.test/', deposit: 'https://tally.test/?topup=1' },
      as_of: expect.any(String)
    });
  });

  it('answers a new account with zeros, and needs tally:account:read', async () => {
    expect((await t.user('newbie', 'GET', '/v1/dba/summary', { grants: READ })).body).toMatchObject({ balance_microdollars: 0, held_microdollars: 0, allowances: [], refundable: false });
    expect((await t.user('newbie', 'GET', '/v1/dba/summary', { grants: grants(['tally:statement:read']) })).status).toBe(403);
  });

  it('accepts DBA\'s joined-view service token, and only a short, read-only one', async () => {
    await t.topup('alice', 10_000_000);
    const ok = await t.call('GET', '/v1/dba/summary', { headers: await joinedView() });
    expect(ok.status).toBe(200);
    expect(ok.body.balance_microdollars).toBe(10_000_000);
    const refused = async options => (await t.call('GET', '/v1/dba/summary', { headers: await joinedView(options) })).body.code;
    expect(await refused({ lifetime: 600 })).toBe('invalid_credential');
    expect(await refused({ service: 'link-check' })).toBe('invalid_credential');
    expect(await refused({ g: grants(['tally:account:read', 'tally:topup']) })).toBe('invalid_credential');
    // Nowhere else: not the statement, not a top-up.
    expect((await t.call('GET', '/v1/statement', { headers: await joinedView({ g: grants(['tally:account:read', 'tally:statement:read']) }) })).body.code).toBe('invalid_credential');
    expect((await t.call('GET', '/v1/statement', { headers: await joinedView() })).status).toBe(403);
  });

  it('is advertised in discovery, with the service token DBA checks for', async () => {
    const d = (await t.call('GET', '/.well-known/dba-site.json')).body;
    expect(d).toMatchObject({ namespace: 'tally', summary_url: 'https://tally.test/v1/dba/summary', service_tokens: ['joined-view'] });
  });
});
