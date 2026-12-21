import { LedgerError, assert } from './ledger/errors.js';

const PROTOCOL = '2025-11-25';
const PROTOCOLS = [PROTOCOL, '2025-06-18', '2025-03-26'];
const string = { type: 'string' };
const integer = { type: 'integer' };
const key = { ...string, minLength: 1, maxLength: 255 };
const hold = { ...string, pattern: '^[a-z][a-z0-9-]{1,31}$' };
const amount = { ...integer, minimum: 1 };

function tool(description, method, path, properties, required = Object.keys(properties)) {
  const write = method !== 'GET';
  return {
    description, method, path,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: write ? { ...properties, idempotency_key: key } : properties,
      required: write ? [...required, 'idempotency_key'] : required
    },
    annotations: { readOnlyHint: !write, idempotentHint: true }
  };
}

const TOOLS = {
  statement: tool('Read a page of your balance, allowances and history.', 'GET', '/v1/statement',
    { cursor: string, limit: { ...amount, maximum: 200 } }, []),
  set_allowance: tool('Allocate free balance to a service allowance.', 'POST', '/v1/allowances/{service}',
    { service: hold, amount_microdollars: amount }),
  move_allowance: tool('Move credit between allowances or from an allowance back to balance.', 'POST', '/v1/allowances/move',
    { from: hold, to: hold, amount_microdollars: amount }),
  set_rule: tool('Set an allowance refill rule funded from free balance. Set refill_to to zero to remove it.', 'PUT', '/v1/allowances/{service}/rule',
    { service: hold, refill_to: { ...integer, minimum: 0 }, when_below: { ...integer, minimum: 0 }, max_per_month: { ...integer, minimum: 0 } },
    ['service', 'refill_to']),
  top_up: tool('Create a Stripe Checkout link for the account holder to complete.', 'POST', '/v1/topups',
    { credit_microdollars: amount })
};

const catalog = Object.entries(TOOLS).map(([name, { description, inputSchema, annotations }]) => ({
  name, description, inputSchema, annotations
}));

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const success = (id, result) => ({ jsonrpc: '2.0', id, result });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function matchesString(value, schema) {
  if (typeof value !== 'string') return false;
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false;
  return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity);
}

function matches(value, schema) {
  if (!schema) return false;
  if (schema.type === 'string') return matchesString(value, schema);
  return Number.isSafeInteger(value) && value >= (schema.minimum ?? 0) && value <= (schema.maximum ?? Infinity);
}

function validate(input, schema) {
  return object(input) && schema.required.every(name => Object.hasOwn(input, name)) &&
    Object.entries(input).every(([name, value]) => Object.hasOwn(schema.properties, name) && matches(value, schema.properties[name]));
}

function toolResult(structuredContent, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent, ...(isError ? { isError: true } : {})
  };
}

function toolError(error, origin) {
  if (!(error instanceof LedgerError) || error.status === 401) throw error;
  const details = error.toJSON();
  if (error.status === 402) details.topup_url = `${origin ?? ''}/?topup=1`;
  return toolResult(details, true);
}

async function callTool(params, run, origin) {
  const name = params?.name;
  if (typeof name !== 'string' || !Object.hasOwn(TOOLS, name)) return toolResult({ error: 'Unknown tool', code: 'unknown_tool' }, true);
  const { method, path, inputSchema } = TOOLS[name];
  const args = params.arguments ?? {};
  if (!validate(args, inputSchema)) return toolResult({ error: 'Arguments do not match the tool schema', code: 'invalid_arguments' }, true);
  // Keep retries stable even when a client serializes its arguments in another order.
  const ordered = Object.fromEntries(Object.keys(inputSchema.properties)
    .filter(prop => Object.hasOwn(args, prop)).map(prop => [prop, args[prop]]));
  try {
    return toolResult(await run(method, path, ordered));
  } catch (error) {
    return toolError(error, origin);
  }
}

function checkTransport(request, env) {
  const origin = request.headers.get('Origin');
  assert(origin === null || origin === env.APP_ORIGIN, 403, 'invalid_origin', 'Origin is not allowed');
  const protocol = request.headers.get('MCP-Protocol-Version');
  assert(!protocol || PROTOCOLS.includes(protocol), 400, 'unsupported_protocol', 'Unsupported MCP protocol version');
}

function initialize(id, params) {
  return success(id, {
    protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL,
    capabilities: { tools: {} }, serverInfo: { name: 'tally', version: '1.0.0' }
  });
}

async function dispatch({ id, method, params }, run, origin) {
  switch (method) {
    case 'initialize': return initialize(id, params);
    case 'ping': return success(id, {});
    case 'tools/list': return success(id, { tools: catalog });
    case 'tools/call': return success(id, await callTool(params, run, origin));
    default: return failure(id, -32601, 'Method not found');
  }
}

/** Runs a single stateless MCP request. Only the listed USER routes can be invoked. */
export async function handleMcp({ request, env, body }, run) {
  checkTransport(request, env);
  if (!object(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') return failure(null, -32600, 'Invalid Request');
  if (!Object.hasOwn(body, 'id')) return new Response(null, { status: 202 });
  if (typeof body.id !== 'string' && !Number.isSafeInteger(body.id)) return failure(null, -32600, 'Invalid Request');
  return dispatch(body, run, env.APP_ORIGIN);
}
