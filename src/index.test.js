import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import * as entry from './index.js';
import { API_ROUTES, matchRoute } from './index.js';
import { ACCESS } from './auth/principal.js';
import { makeEnv, OPERATOR_KEY } from '../test-utils/env.js';
import { grants } from '../test-utils/dba-issuer.js';

let t;
beforeEach(async () => { t = await makeEnv(); });

describe('routes', () => {
  it('every route declares a known access, and USER routes their DBA action', () => {
    for (const route of API_ROUTES) {
      expect(Object.values(ACCESS), `${route.method} ${route.path}`).toContain(route.access);
      if (route.access === ACCESS.USER) expect(route.action, route.path).toMatch(/^tally:/);
      expect(typeof route.handler).toBe('function');
    }
  });

  it('no handler in src/api is reachable without a route entry', () => {
    const declared = new Set(API_ROUTES.map(r => r.handler));
    const dir = new URL('./api/', import.meta.url).pathname;
    for (const file of readdirSync(dir).filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))) {
      const source = readFileSync(join(dir, file), 'utf8');
      for (const [, name] of source.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)) {
        if (['VERSION'].includes(name)) continue;
        expect([...declared].some(h => h.name === name), `${file}: ${name} has no route`).toBe(true);
      }
    }
  });

  it('the entry module exports only functions and objects, or workerd will not start', () => {
    for (const [name, value] of Object.entries(entry)) expect(['function', 'object'], name).toContain(typeof value);
  });

  it('matches paths, prefers literal segments, and answers 404 and 405', async () => {
    expect(matchRoute('POST', '/v1/allowances/move').route.handler.name).toBe('move');
    expect(matchRoute('POST', '/v1/allowances/cronly').params).toEqual({ service: 'cronly' });
    expect(matchRoute('DELETE', '/v1/statement').allowed).toEqual(['GET']);
    expect((await t.call('GET', '/v1/nope')).status).toBe(404);
    expect((await t.call('DELETE', '/v1/statement')).status).toBe(405);
  });

  it('serves its discovery document and page config, with nothing secret', async () => {
    const site = await t.call('GET', '/.well-known/dba-site.json');
    expect(site.body).toMatchObject({ name: 'tally.devicebasedauth.org', namespace: 'tally', deposit_url: 'https://tally.test/?topup=1', mcp_url: 'https://tally.test/mcp' });
    const config = await t.call('GET', '/v1/config');
    expect(config.body).toEqual({ dba_issuer: t.env.DBA_ISSUER, audience: 'tally.devicebasedauth.org', local: false, topups_open: true, build: '0.1.0', problem_reports: null });
    expect(JSON.stringify([site.body, config.body])).not.toMatch(/sk_test|whsec|operator-key/);
  });

  it('health is public; deep health is for the operator', async () => {
    expect((await t.call('GET', '/health')).body).toMatchObject({ ok: true, version: expect.any(String) });
    expect((await t.call('GET', '/health?deep=1')).status).toBe(401);
    const deep = await t.operator('GET', '/health?deep=1');
    expect(deep.status).toBe(200);
    expect(deep.body.books.ok).toBe(true);
  });
});

