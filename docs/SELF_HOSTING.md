# Running your own tally

tally is MIT-licensed. This is what it takes to run one for your own services.

## On your own machine

No accounts are needed. It listens on http://localhost:8790, and nothing it holds is real.

```bash
npm install
```

```bash
npm run dev:local
```

`Authorization: LocalDev <account>` signs in as anyone, `LocalService <service>` as any service,
and `POST /v1/dev/topups` makes money. `npm run test:e2e` runs the whole flow.

## In production

You need:

| What | Why |
|------|-----|
| A Cloudflare account with Workers (paid plan), and a domain on it | The Worker, its one SQLite Durable Object, and the R2 archive |
| A devicebasedauth.org issuer | Users and the operator sign in with it. Use the public one, or run your own |
| A Stripe account | Card payments. Nothing else is supported yet |

Stripe is the shipped adapter. The [payment-provider contract](PAYMENT_PROVIDERS.md) explains
replacement adapters and the migration required for an existing book; changing the provider
configuration alone cannot move payment or saved-card state.

Change these in `wrangler.toml`:

| Setting | To |
|---------|----|
| `APP_ORIGIN` | `https://` and your domain |
| `TALLY_AUDIENCE` | your domain, registered as an audience with your issuer, in an action namespace |
| `DBA_ISSUER` | your issuer |
| `RETURN_ORIGINS` | your services' origins |
| `bucket_name` | a private R2 bucket of yours |
| `services` / `env.preview.services` | your issuer Worker, or remove the DBA binding when the issuer is on another zone |

The official deployment binds `DBA` to `dba-worker-prod`. Cloudflare cannot fetch another Worker
on a route in the same zone through ordinary HTTPS; the binding carries issuer requests while
signature, revocation and grant checks stay in place. External status-list origins still use HTTPS.

The action names start with `tally:` (`src/auth/dba.js`). On the public issuer the `tally` namespace
belongs to the official ledger, so register another and change them there.

Then set the secrets and variables in [`LAUNCH.md`](LAUNCH.md) §3, in GitHub or by hand:

```bash
npx wrangler deploy --domain tally.example.com
```

Name the domain the first time only, with your own login: that attaches it, and later deployments leave it alone. So the token
CI deploys with needs no right to your zone.

```bash
npx wrangler secret put STRIPE_SECRET_KEY
```

Also set `STRIPE_WEBHOOK_SECRET` and `OPERATOR_KEY`. Services join as in
[`ADDING_A_SERVICE.md`](ADDING_A_SERVICE.md). Any service that follows the
[service protocol](../spec/service-protocol.md) can, whatever it is written in.

## Problem reports

The statement page can let people report a problem to you, signed in or not. It is off until you give it a
[SubEtha](https://subetha.us/docs/problem-reports) topic of your own:

```bash
subetha reports init @you/tally-reports
```

Put the JSON line it prints (`topic`, `key` with `kty`, `crv`, `x` and `y`, and `days`) in the repository variable
`TALLY_PROBLEM_REPORTS`, or in the Worker variable `PROBLEM_REPORTS` when you deploy by hand, and deploy. Anything
else in it, a private key's `d` included, keeps the button hidden; `GET /v1/config` then says
`"problem_reports": null`. Don't put it in `wrangler.toml`, where a fork would copy it.

A report holds no amounts, payment details or account ids unless the person writes them in the note. It names each change by
its `Idempotency-Key`, which the ledger's `idempotency` table keeps with the posting. The page loads
its settings from `/v1/config`, so it can't offer a report when that fails.

## Running costs

tally adds the card cost to a top-up, and nothing else until you set `STRIPE_TOPUP_FEE_PRODUCT_ID`.
That turns on the fee in `TOPUP_FEE` (`src/prices.js`), shown at Checkout under the Stripe product
you name. Set the rate from your own bills ([`FIXED_COSTS.md`](FIXED_COSTS.md)). `GET /v1/prices` publishes what your deployment
charges. If Stripe charges you something other than 2.9% + 30¢, change `CARD_COST` in
`src/prices.js`: otherwise you pay the difference. `GET /v1/books` and `/v1/prices` also publish
recurring bills, a reserve target and usage costs: replace this deployment's figures in
`src/fixed-costs.js` and `src/books.js` with your own. `LOSS_BUDGET_MICRODOLLARS` (default $500) stops
top-ups once payments have cost you that much.

## Keeping it safe

- The book is the Durable Object. Cloudflare can restore it to any point in the last 30 days.
  The monthly R2 files are a second copy.
- `GET /v1/admin/books` should always sum to zero with `check.ok` true. Look weekly.
- **Moving away:** `GET /v1/admin/export` gives balances and the journal, which replay to each other.
  Users take theirs with `GET /v1/export` ([`EXPORT.md`](EXPORT.md)).

You are holding other people's money. Prepaid balances are regulated in many places; find out about
yours first.
