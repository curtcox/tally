/**
 * A fake devicebasedauth.org for tests, after cronly's test-utils/dba-issuer.js. A generated
 * P-256 issuer key signs device credentials, access tokens and status lists with the vendored
 * issuer code. `fetch` serves the JWKS, the status list and tally's action catalog. Each instance
 * has its own issuer URL, so the per-isolate verifier cache never mixes keys between tests.
 */
import { issuerSigner, jwksFor, signCredential, signAccessToken, signStatusList } from '../src/vendor/devicebasedauth/issuer.js';
import { createProof, CONFIRMATION_TYP } from '../src/vendor/devicebasedauth/credential.js';
import { generateKeyPair, exportPublicJwk, jwkThumbprint, signJws } from '../src/vendor/devicebasedauth/jose.js';
import { setBit } from '../src/vendor/devicebasedauth/status-list.js';

export const AUDIENCE = 'tally.devicebasedauth.org';
let issuers = 0;

/** Grants allowing `actions` (default: every tally action) with no other conditions. */
export const grants = (actions = ['tally:statement:read', 'tally:topup', 'tally:allowance:write', 'tally:transfer:write', 'tally:admin']) => [{ actions }];

export async function fakeDbaIssuer() {
  const issuer = `https://dba-${++issuers}-${crypto.randomUUID().slice(0, 8)}.test`;
  const pair = await generateKeyPair(true);
  const issuerKey = { kid: 'test-1', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
  const signer = await issuerSigner(issuerKey);
  const statusUri = `${issuer}/v1/lists/1`;
  let statusBytes = new Uint8Array(64); let nextIndex = 0; let n = 0;

  const base = ({ acct, grants: g, aud = [AUDIENCE], lifetime = 3600 }) => {
    const now = Math.floor(Date.now() / 1000); const tag = `${++n}x${issuers}`.padStart(10, '0'); const cid = `crd_${tag}`;
    return { iss: issuer, sub: `dev_${tag}`, acct, aud, cid, jti: `${cid}.1`, iat: now, nbf: now, exp: now + lifetime, grants: g, status: { status_list: { idx: nextIndex++, uri: statusUri } }, ver: 1 };
  };

  return {
    issuer,
    /** A device key and its credential; `headers(method, url)` makes a fresh DPoP proof each call. */
    async device({ acct, grants: g = grants(), aud }) {
      const keys = await generateKeyPair(false); const publicJwk = await exportPublicJwk(keys.publicKey);
      const payload = { ...base({ acct, grants: g, aud }), cnf: { jkt: await jwkThumbprint(publicJwk) }, device: { name: 'Test laptop', kind: 'cli', key_protection: 'software' } };
      const credential = await signCredential(payload, signer);
      return {
        credential, payload,
        async headers(method, url) {
          return { Authorization: `DBA ${credential}`, DPoP: await createProof({ privateKey: keys.privateKey, publicJwk, method, url, credential }) };
        },
        /** A confirmation for this credential (DBA spec/credential.md §9), issued `ago` seconds back. */
        confirmation({ ago = 0, by_timeout = false, every = 3600, aud: confirmedFor = payload.aud } = {}) {
          const iat = Math.floor(Date.now() / 1000) - ago;
          return signJws({ typ: CONFIRMATION_TYP, kid: signer.kid }, { iss: issuer, sub: payload.sub, aud: confirmedFor, cid: payload.cid, cnf: payload.cnf, iat, exp: iat + every,
            gates: [{ kind: 'dba-device', by: by_timeout ? 'timeout' : 'answer' }], by_timeout }, signer.key);
        }
      };
    },
    /** A bearer access token for tally's audience. */
    async accessToken({ acct, grants: g = grants(), service, lifetime = 600 }) {
      const payload = { ...base({ acct, grants: g, lifetime }), ...(service ? { svc: service, device: { kind: 'service', name: 'service' } } : {}) };
      return { token: await signAccessToken(payload, signer), payload };
    },
    revoke(payload) { statusBytes = setBit(statusBytes, payload.status.status_list.idx, 1); },
    async fetch(input) {
      const url = String(input instanceof Request ? input.url : input);
      if (url === `${issuer}/.well-known/jwks.json`) return Response.json(jwksFor([issuerKey]));
      if (url === statusUri) return new Response(await signStatusList({ uri: statusUri, bytes: statusBytes, issuer }, signer), { headers: { 'Content-Type': 'application/statuslist+jwt' } });
      if (url === `${issuer}/api/v1/audiences/${AUDIENCE}`) return Response.json({ name: AUDIENCE, namespace: 'tally', catalog: [] });
      return new Response('not found', { status: 404 });
    }
  };
}
