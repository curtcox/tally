// Auto-recharge from a saved card (STATUS B1, T12).
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { runRecharges } from '../payments/recharge.js';
import { cardCostCents, centsToMicro } from '../ledger/money.js';

const CHATGPT = { 'Signature-Agent': '"https://chatgpt.com"', 'Signature-Input': 'sig1=("@authority" "signature-agent");created=1;expires=2;keyid="k";tag="web-bot-auth"', Signature: 'sig1=:AAAA:' };
const RULE = { below_microdollars: 5_000_000, amount_microdollars: 20_000_000 };
const CARD = centsToMicro(cardCostCents(2_000));

let t;
beforeEach(async () => { t = await makeEnv(); await t.registerService('cronly'); });

/** A $20 top-up (the first-week cap) that saves the card. */
async function saveCard(acct = 'alice') {
  const r = await t.user(acct, 'POST', '/v1/topups', { body: { credit_microdollars: 20_000_000, save_card: true } });
  expect(r.body).toMatchObject({ session_id: expect.any(String) });
  expect((await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id)))).status).toBe(200);
}
const statement = async (acct = 'alice') => (await t.user(acct, 'GET', '/v1/statement')).body;
const spend = amount => t.user('alice', 'POST', '/v1/allowances/cronly', { body: { amount_microdollars: amount } });
const later = ms => { const at = Date.now() + ms; t.ledger.now = () => at; };

