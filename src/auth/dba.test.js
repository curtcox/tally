import { describe, expect, it } from 'vitest';
import { issuerFetch } from './dba.js';
import { makeEnv } from '../../test-utils/env.js';

describe('same-zone DBA issuer', () => {
  it('authenticates a signed device through the service binding and enforces its grants', async () => {
    const t = await makeEnv();
    const calls = [];
    delete t.env.DBA_FETCH;
    t.env.DBA = { fetch: (input, init) => { calls.push(String(input)); return t.dba.fetch(input, init); } };
    expect((await t.user('alice', 'GET', '/v1/statement')).status).toBe(200);
    expect(calls).toContain(`${t.dba.issuer}/.well-known/jwks.json`);
    expect(calls).toContain(`${t.dba.issuer}/api/v1/audiences/tally.devicebasedauth.org`);
    const denied = await t.user('alice', 'POST', '/v1/topups', {
      grants: [{ actions: ['tally:statement:read'] }], body: { credit_microdollars: 5_000_000 }
    });
    expect(denied.status).toBe(403);
  });

  it('keeps other origins on HTTPS and preserves timeout signals', async () => {
    const calls = [];
    const env = {
      DBA: { fetch: () => { throw new Error('External URL reached issuer binding'); } },
      DBA_FETCH: (input, init) => { calls.push({ input, init }); return Response.json({}); }
    };
    const signal = new AbortController().signal;
    await issuerFetch(env, 'https://devicebasedauth.org')('https://status.devicebasedauth.org/lists/1', { signal });
    expect(calls[0].input).toBe('https://status.devicebasedauth.org/lists/1');
    expect(calls[0].init.signal).toBe(signal);
  });
});
