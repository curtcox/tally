/** The core user vectors over real local HTTP. Signed-auth/payment/virtual-clock cases run separately. */
import { readHttpVectors, runHttpVector } from './http-vectors.mjs';

const vectors = readHttpVectors(['user-accounts.json', 'user-payments.json', 'user-reads.json']).filter(v => v.local);
let sequence = 0;

/** Runs only explicitly local-compatible cases; fresh aliases isolate them in the shared dev book. */
export async function runLocalUserVectors(origin, call, operatorHeaders) {
  const config = await call('GET', '/v1/config');
  if (config.body?.local !== true) throw new Error('User vectors require an isolated local ledger');
  for (const vector of vectors) {
    const uid = `uv${Date.now().toString(36)}${++sequence}`;
    const names = { alice: `${uid}-alice`, bob: `${uid}-bob`, demo: `${uid}a`, other: `${uid}b` };
    const convert = (value, reverse = false) => {
      if (typeof value === 'string') {
        const table = reverse ? Object.fromEntries(Object.entries(names).map(([k, v]) => [v, k])) : names;
        return value.replace(new RegExp(`\\b(${Object.keys(table).join('|')})\\b`, 'g'), name => table[name]);
      }
      if (Array.isArray(value)) return value.map(v => convert(v, reverse));
      return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convert(v, reverse)])) : value;
    };
    let keys = 0;
    const adapter = { async createScenario(setup) {
      for (const service of setup.services ?? ['demo', 'other']) {
        const body = typeof service === 'string' ? { id: service, name: service } : { ...service, name: service.id };
        const r = await call('POST', '/v1/admin/services', { body: convert(body), headers: operatorHeaders });
        if (r.status !== 200) throw new Error('Local service registration failed');
      }
      for (const opening of setup.openings ?? []) {
        const r = await call('POST', '/v1/admin/opening', { body: convert({ service: 'demo', ...opening }), headers: operatorHeaders });
        if (r.status !== 200) throw new Error('Local opening failed');
      }
      const headersFor = as => {
        if (!as || as === 'none') return {};
        if (typeof as !== 'string') throw new Error('This vector requires signed auth, not local auth');
        return { Authorization: `LocalDev ${names[as]}` };
      };
      return {
        origin, site: config.body.audience,
        async send({ as, method, path, body, raw, key, headers }) {
          const result = await call(method, convert(path), { body: raw === undefined ? convert(body) : convert(raw), key,
            headers: { ...headersFor(as), ...headers } });
          return { ...result, body: convert(result.body, true) };
        },
        async control(input) {
          const c = convert(input);
          const key = `${uid}-control-${++keys}`;
          if (c.op === 'freeze') return call('POST', '/v1/admin/freeze', { body: { account: c.account, frozen: c.frozen, reason: 'vector' }, key, headers: operatorHeaders });
          const headers = { Authorization: `LocalService ${c.service}` };
          if (c.op === 'lease') return call('POST', '/v1/service/leases', { body: { account: c.account, want_microdollars: c.amount_microdollars }, key, headers });
          if (c.op === 'settle') return call('POST', '/v1/service/settlements', { body: { items: [{ settlement_id: `${uid}-${c.id}`, account: c.account, amount_microdollars: c.amount_microdollars, ack_withdrawal: c.ack ?? false }] }, headers });
          throw new Error(`Unsupported local control ${c.op}`);
        }
      };
    } };
    const failures = await runHttpVector(vector, adapter);
    if (failures.length) throw new Error(failures.join('\n'));
  }
  return vectors.length;
}