describe('users (DBA)', () => {
  it('reads their own statement with a device credential', async () => {
    const r = await t.user('alice', 'GET', '/v1/statement');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ account: 'alice', balance_microdollars: 0, holds: [] });
  });

  it('accepts bearer access tokens for tally\'s audience', async () => {
    const { token } = await t.dba.accessToken({ acct: 'alice' });
    expect((await t.call('GET', '/v1/statement', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it('refuses no credential, other schemes, revoked credentials, other audiences and service tokens', async () => {
    expect((await t.call('GET', '/v1/statement')).status).toBe(401);
    expect((await t.call('GET', '/v1/statement', { headers: { Authorization: 'LocalDev alice' } })).status).toBe(401);
    const device = await t.dba.device({ acct: 'alice' });
    t.dba.revoke(device.payload);
    expect((await t.call('GET', '/v1/statement', { headers: await device.headers('GET', 'https://tally.test/v1/statement') })).body.code).toBe('revoked');
    const other = await t.dba.device({ acct: 'alice', aud: ['cronly.org'] });
    expect((await t.call('GET', '/v1/statement', { headers: await other.headers('GET', 'https://tally.test/v1/statement') })).status).toBe(401);
    const { token } = await t.dba.accessToken({ acct: 'alice', service: 'joined-view' });
    expect((await t.call('GET', '/v1/statement', { headers: { Authorization: `Bearer ${token}` } })).status).toBe(403);
  });

  it('each route needs its own action', async () => {
    const readOnly = grants(['tally:statement:read']);
    expect((await t.user('alice', 'GET', '/v1/statement', { grants: readOnly })).status).toBe(200);
    const r = await t.user('alice', 'POST', '/v1/transfers', { grants: readOnly, body: { to: 'bob', amount_microdollars: 1_000_000 } });
    expect(r).toMatchObject({ status: 403, body: { code: 'forbidden', action: 'tally:transfer:write' } });
  });

  it('a DPoP proof works once', async () => {
    const headers = await t.as('alice', 'GET', '/v1/statement');
    expect((await t.call('GET', '/v1/statement', { headers })).status).toBe(200);
    expect((await t.call('GET', '/v1/statement', { headers })).status).toBe(401);
  });
});

describe('idempotency at the edge', () => {
  it('writes need an Idempotency-Key; replays return the stored answer; a changed body gets 409', async () => {
    await t.topup('alice');
    const body = { amount_microdollars: 1_000_000 };
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body, key: null })).body.code).toBe('idempotency_key_required');
    await t.registerService('cronly');
    const first = await t.user('alice', 'POST', '/v1/allowances/cronly', { body, key: 'a1' });
    expect(first.status).toBe(200);
    const again = await t.user('alice', 'POST', '/v1/allowances/cronly', { body, key: 'a1' });
    expect(again.body).toEqual({ ...first.body, replayed: true });
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 2 }, key: 'a1' })).status).toBe(409);
    expect((await t.user('alice', 'GET', '/v1/statement')).body.balance_microdollars).toBe(9_000_000);
  });

  it('keys are per principal: the same key from another user is a different request', async () => {
    await t.registerService('cronly');
    await t.topup('alice'); await t.topup('bob');
    const body = { amount_microdollars: 1_000_000 };
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body, key: 'same' })).status).toBe(200);
    expect((await t.user('bob', 'POST', '/v1/allowances/cronly', { body, key: 'same' })).body.replayed).toBeUndefined();
  });

  it('a balance refusal is 402 with what is needed and where to top up', async () => {
    await t.registerService('cronly');
    const r = await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 5 } });
    expect(r).toMatchObject({ status: 402, body: { code: 'insufficient_funds', required_microdollars: 5, topup_url: 'https://tally.test/?topup=1' } });
  });

  it('refuses malformed bodies', async () => {
    expect((await t.user('alice', 'POST', '/v1/transfers', { body: '{nope' })).body.code).toBe('invalid_json');
    expect((await t.user('alice', 'POST', '/v1/transfers', { body: '[1]' })).status).toBe(400);
  });
});

