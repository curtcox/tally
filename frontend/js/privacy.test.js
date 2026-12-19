// The disclosure page (task B10): linked before anything is collected, and true to the code.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { makeLedger } from '../../test-utils/ledger.js';

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const page = read('privacy.html'); const statement = read('index.html');
const section = id => statement.split(`id="${id}"`)[1].split(/<\/section>|<\/form>/)[0];

it('is linked before sign-in, where money is added, and from the footer', () => {
  const signin = statement.split('id="signin"')[1];
  expect(signin.indexOf('href="/privacy"')).toBeGreaterThan(-1);
  expect(signin.indexOf('href="/privacy"')).toBeLessThan(signin.indexOf('id="signin-button"'));
  expect(section('topup')).toContain('href="/privacy"');
  expect(statement.split('<footer>')[1]).toContain('href="/privacy"');
});

it('loads nothing from anywhere else, as it says', () => {
  for (const html of [page, statement]) expect(html).not.toMatch(/(?:src|<link[^>]*href)="(?:https?:)?\/\//);
  expect(page).not.toMatch(/<script/);
});

// If this fails, a table was added or removed: update privacy.html's "What tally records" first.
it('was written for the tables the ledger has', () => {
  const tables = makeLedger().book.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(r => r.name).sort();
  expect(tables).toEqual(['account_flags', 'accounts', 'agent_topups', 'allowance_rules', 'archives', 'entries', 'idempotency', 'leases', 'payments',
    'recharge_attempts', 'recharge_rules', 'refunds', 'saved_cards', 'services', 'spend_only', 'txns', 'withdrawals']);
});
