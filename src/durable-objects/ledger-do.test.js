import { describe, expect, it } from 'vitest';
import { OP_ACCESS, OPS } from './ledger-do.js';
import { makeLedger, user, service } from '../../test-utils/ledger.js';

describe('LedgerDO OPS table', () => {
  it('declares a known access policy, idempotent flag and handler for every op', () => {
    const known = new Set(Object.values(OP_ACCESS));
    for (const [name, spec] of Object.entries(OPS)) {
      expect(known.has(spec.access), `${name} must declare an access policy from OP_ACCESS`).toBe(true);
      expect(typeof spec.idempotent, `${name} must declare boolean idempotent`).toBe('boolean');
      expect(typeof spec.handler, `${name} must declare a handler function`).toBe('function');
    }
  });

  it('refuses missing and unauthorized principals for every restricted op in call()', () => {
    const L = makeLedger();
    const restricted = Object.entries(OPS).filter(([, spec]) => spec.access !== OP_ACCESS.PUBLIC && spec.access !== OP_ACCESS.INTERNAL);
    for (const [name, spec] of restricted) {
      expect(() => L.op(name, {}), `${name} without principal`).toThrow(expect.objectContaining({ status: 403, code: 'forbidden' }));
      const wrong = spec.access === OP_ACCESS.USER ? service('cronly') : user('alice');
      expect(() => L.op(name, { principal: wrong }), `${name} with wrong principal`).toThrow(expect.objectContaining({ status: 403, code: 'forbidden' }));
    }
  });

  it('checks processor_fee, external_refund and dispute in call() before touching the book', () => {
    const L = makeLedger();
    for (const op of ['processor_fee', 'external_refund', 'dispute']) {
      expect(() => L.op(op, {})).toThrow(expect.objectContaining({ status: 403, code: 'forbidden' }));
      expect(() => L.op(op, { principal: user('alice') })).toThrow(expect.objectContaining({ status: 403, code: 'forbidden' }));
      expect(() => L.op(op, { principal: service('cronly') })).toThrow(expect.objectContaining({ status: 403, code: 'forbidden' }));
    }
  });
});
