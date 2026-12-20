/**
 * devicebasedauth.org ("DBA") credentials for users and the operator. A request carries either
 * `Authorization: DBA <credential>` + `DPoP: <proof>`, or `Authorization: Bearer <access token>`
 * issued for tally's audience. The ledger owner is the credential's `acct` (PLAN §4.7).
 *
 * Verification uses the vendored @devicebasedauth/verify and is offline: DBA's JWKS, status lists
 * and tally's action catalog are cached per isolate, and a failure to fetch any of them fails
 * closed (503). Each route names the one `tally:` action it needs. Grants that would need an online
 * decision (gates, step-up, use counts) are refused: tally does not call DBA per request.
 */
import { createVerifier, credentialFromRequest } from '../vendor/devicebasedauth/verifier.js';
import { durableReplayCache } from '../vendor/devicebasedauth/replay-do.js';
import { LedgerError } from '../ledger/errors.js';

export const DBA_DEFAULT_ISSUER = 'https://devicebasedauth.org';
/** The DBA actions tally's routes need (registered with DBA in the §8.0 PR). */
export const ACTIONS = Object.freeze({
  STATEMENT: 'tally:statement:read',
  TOPUP: 'tally:topup',
  ALLOWANCE: 'tally:allowance:write',
  TRANSFER: 'tally:transfer:write',
  ADMIN: 'tally:admin',
  // Account summaries for DBA's joined view (DBA spec/conventions.md: `<namespace>:account:read`).
  ACCOUNT_READ: 'tally:account:read'
});

/** The longest a joined-view service token may live, as the siblings allow (seconds). */
const SERVICE_TOKEN_MAX_S = 300;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const FETCH_TIMEOUT_MS = 2000;

function isBareOrigin(url) {
  return url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
}

function isLocalIssuer(env, url) {
  return env?.ENVIRONMENT === 'local' && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
}

/** The issuer this deployment trusts: an https origin, or http on localhost in local mode. */
export function dbaIssuer(env) {
  let url;
  try { url = new URL(env?.DBA_ISSUER || DBA_DEFAULT_ISSUER); } catch { return null; }
  if (!isBareOrigin(url)) return null;
  return url.protocol === 'https:' || isLocalIssuer(env, url) ? url.origin : null;
}

// Kept for the life of the isolate so DBA's keys, status lists and catalog survive across requests.
const verifiers = new Map();

/** Reach a same-zone issuer through its Worker binding; external status CDNs still use HTTPS. */
export function issuerFetch(env, issuer) {
  return (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const options = { ...init, signal: init.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS) };
    if (env.DBA && url.origin === issuer) return env.DBA.fetch(input, options);
    return (env.DBA_FETCH ?? globalThis.fetch)(input, options);
  };
}

function verifier(env) {
  const issuer = dbaIssuer(env);
  if (!issuer || !env.TALLY_AUDIENCE) throw new LedgerError(503, 'dba_unavailable', 'devicebasedauth.org is not configured');
  const key = `${issuer} ${env.TALLY_AUDIENCE} ${env.DBA_REPLAY ? 'shared' : 'isolate'}`;
  if (!verifiers.has(key)) {
    verifiers.set(key, createVerifier({
      audience: env.TALLY_AUDIENCE, issuer, catalog: true,
      fetch: issuerFetch(env, issuer),
      ...(env.DBA_REPLAY ? { replay: durableReplayCache(env.DBA_REPLAY) } : {})
    }));
  }
  return verifiers.get(key);
}

/** Does the request carry a DBA credential or access token? */
export const hasDbaCredential = request => !!credentialFromRequest(request);

async function verifyDbaRequest(v, request) {
  let auth;
  try { auth = await v.authenticateRequest(request); } catch {
    throw new LedgerError(503, 'dba_unavailable', 'Could not verify the devicebasedauth.org credential');
  }
  if (!auth.ok) {
    throw new LedgerError(auth.status ?? 401, auth.code ?? 'unauthenticated', auth.message ?? 'Invalid devicebasedauth.org credential');
  }
  return auth;
}

function isReadOnlySummaryToken(v, payload, context) {
  return Object.values(ACTIONS).every(other => other === ACTIONS.ACCOUNT_READ || !v.decide(payload, { action: other }, context).allow);
}

function assertServiceTokenAllowed(v, auth, action, serviceToken, context) {
  // Service tokens are not tally users. The one exception is DBA's joined view on the summary
  // route (task B5), and only as the siblings accept it: a short-lived access token that can do
  // nothing but read the account summary.
  const ok = serviceToken !== null && auth.payload.svc === serviceToken && auth.kind === 'access' &&
    auth.payload.exp - auth.payload.iat <= SERVICE_TOKEN_MAX_S && action === ACTIONS.ACCOUNT_READ &&
    isReadOnlySummaryToken(v, auth.payload, context);
  if (!ok) throw new LedgerError(403, 'invalid_credential', 'Service tokens cannot act on a ledger account');
}

function assertGrantAllowed(v, payload, action, context) {
  const decision = v.decide(payload, { action }, context);
  if (decision.allow) return;
  if (decision.online_required) {
    throw new LedgerError(403, 'online_decision_required',
      `Your grant for ${action} needs an online check, which tally does not make; grant it without gates`, { action });
  }
  throw new LedgerError(403, 'forbidden', `Your devicebasedauth.org grants do not allow ${action}`, { action });
}

/**
 * Verifies the request's DBA credential and decides `action`. Returns `{ acct, credential_id, kind,
 * confirmation }`: `kind` is `device` or `access`, and `confirmation` the verified payload of a
 * `DBA-Confirmation` header (signature and binding checked, not its time), or null.
 * Throws 401 for a bad or revoked credential, 403 when the grants do not allow the action, and
 * 503 when DBA's keys or status lists cannot be fetched.
 */
export async function authenticateDba(request, env, action, { serviceToken = null } = {}) {
  const v = verifier(env);
  const auth = await verifyDbaRequest(v, request);
  const context = { request, proof: auth.proof, confirmation: auth.confirmation };
  if (auth.payload.svc !== undefined) assertServiceTokenAllowed(v, auth, action, serviceToken, context);
  assertGrantAllowed(v, auth.payload, action, context);
  return { acct: auth.payload.acct, credential_id: auth.payload.cid, kind: auth.kind, confirmation: auth.confirmation ?? null };
}
