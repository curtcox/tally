/**
 * @tally/client: the meter each first-party service vendors (unmodified) into src/vendor/tally/.
 *
 * A service meters actions locally against a lease tally granted on the user's hold for that
 * service. One local storage write per action, and no ledger call per action. It settles in
 * batches, once a count, an amount or an age is reached, and fails closed: if the lease cannot
 * cover an action and tally cannot be reached, or the user's hold cannot cover it, the action is
 * refused. The service is never owed money, because it never consumes more than it was leased.
 *
 * Money is integer micro-dollars only. Storage is the service's own Durable Object storage (or
 * anything with async `get`, `put`, `delete` and `list({ prefix })`).
 */

const DEFAULT_POLICY = Object.freeze({
  leaseWant: 50_000, // µ$ to ask for when the lease runs short (5¢)
  // Settlements are retried until tally answers (they are never dropped), with capped backoff.
  retry: Object.freeze({ baseMs: 200, maxMs: 15 * 60_000 }),
  // Used until tally sends the service's own settings with the first lease.
  settleCount: 1000, settleAmount: 10_000, settleMaxAgeMs: 24 * 3600_000
});
const STATE = 'tally:a:'; const PENDING = 'tally:s:';
const EMPTY = Object.freeze({ leased: 0, expires_at: 0, withdrawal_pending: false, consumed: 0, count: 0, since: 0, reserved: 0, reservations: {}, inflight: 0, policy: null });

const isMicro = v => Number.isSafeInteger(v) && v >= 0;
const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * Creates a meter.
 * @param {object} options
 * @param {string} options.service the service id (tally checks it against the key)
 * @param {{ fetch: (request: Request) => Promise<Response>, key: string, origin?: string }} options.ledger
 *   tally over a service binding (`env.TALLY.fetch`) or HTTPS, with the service's key
 * @param {{ get: Function, put: Function, delete: Function, list: Function }} options.storage
 * @param {Partial<typeof DEFAULT_POLICY>} [options.policy]
 * @param {() => number} [options.now] clock in ms (tests)
 * @param {(ms: number) => number} [options.jitter] backoff jitter (tests)
 */
