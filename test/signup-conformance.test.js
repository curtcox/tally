import { expect, it } from 'vitest';
import * as adapter from '../test-utils/user-conformance-adapter.mjs';
import { readHttpVectors, runHttpVector } from '../test-utils/http-vectors.mjs';

const vectors = readHttpVectors(['paid-signups.json']);
it.each(vectors.map(vector => [vector.id, vector]))('signup vector: %s', async (_id, vector) => {
  expect(await runHttpVector(vector, adapter)).toEqual([]);
});
