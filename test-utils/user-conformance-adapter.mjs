/** This Worker adapter uses signed test credentials and fake payments; no production data or calls. */
import { makeEnv } from './env.js';
import { LedgerDO } from '../src/durable-objects/ledger-do.js';

const ACTIONS = ['tally:statement:read', 'tally:account:read', 'tally:topup', 'tally:allowance:write', 'tally:transfer:write'];
const CONFIG = { launch_approved: 'LAUNCH_APPROVED', transfer_hold_days: 'TRANSFER_HOLD_DAYS', transfer_daily_microdollars: 'TRANSFER_DAILY_MICRODOLLARS', agent_topup_daily_microdollars: 'AGENT_TOPUP_DAILY_MICRODOLLARS', return_origins: 'RETURN_ORIGINS' };

/** Starts a fresh, sequential scenario; the adapter controls the Worker's wall clock until close. */
export async function createScenario(setup = {}) {
  const realNow = Date.now;
  let clock = setup.now ?? 1_893_456_000_000;
  Date.now = () => clock;
  let t;
  try {
    const env = {};
    for (const [key, value] of Object.entries(setup.config ?? {})) {
      if (!CONFIG[key]) throw new Error(`Unknown conformance configuration ${key}`);
      env[CONFIG[key]] = String(value);
    }
    t = await makeEnv(env);
    let loseCheckout = false;
    const processor = t.stripe.fetch;
    t.env.STRIPE_FETCH = async (...args) => {
      const response = await processor(...args);
      if (loseCheckout && new URL(args[0]).pathname === '/v1/checkout/sessions') {
        loseCheckout = false;
        throw new Error('Lost Checkout response after processor execution');
      }
      return response;
    };
    const services = new Map();
    for (const service of setup.services ?? ['demo', 'other']) {
      const { id, settings } = typeof service === 'string' ? { id: service } : service;
      services.set(id, await t.registerService(id, settings));
    }
    for (const [i, opening] of (setup.openings ?? []).entries()) {
      const r = await t.operator('POST', '/v1/admin/opening', { body: { service: 'demo', local_ref: `vector-${i}`, ...opening } });
      if (r.status !== 200) throw new Error(`Opening failed: ${r.body.code}`);
    }
    const actor = async (as, method, path) => {
      if (!as || as === 'none') return {};
      if (typeof as === 'string' && as.startsWith('service:')) return { Authorization: `Service ${services.get(as.slice(8))}` };
      const auth = typeof as === 'string' ? { account: as } : as;
      const grants = [{ actions: auth.actions ?? ACTIONS }];
      if (auth.token) {
        const { token } = await t.dba.accessToken({ acct: auth.account, grants, ...(auth.token === 'joined' ? { service: auth.service ?? 'joined-view', lifetime: auth.lifetime ?? 300 } : {}) });
        return { Authorization: `Bearer ${token}` };
      }
      return t.as(auth.account, method, path, grants);
    };
    return {
      origin: 'https://tally.test',
      site: t.env.TALLY_AUDIENCE,
      async send({ as, method, path, body, raw, key, headers = {} }) {
        const r = await t.call(method, path, { body: raw ?? body, key, headers: { ...await actor(as, method, path), ...headers } });
        return { ...r, headers: Object.fromEntries(r.headers) };
      },
      async control(input) {
        switch (input.op) {
          case 'advance': clock += input.ms; return { now: clock };
          case 'restart': t.env.LEDGER.objects.set('book', new LedgerDO(t.ledger.ctx, t.env)); return {};
          case 'lose_checkout_response': loseCheckout = true; return {};
          case 'processor_forget_keys': t.stripe.forgetCheckoutKeys(); return {};
          case 'freeze': return t.operator('POST', '/v1/admin/freeze', { body: { account: input.account, frozen: input.frozen, reason: 'vector' } });
          case 'service_status': return t.operator('POST', '/v1/admin/services', { body: { id: input.service, status: input.status } });
          case 'lease': return t.service(services.get(input.service), 'POST', '/v1/service/leases', { body: { account: input.account, want_microdollars: input.amount_microdollars } });
          case 'settle': return t.service(services.get(input.service), 'POST', '/v1/service/settlements', { body: { items: [{ settlement_id: input.id, account: input.account, amount_microdollars: input.amount_microdollars, ack_withdrawal: input.ack ?? false }] } });
          case 'complete_checkout': return t.send(await t.stripe.webhook(t.stripe.completed(input.session_id)));
          case 'checkout_event': {
            const event = t.stripe.completed(input.session_id, { payment_status: input.paid ? 'paid' : 'unpaid' });
            event.type = input.type;
            return t.send(await t.stripe.webhook(event));
          }
          case 'processor_failure': t.stripe.fail = input.failure; return {};
          case 'processor_state': return {
            checkouts_created: t.stripe.sessions.size, customers: t.stripe.customers.size,
            checkout_attempts: t.stripe.calls.filter(c => c.path === '/v1/checkout/sessions').length,
            deletion_attempts: t.stripe.calls.filter(c => c.method === 'DELETE').length
          };
          default: throw new Error(`Unknown conformance control ${input.op}`);
        }
      },
      close() { Date.now = realNow; t.ledger.ctx.storage.db.close(); }
    };
  } catch (error) { Date.now = realNow; throw error; }
}
