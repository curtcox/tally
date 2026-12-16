// The published books (task published-books): right totals, closed months only, nobody named.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../test-utils/env.js';
import { tables } from '../frontend/js/books.js';
import { BOOKS_FORMAT, buildBooks, reserveTarget } from './books.js';
import { annualFixedCosts, FIXED_COSTS, monthlyShare } from './fixed-costs.js';

const STRIPE = { type: 'system', id: 'stripe' };
const OWNER = { type: 'operator', id: 'owner' };
const DEC = Date.UTC(2026, 11, 12); const JAN = Date.UTC(2027, 0, 1);
let t; let now;
const books = async () => (await t.call('GET', '/v1/books')).body;
const settle = (amount, kind = 'settle') => t.ledger.call(kind, kind === 'settle'
  ? { principal: { type: 'service', id: 'cronly' }, items: [{ settlement_id: `s${now}${amount}`, account: 'alice', amount_microdollars: amount, count: 1 }] }
  : { principal: { type: 'service', id: 'cronly' }, account: 'alice', amount_microdollars: amount, idempotency_key: `c${now}`, request_hash: 'h' });

beforeEach(async () => {
  t = await makeEnv(); now = DEC; t.ledger.now = () => now;
  const as = { principal: OWNER, request_hash: 'h' };
  t.ledger.call('register_service', { ...as, id: 'cronly', name: 'cronly', settings: {}, keyHash: 'a'.repeat(64) });
  t.ledger.call('topup', { principal: STRIPE, session_id: 'cs_secret', payment_intent: 'pi_secret', account: 'alice', credit_microdollars: 10_000_000, card_cost_microdollars: 610_000 });
  t.ledger.call('processor_fee', { principal: STRIPE, fee_id: 'f1', fee_microdollars: 600_000 });
  t.ledger.call('allocate', { principal: { type: 'user', id: 'alice' }, service: 'cronly', amount_microdollars: 5_000_000, idempotency_key: 'a', request_hash: 'h' });
  t.ledger.call('lease', { principal: { type: 'service', id: 'cronly' }, account: 'alice', want_microdollars: 4_000_000, idempotency_key: 'l', request_hash: 'h' });
});

describe('GET /v1/books', () => {
  it('shows a month only after it has closed', async () => {
    expect(settle(1_000_000).results[0].code).toBeUndefined();
    expect((await books()).months).toEqual([]);
    now = JAN + 3_599_999; expect((await books()).months).toEqual([]);
    now = JAN + 3_600_000; expect((await books()).months.map(m => m.month)).toEqual(['2026-12']);
  });

  it('adds up revenue, card processing and losses in the month each was posted', async () => {
    settle(1_000_000); settle(200_000, 'service_credit');
    now = JAN + 86_400_000;
    t.ledger.call('dispute', { principal: STRIPE, dispute_id: 'dp_secret', payment_intent: 'pi_secret', amount_microdollars: 10_610_000, fee_microdollars: 15_000_000 });
    const loss = -t.ledger.book.balance('stripe:fees') + 10_000;
    now = Date.UTC(2027, 1, 2);
    const { months } = await books();
    expect(months).toHaveLength(2);
    expect(months[0]).toMatchObject({ month: '2026-12', service_revenue_microdollars: 800_000, card_processing_net_microdollars: 10_000, payment_losses_microdollars: 0, revenue_kept_microdollars: 810_000 });
    expect(months[1]).toMatchObject({ month: '2027-01', service_revenue_microdollars: 0, card_processing_net_microdollars: 0, payment_losses_microdollars: loss, revenue_kept_microdollars: -loss });
    expect(loss).toBeGreaterThan(15_000_000);
  });

  it('bounds what services may still owe by what they settled, once a month has closed', async () => {
    settle(1_000_000); settle(200_000, 'service_credit');
    expect((await books()).reserve.target_microdollars).toBeNull();
    now = JAN + 3_600_000;
    expect((await books()).reserve.parts.service_obligations_microdollars).toBe(782_000);
  });

  it('keeps top-up fees apart from what services took in', async () => {
    t.ledger.call('topup', { principal: STRIPE, session_id: 'cs_2', account: 'bob', credit_microdollars: 10_000_000, card_cost_microdollars: 0, topup_fee_microdollars: 500_000 });
    now = JAN + 3_600_000;
    expect((await books()).months[0]).toMatchObject({ service_revenue_microdollars: 0, topup_fees_microdollars: 500_000, revenue_kept_microdollars: 510_000 });
  });

  it('counts a reversal against the kind it reverses', async () => {
    t.ledger.call('external_refund', { principal: STRIPE, stripe_refund_id: 're_secret', payment_intent: 'pi_secret', amount_microdollars: 10_000_000 });
    const id = t.ledger.book.row("SELECT id FROM txns WHERE kind = 'refund'").id;
    t.ledger.call('reversal', { principal: OWNER, txn_id: id, idempotency_key: 'r', request_hash: 'h' });
    now = JAN + 3_600_000;
    expect((await books()).months[0].payment_losses_microdollars).toBe(0);
  });

  it('names no account, payment or transaction, and no user balance', async () => {
    settle(1_000_000); now = JAN + 3_600_000;
    const text = JSON.stringify(await books());
    expect(text).not.toMatch(/alice|owner"|secret|txn_|cs_|pi_|hold:|user:/);
    expect(text).not.toContain('10000000,');
  });

  it('keeps at most twelve months', async () => {
    now = Date.UTC(2028, 5, 2);
    const { months } = await books();
    expect(months).toHaveLength(12);
    expect([months[0].month, months[11].month]).toEqual(['2027-06', '2028-05']);
  });
});

describe('reserve and costs', () => {
  const month = { month: '2026-12', service_revenue_microdollars: 5, card_processing_net_microdollars: 0, payment_losses_microdollars: 0, revenue_kept_microdollars: 20_000_000 };

  it('leaves unverified figures null, never zero', () => {
    const b = buildBooks([month]);
    expect(b).toMatchObject({ format: BOOKS_FORMAT, months: [{ usage_costs_microdollars: null, surplus_microdollars: null }],
      reserve: { target_microdollars: null, known_parts_microdollars: 1_660_000_000, held_microdollars: 0, held_status: 'confirmed_by_operator' } });
    expect(buildBooks([], { held: null }).reserve).toMatchObject({ held_microdollars: null, held_status: 'unverified' });
    expect(tables(buildBooks([], { held: null })).reserve.rows.at(-1)).toEqual(['Held', 'Not verified']);
  });

  it('completes the totals once the inputs are known', () => {
    const b = buildBooks([month], { usage: { '2026-12': 0 }, settled: 1_000_001, held: { microdollars: 7, confirmed_on: '2027-01-05' } });
    expect(b.months[0].surplus_microdollars).toBe(20_000_000 - monthlyShare(annualFixedCosts()));
    expect(b.reserve).toMatchObject({ target_microdollars: 1_660_782_001, held_microdollars: 7, held_status: 'confirmed_by_operator' });
    expect(reserveTarget().parts.shared_fixed_costs_12_months_microdollars).toBe(60_000_000);
  });

  it('publishes the same bills in the prices', async () => {
    expect((await t.call('GET', '/v1/prices')).body.costs.fixed).toEqual(FIXED_COSTS);
    expect(annualFixedCosts()).toBe(236_500_000);
  });
});
