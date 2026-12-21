# tally

keeps a running count of who has how much

tally is the shared double-entry ledger behind devicebasedauth.org, hashbin.org, cronly.org and
subetha.us. It holds every user's balance as service credit, takes card payments through Stripe,
and lets each service meter actions locally against an allowance the user gives it. Services
settle with tally in batches, so no ledger entry is written per action.

- **Users** sign in with devicebasedauth.org and see their statement at
  https://tally.devicebasedauth.org: balance, allowances, history, top-ups and transfers.
- **MCP clients** can read their statement, manage allowances and request top-up links. See the [MCP guide](docs/MCP.md).

- **Services** use `@tally/client` (`packages/client`), vendored with `npm run client:sync`.
  See the [client release guide](packages/client/README.md) and [docs/PLAN.md](docs/PLAN.md) §6.
- **Contributors and agents:** start with [AGENTS.md](AGENTS.md). Work is tracked in [TASKS.md](TASKS.md).

Runs on Cloudflare Workers, with the whole book in one SQLite-backed Durable Object. Money is
integer micro-dollars, every write is idempotent, and the books are append-only.

```bash
npm install
npm test
npm run dev:local
```
