#!/usr/bin/env node
/** Prints the Worker secrets as JSON for `wrangler secret bulk` (values come from the CI environment). */
const SECRETS = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'OPERATOR_KEY'];
process.stdout.write(JSON.stringify(Object.fromEntries(SECRETS.filter(n => process.env[n]).map(n => [n, process.env[n]]))));
