/** The owner's side of a problem report, for tests: a topic's key pair, and opening what was sealed to it. */
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
const { subtle } = crypto;
const bytes = text => Buffer.from(text, 'base64url');
const uint32 = value => { const out = Buffer.alloc(4); out.writeUInt32BE(value); return out; };

/** Opens a compact JWE, ECDH-ES with A256GCM (RFC 7518 §4.6). */
async function openSealed(privateKey, sealed) {
  const [header, , iv, body, tag] = sealed.split('.');
  const { epk } = JSON.parse(bytes(header));
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('jwk', epk, CURVE, false, []) }, privateKey, 256);
  const alg = Buffer.from('A256GCM');
  const hash = await subtle.digest('SHA-256', Buffer.concat([uint32(1), Buffer.from(shared), uint32(alg.length), alg, uint32(0), uint32(0), uint32(256)]));
  const key = await subtle.importKey('raw', hash, 'AES-GCM', false, ['decrypt']);
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: Buffer.from(header) }, key, Buffer.concat([bytes(body), bytes(tag)]));
  return Buffer.from(plain).toString();
}

/** `settings` is what an owner configures; `take(body)` opens a `POST /v1/reports` body and answers as SubEtha would. */
export async function reportsOwner() {
  const pair = await subtle.generateKey(CURVE, true, ['deriveBits']);
  const { kty, crv, x, y } = await subtle.exportKey('jwk', pair.publicKey);
  const reports = [];
  return {
    settings: { topic: '@example/app-reports', key: { kty, crv, x, y }, days: 14 },
    reports,
    async take(body) {
      reports.push({ topic: body.topic, text: await openSealed(pair.privateKey, body.sealed) });
      return { id: body.id, expires: Math.floor(Date.now() / 1000) + 14 * 86_400 };
    }
  };
}
