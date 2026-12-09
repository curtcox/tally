/**
 * Who is calling. Every route in src/index.js declares its access, and this turns a request into
 * the ledger principal for that access, or refuses it:
 *
 * - `USER`: a DBA credential allowing the route's action. The principal is the credential's account.
 * - `SERVICE`: `Authorization: Service tly_<service>_<secret>`. Only the key's SHA-256 is stored
 *   (T9). The key alone decides which service is asking; a request body never does.
 * - `OPERATOR`: the owner's DBA credential (account `OPERATOR_ACCOUNT`, action `tally:admin`) *and*
 *   `X-Operator-Key: OPERATOR_KEY`. One stolen factor is not enough to post reversals or refunds.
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

/** The account a user request acts for, after checking `action`. */
async function userAccount(request, env, action) {
  const { name, value } = scheme(request);
  if (name === 'LocalDev') {
    if (!isLocal(env)) throw unauthenticated('LocalDev credentials work only in local mode');
    if (!isAcct(value)) throw unauthenticated('LocalDev needs an account id');
    return value;
  }
  if (name !== 'DBA' && name !== 'Bearer') throw unauthenticated('Sign in with devicebasedauth.org');
  return (await authenticateDba(request, env, action)).acct;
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
  const acct = await userAccount(request, env, ACTIONS.ADMIN);
  if (acct !== env.OPERATOR_ACCOUNT || !safeEqual(request.headers.get('X-Operator-Key') ?? '', expected)) {
    throw new LedgerError(403, 'forbidden', 'Operator access only');
  }
  return { type: 'operator', id: acct };
}

/**
 * The principal for a request to a route with `access` (and, for USER, the DBA `action`).
 * PUBLIC routes get null.
 */
export async function authenticate(request, env, access, action) {
  switch (access) {
    case ACCESS.PUBLIC: return null;
    case ACCESS.USER: return { type: 'user', id: await userAccount(request, env, action) };
    case ACCESS.SERVICE: return servicePrincipal(request, env);
    case ACCESS.OPERATOR: return operatorPrincipal(request, env);
    case ACCESS.LOCAL:
      if (!isLocal(env)) throw new LedgerError(404, 'not_found', 'Not found');
      return { type: 'user', id: await userAccount(request, env, action) };
    default: throw new LedgerError(500, 'undeclared_access', 'Route has no declared access');
  }
}