describe('auto-recharge', () => {
  it('saves a card at a top-up, then charges it off-session when the balance falls below the rule', async () => {
    await saveCard();
    const checkout = t.stripe.calls.find(c => c.path === '/v1/checkout/sessions');
    expect(checkout.form.get('customer_creation')).toBe('always');
    expect(checkout.form.get('payment_intent_data[setup_future_usage]')).toBe('off_session');
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: RULE })).body).toMatchObject({ card_saved: true, rule: { ...RULE, status: 'active' } });

    expect(await runRecharges(t.env)).toEqual([]); // $20 is not below $5
    await spend(16_000_000);
    const [run] = await runRecharges(t.env);
    expect(run.outcome).toBe('succeeded');
    const intent = [...t.stripe.intents.values()][0];
    expect(intent).toMatchObject({ amount: 2_000 + cardCostCents(2_000), customer: expect.stringMatching(/^cus_/), metadata: { recharge_id: run.id } });
    expect(t.stripe.calls.find(c => c.path === '/v1/payment_intents' && c.method === 'POST').form.get('off_session')).toBe('true');

    const s = await statement();
    expect(s.balance_microdollars).toBe(24_000_000);
    expect(s.history[0]).toMatchObject({ kind: 'topup', amount_microdollars: 20_000_000, memo: 'auto-recharge' });
    expect(s.payments[0]).toMatchObject({ id: intent.id, credit: 20_000_000, card_cost: CARD, refundable: 20_000_000 });
    expect(s.recharge).toMatchObject({ attempts_today: 1, max_per_day: 3, last_attempt: { status: 'succeeded' } });
    // Stripe's webhook for the same intent is a duplicate, and nothing more is due.
    const hook = await t.send(await t.stripe.webhook(t.stripe.intentEvent('payment_intent.succeeded', intent)));
    expect(hook.body.result).toMatchObject({ duplicate: true });
    expect(await runRecharges(t.env)).toEqual([]);
    expect((await t.operator('GET', '/health?deep=1')).body.books.ok).toBe(true);
  });

  it('needs a saved card, and only the user sets it up: not an agent browser', async () => {
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: RULE })).body.code).toBe('no_saved_card');
    expect((await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000, save_card: true }, headers: CHATGPT })).body.code).toBe('agent_cannot_save_card');
    await saveCard();
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: RULE, headers: CHATGPT })).body.code).toBe('agent_cannot_set_recharge');
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: { ...RULE, amount_microdollars: 20_000_001 } })).body.code).toBe('invalid_amount');
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: { ...RULE, amount_microdollars: 1_000_000 } })).body.code).toBe('invalid_amount');
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: { ...RULE, below_microdollars: -1 } })).body.code).toBe('invalid_amount');
    // In its first week an account recharges at most the first-week cap, as it tops up.
    expect((await t.user('alice', 'PUT', '/v1/recharge', { body: { ...RULE, amount_microdollars: 50_000_000 } })).body).toMatchObject({ code: 'invalid_amount', maximum_microdollars: 20_000_000 });
    // A second card-saving top-up reuses the customer.
    const first = [...t.stripe.customers][0];
    await saveCard();
    expect(t.stripe.calls.filter(c => c.path === '/v1/checkout/sessions').pop().form.get('customer')).toBe(first);
  });

  it.each(['false', undefined, 'invalid'])('stops scheduled money when launch approval is %s, and resumes when reopened', async approval => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE }); await spend(16_000_000);
    t.env.LAUNCH_APPROVED = approval;
    const calls = t.stripe.calls.length;
    expect(await runRecharges(t.env)).toEqual([]);
    expect(t.stripe.calls).toHaveLength(calls);
    expect((await statement()).recharge).toMatchObject({ attempts_today: 0, rule: { status: 'active' } });
    t.env.LAUNCH_APPROVED = 'true';
    expect((await runRecharges(t.env))[0].outcome).toBe('succeeded');
  });

  it('pauses the rule when the card is declined, until the user saves it again', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE }); await spend(16_000_000);
    t.stripe.fail = { path: '/v1/payment_intents', status: 402, code: 'card_declined' };
    expect((await runRecharges(t.env))[0].outcome).toBe('card_declined');
    expect((await statement()).recharge.rule).toMatchObject({ status: 'paused', paused_reason: 'card_declined' });
    t.stripe.fail = null;
    expect(await runRecharges(t.env)).toEqual([]);
    await t.user('alice', 'PUT', '/v1/recharge', { body: RULE });
    expect((await runRecharges(t.env))[0].outcome).toBe('succeeded');
  });

  it('a card that needs its holder (3-D Secure) pauses the rule too', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE }); await spend(16_000_000);
    t.stripe.rechargeStatus = 'requires_action';
    expect((await runRecharges(t.env))[0].outcome).toBe('requires_action');
    expect((await statement()).recharge.rule.paused_reason).toBe('requires_action');
  });

  it('charges at most 3 times in 24 hours', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE });
    for (let i = 0; i < 3; i++) {
      await spend((await statement()).balance_microdollars - 1_000_000);
      expect((await runRecharges(t.env))[0].outcome).toBe('succeeded');
    }
    await spend((await statement()).balance_microdollars - 1_000_000);
    expect(await runRecharges(t.env)).toEqual([]);
    later(86_400_001);
    expect((await runRecharges(t.env))[0].outcome).toBe('succeeded');
    expect(t.stripe.intents.size).toBe(4);
  });

  it('sends an unanswered charge again with the same id, so Stripe charges once', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE }); await spend(16_000_000);
    t.stripe.fail = { path: '/v1/payment_intents', status: 500 };
    const [first] = await runRecharges(t.env);
    expect(first.outcome).toBe('retry');
    t.stripe.fail = null;
    expect(await runRecharges(t.env)).toEqual([]); // too soon to resend
    later(61_000);
    t.env.LAUNCH_APPROVED = 'false';
    const calls = t.stripe.calls.length;
    expect(await runRecharges(t.env)).toEqual([]);
    expect(t.stripe.calls).toHaveLength(calls);
    t.env.LAUNCH_APPROVED = 'true';
    const [again] = await runRecharges(t.env);
    expect(again).toEqual({ id: first.id, outcome: 'succeeded' });
    const keys = t.stripe.calls.filter(c => c.path === '/v1/payment_intents' && c.method === 'POST').map(c => c.headers['Idempotency-Key']);
    expect(new Set(keys)).toEqual(new Set([`recharge:${first.id}`]));
  });

  it('books a charge that was still processing when Stripe\'s webhook says it succeeded, or pauses on failure', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE }); await spend(16_000_000);
    t.stripe.rechargeStatus = 'processing';
    expect((await runRecharges(t.env))[0].outcome).toBe('processing');
    const intent = [...t.stripe.intents.values()][0];
    t.env.LAUNCH_APPROVED = 'false';
    const hook = await t.send(await t.stripe.webhook(t.stripe.intentEvent('payment_intent.succeeded', intent, { status: 'succeeded', amount_received: intent.amount })));
    expect(hook.body.result).toMatchObject({ duplicate: false });
    expect((await statement()).balance_microdollars).toBe(24_000_000);

    t.env.LAUNCH_APPROVED = 'true';
    await spend(20_000_000);
    later(61_000);
    expect((await runRecharges(t.env))[0].outcome).toBe('processing');
    const second = [...t.stripe.intents.values()][1];
    await t.send(await t.stripe.webhook(t.stripe.intentEvent('payment_intent.payment_failed', second, { status: 'requires_payment_method', last_payment_error: { code: 'insufficient_funds' } })));
    expect((await statement()).recharge.rule).toMatchObject({ status: 'paused', paused_reason: 'insufficient_funds' });
  });

  it('turning it off forgets the card and deletes it at Stripe', async () => {
    await saveCard(); await t.user('alice', 'PUT', '/v1/recharge', { body: RULE });
    const r = await t.user('alice', 'DELETE', '/v1/recharge');
    expect(r.body).toEqual({ card_saved: false, card_deleted_at_processor: true });
    expect(t.stripe.customers.size).toBe(0);
    expect((await statement()).recharge).toMatchObject({ card_saved: false, rule: null });
    await spend(16_000_000);
    expect(await runRecharges(t.env)).toEqual([]);
  });
});
