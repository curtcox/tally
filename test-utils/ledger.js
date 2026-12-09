/**
 * A LedgerDO over node:sqlite with a controllable clock, plus helpers for the common principals.
 * `ledger.op(name, args)` calls an operation directly (synchronously); `ledger.fetch(name, args)`
 * goes through the object's HTTP interface like the Worker does.
 */
import { LedgerDO } from '../src/durable-objects/ledger-do.js';
import { SqliteStorage, testClock } from './sqlite-storage.js';

export const STRIPE = Object.freeze({ type: 'system', id: 'stripe' });
export const OPERATOR = Object.freeze({ type: 'operator', id: 'owner' });
export const user = id => ({ type: 'user', id });
export const service = id => ({ type: 'service', id });

let keys = 0;
/** A fresh idempotency key. */
export const key = () => `k${++keys}`;

export function makeLedger(env = {}) {
  const storage = new SqliteStorage(); const clock = testClock();
  const ctx = { storage, blockConcurrencyWhile: fn => fn() };
  const object = new LedgerDO(ctx, env);
  object.now = clock.now;
  const ledger = {
    object, storage, clock, book: object.book,
    op: (name, args = {}) => object.call(name, args),
    /** A write: adds a fresh idempotency key and a request hash unless given. */
    write: (name, args = {}) => object.call(name, { idempotency_key: key(), request_hash: JSON.stringify(args), ...args }),
    async fetch(name, args = {}) {
      const res = await object.fetch(new Request('https://ledger/', { method: 'POST', body: JSON.stringify({ op: name, args }) }));
      return { status: res.status, body: await res.json() };
    },
    register(id, settings = {}) { return object.call('register_service', { principal: OPERATOR, id, name: id, settings }); },
    topup(acct, credit = 10_000_000, cardCost = 0, session = `cs_${key()}`) {
      return object.call('topup', { principal: STRIPE, session_id: session, payment_intent: `pi_${session}`, account: acct, credit_microdollars: credit, card_cost_microdollars: cardCost });
    },
    balance: id => object.book.balance(id),
    check: () => object.call('check')
  };
  return ledger;
}
