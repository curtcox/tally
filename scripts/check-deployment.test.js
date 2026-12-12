import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('./check-deployment.mjs', import.meta.url));
const SETTINGS = { CLOUDFLARE_API_TOKEN: 'dummy', CLOUDFLARE_ACCOUNT_ID: 'dummy', STRIPE_SECRET_KEY: 'rk_test_dummy',
  STRIPE_WEBHOOK_SECRET: 'whsec_dummy', OPERATOR_KEY: 'dummy-operator-key-0000000000000000', OPERATOR_ACCOUNT: 'local-operator',
  STRIPE_CREDIT_PRODUCT_ID: 'prod_dummy_credit', STRIPE_CARD_COST_PRODUCT_ID: 'prod_dummy_cost' };
const check = overrides => spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...SETTINGS, ...overrides } });

it.each(['sk_test_dummy', 'rk_test_dummy'])('accepts test keys for the isolated preview (%s)', STRIPE_SECRET_KEY => {
  expect(check({ DEPLOY_TARGET: 'preview', STRIPE_SECRET_KEY }).status).toBe(0);
});

it.each(['sk_live_private_dummy', 'rk_live_private_dummy', 'unknown_private_dummy'])('refuses a preview key outside test mode without printing it', STRIPE_SECRET_KEY => {
  const result = check({ DEPLOY_TARGET: 'preview', STRIPE_SECRET_KEY });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('test-mode key');
  expect(result.stdout + result.stderr).not.toContain(STRIPE_SECRET_KEY);
});

it('permits live keys for production, and refuses missing settings, a short operator key or unknown target', () => {
  expect(check({ STRIPE_SECRET_KEY: 'rk_live_dummy' }).status).toBe(0);
  expect(check({ OPERATOR_ACCOUNT: '' }).stderr).toContain('Missing deployment settings: OPERATOR_ACCOUNT');
  expect(check({ OPERATOR_KEY: 'short' }).status).toBe(1);
  expect(check({ DEPLOY_TARGET: 'other' }).stderr).toContain('Unknown DEPLOY_TARGET');
});

it('keeps production closed with test settings and requires live credentials before opening', () => {
  expect(check({ LAUNCH_APPROVED: 'false' }).status).toBe(0);
  expect(check({ LAUNCH_APPROVED: 'true' }).stderr).toContain('live-mode Stripe key');
  expect(check({ LAUNCH_APPROVED: 'true', STRIPE_SECRET_KEY: 'rk_live_dummy' }).status).toBe(0);
  expect(check({ DEPLOY_TARGET: 'preview', LAUNCH_APPROVED: 'true' }).status).toBe(0);
});
