import { expect, it } from 'vitest';
import { makeLedger, service, user } from '../../test-utils/ledger.js';

// T29: DBA may not close a dormant account that holds money, so it alone learns yes or no.

it('tells DBA whether an account holds money anywhere, without saying how much or where', () => {
  const L = makeLedger(); L.register('dba'); L.register('demo');
  const view = (id, account = 'alice') => L.op('account_view', { principal: service(id), account });
  expect(view('dba').holds_money).toBe(false); // An account tally has never seen.
  L.topup('alice', 1_000_000);
  expect(view('dba')).toMatchObject({ holds_money: true, held_microdollars: 0 });
  // Money only in another service's allowance still counts.
  L.write('allocate', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  expect(view('dba')).toMatchObject({ holds_money: true, held_microdollars: 0 });
  expect(JSON.stringify(view('dba'))).not.toMatch(/demo|1000000/);
  L.write('lease', { principal: service('demo'), account: 'alice', want_microdollars: 1_000_000 });
  L.op('settle', { principal: service('demo'), items: [{ settlement_id: 's', account: 'alice', amount_microdollars: 1_000_000 }] });
  expect(view('dba').holds_money).toBe(false);
  expect(L.check().ok).toBe(true);
});

it('tells no other service', () => {
  const L = makeLedger(); L.register('demo'); L.topup('alice');
  L.write('allocate', { principal: user('alice'), service: 'demo', amount_microdollars: 1_000_000 });
  expect(L.op('account_view', { principal: service('demo'), account: 'alice' })).not.toHaveProperty('holds_money');
});

it('keeps ids that differ only by a suffix apart', () => {
  const L = makeLedger(); L.register('dba'); L.topup('alice2');
  expect(L.op('account_view', { principal: service('dba'), account: 'alice' }).holds_money).toBe(false);
});
