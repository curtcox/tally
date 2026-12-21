/**
 * The tally Worker. `API_ROUTES` is the only dispatch table, and every route declares its access
 * (src/auth/principal.js). A test fails for any route without one. Everything else is the static
 * statement page (./frontend).
 *
 * For every write the Worker requires an `Idempotency-Key` and hashes the method, path and body.
 * LedgerDO stores both with the posting, in the same transaction. Errors are `{ error, code, ... }`
 * with the right status. A balance refusal (402) also carries a `topup_url`.
 */
import { runRecharges } from './payments/recharge.js';
import { ARCHIVE_CRON, runArchive } from './archive/r2.js';
import { LedgerError } from './ledger/errors.js';
import { sha256Hex } from './ledger-client.js';
import { ACCESS, authenticate } from './auth/principal.js';
import { handleMcp } from './mcp.js';
import { ACTIONS } from './auth/dba.js';
import * as user from './api/user.js';
import * as service from './api/service.js';
import * as operator from './api/operator.js';
import { books } from './books.js';
import { stripeWebhook } from './api/stripe-webhook.js';
import { config, devTopup, health, prices, siteDiscovery } from './api/health.js';

export { LedgerDO } from './durable-objects/ledger-do.js';
export { ReplayCacheDO as DbaReplayCacheDO } from './vendor/devicebasedauth/replay-do.js';

const { PUBLIC, USER, SERVICE, OPERATOR, LOCAL } = ACCESS;
const MAX_BODY = 256 * 1024;

/**
 * Every API route. `action` is the DBA action a USER route needs. `idempotency: false` marks the
 * writes keyed some other way: Stripe's object ids for the webhook, each item's `settlement_id`
 * for settlement batches, and service registration, which deliberately rotates on every call.
 */
export const API_ROUTES = [
  { method: 'POST', path: '/mcp', access: PUBLIC, handler: mcp, idempotency: false },
  { method: 'GET', path: '/health', access: PUBLIC, handler: health },
  { method: 'GET', path: '/v1/config', access: PUBLIC, handler: config },
  { method: 'GET', path: '/v1/prices', access: PUBLIC, handler: prices },
  // Monthly aggregates of closed months; no account or transaction in them (src/books.js).
  { method: 'GET', path: '/v1/books', access: PUBLIC, handler: books },
  { method: 'GET', path: '/.well-known/dba-site.json', access: PUBLIC, handler: siteDiscovery },
  { method: 'POST', path: '/webhooks/stripe', access: PUBLIC, handler: stripeWebhook, idempotency: false, raw: true },

  { method: 'GET', path: '/v1/statement', access: USER, action: ACTIONS.STATEMENT, handler: user.statement },
  // Everything tally holds for the caller, in pages (task B9, docs/EXPORT.md).
  { method: 'GET', path: '/v1/export', access: USER, action: ACTIONS.STATEMENT, handler: user.exportAccount },
  // DBA's joined view reads it with a `joined-view` service token (task B5).
  { method: 'GET', path: '/v1/dba/summary', access: USER, action: ACTIONS.ACCOUNT_READ, serviceToken: 'joined-view', handler: user.summary },
  { method: 'POST', path: '/v1/topups', access: USER, action: ACTIONS.TOPUP, handler: user.topup },
  // Auto-recharge from a saved card (task B1).
  { method: 'PUT', path: '/v1/recharge', access: USER, action: ACTIONS.TOPUP, handler: user.setRecharge },
  { method: 'DELETE', path: '/v1/recharge', access: USER, action: ACTIONS.TOPUP, handler: user.clearRecharge },
  { method: 'POST', path: '/v1/allowances/move', access: USER, action: ACTIONS.ALLOWANCE, handler: user.move },
  { method: 'POST', path: '/v1/allowances/{service}', access: USER, action: ACTIONS.ALLOWANCE, handler: user.allocate },
  { method: 'POST', path: '/v1/allowances/{service}/withdraw', access: USER, action: ACTIONS.ALLOWANCE, handler: user.withdraw },
  { method: 'PUT', path: '/v1/allowances/{service}/rule', access: USER, action: ACTIONS.ALLOWANCE, handler: user.setRule },
  { method: 'POST', path: '/v1/transfers', access: USER, action: ACTIONS.TRANSFER, handler: user.transfer },

  { method: 'POST', path: '/v1/service/leases', access: SERVICE, handler: service.lease },
  { method: 'POST', path: '/v1/service/settlements', access: SERVICE, handler: service.settlements, idempotency: false },
  { method: 'POST', path: '/v1/service/credits', access: SERVICE, handler: service.credit },
  { method: 'GET', path: '/v1/service/accounts/{account}', access: SERVICE, handler: service.account },
  { method: 'POST', path: '/v1/service/signups', access: SERVICE, handler: service.signup },

  { method: 'POST', path: '/v1/admin/opening', access: OPERATOR, handler: operator.opening },
  { method: 'POST', path: '/v1/admin/reversals', access: OPERATOR, handler: operator.reversal },
  { method: 'POST', path: '/v1/admin/refunds', access: OPERATOR, handler: operator.refund },
  { method: 'POST', path: '/v1/admin/freeze', access: OPERATOR, handler: operator.freeze },
  { method: 'GET', path: '/v1/admin/services', access: OPERATOR, handler: operator.services },
  { method: 'POST', path: '/v1/admin/services', access: OPERATOR, handler: operator.registerService, idempotency: false },
  { method: 'GET', path: '/v1/admin/books', access: OPERATOR, handler: operator.books },
  { method: 'GET', path: '/v1/admin/txns/{id}', access: OPERATOR, handler: operator.txn },
  { method: 'GET', path: '/v1/admin/export', access: OPERATOR, handler: operator.exportBook },
  { method: 'GET', path: '/v1/admin/archives', access: OPERATOR, handler: operator.archives },

  { method: 'POST', path: '/v1/dev/topups', access: LOCAL, handler: devTopup }
];

