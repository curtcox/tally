/**
 * Where "Report a problem" sends its reports: the operator's own SubEtha topic, and the public key
 * they are sealed to. It comes from the `PROBLEM_REPORTS` variable, as the JSON line that
 * `subetha reports init` prints. The deployment supplies it and wrangler.toml never does, so a fork
 * can't send its users' reports to somebody else. Missing, or wrong in any way, means no button.
 */
const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const MAX_DAYS = 90; // the longest SubEtha keeps a report

const hasExactly = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();

/** A public P-256 key and nothing else: a private key's `d` is refused, not dropped. */
const isPublicKey = key => hasExactly(key, ['kty', 'crv', 'x', 'y']) && key.kty === 'EC' && key.crv === 'P-256' &&
  [key.x, key.y].every(n => typeof n === 'string' && COORDINATE.test(n));

const isSettings = value => hasExactly(value, ['topic', 'key', 'days']) &&
  typeof value.topic === 'string' && TOPIC.test(value.topic) && isPublicKey(value.key) &&
  Number.isInteger(value.days) && value.days >= 1 && value.days <= MAX_DAYS;

/** `{ topic, key, days }` for this deployment, or null when reports are off. */
export function problemReports(env = {}) {
  if (!env.PROBLEM_REPORTS) return null;
  let value;
  try { value = JSON.parse(env.PROBLEM_REPORTS); } catch { return null; }
  return isSettings(value) ? value : null;
}
