# Use tally from an MCP client

Tally accepts stateless Streamable HTTP requests at
`https://tally.devicebasedauth.org/mcp`. It sends JSON responses and supports MCP protocol versions
2025-11-25, 2025-06-18 and 2025-03-26. A client that supports custom per-request credentials can list
the tools before authenticating. Each tool call requires a DBA credential for the tally audience
and the corresponding action. Sign each device proof for `POST /mcp`, even for a read tool. The
server uses the account on that credential.

| Tool | DBA action | Effect |
|---|---|---|
| `statement` | `tally:statement:read` | Read a page of balances, allowances and recent activity. Pass the returned `next_cursor` as `cursor` for the next page. |
| `set_allowance` | `tally:allowance:write` | Allocate the given amount from free balance to a service. |
| `move_allowance` | `tally:allowance:write` | Move an amount between allowances or return it to free balance with `to: "balance"`. |
| `set_rule` | `tally:allowance:write` | Refill an allowance from free balance under a monthly cap. Use `refill_to: 0` to remove the rule. |
| `top_up` | `tally:topup` | Return a Stripe Checkout link for the account holder. The cap on agent-started top-ups includes unpaid links. Balance changes after payment confirmation. |

Amounts are integer micro-dollars. Give each write a unique `idempotency_key`, and reuse it with
the same arguments if the call times out. The response carries machine-readable results in
`structuredContent`. A tool refusal sets `isError` and returns tally's normal error code and
details. This surface has no card-saving, card auto-recharge or operator tools.

An enrolled DBA CLI profile can call the endpoint directly. For example:

```sh
dba --profile tally curl -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"statement","arguments":{"limit":10}}}' \
  https://tally.devicebasedauth.org/mcp
```
