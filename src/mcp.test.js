import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnv } from '../test-utils/env.js';
import { grants } from '../test-utils/dba-issuer.js';

let t;
beforeEach(async () => { t = await makeEnv(); });

const message = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params });
const call = (name, args = {}, options = {}) =>
  t.user('alice', 'POST', '/mcp', { body: message('tools/call', { name, arguments: args }), ...options });
const result = response => response.body.result.structuredContent;

describe('MCP', () => {
  it('negotiates, advertises only user tools, and rejects foreign origins', async () => {
    const initialize = message('initialize', { protocolVersion: '2025-11-25' });
    expect((await t.call('POST', '/mcp', { body: initialize })).body.result).toMatchObject({
      protocolVersion: '2025-11-25', capabilities: { tools: {} }
    });
    const list = await t.call('POST', '/mcp', { body: message('tools/list') });
    expect(list.body.result.tools.map(tool => tool.name)).toEqual([
      'statement', 'set_allowance', 'move_allowance', 'set_rule', 'top_up'
    ]);
    expect((await t.call('POST', '/mcp', { body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status).toBe(202);
    expect((await t.call('GET', '/mcp')).status).toBe(405);
    expect((await t.call('POST', '/mcp', { body: initialize, headers: { Origin: 'https://other.test' } })).status).toBe(403);
    expect((await t.call('POST', '/mcp', { body: initialize, headers: { 'MCP-Protocol-Version': '2099-01-01' } })).status).toBe(400);
  });

  it('uses the real request proof and each REST action, without taking an account argument', async () => {
    const body = message('tools/call', { name: 'statement' });
    expect((await t.call('POST', '/mcp', { body })).status).toBe(401);
    expect((await t.user('alice', 'POST', '/mcp', { body, headers: await t.as('alice', 'GET', '/v1/statement') })).status).toBe(401);
    const readOnly = { grants: grants(['tally:statement:read']) };
    expect(result(await call('statement', {}, readOnly))).toMatchObject({ account: 'alice', balance_microdollars: 0 });
    const denied = await call('set_allowance', { service: 'cronly', amount_microdollars: 1, idempotency_key: 'allocate' }, readOnly);
    expect(denied.body.result.isError).toBe(true);
    expect(result(denied)).toMatchObject({ code: 'forbidden', action: 'tally:allowance:write' });
    expect(result(await call('statement', { account: 'bob' }))).toMatchObject({ code: 'invalid_arguments' });
  });

  it('replays allowance mutations by key and preserves the ledger checks', async () => {
    await t.registerService('cronly');
    await t.registerService('hashbin');
    await t.topup('alice');
    const args = { service: 'cronly', amount_microdollars: 3_000_000, idempotency_key: 'allocate' };
    const allocated = result(await call('set_allowance', args));
    expect(result(await call('set_allowance', { idempotency_key: 'allocate', amount_microdollars: 3_000_000, service: 'cronly' }))).toEqual({ ...allocated, replayed: true });
    expect(result(await call('set_allowance', { ...args, amount_microdollars: 2_000_000 }))).toMatchObject({ code: 'idempotency_key_reused' });
    const moved = await call('move_allowance', { from: 'cronly', to: 'hashbin', amount_microdollars: 1_000_000, idempotency_key: 'move' });
    expect(result(moved)).toMatchObject({ moved_microdollars: 1_000_000 });
    const rule = await call('set_rule', { service: 'cronly', refill_to: 2_000_000, when_below: 1_000_000, max_per_month: 3_000_000, idempotency_key: 'rule' });
    expect(result(rule)).toMatchObject({ rule: { refill_to: 2_000_000 } });
  });

  it('counts unpaid Checkout links against the agent cap and prevents card saving', async () => {
    t.env.AGENT_TOPUP_DAILY_MICRODOLLARS = '10000000';
    const args = { credit_microdollars: 10_000_000, idempotency_key: 'topup' };
    expect(result(await call('top_up', { ...args, save_card: true }))).toMatchObject({ code: 'invalid_arguments' });
    const started = result(await call('top_up', args));
    expect(started).toMatchObject({ checkout_url: expect.any(String), agent_topups: { started_by: 'an MCP client', used_microdollars: 10_000_000 } });
    expect(result(await call('top_up', args))).toEqual(started);
    expect(result(await call('top_up', { ...args, idempotency_key: 'second' }))).toMatchObject({ code: 'agent_topup_cap' });
    expect(result(await call('statement'))).toMatchObject({ balance_microdollars: 0 });
  });
});
