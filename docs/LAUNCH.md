# Launching tally

The order to bring tally up in production, once. Each step names who can do it. STATUS rows:
L1–L5. Account ids and keys never go in this repository.

## 1. devicebasedauth.org first (L2, B12)

Done on 2026-12-11 (DBA 7f16d69): `tally.devicebasedauth.org` is a registered audience, and signing
in to tally is free. Without the second there was a deadlock: DBA charges for every credential, its
charges need a tally key, and tally hands out keys only to an operator who holds a credential.

## 2. Stripe (owner, in Stripe's dashboard; start in test mode)

1. Create two products: "Service credit" and "Card payment cost". Note their ids (`prod_…`).
2. Add a webhook to `https://tally.devicebasedauth.org/webhooks/stripe` for the events in
   STATUS L3. Note its signing secret.
3. Create a restricted key with the permissions listed in `wrangler.toml`.

## 3. Cloudflare and GitHub (owner)

1. Create the archive bucket. `wrangler` on a signed-in machine is enough:

   ```bash
   npx wrangler r2 bucket create tally-archive
   ```

2. In GitHub → `curtcox/tally` → Settings → Environments, create `production`, limited to `main`.
3. Add its secrets. `gh secret set NAME --env production --repo curtcox/tally` asks for each value
   without putting it in your shell history.

   | Secret | Value |
   |--------|-------|
   | `CLOUDFLARE_API_TOKEN` | as in the sibling repositories: Workers, R2, and the `devicebasedauth.org` zone |
   | `CLOUDFLARE_ACCOUNT_ID` | as in the siblings |
   | `TALLY_STRIPE_SECRET_KEY` | step 2.3 |
   | `TALLY_STRIPE_WEBHOOK_SECRET` | step 2.2 |
   | `TALLY_OPERATOR_KEY` | `openssl rand -hex 32`; keep a copy in your password manager |

4. Add its variables (`gh variable set NAME --env production --repo curtcox/tally`).

   | Variable | Value |
   |----------|-------|
   | `TALLY_OPERATOR_ACCOUNT` | your DBA account id |
   | `TALLY_STRIPE_CREDIT_PRODUCT_ID`, `TALLY_STRIPE_CARD_COST_PRODUCT_ID` | step 2.1 |

   Make `TALLY_DEPLOY_ENABLED=true` a **repository** variable, not an environment one: the job reads
   it before it enters the environment. Leave `TALLY_LAUNCH_APPROVED` unset.

5. Push `main` (or run the *Deploy production* workflow). It ends by checking `/health`.

## 4. Become the operator (owner)

Enroll this machine with the [`dba` CLI](https://github.com/curtcox/device-based-auth/tree/main/packages/cli).
On the approval page choose **Require periodic confirmation**, confirmed by **Account owner**, every
1 hour: operator routes need it. They accept a confirmation for 15 minutes; when one answers
`recent_sign_in_required`, run `dba --profile tally-operator confirm` and approve again.

```bash
dba --profile tally-operator enroll --aud tally.devicebasedauth.org --action tally:admin --name "tally operator"
```

Then, with the operator key in `TALLY_OPERATOR_KEY` in your shell, check the books are empty. `dba
curl` asks you to confirm when it needs to.

```bash
dba --profile tally-operator curl -sS https://tally.devicebasedauth.org/v1/admin/books -H "X-Operator-Key: $TALLY_OPERATOR_KEY"
```

## 5. Register the services (owner)

Run once for each row. The answer shows `service_key` **once**: save it as that repository's secret.

```bash
dba --profile tally-operator curl -sS -X POST https://tally.devicebasedauth.org/v1/admin/services -H "X-Operator-Key: $TALLY_OPERATOR_KEY" -H "Content-Type: application/json" -d '{"id":"dba","name":"devicebasedauth.org","settings":{"settle_max_age_ms":604800000,"lease_ttl_ms":2592000000}}'
```

| `id` | `name` | `settings` | Where the key goes |
|------|--------|------------|--------------------|
| `dba` | devicebasedauth.org | as above | `curtcox/device-based-auth`, `DBA_TALLY_KEY` |
| `hashbin` | hashbin.org | as above | `curtcox/hashbin.org`, `HASHBIN_TALLY_KEY` |
| `cronly` | cronly.org | `{}` (defaults) | `curtcox/cronly`, `TALLY_KEY` (production) |
| `subetha` | subetha.us | as above | `curtcox/subetha`, `TALLY_KEY` (production) |

Re-run each repository's deploy. A registration run again for an existing service changes nothing
unless it says `"rotate_key": true`, which stops the old key at once.

## 6. Opening balances (owner)

Only the owner's balances are real. Read each from the service (`pre_tally_balance_microdollars` at
DBA, `pre_tally_balance_cents` at hashbin, `pre_tally_balance_usd_micros` at subetha), convert to
micro-dollars, and post one entry each, as in
[`ADDING_A_SERVICE.md`](ADDING_A_SERVICE.md). Then sign in at `https://tally.devicebasedauth.org`
and set an allowance for each service. Paid work resumes.

## 7. Test, then open (L4, L5)

1. Set `TALLY_LAUNCH_APPROVED=true` with Stripe still in test mode, and deploy. Make a top-up, a
   refund and a test dispute, and check `GET /v1/admin/books` after each.
2. The book is append-only, so **test-mode money stays in it.** Reverse each test posting
   (`POST /v1/admin/reversals`) before going live, or test on a separate deployment
   ([`SELF_HOSTING.md`](SELF_HOSTING.md)) and keep production clean, which is better.
3. Put in the live Stripe key, webhook secret and product ids. Deploy.

## If something goes wrong

- **Stop new money:** set `TALLY_LAUNCH_APPROVED=false` and deploy. Balances and spending go on.
- **Stop a service:** register it again with `"status": "suspended"`.
- **Stop an account:** `POST /v1/admin/freeze`.
- **A wrong posting:** `POST /v1/admin/reversals`. Nothing is ever edited.
- **Top-ups answer `loss_budget_reached`:** payments have lost more than
  `LOSS_BUDGET_MICRODOLLARS` (`loss_budget` in `/v1/admin/books`). Find out why before raising it.