describe('services (keys)', () => {
  let key;
  beforeEach(async () => {
    key = await t.registerService('cronly');
    await t.topup('alice');
    await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 2_000_000 } });
  });

  it('a key is shown once and only its hash is stored', async () => {
    expect(key).toMatch(/^tly_cronly_[0-9a-f]{64}$/);
    const stored = t.ledger.book.row('SELECT key_hash FROM services WHERE id = ?', 'cronly').key_hash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify((await t.operator('GET', '/v1/admin/services')).body)).not.toContain(key.slice(11));
  });

  it('leases, settles a batch and reads lease state', async () => {
    expect((await t.service(key, 'POST', '/v1/service/leases', { body: { account: 'alice', want_microdollars: 1_000_000 } })).body.leased_microdollars).toBe(1_000_000);
    const r = await t.service(key, 'POST', '/v1/service/settlements', { body: { items: [{ settlement_id: 's1', account: 'alice', amount_microdollars: 300_000 }, { settlement_id: 's2', account: 'nobody', amount_microdollars: 1 }] } });
    expect(r.status).toBe(200);
    expect(r.body.results[0].accepted_microdollars).toBe(300_000);
    expect(r.body.results[1].accepted_microdollars ?? 0).toBe(0);
    expect((await t.service(key, 'GET', '/v1/service/accounts/alice')).body).toMatchObject({ held_microdollars: 1_700_000, leased_microdollars: 700_000 });
  });

  it('refuses bad, rotated and other services\' keys; a key cannot reach user or operator routes', async () => {
    expect((await t.service('tly_cronly_' + '0'.repeat(64), 'GET', '/v1/service/accounts/alice')).status).toBe(401);
    const hashbin = await t.registerService('hashbin');
    // hashbin's key can only see hashbin's holds.
    expect((await t.service(hashbin, 'GET', '/v1/service/accounts/alice')).body.held_microdollars).toBe(0);
    const forged = hashbin.replace('tly_hashbin_', 'tly_cronly_');
    expect((await t.service(forged, 'GET', '/v1/service/accounts/alice')).status).toBe(401);
    expect((await t.service(key, 'GET', '/v1/statement')).status).toBe(401);
    expect((await t.service(key, 'GET', '/v1/admin/books')).status).toBe(401);
    const rotated = await t.operator('POST', '/v1/admin/services', { body: { id: 'cronly', rotate_key: true } });
    expect((await t.service(key, 'GET', '/v1/service/accounts/alice')).status).toBe(401);
    expect((await t.service(rotated.body.service_key, 'GET', '/v1/service/accounts/alice')).status).toBe(200);
  });

  it('a suspended service is refused', async () => {
    await t.operator('POST', '/v1/admin/services', { body: { id: 'cronly', status: 'suspended' } });
    expect((await t.service(key, 'GET', '/v1/service/accounts/alice')).status).toBe(401);
  });

  it('credits a user from its own revenue only', async () => {
    await t.service(key, 'POST', '/v1/service/leases', { body: { account: 'alice', want_microdollars: 1_000_000 } });
    await t.service(key, 'POST', '/v1/service/settlements', { body: { items: [{ settlement_id: 's1', account: 'alice', amount_microdollars: 500_000 }] } });
    expect((await t.service(key, 'POST', '/v1/service/credits', { body: { account: 'alice', amount_microdollars: 200_000, reason: 'outage' } })).status).toBe(200);
    expect((await t.service(key, 'POST', '/v1/service/credits', { body: { account: 'alice', amount_microdollars: 400_000 } })).status).toBe(402);
  });

  it('credits into the user\'s allowance for this service with into: allowance', async () => {
    await t.service(key, 'POST', '/v1/service/leases', { body: { account: 'alice', want_microdollars: 1_000_000 } });
    await t.service(key, 'POST', '/v1/service/settlements', { body: { items: [{ settlement_id: 's1', account: 'alice', amount_microdollars: 500_000 }] } });
    const before = (await t.service(key, 'GET', '/v1/service/accounts/bob')).body.held_microdollars;
    expect((await t.service(key, 'POST', '/v1/service/credits', { body: { account: 'bob', amount_microdollars: 300_000, reason: 'invite', into: 'allowance' } })).status).toBe(200);
    expect((await t.service(key, 'GET', '/v1/service/accounts/bob')).body.held_microdollars).toBe(before + 300_000);
    expect((await t.service(key, 'POST', '/v1/service/credits', { body: { account: 'bob', amount_microdollars: 1, into: 'elsewhere' } })).status).toBe(400);
  });
});

