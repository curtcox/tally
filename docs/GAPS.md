# What can't be automated yet

Things the owner's own sites and apps make a person do by hand, because there is no REST route or
MCP tool for it. Found on 2026-12-11 while preparing tally's launch. Close one, delete its row.

**Blocks** says what it holds up: *launch* (tally's launch needs it done by hand), *running* (needed
now and then) or *agents* (an agent can't help a user with it).

## tally

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| No MCP server | REST only | agents | `/mcp` with `statement`, `set_allowance`, `set_rule`, `top_up` (returns a Checkout link), and for the operator `books`, `register_service`, `opening`, `refund` |
| No OpenAPI or `llms.txt` | `API_ROUTES` and PLAN.md tables | agents | Generate it from `API_ROUTES` |
| A service key must be copied to the service's GitHub secrets | Shown once in a response | launch | Let a service fetch its own key at deploy, proving itself with a DBA workload credential (GitHub Actions OIDC) |
| No operator view of one account, or list of refunds and disputes | Read the whole export | running | `GET /v1/admin/accounts/{id}`, `GET /v1/admin/payments` |
| Opening top-ups and changing limits needs a deploy | Worker variables | launch, running | An operator settings route |
| Nothing tells the owner when something is wrong | Look at the books | running | Publish disputes, failed recharges, failed archives and `loss_budget_reached` to a subetha topic |

## devicebasedauth.org

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| A first-party audience can't be registered or changed | A code change and deploy (`first-party.js`) | launch | An operator route for first-party audiences |
| A user's audiences have no MCP tools | REST only, paid | agents | `list_audiences`, `register_audience`, `update_audience` |
| Confirming a credential has no MCP tool | REST and the `dba` CLI | launch | `confirm_credential` |
| No operator list of balances from before the move, or of which accounts are linked | Each user sees only their own | launch | An operator export |

## hashbin.org

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| The MCP has no operator tools | `/api/admin/*` is REST only | running | Wrap the admin routes |
| No list of balances from before the move | One user at a time | launch | `/api/admin/pre-tally-balances` |
| No machine-readable prices | Pages | agents | `GET /v1/prices` |

## cronly.org

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| No operator routes at all | Cloudflare's dashboard | running | Users, failed runs and the settlement backlog |
| The MCP can't manage secrets | REST only (perhaps rightly) | agents | Tools to list and delete, never to read |
| No machine-readable prices | Pages | agents | `GET /v1/prices` |

## subetha.us

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| No operator routes found | Cloudflare's dashboard | running | Accounts, abuse, the settlement backlog |
| No list of balances from before the move | One user at a time | launch | An operator export |

## 256t.us, notjustme.org, p2pmfa.com

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| No discovery document, OpenAPI or MCP | Pages | agents | Start with `/.well-known/dba-site.json` and `llms.txt` |

## Across all of them

| Gap | Today | Blocks | A fix |
|-----|-------|--------|-------|
| No one place to see whether every site is deployed, healthy and settling | Visit each, and its GitHub Actions | running | Publish deploys and health checks to one subetha topic; cronly can run the checks |
| A secret that two repositories share is set by hand in both | GitHub settings, or `gh` | launch | DBA workload credentials instead of shared keys |
