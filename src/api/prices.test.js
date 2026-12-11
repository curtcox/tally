import { expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { settlementCost } from '../costs.js';

it('GET /v1/prices publishes labelled prices that match what a top-up charges', async () => {
  const t = await makeEnv();
  const { status, body } = await t.call('GET', '/v1/prices');
  expect(status).toBe(200);
  expect(body).toMatchObject({ operator: t.env.APP_ORIGIN, platform: 'cloudflare-workers', costs: { settlement_microdollars: settlementCost() } });
  const { example } = body.topup.card_cost;
  const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: example.credit_microdollars } });
  expect(r.body.card_cost_microdollars).toBe(example.card_cost_microdollars);
});
