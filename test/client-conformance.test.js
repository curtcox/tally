import { expect, it } from 'vitest';
import * as adapter from '../packages/client/src/index.js';
import { CLIENT_VECTORS, runClientVector } from '../test-utils/client-conformance.mjs';

it.each(CLIENT_VECTORS.map(vector => [vector.id, vector]))('client vector: %s', async (_id, vector) => {
  expect(await runClientVector(vector, adapter)).toEqual([]);
});

it('reports unexpected requests even when the client converts a fetch error into a refusal', async () => {
  const vector = { id: 'unexpected-wire', steps: [{ op: 'authorize', args: ['alice', 1], expect: { ok: false, code: 'ledger_unavailable' } }] };
  expect(await runClientVector(vector, adapter)).toContain('unexpected ledger request POST /v1/service/leases');
});

it('rejects missing expected requests instead of passing an empty implementation', async () => {
  const vector = CLIENT_VECTORS.find(v => v.id === 'local-actions-use-one-lease');
  const empty = { createMeter: () => ({ authorize: async () => ({ ok: true }) }), localMeter: () => ({}) };
  expect((await runClientVector(vector, empty)).some(s => s.includes('expected ledger requests were not made'))).toBe(true);
});
