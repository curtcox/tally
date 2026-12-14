import { expect, it } from 'vitest';
import { makeLedger, service, user } from '../../test-utils/ledger.js';

it('discloses rolling top-ups only to a service with a positive allowance, and revokes at zero', () => {
  const L = makeLedger(); L.register('demo'); L.register('other');
  const view = id => L.op('account_view', { principal: service(id), account: 'alice' });
  L.topup('alice', 10_000_000);
  expect(view('demo')).not.toHaveProperty('topups_12mo_microdollars');
  L.write('allocate', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  expect(view('demo').topups_12mo_microdollars).toBe(10_000_000);
  expect(view('other')).not.toHaveProperty('topups_12mo_microdollars');
  L.write('withdraw', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  expect(view('demo')).toMatchObject({ held_microdollars: 0 });
  expect(view('demo')).not.toHaveProperty('topups_12mo_microdollars');
  L.write('allocate', { principal: user('alice'), service: 'demo', amount_microdollars: 1 });
  expect(view('demo').topups_12mo_microdollars).toBe(10_000_000);
  L.clock.advance(366 * 86_400_000);
  expect(view('demo').topups_12mo_microdollars).toBe(0);
  expect(L.check().ok).toBe(true);
});

it('keeps sharing while a pending withdrawal still leaves actual funds reserved', () => {
  const L = makeLedger(); L.register('demo'); L.topup('alice');
  L.write('allocate', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  L.write('lease', { principal: service('demo'), account: 'alice', want_microdollars: 1_000_000 });
  L.write('withdraw', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  const view = () => L.op('account_view', { principal: service('demo'), account: 'alice' });
  expect(view()).toMatchObject({ withdrawal_pending: true, held_microdollars: 1_000_000, topups_12mo_microdollars: 10_000_000 });
  L.op('settle', { principal: service('demo'), items: [{ settlement_id: 'release', account: 'alice', amount_microdollars: 0, ack_withdrawal: true }] });
  expect(view()).toMatchObject({ held_microdollars: 0 });
  expect(view()).not.toHaveProperty('topups_12mo_microdollars');
});
