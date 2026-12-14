import { expect, it } from 'vitest';
import { runVector } from '../test-utils/conformance.mjs';

it('rejects a forbidden top-up total even when its value is zero', async () => {
  const v = { id: 'privacy', steps: [{ as: 'service:$svc', method: 'GET', path: '/v1/service/accounts/$u',
    expect: { status: 200 }, absent: ['body.topups_12mo_microdollars'] }] };
  const run = body => runVector(v, 'negative', { register: async () => {}, send: async () => ({ status: 200, body }) });
  expect(await run({})).toEqual([]);
  expect(await run({ topups_12mo_microdollars: 0 })).toEqual([expect.stringContaining('must be absent')]);
});
