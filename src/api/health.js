/**
 * `GET /health`: is the Worker up, and which build is it. `?deep=1` (operator only, checked in
 * src/index.js) also checks the books: they sum to zero, every running balance is consistent, no
 * constrained balance is negative and no lease exceeds its hold.
 */
import { limits, topupsOpen } from '../config.js';
import { settlementCost } from '../costs.js';
import { FIXED_COSTS } from '../fixed-costs.js';
import { ledger } from '../ledger-client.js';
import { centsToMicro, topupCharges } from '../ledger/money.js';
import { CARD_COST, topupFeeRule } from '../prices.js';
import { problemReports } from '../problem-reports.js';

export const VERSION = '0.1.0';

export async function health({ env, principal }) {
  const base = { ok: true, version: VERSION, sha: env.GIT_SHA ?? null };
  if (!principal) return base;
  const check = await ledger(env, 'check', { principal });
  return { ...base, ok: check.ok, books: check };
}

/**
 * `GET /.well-known/dba-site.json` (DBA spec/conventions.md). DBA's joined view reads the summary
 * with a `joined-view` service token (task B5); DBA checks this document for both before sending
 * one. tally has no OpenAPI, llms.txt, MCP, account link or site events yet, so those are null.
 * Top-ups happen on the statement page.
 */
export function siteDiscovery({ env }) {
  const origin = env.APP_ORIGIN;
  return {
    name: env.TALLY_AUDIENCE ?? null, namespace: 'tally', origin,
    summary_url: `${origin}/v1/dba/summary`, openapi_url: null, llms_url: null, mcp_url: `${origin}/mcp`, link_url: null,
    deposit_url: `${origin}/?topup=1`, events_jwks_url: null, service_tokens: ['joined-view'], link_status_url: null, signin_url: null
  };
}

/** `GET /v1/config`: what the statement page needs to sign in and to report a problem. Nothing secret. */
export function config({ env }) {
  return {
    dba_issuer: env.DBA_ISSUER ?? null, audience: env.TALLY_AUDIENCE ?? null, local: env.ENVIRONMENT === 'local', topups_open: topupsOpen(env),
    build: [VERSION, env.GIT_SHA?.slice(0, 12)].filter(Boolean).join('-'), problem_reports: problemReports(env)
  };
}

/**
 * `GET /v1/prices`: what tally charges and what it costs to run, for programs (PRINCIPLES §4.2.4).
 * The operator and platform label the numbers: another deployment's may differ. A null
 * `topup_fee` means this deployment charges none; the services' prices are theirs to publish.
 */
export function prices({ env }) {
  const lim = limits(env);
  const example = lim.DEPOSIT_MIN_CENTS;
  const rule = topupFeeRule(env); const charges = topupCharges(example, rule);
  return {
    operator: env.APP_ORIGIN ?? null, platform: 'cloudflare-workers', currency: 'usd', unit: 'microdollars',
    topup: {
      minimum_microdollars: centsToMicro(lim.DEPOSIT_MIN_CENTS), maximum_microdollars: centsToMicro(lim.DEPOSIT_MAX_CENTS),
      new_account: { maximum_microdollars: centsToMicro(lim.NEW_ACCOUNT_DEPOSIT_CAP_CENTS), days: lim.NEW_ACCOUNT_DAYS },
      // Recovers fixed costs (docs/FIXED_COSTS.md): fee = min(ceil(credit × per_mille/1000), maximum), in cents.
      topup_fee: rule.per_mille ? { per_mille: rule.per_mille, maximum_microdollars: centsToMicro(rule.max_cents) } : null,
      // On top of both: gross = ceil((credit + fee + fixed) / (1 - per_mille/1000)), in cents.
      card_cost: { ...CARD_COST, example: { credit_microdollars: centsToMicro(example), topup_fee_microdollars: centsToMicro(charges.fee), card_cost_microdollars: centsToMicro(charges.card) } }
    },
    charges: { statement: 0, allowance: 0, transfer: 0, export: 0, settlement: 0 },
    costs: { settlement_microdollars: settlementCost(), fixed: FIXED_COSTS }
  };
}

/**
 * `POST /v1/dev/topups` (local mode only): credits the caller as if Stripe had confirmed a
 * payment, so the whole flow runs without Stripe.
 */
export function devTopup({ env, principal, body, idempotency }) {
  return ledger(env, 'topup', {
    principal: { type: 'system', id: 'local' }, session_id: `dev_${principal.id}_${idempotency.idempotency_key}`,
    account: principal.id, credit_microdollars: body.credit_microdollars, card_cost_microdollars: 0
  });
}
