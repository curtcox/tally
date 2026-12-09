// Top-ups an agent browser starts (STATUS B7): allowed, capped per day, and shown.
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../../test-utils/env.js';
import { agentOf } from '../auth/agents.js';

const CHATGPT = { 'Signature-Agent': '"https://chatgpt.com"', 'Signature-Input': 'sig1=("@authority" "signature-agent");created=1;expires=2;keyid="k";tag="web-bot-auth"', Signature: 'sig1=:AAAA:' };

let t;
beforeEach(async () => { t = await makeEnv(); });

const topup = (credit, { headers = CHATGPT, key } = {}) =>
  t.user('alice', 'POST', '/v1/topups', { body: { credit_microdollars: credit }, headers, ...(key ? { key } : {}) });

describe('agent browsers', () => {
  it('are told apart by Web Bot Auth headers or a verified-bot mark, named only when known', () => {
    const req = (headers, cf) => Object.assign(new Request('https://tally.test/v1/topups', { headers }), cf ? { cf } : {});
    expect(agentOf(req({}))).toBeNull();
    expect(agentOf(req(CHATGPT))).toEqual({ agent: 'https://chatgpt.com', name: 'ChatGPT agent' });
    expect(agentOf(req({ 'Signature-Agent': '"https://agent.example"' }))).toEqual({ agent: null, name: 'an agent browser' });
    expect(agentOf(req({ 'Signature-Input': 'sig1=();tag="web-bot-auth"' }))).toEqual({ agent: null, name: 'an agent browser' });
    expect(agentOf(req({}, { verifiedBotCategory: 'AI Assistant' }))).toEqual({ agent: null, name: 'an agent browser' });
  });
});

describe('top-ups an agent starts', () => {
  it('are capped at $50 in 24 hours, started or paid, and the person\'s own are not', async () => {
    const first = await topup(20_000_000);
    expect(first.status).toBe(200);
    expect(first.body.agent_topups).toEqual({ started_by: 'ChatGPT agent', used_microdollars: 20_000_000, cap_microdollars: 50_000_000 });
    expect(t.stripe.sessions.get(first.body.session_id).metadata.started_by).toBe('ChatGPT agent');
    expect((await topup(20_000_000)).status).toBe(200); // left unpaid: it still counts
    expect((await topup(10_000_000)).status).toBe(200);

    const over = await topup(5_000_000);
    expect(over.status).toBe(403);
    expect(over.body).toMatchObject({ code: 'agent_topup_cap', used_microdollars: 50_000_000, cap_microdollars: 50_000_000 });
    expect(t.stripe.sessions.size).toBe(3);

    const own = await topup(20_000_000, { headers: {} });
    expect(own.status).toBe(200);
    expect(own.body.agent_topups).toBeUndefined();
    expect(t.stripe.sessions.get(own.body.session_id).metadata.started_by).toBeUndefined();
  });

  it('count a retry with the same Idempotency-Key once', async () => {
    for (let i = 0; i < 3; i++) expect((await topup(20_000_000, { key: 'same' })).status).toBe(200);
    expect((await topup(20_000_000)).body.agent_topups.used_microdollars).toBe(40_000_000);
  });

  it('free up after 24 hours', async () => {
    await topup(20_000_000); await topup(20_000_000); await topup(10_000_000);
    expect((await topup(5_000_000)).status).toBe(403);
    const later = Date.now() + 86_400_001; t.ledger.now = () => later; // the ledger's clock only
    expect((await topup(5_000_000)).status).toBe(200);
  });

  it('show on the statement, and a paid one says who started it', async () => {
    const started = await topup(20_000_000);
    await t.send(await t.stripe.webhook(t.stripe.completed(started.body.session_id)));
    const statement = (await t.user('alice', 'GET', '/v1/statement')).body;
    expect(statement.agent_topups).toEqual([{ credit_microdollars: 20_000_000, agent: 'https://chatgpt.com', started_at: expect.any(String) }]);
    expect(statement.history.find(h => h.kind === 'topup' && h.amount_microdollars === 20_000_000).memo).toBe('started by ChatGPT agent');
  });

  it('follow AGENT_TOPUP_DAILY_MICRODOLLARS', async () => {
    t.env.AGENT_TOPUP_DAILY_MICRODOLLARS = '10000000';
    expect((await topup(10_000_000)).status).toBe(200);
    expect((await topup(5_000_000)).body.code).toBe('agent_topup_cap');
  });
});
