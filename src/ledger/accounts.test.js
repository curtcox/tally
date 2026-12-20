import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_TYPE, ACCOUNT_TYPES, CLEARING, CONSTRAINED, FEES,
  holdAccount, openingAccount, parseAccount, revenueAccount, userAccount
} from './accounts.js';
import { RULES } from './rules.js';

describe('ACCOUNT_TYPES', () => {
  it('derives ACCOUNT_TYPE, CONSTRAINED and parseAccount from one table', () => {
    expect(Object.keys(ACCOUNT_TYPE)).toEqual(Object.keys(ACCOUNT_TYPES));
    for (const type of Object.keys(ACCOUNT_TYPES)) expect(ACCOUNT_TYPE[type]).toBe(type);
    expect([...CONSTRAINED].sort()).toEqual(
      Object.entries(ACCOUNT_TYPES).filter(([, spec]) => spec.constrained).map(([type]) => type).sort()
    );
    expect(parseAccount(userAccount('alice'))).toEqual({ id: 'user:alice', type: ACCOUNT_TYPE.user, owner: 'alice', service: null });
    expect(parseAccount(holdAccount('alice', 'cronly'))).toEqual({ id: 'hold:alice:cronly', type: ACCOUNT_TYPE.hold, owner: 'alice', service: 'cronly' });
    expect(parseAccount(revenueAccount('cronly'))).toEqual({ id: 'revenue:cronly', type: ACCOUNT_TYPE.revenue, owner: null, service: 'cronly' });
    expect(parseAccount(openingAccount('cronly'))).toEqual({ id: 'opening:cronly', type: ACCOUNT_TYPE.opening, owner: null, service: 'cronly' });
    expect(parseAccount(CLEARING)).toEqual({ id: CLEARING, type: ACCOUNT_TYPE.clearing, owner: null, service: null });
    expect(parseAccount(FEES)).toEqual({ id: FEES, type: ACCOUNT_TYPE.fees, owner: null, service: null });
    expect(() => parseAccount(null)).toThrow(/Not a ledger account id/);
    expect(() => parseAccount('other:alice')).toThrow(/Not a ledger account id/);
  });

  it('covers every account type referenced by RULES', () => {
    const known = new Set(Object.keys(ACCOUNT_TYPES));
    for (const rule of Object.values(RULES)) {
      for (const type of [...rule.debit, ...rule.credit]) expect(known.has(type)).toBe(true);
    }
  });
});
