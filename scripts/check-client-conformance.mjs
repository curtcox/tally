#!/usr/bin/env node
/** Runs the public meter vectors against this client or a compatible local adapter module. */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLIENT_VECTORS, runClientVector } from '../test-utils/client-conformance.mjs';

const moduleUrl = process.argv[2] ? pathToFileURL(resolve(process.argv[2])) : new URL('../packages/client/src/index.js', import.meta.url);
const adapter = await import(moduleUrl.href);
let failed = 0;
for (const vector of CLIENT_VECTORS) {
  const failures = await runClientVector(vector, adapter);
  if (failures.length) {
    failed++;
    console.error(`✗ ${vector.id}\n${failures.map(message => `  ${message}`).join('\n')}`);
  }
}
console.log(`${CLIENT_VECTORS.length - failed}/${CLIENT_VECTORS.length} client conformance vectors passed.`);
process.exitCode = failed ? 1 : 0;
