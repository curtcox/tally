/**
 * "Report a problem" on the statement page, in Chrome (^diagnostics). The page's files and its API,
 * the real Worker in local mode, are served by request interception, so nothing leaves the machine.
 */
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { makeEnv, ORIGIN } from '../../test-utils/env.js';
import { reportsOwner } from '../../test-utils/reports-relay.js';

const RELAY = 'https://subetha.us/v1/reports';
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' };
const ACCOUNT = 'acct-harriet-lakehouse';
const MEMO = 'rent for the lake house';
let browser; let context;

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
});
afterAll(() => browser?.close());
afterEach(() => context?.close());

/** Opens the page. `answer(path)` may give a response in place of the API's. */
async function open({ reports = true, local = true, query = '', answer = () => null } = {}) {
  const owner = await reportsOwner();
  const t = await makeEnv({ ENVIRONMENT: local ? 'local' : 'test', APP_ORIGIN: ORIGIN, ...(reports ? { PROBLEM_REPORTS: JSON.stringify(owner.settings) } : {}) });
  context = await browser.newContext();
  const outside = [];
  await context.route('**/*', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (url.origin !== ORIGIN) {
      outside.push(request.url());
      if (request.url() !== RELAY) return route.abort();
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      return route.fulfill({ status: 201, headers: CORS, json: await owner.take(request.postDataJSON()) });
    }
    const planned = answer(url.pathname);
    if (planned) return route.fulfill(planned);
    if (url.pathname.startsWith('/v1/')) {
      const res = await t.send(new Request(request.url(), { method: request.method(), headers: await request.allHeaders(), body: request.postData() ?? undefined }));
      return route.fulfill({ status: res.status, json: res.body });
    }
    const file = url.pathname === '/' ? '/index.html' : url.pathname;
    return route.fulfill({ body: await readFile(`frontend${file}`), contentType: TYPES[file.split('.').pop()] });
  });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/${query}`);
  return { page, outside, owner };
}

async function signIn(page) {
  await page.locator('#local-signin input').fill(ACCOUNT);
  await page.locator('#local-signin button').click();
  await page.locator('#account').waitFor();
}

async function sendReport(page, owner) {
  const shown = await page.locator('dialog pre').textContent();
  await page.getByRole('button', { name: 'Send report' }).click();
  await page.getByRole('heading', { name: 'Report sent' }).waitFor();
  expect(owner.reports).toHaveLength(1);
  expect(owner.reports[0]).toEqual({ topic: owner.settings.topic, text: shown }); // exactly what was shown
  return JSON.parse(shown);
}

it('sends a report signed out, and requests nothing until Send is pressed', async () => {
  const { page, outside, owner } = await open({ query: '?topup=cancelled&session=cs_live_a1B2c3D4e5F6' });
  await page.getByRole('button', { name: 'Report a problem' }).click();
  const dialog = page.locator('dialog');
  expect(await dialog.textContent()).toContain('deleted after 14 days');
  await dialog.getByLabel('What went wrong? (optional)').fill('Charged $12.34 twice');
  expect(outside).toEqual([]);
  const report = await sendReport(page, owner);
  expect(report).toMatchObject({ app: 'tally', page: '/', note: 'Charged $12.34 twice', steps: [{ what: 'back from Checkout', detail: { result: 'cancelled' } }] });
  expect(JSON.stringify(report)).not.toContain('cs_live');
  expect(new Set(outside)).toEqual(new Set([RELAY]));
});

it('has no button and makes no offer without a topic', async () => {
  const { page, outside } = await open({ reports: false });
  await signIn(page);
  expect(await page.locator('#report').isVisible()).toBe(false);
  await page.evaluate(() => { setTimeout(() => { throw new Error('broken'); }); });
  await page.waitForTimeout(300);
  expect(await page.locator('[data-subetha-report]').count()).toBe(0);
  expect(outside).toEqual([]);
});

it('offers a report after a failed top-up, with its request id and none of the money', async () => {
  const { page, outside, owner } = await open({
    answer: path => path === '/v1/topups' ? { status: 502, json: { error: 'Card 4242 4242 4242 4242 refused for $437.19', code: 'payment_processor_error' } } : null
  });
  await signIn(page);
  await page.locator('#topup [name=amount]').fill('437.19');
  await page.locator('#transfer [name=to]').fill('acct-recipient-omar');
  await page.locator('#transfer [name=memo]').fill(MEMO);
  const asked = page.waitForRequest(`${ORIGIN}/v1/topups`);
  await page.locator('#topup button').click();
  const id = (await asked).headers()['idempotency-key'];
  await page.getByRole('button', { name: 'Report it…' }).click();
  expect(outside).toEqual([]);
  const report = await sendReport(page, owner);
  expect(report.requests.at(-1)).toMatchObject({ method: 'POST', path: '/v1/topups', status: 502, request_id: id });
  expect(report.errors.at(-1)).toMatchObject({ name: 'Refused', message: 'payment_processor_error', request_id: id });
  const text = owner.reports[0].text;
  for (const secret of ['437', '4242', MEMO, ACCOUNT, 'omar', 'microdollars']) expect(text, secret).not.toContain(secret);
});

it('offers a report after an uncaught error, without what the page shows', async () => {
  const { page, owner } = await open();
  await signIn(page);
  await page.locator('#transfer [name=memo]').fill(MEMO);
  await page.evaluate(([account, memo]) => { setTimeout(() => { throw new RangeError(`${account} sent $437.19 for ${memo}`); }); }, [ACCOUNT, MEMO]);
  await page.getByRole('button', { name: 'Report it…' }).click();
  const report = await sendReport(page, owner);
  expect(report.errors.at(-1).name).toBe('RangeError');
  for (const secret of ['437', MEMO, ACCOUNT]) expect(owner.reports[0].text, secret).not.toContain(secret);
});

it('does not interrupt a person with an offer when the answer says what to do', async () => {
  const { page, outside } = await open();
  await signIn(page);
  await page.locator('#transfer [name=to]').fill('acct-recipient-omar');
  await page.locator('#transfer [name=amount]').fill('5.00');
  await page.locator('#transfer button').click();
  await page.locator('#notice.error').waitFor();
  await page.waitForTimeout(200);
  expect(await page.locator('[data-subetha-report]').count()).toBe(0);
  expect(outside).toEqual([]);
});
