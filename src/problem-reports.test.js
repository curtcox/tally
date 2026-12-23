import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { problemReports } from './problem-reports.js';

const key = { kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) };
const good = { topic: '@example/app-reports', key, days: 30 };
const read = value => problemReports({ PROBLEM_REPORTS: typeof value === 'string' ? value : JSON.stringify(value) });

it('takes the line `subetha reports init` prints', () => {
  expect(read(good)).toEqual(good);
});

it('is off when missing or wrong in any way', () => {
  expect(problemReports()).toBeNull();
  const wrong = [
    '', 'not json', 'null', '[]', '"@example/app-reports"',
    { topic: good.topic, key }, { topic: good.topic, days: 30 }, { key, days: 30 }, { ...good, relay: 'https://example.com' },
    ...['app-reports', '@Example/app', '@example/', '@example/a b', '@example/app/more', 7].map(topic => ({ ...good, topic })),
    ...[0, 91, 1.5, '30', null].map(days => ({ ...good, days })),
    ...[{ d: 'z'.repeat(43) }, { kty: 'RSA' }, { crv: 'P-384' }, { x: 'short' }, { y: `${'y'.repeat(42)}=` }, { x: 7 }, { use: 'enc' }].map(change => ({ ...good, key: { ...key, ...change } })),
    { ...good, key: null }, { ...good, key: [key] }
  ];
  for (const value of wrong) expect(read(value), JSON.stringify(value)).toBeNull();
});

// A fork copies this file, so a topic in it would take the fork's reports to the first operator.
it('has no topic in the repository\'s own configuration', () => {
  for (const file of ['../wrangler.toml', '../wrangler.local.toml']) {
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(/^\s*PROBLEM_REPORTS\s*=/m);
  }
});
