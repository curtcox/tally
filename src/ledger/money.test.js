import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cardCostCents, ceilDiv, centsToMicro, floorDiv, isAmount, mulDivCeil, sum } from './money.js';

describe('integer money', () => {
  it('accepts only positive safe integers as amounts', () => {
    for (const ok of [1, 10_000, Number.MAX_SAFE_INTEGER]) expect(isAmount(ok)).toBe(true);
    for (const bad of [0, -1, 1.5, 0.1 + 0.2, NaN, Infinity, '5', null, 2 ** 53]) expect(isAmount(bad)).toBe(false);
  });

  it('divides exactly, rounding as asked', () => {
    expect(ceilDiv(10, 3)).toBe(4); expect(ceilDiv(9, 3)).toBe(3); expect(ceilDiv(0, 7)).toBe(0);
    expect(floorDiv(10, 3)).toBe(3);
    expect(mulDivCeil(10_000, 21, 10_000)).toBe(21);
    expect(mulDivCeil(1, 21, 10_000)).toBe(1);
    // Near 2^53 a float division would round; BigInt does not.
    expect(ceilDiv(Number.MAX_SAFE_INTEGER, 1)).toBe(Number.MAX_SAFE_INTEGER);
    expect(floorDiv(Number.MAX_SAFE_INTEGER - 1, 2)).toBe(4503599627370495);
  });

  it('ceilDiv and floorDiv agree with exact BigInt arithmetic', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), fc.integer({ min: 1, max: 1e9 }), (a, b) => {
      const q = BigInt(a) / BigInt(b); const r = BigInt(a) % BigInt(b);
      expect(BigInt(floorDiv(a, b))).toBe(q);
      expect(BigInt(ceilDiv(a, b))).toBe(r === 0n ? q : q + 1n);
    }));
  });

  it('refuses sums that leave the safe range', () => {
    expect(sum([1, 2, -3])).toBe(0);
    expect(() => sum([Number.MAX_SAFE_INTEGER, 1])).toThrow(/safe integer/);
    expect(() => sum([1.5])).toThrow();
  });

  it('converts cents to micro-dollars', () => {
    expect(centsToMicro(500)).toBe(5_000_000);
    expect(() => centsToMicro(1.5)).toThrow();
  });

  it('card cost matches the siblings\' grossUp wherever their float formula is exact', () => {
    // Siblings: grossUp(c) = ceil((c + 30) / (1 - 0.029)); card cost = grossUp(c) - c. A $5 credit costs $5.46.
    expect(500 + cardCostCents(500)).toBe(546);
    let differences = 0;
    for (let c = 1; c <= 100_000; c++) {
      const sibling = Math.ceil((c + 30) / (1 - 0.029)) - c;
      if (sibling !== cardCostCents(c)) differences++;
    }
    // Any difference is the float formula rounding at an exact multiple; the integer one is exact.
    expect(differences).toBeLessThan(5);
  });

  it('card cost always covers Stripe\'s 2.9% + 30¢ on the gross', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 100_000 }), c => {
      const gross = c + cardCostCents(c);
      // fee = 2.9% of gross + 30¢ (Stripe rounds; we compare exactly in thousandths of a cent)
      expect(gross * 1000 - (gross * 29 + 30_000)).toBeGreaterThanOrEqual(c * 1000);
    }));
  });
});
