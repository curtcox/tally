// What a problem report holds, opened as its owner would (^diagnostics). The page itself is tested in
// a browser: test/browser/problem-reports.test.js.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { reportsOwner } from '../../test-utils/reports-relay.js';
import { createReports } from './problem-reports.js';

async function setup() {
  const owner = await reportsOwner(); const requests = [];
  const fetch = async (url, init) => { requests.push(url); return Response.json(await owner.take(JSON.parse(init.body)), { status: 201 }); };
  const reports = createReports({ options: { fetch, storage: null } });
  const send = async note => { await reports.send(reports.build(note)); return owner.reports.at(-1).text; };
  return { owner, reports, requests, send, on: () => reports.configure({ build: '0.1.0-abc', problem_reports: owner.settings }) };
}

it('is SubEtha\'s released client, unmodified, with its licence', () => {
  const read = name => readFileSync(new URL(`../vendor/${name}`, import.meta.url));
  const hash = createHash('sha256').update(read('subetha-reports.js')).digest('hex');
  expect(hash).toBe('7b60a867e95a2e853d42538bc038ac06d96ddc04df028d3f9d488d1ff27d423c');
  expect(read('subetha-reports.LICENSE').toString()).toContain(hash);
  expect(read('subetha-reports.LICENSE').toString()).toContain('MIT License');
});

it('is off without a topic, and refuses to send', async () => {
  const { reports, requests } = await setup();
  expect(reports.configure({ build: '0.1.0', problem_reports: null })).toBe(false);
  await expect(reports.send(reports.build())).rejects.toMatchObject({ code: 'off' });
  expect(requests).toEqual([]);
});

it('names each step and change, and requests nothing before it is sent', async () => {
  const { reports, requests, send, on } = await setup();
  reports.step('top up');
  reports.request({ method: 'POST', path: '/v1/topups', status: 502, code: 'payment_processor_error', requestId: '1f0e8a52-7c1b-4d0e-9a53-0c6f5e2b7d11' });
  reports.failed('top up', Object.assign(new Error('Stripe said no to $12.34'), { status: 502, code: 'payment_processor_error', requestId: '1f0e8a52-7c1b-4d0e-9a53-0c6f5e2b7d11' }));
  expect(on()).toBe(true);
  expect(requests).toEqual([]);
  const sent = JSON.parse(await send());
  expect(sent).toMatchObject({ app: 'tally', version: '0.1.0-abc', note: '' });
  expect(sent.steps.map(s => [s.what, s.detail])).toEqual([['top up', undefined], ['failed', { doing: 'top up', status: 502, code: 'payment_processor_error' }]]);
  expect(sent.requests).toMatchObject([{ method: 'POST', path: '/v1/topups', status: 502, request_id: '1f0e8a52-7c1b-4d0e-9a53-0c6f5e2b7d11' }]);
  expect(sent.errors).toMatchObject([{ name: 'Refused', message: 'payment_processor_error', request_id: '1f0e8a52-7c1b-4d0e-9a53-0c6f5e2b7d11' }]);
  expect(requests).toEqual(['https://subetha.us/v1/reports']);
});

const SECRETS = {
  amount: '$1,234.56', micros: '1234560000', bare: '77.31', card: '4242 4242 4242 4242', last4: '4343', expiry: '11/29',
  checkout: 'cs_live_a1B2c3D4e5F6g7H8', customer: 'cus_QwErTy123456', key: 'rk_live_51HxAbCdEfGhIjKl', email: 'payer@example.com',
  token: 'eyJhbGciOiJFUzI1NiJ9.eyJhY2N0IjoiYSJ9.c2ln', memo: 'rent for the lake house', service: 'typed-service-name'
};

it('leaves out amounts, payment details, keys and what was typed, wherever an error carries them', async () => {
  const { reports, send, on } = await setup();
  on();
  for (const secret of Object.values(SECRETS)) {
    reports.request({ method: 'POST', path: `/v1/allowances/${encodeURIComponent(secret)}/withdraw?note=${encodeURIComponent(secret)}`, status: 400, code: `bad ${secret}` });
    reports.failed('top up', Object.assign(new Error(`Refused: ${secret}`), { status: 402, code: secret }));
    reports.failed('top up', new Error(`Couldn't use "${secret}"`));
    reports.failed('open page', new SyntaxError(`Unexpected token, "{"memo":"${secret}"" is not valid JSON`));
    const error = new Error(`first line\n    at "${secret}"`); error.name = `Error ${secret}`;
    reports.failed('open page', error);
  }
  const text = await send();
  for (const [name, secret] of Object.entries(SECRETS)) expect(text, name).not.toContain(secret);
  expect(text).toContain('/v1/allowances/:service/withdraw');
});

it('keeps numbers out of an unquoted message, and keeps where the code failed', async () => {
  const { reports, send, on } = await setup();
  on();
  reports.failed('open page', new Error('balance $9,876.54 is below 555000000 or €3'));
  const failure = new TypeError("Cannot read properties of undefined (reading 'holds')");
  failure.stack = `TypeError: ${failure.message}\n    at loadStatement (https://tally.example/js/app.js:80:21)\n    at async start (https://tally.example/js/app.js:120:5)`;
  reports.failed('open page', failure);
  const { errors } = JSON.parse(await send());
  expect(errors[0].message).not.toMatch(/\d/);
  expect(errors[1]).toMatchObject({ name: 'TypeError', message: failure.message });
  expect(errors[1].stack).toContain('loadStatement (https://tally.example/js/app.js:80:21)');
});

it('sends an amount the person writes in the note', async () => {
  const { send, on } = await setup();
  on();
  expect(JSON.parse(await send('I was charged $12.34 twice')).note).toBe('I was charged $12.34 twice');
});
