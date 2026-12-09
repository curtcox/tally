/**
 * Who is calling. Every route in src/index.js declares its access, and this turns a request into
 * the ledger principal for that access, or refuses it:
 *
 * - `USER`: a DBA credential allowing the route's action. The principal is the credential's account.
 * - `SERVICE`: `Authorization: Service tly_<service>_<secret>`. Only the key's SHA-256 is stored
 *   (T9). The key alone decides which service is asking; a request body never does.
 * - `OPERATOR`: the owner's DBA device credential (account `OPERATOR_ACCOUNT`, action `tally:admin`)
 *   *and* `X-Operator-Key: OPERATOR_KEY`, *and* a recent sign-in: a `DBA-Confirmation` the owner's
 *   gates approved within `OPERATOR_RECENT_SECONDS` (STATUS B6). One stolen factor is not enough to
 *   post reversals or refunds, and a stolen device is not enough for long.
 * - `LOCAL`: local development only (`ENVIRONMENT=local`).
 *
 * In local mode `Authorization: LocalDev <acct>` stands in for a DBA credential, and
 * `LocalService <service>` for a service key. Neither is accepted anywhere else.
 */
import { LedgerError } from '../ledger/errors.js';
import { isAcct, isService } from '../ledger/accounts.js';
import { ledger, sha256Hex } from '../ledger-client.js';
import { safeEqual } from '../payments/stripe.js';
import { ACTIONS, authenticateDba } from './dba.js';
import { limits } from '../config.js';

export const ACCESS = Object.freeze({ PUBLIC: 'PUBLIC', USER: 'USER', SERVICE: 'SERVICE', OPERATOR: 'OPERATOR', LOCAL: 'LOCAL' });

const SERVICE_KEY = /^tly_([a-z][a-z0-9-]{1,31})_([A-Za-z0-9-]{32,128})$/;
const unauthenticated = (message = 'Authentication required') => new LedgerError(401, 'unauthenticated', message);

export const isLocal = env => env.ENVIRONMENT === 'local';

function scheme(request) {
  const header = request.headers.get('Authorization') ?? '';
  const space = header.indexOf(' ');
  return space < 0 ? { name: header, value: '' } : { name: header.slice(0, space), value: header.slice(space + 1).trim() };
}

/** A new service key for `service`: `tly_<service>_<64 hex characters>` (256 random bits). */
export function newServiceKey(service) {
  const secret = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join('');
  return `tly_${service}_${secret}`;
}

/**
 * The account a user request acts for, after checking `action`. `serviceToken` names the one DBA
 * service token the route accepts (`joined-view` on the summary route), or null.
 */
async function userAccount(request, env, action, serviceToken = null) {
  const { name, value } = scheme(request);
  if (name === 'LocalDev') {
    if (!isLocal(env)) throw unauthenticated('LocalDev credentials work only in local mode');
    if (!isAcct(value)) throw unauthenticated('LocalDev needs an account id');
    return value;
  }
  if (name !== 'DBA' && name !== 'Bearer') throw unauthenticated('Sign in with devicebasedauth.org');
  return (await authenticateDba(request, env, action, { serviceToken })).acct;
}

async function servicePrincipal(request, env) {
  const { name, value } = scheme(request);
  if (name === 'LocalService') {
    if (!isLocal(env)) throw unauthenticated('LocalService credentials work only in local mode');
    if (!isService(value)) throw unauthenticated('LocalService needs a service id');
    return { type: 'service', id: value };
  }
  const match = name === 'Service' ? SERVICE_KEY.exec(value) : null;
  if (!match) throw unauthenticated('Services authenticate with Authorization: Service tly_…');
  const found = await ledger(env, 'service_by_key_hash', { key_hash: await sha256Hex(value) });
  // The id in the key is a hint for humans; the stored hash decides.
  if (!found || found.id !== match[1]) throw unauthenticated('Unknown or revoked service key');
  return { type: 'service', id: found.id };
}

async function operatorPrincipal(request, env) {
  const expected = env.OPERATOR_KEY;
  if (!env.OPERATOR_ACCOUNT || typeof expected !== 'string' || (expected.length < 32 && !isLocal(env))) {
    throw new LedgerError(503, 'operator_unconfigured', 'Operator access is not configured');
  }
  const local = scheme(request).name === 'LocalDev';
  const auth = local ? { acct: await userAccount(request, env, ACTIONS.ADMIN) } : await authenticateDba(request, env, ACTIONS.ADMIN);
  if (auth.acct !== env.OPERATOR_ACCOUNT || !safeEqual(request.headers.get('X-Operator-Key') ?? '', expected)) {
    throw new LedgerError(403, 'forbidden', 'Operator access only');
  }
  if (!local) requireRecentSignIn(auth, env);
  return { type: 'operator', id: auth.acct };
}

const CLOCK_SKEW_S = 60;

/**
 * A recent sign-in, checked offline (STATUS B6): DBA confirmations (DBA spec/credential.md §9) are
 * signed by DBA after the credential's `confirm.gates` approved the device, so one issued minutes
 * ago shows the owner just approved. The verifier has checked its signature and that it belongs to
 * this credential and device key; its time is checked here. One that passed because nobody
 * answered (`by_timeout`) does not count. Access tokens cannot carry one.
 */
function requireRecentSignIn(auth, env) {
  const maxAge = limits(env).OPERATOR_RECENT_SECONDS;
  const now = Math.floor(Date.now() / 1000);
  const c = auth.confirmation;
  const recent = auth.kind === 'device' && c && c.by_timeout === false &&
    c.iat <= now + CLOCK_SKEW_S && c.iat >= now - maxAge - CLOCK_SKEW_S && c.exp > now - CLOCK_SKEW_S;
  if (!recent) {
    throw new LedgerError(403, 'recent_sign_in_required',
      `Operator routes need a recent sign-in: confirm this device on devicebasedauth.org (POST /api/v1/credentials/{cid}/confirm) and send the confirmation as DBA-Confirmation; it counts for ${maxAge} seconds`,
      { max_age_s: maxAge });
  }
}

/**
 * The principal for a request to a route with `access` (and, for USER, the DBA `action` and the
 * service token the route accepts, if any). PUBLIC routes get null.
 */
export async function authenticate(request, env, access, action, serviceToken = null) {
  switch (access) {
    case ACCESS.PUBLIC: return null;
    case ACCESS.USER: return { type: 'user', id: await userAccount(request, env, action, serviceToken) };
    case ACCESS.SERVICE: return servicePrincipal(request, env);
    case ACCESS.OPERATOR: return operatorPrincipal(request, env);
    case ACCESS.LOCAL:
      if (!isLocal(env)) throw new LedgerError(404, 'not_found', 'Not found');
      return { type: 'user', id: await userAccount(request, env, action) };
    default: throw new LedgerError(500, 'undeclared_access', 'Route has no declared access');
  }
}