export function createMeter({ service, ledger, storage, policy = {}, now = () => Date.now(), jitter = ms => Math.floor(Math.random() * ms) }) {
  if (!service || !ledger?.fetch || !ledger?.key || !storage) throw new Error('createMeter needs service, ledger { fetch, key } and storage');
  const opts = { ...DEFAULT_POLICY, ...policy, retry: { ...DEFAULT_POLICY.retry, ...(policy.retry ?? {}) } };
  const origin = ledger.origin ?? 'https://tally.devicebasedauth.org';
  const locks = new Map();

  /** Runs `fn` alone for `acct`: a ledger round trip lets other requests in, so state changes queue. */
  function locked(acct, fn) {
    const previous = locks.get(acct) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    locks.set(acct, tail);
    tail.then(() => { if (locks.get(acct) === tail) locks.delete(acct); });
    return run;
  }

  const load = async (acct, store = storage) => ({ ...EMPTY, reservations: {}, ...((await store.get(STATE + acct)) ?? {}) });
  const save = (acct, s, store = storage) => store.put(STATE + acct, s);
  const available = s => (now() < s.expires_at ? s.leased - s.consumed - s.reserved - s.inflight : 0);
  const settings = s => ({
    count: s.policy?.settle_count ?? opts.settleCount,
    amount: s.policy?.settle_amount_microdollars ?? opts.settleAmount,
    age: s.policy?.settle_max_age_ms ?? opts.settleMaxAgeMs
  });
  const due = s => s.withdrawal_pending || (s.count > 0 && (s.count >= settings(s).count || s.consumed >= settings(s).amount || now() - s.since >= settings(s).age));

  async function call(path, body, idempotencyKey) {
    const headers = { Authorization: `Service ${ledger.key}`, 'Content-Type': 'application/json' };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let res;
    try { res = await ledger.fetch(new Request(`${origin}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })); } catch { return { ok: false, status: 0, body: null }; }
    let parsed = null;
    try { parsed = await res.json(); } catch { /* treated as unavailable */ }
    return { ok: res.ok && parsed !== null, status: res.status, body: parsed };
  }

  function applyView(s, view) {
    if (!view || !isMicro(view.leased_microdollars)) return s;
    return { ...s, leased: view.leased_microdollars, expires_at: view.lease_expires_at ?? 0, withdrawal_pending: !!view.withdrawal_pending, policy: view.policy ?? s.policy };
  }

  /**
   * Turns unsettled consumption into a pending settlement, stored before any attempt so a retry
   * reuses its id. Returns the pending record or null.
   */
  async function stage(acct, s) {
    // Acknowledge a withdrawal only with no action still running on a reservation.
    const ack = s.withdrawal_pending && s.reserved === 0;
    if (s.consumed === 0 && !ack) return { s, pending: null };
    const pending = { id: `${service}-${randomId()}`, account: acct, amount: s.consumed, ack, attempts: 0, next_at: 0 };
    const next = { ...s, consumed: 0, count: 0, since: 0, inflight: s.inflight + pending.amount };
    await storage.put(PENDING + pending.id, pending);
    await save(acct, next);
    return { s: next, pending };
  }

  /**
   * Sends pending settlements (one batch), updating each account from its result. `held` is the
   * account whose lock the caller already holds (sync), so it is not taken again.
   */
  async function send(pendings, leaseWant = 0, held = null) {
    if (!pendings.length) return { sent: 0, failed: 0 };
    const items = pendings.map(p => ({ settlement_id: p.id, account: p.account, amount_microdollars: p.amount, ack_withdrawal: p.ack, lease_want_microdollars: p.ack ? 0 : leaseWant }));
    const r = await call('/v1/service/settlements', { items });
    const results = new Map((r.ok && Array.isArray(r.body?.results) ? r.body.results : []).map((x, i) => [items[i].settlement_id, x]));
    let failed = 0;
    for (const p of pendings) {
      const result = results.get(p.id);
      const settled = result && isMicro(result.accepted_microdollars);
      // A refusal for this item (not a transport failure) is final: tally answered and kept nothing.
      const refused = result && !settled && result.status >= 400 && result.status < 500;
      if (!settled && !refused) {
        failed++;
        const attempts = p.attempts + 1;
        const wait = Math.min(opts.retry.maxMs, opts.retry.baseMs * 2 ** Math.min(attempts, 20));
        await storage.put(PENDING + p.id, { ...p, attempts, next_at: now() + wait + jitter(wait) });
        continue;
      }
      const apply = async () => {
        // Another flush may have finished this settlement already; apply each result once.
        if (!(await storage.get(PENDING + p.id))) return;
        let s = await load(p.account);
        s = { ...s, inflight: Math.max(s.inflight - p.amount, 0) };
        if (settled) s = applyView(s, result);
        if (p.ack) s = { ...s, withdrawal_pending: settled ? !!result.withdrawal_pending : s.withdrawal_pending };
        await save(p.account, s);
        await storage.delete(PENDING + p.id);
      };
      await (p.account === held ? apply() : locked(p.account, apply));
    }
    return { sent: pendings.length - failed, failed };
  }

  /**
   * Syncs one user's lease, settling what is unsettled first: one settlement both pays for what
   * was consumed and renews the lease. A separate lease call follows only if that was not enough
   * (for example after acknowledging a withdrawal) or the settlement could not be sent. Caller
   * holds the lock.
   */
  async function sync(acct, want, need) {
    // At most two settlements: what was consumed, then (if that revealed a waiting withdrawal)
    // the acknowledgement, so the withdrawal runs in this same sync.
    for (let round = 0; round < 2; round++) {
      const staged = await stage(acct, await load(acct));
      if (!staged.pending) break;
      await send([staged.pending], want, acct);
      const s = await load(acct);
      if (s.inflight > 0) break; // tally unreachable: the lease call below decides
      if (!s.withdrawal_pending && available(s) >= need) return s;
      if (!s.withdrawal_pending || s.reserved > 0) break;
    }
    const r = await call('/v1/service/leases', { account: acct, want_microdollars: want }, `lease-${randomId()}`);
    if (!r.ok) return null;
    const s = applyView(await load(acct), r.body);
    await save(acct, s);
    return s;
  }

  /** Makes sure `amount` is available for `acct`, syncing with tally if needed. Caller holds the lock. */
  async function ensure(acct, amount) {
    let s = await load(acct);
    if (available(s) >= amount && !s.withdrawal_pending) return { ok: true, s };
    const want = Math.max(s.leased - s.inflight, 0) + Math.max(amount, opts.leaseWant);
    const synced = await sync(acct, want, amount);
    if (!synced) return { ok: false, code: 'ledger_unavailable', required_microdollars: amount };
    s = synced;
    if (available(s) >= amount) return { ok: true, s };
    return { ok: false, code: 'allowance_exhausted', required_microdollars: amount, available_microdollars: Math.max(available(s), 0) };
  }

  const checkAmount = (amount, name) => { if (!isMicro(amount)) throw new TypeError(`${name} must be a non-negative integer number of micro-dollars`); };

  return {
    /**
     * Charges one action of `price` µ$ to `acct`. `{ ok: true, settle_due }` means serve it;
     * `{ ok: false, code, required_microdollars }` means do not (answer 402 or 503).
     */
    async authorize(acct, price) {
      checkAmount(price, 'price');
      return locked(acct, async () => {
        const got = await ensure(acct, price);
        if (!got.ok) return got;
        const s = { ...got.s, consumed: got.s.consumed + price, count: got.s.count + 1, since: got.s.since || now() };
        await save(acct, s);
        return { ok: true, settle_due: due(s) };
      });
    },

    /** Holds up to `max` µ$ for an action whose cost is known only afterwards. */
    async reserve(acct, max) {
      checkAmount(max, 'max');
      return locked(acct, async () => {
        const got = await ensure(acct, max);
        if (!got.ok) return got;
        const id = randomId();
        const s = { ...got.s, reserved: got.s.reserved + max, reservations: { ...got.s.reservations, [id]: max } };
        await save(acct, s);
        return { ok: true, id, account: acct, amount: max };
      });
    },

    /** Charges `actual` (at most the reserved amount) and frees the rest. */
    async commit(reservation, actual) {
      checkAmount(actual, 'actual');
      return locked(reservation.account, async () => {
        const s = await load(reservation.account);
        const held = s.reservations[reservation.id];
        if (held === undefined) return { ok: false, code: 'unknown_reservation' };
        if (actual > held) throw new RangeError('commit cannot exceed the reserved amount');
        const { [reservation.id]: _, ...rest } = s.reservations;
        const next = { ...s, reserved: s.reserved - held, reservations: rest, consumed: s.consumed + actual, count: s.count + (actual > 0 ? 1 : 0), since: actual > 0 ? (s.since || now()) : s.since };
        await save(reservation.account, next);
        return { ok: true, settle_due: due(next) };
      });
    },

    /** Frees a reservation without charging anything. */
    release(reservation) { return this.commit(reservation, 0); },

    /** Local view: what is leased, consumed, reserved and settling, and what remains. */
    async state(acct) {
      const s = await load(acct);
      return {
        leased_microdollars: s.leased, consumed_microdollars: s.consumed, reserved_microdollars: s.reserved, settling_microdollars: s.inflight,
        remaining_microdollars: Math.max(available(s), 0), expires_at: s.expires_at, withdrawal_pending: s.withdrawal_pending, settle_due: due(s)
      };
    },

    /**
     * Settles what is due (or, with `{ all: true }` or an account, everything unsettled) and
     * retries earlier settlements whose backoff has passed. Call it from the DO alarm. Returns
     * `{ sent, failed, next_at }`, where `next_at` is when to call again (or null).
     */
    async flush(acct, { all = false } = {}) {
      const accounts = acct ? [acct] : [...(await storage.list({ prefix: STATE })).keys()].map(k => k.slice(STATE.length));
      for (const a of accounts) {
        await locked(a, async () => {
          const s = await load(a);
          if (acct || all || due(s)) await stage(a, s);
        });
      }
      const pendings = [...(await storage.list({ prefix: PENDING })).values()]
        .filter(p => (!acct || p.account === acct) && p.next_at <= now());
      let sent = 0; let failed = 0;
      for (let i = 0; i < pendings.length; i += 500) {
        const r = await send(pendings.slice(i, i + 500));
        sent += r.sent; failed += r.failed;
      }
      return { sent, failed, next_at: await this.nextFlushAt() };
    },

    /** When the next flush is needed: a retry's backoff, or the oldest unsettled consumption's age limit. */
    async nextFlushAt() {
      let next = null;
      const at = t => { next = next === null ? t : Math.min(next, t); };
      for (const p of (await storage.list({ prefix: PENDING })).values()) at(p.next_at);
      for (const s of (await storage.list({ prefix: STATE })).values()) {
        if (s.withdrawal_pending) at(now());
        else if (s.count > 0) at(s.since + (s.policy?.settle_max_age_ms ?? opts.settleMaxAgeMs));
      }
      return next;
    }
  };
}
