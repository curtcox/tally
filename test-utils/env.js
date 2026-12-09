/**
 * A Worker environment for tests: a `LEDGER` namespace whose one object is a real LedgerDO on
 * node:sqlite, a fake Stripe, a fake DBA issuer and the configuration a deployment would have.
 * `call(method, path, { body, headers, key })` sends a request through the Worker.
 */
import worker from '../src/index.js';
import { LedgerDO } from '../src/durable-objects/ledger-do.js';
import { SqliteStorage } from './sqlite-storage.js';
import { fakeStripe, WEBHOOK_SECRET } from './fake-stripe.js';
import { fakeDbaIssuer, AUDIENCE } from './dba-issuer.js';

export const ORIGIN = 'https://tally.test';
export const OPERATOR_KEY = 'operator-key-for-tests-0123456789abcdef';

/** A Durable Object namespace holding one object per name, as `env.X.get(env.X.idFromName(name))` expects. */
export function namespace(make) {
  const objects = new Map();
  return {
    objects,
    idFromName: name => name,
    get: id => {
      if (!objects.has(id)) objects.set(id, make());
      const object = objects.get(id);
      return { fetch: (input, init) => object.fetch(input instanceof Request ? input : new Request(input, init)) };
    }
  };
}

export async function makeEnv(overrides = {}) {
  const stripe = fakeStripe(); const dba = await fakeDbaIssuer();
  let ledgerObject = null;
  const env = {
    ENVIRONMENT: 'test', APP_ORIGIN: ORIGIN, TALLY_AUDIENCE: AUDIENCE, DBA_ISSUER: dba.issuer, DBA_FETCH: dba.fetch,
    OPERATOR_ACCOUNT: 'owner', OPERATOR_KEY, LAUNCH_APPROVED: 'true',
    STRIPE_SECRET_KEY: 'sk_test_not_secret', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_FETCH: stripe.fetch,
    STRIPE_CREDIT_PRODUCT_ID: 'prod_credit', STRIPE_CARD_COST_PRODUCT_ID: 'prod_card',
    ...overrides
  };
  env.LEDGER = namespace(() => {
    const storage = new SqliteStorage();
    ledgerObject = new LedgerDO({ storage, blockConcurrencyWhile: fn => fn() }, env);
    return ledgerObject;
  });
  let keys = 0;
  const t = {
    env, stripe, dba,
    get ledger() { env.LEDGER.get('book'); return ledgerObject; },
    /** Sends a request through the Worker; returns `{ status, body, headers }`. */
    async call(method, path, { body, headers = {}, key = method === 'GET' ? undefined : `key-${++keys}` } = {}) {
      const init = { method, headers: { ...(key ? { 'Idempotency-Key': key } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers } };
      if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
      return t.send(new Request(`${ORIGIN}${path}`, init));
    },
    async send(request) {
      const res = await worker.fetch(request, env);
      const text = await res.text();
      let parsed = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, body: parsed, headers: res.headers };
    },
    /** DBA device headers for `acct` (fresh proof per call) for one request. */
    async as(acct, method, path, grants) {
      const device = await dba.device({ acct, ...(grants ? { grants } : {}) });
      return device.headers(method, `${ORIGIN}${path}`);
    },
    /** A request as `acct` with a DBA device credential. */
    async user(acct, method, path, options = {}) {
      return t.call(method, path, { ...options, headers: { ...(await t.as(acct, method, path, options.grants)), ...(options.headers ?? {}) } });
    },
    /**
     * A request as the operator: the owner's device credential, the operator key and, unless
     * `confirmation` is false, a confirmation issued `confirmation.ago` seconds back (STATUS B6).
     */
    async operator(method, path, options = {}) {
      const device = await dba.device({ acct: env.OPERATOR_ACCOUNT });
      const confirm = options.confirmation === false ? {} : { 'DBA-Confirmation': await device.confirmation(options.confirmation ?? {}) };
      return t.call(method, path, { ...options, headers: { ...(await device.headers(method, `${ORIGIN}${path}`)), 'X-Operator-Key': OPERATOR_KEY, ...confirm, ...(options.headers ?? {}) } });
    },
    /** Registers a service through the operator route and returns its key. */
    async registerService(id, settings = {}) {
      const r = await t.operator('POST', '/v1/admin/services', { body: { id, name: id, settings } });
      if (r.status !== 200) throw new Error(`register ${id}: ${JSON.stringify(r.body)}`);
      return r.body.service_key;
    },
    service(key, method, path, options = {}) {
      return t.call(method, path, { ...options, headers: { Authorization: `Service ${key}`, ...(options.headers ?? {}) } });
    },
    /** Tops `acct` up through Checkout and a signed webhook. Returns the session id. */
    async topup(acct, credit_microdollars = 10_000_000) {
      const r = await t.user(acct, 'POST', '/v1/topups', { body: { credit_microdollars } });
      if (r.status !== 200) throw new Error(`topup: ${JSON.stringify(r.body)}`);
      const hook = await t.send(await stripe.webhook(stripe.completed(r.body.session_id)));
      if (hook.status !== 200) throw new Error(`webhook: ${JSON.stringify(hook.body)}`);
      return r.body.session_id;
    }
  };
  return t;
}
