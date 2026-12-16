// The top-up fee (DECISIONS T27): 5% of the credit, at most $5, only where it is switched on.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { makeLedger, STRIPE } from '../../test-utils/ledger.js';
import { quote } from '../../frontend/js/quote.js';
import { topupCharges } from '../ledger/money.js';
import { runRecharges } from '../payments/recharge.js';
import { TOPUP_FEE, topupFeeRule } from '../prices.js';

const ON = { STRIPE_TOPUP_FEE_PRODUCT_ID: 'prod_fee' };
const balance = (t, id) => t.ledger.book.balance(id);
const pay = async (t, id) => t.send(await t.stripe.webhook(t.stripe.completed(id)));

describe('the rule', () => {
  it.each([[500, 25, 47], [501, 26, 47], [2000, 100, 94], [10000, 500, 345], [100000, 500, 3033]])('%i¢ of credit adds a %i¢ fee and %i¢ card cost', (credit, fee, card) => {
    expect(topupCharges(credit, TOPUP_FEE)).toEqual({ fee, card });
    // Stripe's 2.9% + 30¢ of the whole payment comes out of the card cost, not the fee.
    expect(card * 1000).toBeGreaterThanOrEqual((credit + fee + card) * 29 + 30_000);
  });
  it('is off until the deployment has a product for it', () => {
    expect(topupFeeRule({})).toEqual({ per_mille: 0, max_cents: 0 });
    expect(topupCharges(1000, topupFeeRule({}))).toEqual({ fee: 0, card: 61 });
  });
});

describe('a top-up with the fee', () => {
  let t;
  beforeEach(async () => { t = await makeEnv(ON); });

  it('shows it as its own line, books it to tally and leaves the credit whole', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    expect(r.body).toMatchObject({ credit_microdollars: 10_000_000, topup_fee_microdollars: 500_000, card_cost_microdollars: 630_000 });
    const { form } = t.stripe.calls.find(c => c.path === '/v1/checkout/sessions');
    expect([0, 1, 2].map(i => [form.get(`line_items[${i}][price_data][product]`), form.get(`line_items[${i}][price_data][unit_amount]`)]))
      .toEqual([['prod_credit', '1000'], ['prod_card', '63'], ['prod_fee', '50']]);
    expect((await pay(t, r.body.session_id)).status).toBe(200);
    expect(balance(t, 'user:alice')).toBe(10_000_000);
    expect(balance(t, 'revenue:tally')).toBe(500_000);
    expect(balance(t, 'stripe:fees')).toBe(630_000 - 590_000);
    expect(t.ledger.call('check').ok).toBe(true);
    const { body } = await t.user('alice', 'GET', '/v1/export');
    expect(body.state.payments[0]).toMatchObject({ credit_microdollars: 10_000_000, card_cost_microdollars: 630_000, topup_fee_microdollars: 500_000, unrefunded_microdollars: 10_000_000 });
  });

  it('is not refunded: only the credit is', async () => {
    const id = await t.topup('alice');
    const refund = amount => t.operator('POST', '/v1/admin/refunds', { body: { payment_id: id, amount_microdollars: amount } });
    expect((await refund(10_010_000)).body.code).toBe('exceeds_payment');
    expect((await refund(10_000_000)).status).toBe(200);
    expect(balance(t, 'revenue:tally')).toBe(500_000);
  });

  it('never books more than was paid', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    await t.send(await t.stripe.webhook(t.stripe.completed(r.body.session_id, { amount_total: 1010 })));
    expect([balance(t, 'user:alice'), balance(t, 'revenue:tally')]).toEqual([10_000_000, 100_000]);
  });

  it('books a session opened before the fee exactly as it was quoted', async () => {
    const off = await makeEnv();
    const r = await off.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 10_000_000 } });
    expect(off.stripe.sessions.get(r.body.session_id).metadata).not.toHaveProperty('topup_fee_microdollars');
    off.env.STRIPE_TOPUP_FEE_PRODUCT_ID = 'prod_fee';
    await pay(off, r.body.session_id);
    expect([balance(off, 'user:alice'), balance(off, 'revenue:tally')]).toEqual([10_000_000, 0]);
  });

  it('applies to paid sign-ups', async () => {
    const key = await t.registerService('dba');
    const r = await t.service(key, 'POST', '/v1/service/signups', { body: { account: 'acct_NEW', credit_microdollars: 5_000_000, return_url: 'https://tally.test/' } });
    expect(r.body).toMatchObject({ topup_fee_microdollars: 250_000, card_cost_microdollars: 470_000 });
    await pay(t, r.body.session_id);
    expect([balance(t, 'hold:acct_NEW:dba'), balance(t, 'revenue:tally')]).toEqual([5_000_000, 250_000]);
  });

  it('applies to auto-recharge', async () => {
    const r = await t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: 20_000_000, save_card: true } });
    await pay(t, r.body.session_id);
    await t.user('alice', 'PUT', '/v1/recharge', { body: { below_microdollars: 50_000_000, amount_microdollars: 20_000_000 } });
    expect((await runRecharges(t.env)).map(x => x.outcome)).toEqual(['succeeded']);
    const [intent] = t.stripe.intents.values();
    expect(intent.amount).toBe(2000 + 100 + 94);
    expect([balance(t, 'user:alice'), balance(t, 'revenue:tally')]).toEqual([40_000_000, 2_000_000]);
  });

  it('is what the prices say and the page quotes', async () => {
    const { body } = await t.call('GET', '/v1/prices');
    expect(body.topup.topup_fee).toEqual({ per_mille: 50, maximum_microdollars: 5_000_000 });
    const off = (await (await makeEnv()).call('GET', '/v1/prices')).body;
    expect(off.topup.topup_fee).toBeNull();
    for (const cents of [500, 501, 777, 2000, 9999, 10_000, 100_000]) {
      for (const [prices, rule] of [[body, TOPUP_FEE], [off, topupFeeRule({})]]) {
        const { fee, card } = topupCharges(cents, rule);
        expect(quote(cents * 10_000, prices.topup)).toEqual({ fee: fee * 10_000, card: card * 10_000, total: (cents + fee + card) * 10_000 });
      }
    }
    expect(quote(null, body.topup)).toBeNull();
    expect(quote(5_001, body.topup)).toBeNull();
  });
});

describe('the ledger', () => {
  it('keeps the id tally for itself', () => {
    expect(() => makeLedger().register('tally')).toThrow(/ledger's own/);
  });

  it('adds the fee column to a book made before it, without touching its rows', () => {
    const L = makeLedger();
    L.book.sql.exec('ALTER TABLE payments DROP COLUMN topup_fee'); L.book.sql.exec('ALTER TABLE recharge_attempts DROP COLUMN topup_fee');
    L.book.ensureAccount('user:alice');
    const { seq } = L.book.post({ kind: 'topup', principal: STRIPE, legs: [{ account: 'stripe:clearing', amount: -5 }, { account: 'user:alice', amount: 5 }] });
    L.book.sql.exec("INSERT INTO payments (id, owner, payment_intent, credit, card_cost, txn_seq, created_at) VALUES ('cs_old', 'alice', NULL, 5, 0, ?, 1)", seq);
    L.book.migrate(); L.book.migrate();
    expect(L.book.row('SELECT id, credit, topup_fee FROM payments')).toEqual({ id: 'cs_old', credit: 5, topup_fee: 0 });
    expect(() => L.book.sql.exec('UPDATE payments SET topup_fee = 1')).toThrow(/append-only/);
    expect(L.check().ok).toBe(true);
  });
});
