#!/usr/bin/env node
/** Runs user HTTP vectors against this Worker or an independent isolated adapter. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readHttpVectors, runHttpVector } from '../test-utils/http-vectors.mjs';

const adapter = await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : '../test-utils/user-conformance-adapter.mjs');
const vectors = readHttpVectors(['user-accounts.json', 'user-payments.json', 'user-reads.json']);
let failed = 0;
for (const vector of vectors) {
  const failures = await runHttpVector(vector, adapter);
  if (failures.length) { failed++; console.error(`✗ ${vector.id}\n${failures.map(f => `  ${f}`).join('\n')}`); }
}
console.log(`${vectors.length - failed}/${vectors.length} user-route conformance vectors passed.`);
process.exitCode = failed ? 1 : 0;
