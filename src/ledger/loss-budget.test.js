// The loss budget (STATUS B11): past it, no new money comes in and everything else goes on.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { runRecharges } from '../payments/recharge.js';

const fee = (t, id, amount) => t.ledger.call('processor_fee', { principal: { type: 'system', id: 'stripe' }, fee_id: id, fee_microdollars: amount });
let t; let key;
beforeEach(async () => { t = await makeEnv({ LOSS_BUDGET_MICRODOLLARS: '1000000' }); key = await t.registerService('cronly'); });
const topup = () => t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 5_000_000 } });

describe('loss budget', () => {
  it('lets top-ups through up to the budget and refuses them past it', async () => {
    fee(t, 'f1', 1_000_000);
    expect((await topup()).status).toBe(200);
    expect((await t.operator('GET', '/v1/admin/books')).body.loss_budget).toEqual({ budget_microdollars: 1_000_000, loss_microdollars: 1_000_000, reached: false });
    fee(t, 'f2', 1);
    expect(await topup()).toMatchObject({ status: 503, body: { code: 'loss_budget_reached' } });
    expect((await t.operator('GET', '/v1/admin/books')).body.loss_budget.reached).toBe(true);
  });

  it('refuses paid sign-ups past it, and still allows spending', async () => {
    await t.topup('alice'); // card cost comes in too, so lose well past the budget
    fee(t, 'f1', 5_000_000);
    const signup = await t.service(key, 'POST', '/v1/service/signups', { body: { account: 'new', credit_microdollars: 5_000_000, return_url: 'https://tally.test/' } });
    expect(signup).toMatchObject({ status: 503, body: { code: 'loss_budget_reached' } });
    expect((await t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: 1_000_000 } })).status).toBe(200);
  });

  it('starts no new recharge past it', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 20_000_000, save_card: true } });
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id)));
    await t.user('alice', 'PUT', '/v1/recharge', { body: { below_microdollars: 50_000_000, amount_microdollars: 20_000_000 } });
    fee(t, 'f1', 9_000_000);
    expect(await runRecharges(t.env)).toEqual([]);
  });
});
