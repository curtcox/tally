import { describe, expect, it } from 'vitest';
import { formatDollars, parseDollars } from './money.js';

describe('statement page money', () => {
  it('parses dollars to micro-dollars without floats', () => {
    expect(parseDollars('12.34')).toBe(12_340_000);
    expect(parseDollars('$5')).toBe(5_000_000);
    expect(parseDollars('0.000001')).toBe(1);
    expect(parseDollars('0.1')).toBe(100_000);
    expect(parseDollars('1.0000001')).toBeNull();
    expect(parseDollars('-1')).toBeNull();
    expect(parseDollars('abc')).toBeNull();
  });
  it('formats micro-dollars', () => {
    expect(formatDollars(12_340_000)).toBe('$12.34');
    expect(formatDollars(1_234_567_890_000)).toBe('$1,234,567.89');
    expect(formatDollars(1_200)).toBe('$0.0012');
    expect(formatDollars(-500_000)).toBe('−$0.50');
    expect(formatDollars(0)).toBe('$0.00');
  });
});
