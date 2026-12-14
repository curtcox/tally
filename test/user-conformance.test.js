import { expect, it } from 'vitest';
import * as adapter from '../test-utils/user-conformance-adapter.mjs';
import { readHttpVectors, runHttpVector } from '../test-utils/http-vectors.mjs';
import { API_ROUTES } from '../src/index.js';

const vectors = readHttpVectors(['user-accounts.json', 'user-payments.json', 'user-reads.json']);
it.each(vectors.map(vector => [vector.id, vector]))('user vector: %s', async (_id, vector) => {
  expect(await runHttpVector(vector, adapter)).toEqual([]);
});

it('has a successful request vector for every declared USER route', () => {
  for (const route of API_ROUTES.filter(r => r.access === 'USER')) {
    const id = `${route.method} ${route.path}`;
    const pattern = new RegExp(`^${route.path.replace(/\{\w+\}/g, '[^/]+')}$`);
    expect(vectors.some(v => v.covers?.includes(id) && v.steps.some(s => s.request?.method === route.method &&
      pattern.test(s.request.path.split('?')[0]) && s.expect?.status === 200)), id).toBe(true);
  }
});

const response = body => ({ status: 200, body, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fake = send => ({ createScenario: async () => ({ origin: 'https://independent.test', site: 'test', send }) });
it('detects wrong balances, unexpected array entries and privacy leaks', async () => {
  const vector = { id: 'bad-result', steps: [{ request: { method: 'GET', path: '/v1/statement' },
    expect: { body: { balance_microdollars: 0, history: [] } }, forbid: ['other-account'] }] };
  const result = await runHttpVector(vector, fake(async () => response({ balance_microdollars: 1, history: ['extra'], owner: 'other-account' })));
  expect(result.some(s => s.includes('balance_microdollars'))).toBe(true);
  expect(result.some(s => s.includes('array length'))).toBe(true);
  expect(result.some(s => s.includes('disclosed forbidden'))).toBe(true);
});

it('does not pass a correct-looking result with missing HTTP headers', async () => {
  const result = await runHttpVector({ id: 'bad-envelope', steps: [{ request: { method: 'GET', path: '/v1/statement' } }] }, fake(async () => ({ status: 200, body: {} })));
  expect(result).toHaveLength(2);
});