describe('operator', () => {
  it('needs the owner\'s credential and the operator key', async () => {
    expect((await t.user('owner', 'GET', '/v1/admin/books')).status).toBe(403);
    expect((await t.user('mallory', 'GET', '/v1/admin/books', { headers: { 'X-Operator-Key': OPERATOR_KEY } })).status).toBe(403);
    expect((await t.user('owner', 'GET', '/v1/admin/export?part=balances')).status).toBe(403);
    const page = await t.operator('GET', '/v1/admin/export?part=balances&limit=2');
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ part: 'balances', as_of_seq: expect.any(Number), accounts: expect.any(Array) });
    expect((await t.operator('GET', '/v1/admin/export?part=journal&limit=abc')).body.code).toBe('invalid_limit');
    expect((await t.user('owner', 'GET', '/v1/admin/books', { headers: { 'X-Operator-Key': 'wrong' } })).status).toBe(403);
    expect((await t.user('owner', 'GET', '/v1/admin/books', { grants: grants(['tally:statement:read']), headers: { 'X-Operator-Key': OPERATOR_KEY } })).status).toBe(403);
    expect((await t.operator('GET', '/v1/admin/books')).status).toBe(200);
  });

  it('needs a recent sign-in: a confirmation from the last 15 minutes that someone answered (B6)', async () => {
    const books = options => t.operator('GET', '/v1/admin/books', options);
    expect((await books({ confirmation: { ago: 60 } })).status).toBe(200);
    expect((await books({ confirmation: { ago: 890 } })).status).toBe(200);
    for (const confirmation of [false, { ago: 1000 }, { by_timeout: true }, { ago: -600 }]) {
      const r = await books({ confirmation });
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ code: 'recent_sign_in_required', max_age_s: 900 });
    }
    // A confirmation for another audience, or another credential, does not verify at all.
    expect((await books({ confirmation: { aud: ['hashbin.org'] } })).body.code).toBe('confirmation_wrong_audience');
    const other = await t.dba.device({ acct: 'owner' });
    expect((await books({ headers: { 'DBA-Confirmation': await other.confirmation() } })).body.code).toBe('confirmation_wrong_credential');
    // A bearer access token cannot carry one, so it never reaches operator routes.
    const token = (await t.dba.accessToken({ acct: 'owner' })).token;
    expect((await t.call('GET', '/v1/admin/books', { headers: { Authorization: `Bearer ${token}`, 'X-Operator-Key': OPERATOR_KEY } })).body.code).toBe('recent_sign_in_required');
    // The window is a setting.
    t.env.OPERATOR_RECENT_SECONDS = '300';
    expect((await books({ confirmation: { ago: 400 } })).body.code).toBe('recent_sign_in_required');
  });

  it('is closed when the operator key is missing or short', async () => {
    t.env.OPERATOR_KEY = 'short';
    expect((await t.operator('GET', '/v1/admin/books')).status).toBe(503);
  });

  it('posts opening balances and reversals', async () => {
    await t.registerService('cronly');
    const opened = await t.operator('POST', '/v1/admin/opening', { body: { service: 'cronly', account: 'alice', amount_microdollars: 4_000_000 } });
    expect(opened.body.balance_microdollars).toBe(4_000_000);
    const reversed = await t.operator('POST', '/v1/admin/reversals', { body: { txn_id: opened.body.txn_id } });
    expect(reversed.status).toBe(200);
    expect((await t.user('alice', 'GET', '/v1/statement')).body.balance_microdollars).toBe(0);
    expect((await t.operator('GET', `/v1/admin/txns/${reversed.body.txn_id}`)).body.kind).toBe('reversal');
  });
});

describe('local mode', () => {
  it('LocalDev and LocalService work only when ENVIRONMENT=local, as does the dev top-up', async () => {
    expect((await t.call('POST', '/v1/dev/topups', { body: { credit_microdollars: 5 }, headers: { Authorization: 'LocalDev alice' } })).status).toBe(404);
    t.env.ENVIRONMENT = 'local';
    expect((await t.call('POST', '/v1/dev/topups', { body: { credit_microdollars: 5_000_000 }, headers: { Authorization: 'LocalDev alice' } })).status).toBe(200);
    expect((await t.call('GET', '/v1/statement', { headers: { Authorization: 'LocalDev alice' } })).body.balance_microdollars).toBe(5_000_000);
    await t.registerService('cronly');
    expect((await t.call('POST', '/v1/service/leases', { body: { account: 'alice' }, headers: { Authorization: 'LocalService cronly' } })).status).toBe(200);
  });
});