const compiled = API_ROUTES.map(route => ({
  ...route,
  pattern: new RegExp(`^${route.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`)
}));

/** The route for a method and path: `{ route, params }`, `{ allowed }` (405) or null (404). */
export function matchRoute(method, path) {
  const allowed = [];
  for (const route of compiled) {
    const m = route.pattern.exec(path);
    if (!m) continue;
    if (route.method !== method) { allowed.push(route.method); continue; }
    const params = {};
    for (const [k, v] of Object.entries(m.groups ?? {})) {
      try { params[k] = decodeURIComponent(v); } catch { return null; }
    }
    return { route, params };
  }
  return allowed.length ? { allowed } : null;
}

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }
});

function errorResponse(error, env) {
  if (error instanceof LedgerError) {
    const body = error.toJSON();
    if (error.status === 402) body.topup_url = `${env.APP_ORIGIN ?? ''}/?topup=1`;
    return json(body, error.status);
  }
  console.error('request failed', error?.message);
  return json({ error: 'Internal error', code: 'internal_error' }, 500);
}

const isApi = path => path === '/mcp' || path === '/health' || path === '/.well-known/dba-site.json' || path.startsWith('/v1/') || path.startsWith('/webhooks/');

async function readBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new LedgerError(413, 'body_too_large', 'Request body is too large');
  if (!raw) return { raw, body: {} };
  try { return { raw, body: JSON.parse(raw) }; } catch { throw new LedgerError(400, 'invalid_json', 'Request body must be JSON'); }
}

async function rateLimited(request, env, access) {
  if (access === SERVICE || !env.PUBLIC_LIMITER) return false;
  const key = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  try { return !(await env.PUBLIC_LIMITER.limit({ key })).success; } catch { return false; }
}

async function readWriteRequest(request, route, url) {
  const { raw, body } = await readBody(request);
  if (route.idempotency === false) return { body, idempotency: null };
  return { body, idempotency: await writeIdentity(request.headers.get('Idempotency-Key'), route.method, url.pathname, raw) };
}

async function writeIdentity(key, method, path, raw) {
  if (!key || key.length > 255) throw new LedgerError(400, 'idempotency_key_required', 'Writes need an Idempotency-Key (1–255 characters)');
  return { idempotency_key: key, request_hash: await sha256Hex(`${method} ${path}\n${raw}`) };
}

/** Authenticate the actual MCP request, including its method- and URL-bound DBA proof. */
function mcp(context) {
  return handleMcp(context, async (method, path, args) => {
    const { request, env } = context;
    const route = API_ROUTES.find(candidate => candidate.access === USER && candidate.method === method && candidate.path === path);
    if (!route) throw new LedgerError(500, 'undeclared_access', 'Tool route is not declared');
    const principal = await authenticate(request, env, USER, route.action);
    const { service, idempotency_key: key, ...body } = args;
    const url = new URL(path.replace('{service}', service ?? ''), request.url);
    if (method === 'GET') {
      for (const [name, value] of Object.entries(body)) url.searchParams.set(name, value);
    }
    const idempotency = key ? await writeIdentity(key, method, url.pathname, JSON.stringify(body)) : null;
    return route.handler({ request, env, url, params: { service }, body, principal, idempotency, fromMcp: true });
  });
}

function routeAccess(route, url) {
  // `/health?deep=1` reads the whole book: operator only.
  return route.handler === health && url.searchParams.get('deep') === '1' ? OPERATOR : route.access;
}

async function readRouteInput(request, route, url) {
  if (route.method === 'GET' || route.raw) return { body: {}, idempotency: null };
  const input = await readWriteRequest(request, route, url);
  if (input.body === null || typeof input.body !== 'object' || (route.access === USER && Array.isArray(input.body))) {
    throw new LedgerError(400, 'invalid_json', 'Request body must be a JSON object');
  }
  return input;
}

/** Handles one API request. */
export async function handleApi(request, env) {
  const url = new URL(request.url);
  const found = matchRoute(request.method, url.pathname);
  if (!found) return json({ error: 'Not found', code: 'not_found' }, 404);
  if (found.allowed) return json({ error: 'Method not allowed', code: 'method_not_allowed' }, 405, { Allow: found.allowed.join(', ') });
  const { route, params } = found;
  try {
    if (await rateLimited(request, env, route.access)) throw new LedgerError(429, 'rate_limited', 'Too many requests');
    const principal = await authenticate(request, env, routeAccess(route, url), route.action, route.serviceToken ?? null);
    const { body, idempotency } = await readRouteInput(request, route, url);
    const response = await route.handler({ request, env, url, params, body, principal, idempotency });
    return response instanceof Response ? response : json(response);
  } catch (error) {
    return errorResponse(error, env);
  }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (isApi(path)) return handleApi(request, env);
    if (env.ASSETS && (request.method === 'GET' || request.method === 'HEAD')) return env.ASSETS.fetch(request);
    return json({ error: 'Not found', code: 'not_found' }, 404);
  },
  // The cron triggers (wrangler.toml): the daily one writes due archive months to R2 (task B2);
  // the every-minute one charges due auto-recharges (task B1).
  async scheduled(event, env, ctx) {
    if (event.cron === ARCHIVE_CRON) ctx.waitUntil(runArchive(env).catch(error => console.error('archive run failed', error?.code ?? 'error')));
    else ctx.waitUntil(runRecharges(env).catch(error => console.error('recharge run failed', error?.code ?? 'error')));
  }
};
