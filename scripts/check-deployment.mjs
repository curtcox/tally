#!/usr/bin/env node
/** Fails the deploy before anything is uploaded when a required secret or variable is missing. */
const REQUIRED = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'OPERATOR_KEY', 'OPERATOR_ACCOUNT', 'STRIPE_CREDIT_PRODUCT_ID', 'STRIPE_CARD_COST_PRODUCT_ID'];
const missing = REQUIRED.filter(name => !process.env[name]);
if (missing.length) { console.error(`Missing deployment settings: ${missing.join(', ')}`); process.exit(1); }
if (process.env.OPERATOR_KEY.length < 32) { console.error('OPERATOR_KEY must be at least 32 characters'); process.exit(1); }
const target = process.env.DEPLOY_TARGET || 'production';
if (!['production', 'preview'].includes(target)) { console.error('Unknown DEPLOY_TARGET'); process.exit(1); }
if (target === 'preview' && !/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY)) {
  console.error('Stripe preview requires a test-mode key'); process.exit(1);
}
if (target === 'production' && process.env.LAUNCH_APPROVED === 'true' && !/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY)) {
  console.error('Opening production requires a live-mode Stripe key'); process.exit(1);
}
console.log('Deployment settings present.');
