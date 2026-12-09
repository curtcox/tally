/**
 * Dollars ↔ integer micro-dollars as strings, with no floats (AGENTS.md: integer micro-dollars only).
 */

/** "12.34" → 12340000. Up to six decimals; returns null for anything else. */
export function parseDollars(text) {
  const m = /^\s*\$?\s*(\d{1,9})(?:\.(\d{0,6}))?\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  return Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'));
}

/** 12340000 → "$12.34"; fractions of a cent keep their digits ("$0.0012"). */
export function formatDollars(micro) {
  if (!Number.isSafeInteger(micro)) return '—';
  const sign = micro < 0 ? '−' : '';
  const abs = Math.abs(micro);
  const whole = String(Math.trunc(abs / 1_000_000)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = String(abs % 1_000_000).padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${sign}$${whole}.${frac}`;
}
