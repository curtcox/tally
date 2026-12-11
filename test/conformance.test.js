// This ledger against the service protocol's conformance vectors (spec/service-protocol.md).
import { expect, it } from 'vitest';
import { makeEnv } from '../test-utils/env.js';
import { VECTORS, localAuth, runVector } from '../test-utils/conformance.mjs';

it.each(VECTORS.map((v, i) => [v.id, v, i]))('%s', async (_id, vector, i) => {
  const t = await makeEnv({ ENVIRONMENT: 'local' });
  const failures = await runVector(vector, `t${i}`, {
    register: id => t.registerService(id),
    send: ({ as, method, path, body, key }) => t.call(method, path, { body, key, headers: localAuth(as) })
  });
  expect(failures).toEqual([]);
});
