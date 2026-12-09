/**
 * Durable Object storage for tests (docs/DECISIONS.md T23): Node 22's built-in SQLite behind the
 * same surface LedgerDO uses in production. That surface is `storage.sql.exec(query, ...bindings)`
 * returning a cursor with `toArray()` / `one()`, `storage.transactionSync(fn)`, and alarms. The
 * real schema, triggers and constraints run, so append-only and CHECK violations behave as in
 * production.
 */
import { DatabaseSync } from 'node:sqlite';

class Cursor {
  constructor(rows) { this.rows = rows; }
  toArray() { return this.rows; }
  one() {
    if (this.rows.length !== 1) throw new Error(`Expected exactly one row, got ${this.rows.length}`);
    return this.rows[0];
  }
  [Symbol.iterator]() { return this.rows[Symbol.iterator](); }
}

export class SqliteStorage {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.depth = 0; this.alarm = null;
    this.sql = {
      exec: (query, ...bindings) => {
        const statement = this.db.prepare(query);
        // node:sqlite returns plain objects with a null prototype; normalise for deep equality.
        return new Cursor(statement.all(...bindings).map(row => ({ ...row })));
      },
      get databaseSize() { return 0; }
    };
  }

  /** Runs fn in a transaction (nested calls use savepoints), rolling back if it throws. */
  transactionSync(fn) {
    const name = `sp${this.depth}`;
    this.db.exec(this.depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
      return result;
    } catch (error) {
      this.depth--;
      this.db.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    }
  }

  async getAlarm() { return this.alarm; }
  async setAlarm(time) { this.alarm = +time; }
  async deleteAlarm() { this.alarm = null; }
}

/** A controllable clock: `clock.now()`, `clock.advance(ms)`. */
export function testClock(start = Date.UTC(2026, 11, 9, 12, 0, 0)) {
  let t = start;
  return { now: () => t, advance(ms) { t += ms; return t; }, set(ms) { t = ms; } };
}
