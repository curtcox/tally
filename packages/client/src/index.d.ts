/** Types for @tally/client (see meter.js for the full documentation). */

export interface MeterStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean | void>;
  list(options: { prefix: string }): Promise<Map<string, any>>;
}

export interface MeterPolicy {
  /** µ$ to ask for when the lease runs short. */
  leaseWant?: number;
  retry?: { baseMs?: number; maxMs?: number };
  settleCount?: number;
  settleAmount?: number;
  settleMaxAgeMs?: number;
}

export interface MeterOptions {
  service: string;
  ledger: { fetch: (request: Request) => Promise<Response>; key: string; origin?: string };
  storage: MeterStorage;
  policy?: MeterPolicy;
  now?: () => number;
  jitter?: (ms: number) => number;
}

export type Refusal = {
  ok: false;
  code: 'allowance_exhausted' | 'ledger_unavailable' | 'unknown_reservation';
  required_microdollars?: number;
  available_microdollars?: number;
};

export interface Reservation { ok: true; id: string; account: string; amount: number }

export interface MeterState {
  leased_microdollars: number;
  consumed_microdollars: number;
  reserved_microdollars: number;
  settling_microdollars: number;
  remaining_microdollars: number;
  expires_at: number;
  withdrawal_pending: boolean;
  settle_due: boolean;
}

export interface Meter {
  authorize(account: string, priceMicrodollars: number): Promise<{ ok: true; settle_due: boolean } | Refusal>;
  reserve(account: string, maxMicrodollars: number): Promise<Reservation | Refusal>;
  commit(reservation: Reservation, actualMicrodollars: number): Promise<{ ok: true; settle_due: boolean } | Refusal>;
  release(reservation: Reservation): Promise<{ ok: true; settle_due: boolean } | Refusal>;
  state(account: string): Promise<MeterState>;
  flush(account?: string, options?: { all?: boolean }): Promise<{ sent: number; failed: number; next_at: number | null }>;
  nextFlushAt(): Promise<number | null>;
}

export function createMeter(options: MeterOptions): Meter;
export function memoryStorage(): MeterStorage & { map: Map<string, unknown> };
