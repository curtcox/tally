/**
 * The public error envelope (`{ error, code, ...details }`, DBA spec/conventions.md). Thrown inside
 * the ledger, carried across the Durable Object hop unchanged and answered by the Worker.
 */
export class LedgerError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} code stable machine-readable code
   * @param {string} message human-readable explanation
   * @param {object} [details] extra top-level fields (for example `required_microdollars`)
   */
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status; this.code = code; this.details = details;
  }

  /** The JSON body for this error. */
  toJSON() { return { error: this.message, code: this.code, ...this.details }; }
}

/** Throws a LedgerError unless `condition` holds. */
export function assert(condition, status, code, message, details) {
  if (!condition) throw new LedgerError(status, code, message, details);
}
