# Launching tally

The order to bring tally up in production, once. Each step names who can do it. Tasks
L1–L5 in [TASKS.md](../TASKS.md). Account ids and keys never go in this repository.

## 1. devicebasedauth.org first (L2, B12)

Done on 2026-12-11 (DBA 7f16d69): `tally.devicebasedauth.org` is a registered audience, and signing
in to tally is free. Without the second there was a deadlock: DBA charges for every credential, its
charges need a tally key, and tally hands out keys only to an operator who holds a credential.

DBA's joined-view catalog and discovery were deployed and verified on 2026-12-12 (458c652).
The ledger is an explicit balance-sharing choice with only `tally:account:read` service access;
its tokens last at most five minutes. Service keys, opening balances and allowances are now
provisioned. The owner approved tally-only balance sharing on 2026-12-12; after a fresh sign-in,
DBA saved the consent and displayed the live tally summary as active. Shared balance and held
credit match the reconciled launch state. Hashbin, cronly and subetha sharing remain off.

## 2. Stripe (owner, in Stripe's dashboard; start in test mode)

Created and verified on 2026-12-11 in Stripe test mode: "Service credit", "Card payment cost",
the restricted `tally test` key and a `tally test` webhook, listening to all nine L3 events. The test
webhook now points to `https://tally-preview.devicebasedauth.org/webhooks/stripe`, keeping test
payments out of production. It uses snapshot payloads with API version `2025-02-24.acacia`, selected explicitly
instead of the account's `2012-03-25` default. The key and signing secret are saved in GitHub's
`production` environment secrets; the product ids are saved in its variables. Delivery acceptance
passed (L4). The test key was exposed in a browser snapshot; the owner declined rotation and
directed that it remain unchanged. It must be replaced with a live key before opening production.
The dashboard required a default price: each has an unused one-off $0 price. tally sets the credit
and card cost with inline prices on each Checkout Session (`src/payments/stripe.js`).

Preview now uses separate `TALLY_STRIPE_TEST_SECRET_KEY` and `TALLY_STRIPE_TEST_WEBHOOK_SECRET`
secrets, plus `TALLY_STRIPE_TEST_CREDIT_PRODUCT_ID` and `TALLY_STRIPE_TEST_CARD_COST_PRODUCT_ID`
variables, in the same GitHub environment. The existing test values were copied there on
2026-12-12 without rotating the key. Replacing production's Stripe settings therefore leaves
preview in test mode. Preflight also refuses to open production with a test-mode key.

Live Stripe setup was completed on 2026-12-12: separate "Service credit" and "Card payment cost"
products, the restricted `tally production` key with the six permissions below, and the active
`tally production` webhook at `https://tally.devicebasedauth.org/webhooks/stripe`. Its nine events
and snapshot version `2025-02-24.acacia` match the accepted preview. The live key and signing
secret are saved in GitHub's production environment (the key save required GitHub Confirm access).
The live product ids are configured there too. The closed production deployment passed
[verification](https://github.com/curtcox/tally/actions/runs/49015943881); top-ups stayed closed at that setup stage.

1. Create two products: "Service credit" and "Card payment cost". Note their ids (`prod_…`).
2. Add a webhook to `https://tally.devicebasedauth.org/webhooks/stripe` for the events in
   task L3 (its log: `todo/launch_status.md`). Note its signing secret.
3. Create a restricted key with the permissions listed in `wrangler.toml`.

## 3. Cloudflare and GitHub (owner)

Provisioned on 2026-12-11: the private `tally-archive` bucket and GitHub's `production` environment,
with a deployment branch rule for `main` only. All five required secrets and both test product ids
are stored there. The `tally deployment` Cloudflare token has Workers Scripts and R2 Storage edit,
Account Settings read, and Workers Routes edit / Zone read for `devicebasedauth.org` only; it has
no expiration or IP restriction (owner approved). The operator account variable is set from the
approved credential's `acct` claim. Account ids are opaque: this issuer currently uses `user_`
ids, not a required `acct_` prefix. The first production deploy uploaded successfully on
2026-12-11, and public health/config checks verified commit `2e849cc` with top-ups closed.
That deployment workflow passed. `TALLY_DEPLOY_ENABLED=true` is now set (owner approved), so
future main pushes deploy. Production stayed closed through setup; the owner authorized
`TALLY_LAUNCH_APPROVED=true` on 2026-12-12 after acceptance (§7).

1. Create the archive bucket. `wrangler` on a signed-in machine is enough:

   ```bash
   npx wrangler r2 bucket create tally-archive
   ```

2. In GitHub → `curtcox/tally` → Settings → Environments, create `production`, limited to `main`.
3. Add its secrets. `gh secret set NAME --env production --repo curtcox/tally` asks for each value
   without putting it in your shell history.

   | Secret | Value |
   |--------|-------|
   | `CLOUDFLARE_API_TOKEN` | an account API token with the role Editor on the Workers `tally` and `tally-preview` alone. It needs no right to the zone, since `wrangler.toml` names no domain, and none to R2, since the buckets exist |
   | `CLOUDFLARE_ACCOUNT_ID` | as in the siblings |
   | `TALLY_STRIPE_SECRET_KEY` | step 2.3 |
   | `TALLY_STRIPE_WEBHOOK_SECRET` | step 2.2 |
   | `TALLY_OPERATOR_KEY` | `openssl rand -hex 32`; keep a copy in your password manager |

4. Add its variables (`gh variable set NAME --env production --repo curtcox/tally`).

   | Variable | Value |
   |----------|-------|
   | `TALLY_OPERATOR_ACCOUNT` | the approved operator credential's `acct` claim, without rewriting its prefix |
   | `TALLY_STRIPE_CREDIT_PRODUCT_ID`, `TALLY_STRIPE_CARD_COST_PRODUCT_ID` | step 2.1 |
   | `TALLY_STRIPE_TOPUP_FEE_PRODUCT_ID` | optional; setting it starts charging the top-up fee ([`FIXED_COSTS.md`](FIXED_COSTS.md)) |

   Make `TALLY_DEPLOY_ENABLED=true` a **repository** variable, not an environment one: the job reads
   it before it enters the environment. Keep `TALLY_LAUNCH_APPROVED=false` during setup.

5. Push `main` (or run the *Deploy production* workflow). The preflight refuses missing settings.
   The workflow uploads code and secrets together, using a private temporary JSON file that is
   removed on exit. It then checks `/health` reports this commit and `/v1/config` reports the
   production audience, issuer and expected top-up setting. This public check does not replace
   the operator's books check below.

## 4. Become the operator (owner)

Enroll this machine with the [`dba` CLI](https://github.com/curtcox/device-based-auth/tree/main/packages/cli).
Profile `tally-operator` was approved on 2026-12-11, with hourly Account owner confirmation; its
device key is in macOS Keychain. The separate operator key is stored under service `org.tally.operator`,
account `production`, and in GitHub as `TALLY_OPERATOR_KEY` (owner approved).
DBA 5e61617 adds resumable enrollments and approval preferences; its
[production deployment](https://github.com/curtcox/device-based-auth/actions/runs/49047409126)
and live default/limit checks passed. Approval windows default to 15 minutes and support a preference up to 96 hours. For future
owner operations, explicitly use `enroll --wait 345600` or `confirm --wait 345600` and credential
lifetimes of at least 96 hours (owner instruction, 2026-12-12). The CLI sends
`approval_timeout_seconds: 345600`; `enroll --resume --wait 345600` preserves the pending request
and its key.
Enrollment decisions remain collectable for the requested window after approval or denial.
The operator's existing 30-day credential meets the lifetime minimum. The earlier one-hour
acceptance and allowance credentials were issued before this instruction. Pending approval
windows are separate from the confirmation's validity and tally's recent-sign-in check below.
On the approval page choose **Require periodic confirmation**, confirmed by **Account owner**, every
1 hour: operator routes need it. They accept a confirmation for 15 minutes; when one answers
`recent_sign_in_required`, run `dba --profile tally-operator confirm --wait 345600` and approve again.

```bash
dba --profile tally-operator enroll --aud tally.devicebasedauth.org --action tally:admin --name "tally operator" --wait 345600
```

On this Mac, load the operator key into your shell without printing it:

```bash
TALLY_OPERATOR_KEY="$(security find-generic-password -s org.tally.operator -a production -w)"
```

With the operator key in `TALLY_OPERATOR_KEY`, check the books. A fresh deployment starts empty;
after migration, verify balanced books and the expected opening/allocation journal. `dba curl`
asks you to confirm when it needs to.

```bash
dba --profile tally-operator curl --dba-wait=345600 -sS https://tally.devicebasedauth.org/v1/admin/books -H "X-Operator-Key: $TALLY_OPERATOR_KEY"
```

## 5. Register the services (owner)

All four production services were registered on 2026-12-12. Each key is backed up in macOS
Keychain (`org.tally.service`, account = service id) and saved in the GitHub secret below; none
was rotated. All four services redeployed successfully. Hashbin initially stopped at local
acceptance tests that lacked a tally fixture. Repair 40762be added that fixture, updated payment
assertions and fixed an account-move settlement gap found by acceptance. All deployment gates
and the production build check passed. Its verified opening credit and allowance are now restored.
Follow-up 6f9c14d refreshes explicit balance reads even when an older zero allowance has a valid
cached lease, so new allocations appear on the dashboard without first attempting a paid action.
The live hashbin dashboard was checked against the restored allowance. DBA 5e61617 likewise
refreshes explicit account reads from tally, outside transactions and at most once a minute.

Run once for each row. The answer shows `service_key` **once**: save it as that repository's secret.

```bash
dba --profile tally-operator curl --dba-wait=345600 -sS -X POST https://tally.devicebasedauth.org/v1/admin/services -H "X-Operator-Key: $TALLY_OPERATOR_KEY" -H "Content-Type: application/json" -d '{"id":"dba","name":"devicebasedauth.org","settings":{"settle_max_age_ms":604800000,"lease_ttl_ms":2592000000}}'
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

DBA, hashbin and subetha opening credits were verified from their authenticated account responses
and posted on 2026-12-12, using stable service/account idempotency keys. The linked identities
match the operator account; source evidence and posting responses are private local files.
Hashbin's stable source reference is its linked DBA identity (`linked-dba:<account>`), which is
unique per hashbin account. Reuse the saved request and key when retrying that opening.
The production books sum to zero and pass their invariant check after all opening credits.
The owner chose to restore each service's migrated credit as its allowance, with cronly at zero.
All three allowances were restored with stable idempotency keys, using a one-hour credential
limited to statement reads and allowance changes (key in macOS Keychain). Final reconciliation
found exactly three opening postings and three allocations, each matching its source and receipt,
with no duplicates. Each service allowance matches its migrated credit, cronly is zero, and no
credit remained unallocated in the shared balance at reconciliation. Production top-ups stayed
closed through migration.

Only the owner's balances are real. Read each from the service (`pre_tally_balance_microdollars` at
DBA, `pre_tally_balance_cents` at hashbin, `pre_tally_balance_usd_micros` at subetha), convert to
micro-dollars, and post one entry each, as in
[`ADDING_A_SERVICE.md`](ADDING_A_SERVICE.md). Then sign in at `https://tally.devicebasedauth.org`
and set an allowance for each service. Paid work resumes.

### Statement-page acceptance

Live browser acceptance on 2026-12-12 passed sign-in, the shared balance and three funded
allowances against private reconciliation, all nine opening/allocation history rows, reload
persistence, disabled card top-ups and sign-out followed by another reload. Cronly has no funded
allowance. The owner approved a four-day credential restricted to `tally:statement:read`; signing
out cleared the browser key after the check. No credit moved and no payment was started.

Sign-in defaults to a 15-minute approval window; select 96 hours for owner launch work. DBA SDK
1.6.1 sends the preference to the server as well as using it for the browser wait. The live
approval page confirmed a four-day request window. Production top-up controls are disabled
and the page says card top-ups are not open yet.

The authenticated Download my data export was validated on 2026-12-12 after the owner copied
it from Downloads into `/private/tmp`. It matches the migration owner, shared balance, all funded
allowances and the private reconciled journal exactly. Its six unique transactions are three
openings and three allocations; every entry replays to its recorded running balance and the
exported balances. Cronly has no funded allowance. There are no production card payments,
refunds, saved cards, recharge rules or agent top-up attempts. The export remains private,
mode 0600 and outside the repository. Statement-page acceptance is complete.

## 7. Test, then open (L4, L5)

1. Use a separate deployment ([`SELF_HOSTING.md`](SELF_HOSTING.md)) for Stripe test-mode
   acceptance: a different Worker name (which gives it a separate book), domain, `APP_ORIGIN`
   and archive bucket. Keep local-dev authentication off. Its Stripe webhook must point to that
   deployment. The book is append-only, so **test-mode money stays in it.** Reversals compensate
   postings but do not remove payment records or turn a test ledger into a fresh production book.
   The repository provides `wrangler.toml`'s `preview` environment and the **Deploy Stripe preview**
   workflow (`gh workflow run deploy-preview.yml --repo curtcox/tally --ref main`). It uses
   `tally-preview.devicebasedauth.org`, its own `tally-preview` Worker and the private
   `tally-preview-archive` bucket (created 2026-12-11). It reuses the production environment's
   operator credentials and the separate `TALLY_STRIPE_TEST_*` settings, refuses live Stripe keys before uploading anything, and
   opens top-ups only on preview. Point the test webhook to
   `https://tally-preview.devicebasedauth.org/webhooks/stripe` before making test payments.
   Preview uploaded on 2026-12-11 at `61ea6f3`; its public build/config checks pass, and the
   webhook is pointed there. A real Stripe Shell fixture delivered HTTP 200 and was correctly
   ignored as `not_a_recharge`, confirming the signing secret and routing without posting money.
   The one-hour `tally-acceptance` enrollment (statement read and
   top-up only; key in macOS Keychain) was approved and saved on 2026-12-12. The first authenticated
   request found HTTP 522 fetching DBA's JWKS: same-zone Worker routes require a service binding.
   Both tally deployments use the `DBA` binding to `dba-worker-prod`; authenticated statement and
   books checks passed after deploying `5a70c0c`. Production books were empty at that pre-migration check. A preview $5 credit
   top-up and $5 refund succeeded, with balanced books and signed deliveries returning HTTP 200.
   Test payment, refund, dispute, processing-fee recovery and duplicate-delivery checks passed
   on 2026-12-12; see [`LAUNCH_ACCEPTANCE.md`](LAUNCH_ACCEPTANCE.md) for evidence and the two
   payment-event fixes found during acceptance. The admin-only operator credential cannot call
   the user top-up route. Operator books/refunds also need a recent confirmation; enrollment
   approval alone does not supply one.
2. Set `LAUNCH_APPROVED=true` on that preview with Stripe in test mode. Make a top-up, a refund
   and a test dispute, and check `GET /v1/admin/books` after each. Keep production closed.
3. After acceptance and owner approval, replace the test Stripe key and product ids in GitHub's
   `production` environment with live ones and add the live webhook secret (done 2026-12-12).
   After service setup, opening balances and allowances are verified, obtain the owner's final
   approval to set `TALLY_LAUNCH_APPROVED=true` and deploy production.

   While completing setup, keep `TALLY_LAUNCH_APPROVED=false` (owner instruction, 2026-12-12).
   Live Stripe settings can be installed and deployed while this switch stays closed. Opening
   top-ups is a separate final action after service keys, opening balances and allowances are ready.

   **Setup and acceptance complete (2026-12-12):** L1–L4, service provisioning, reconciled opening
   balances and allowances, joined-view consent, and live statement/export acceptance have passed.
   **Production opened (2026-12-12):** the owner explicitly authorized L5 after acceptance.
   GitHub's production environment now has `TALLY_LAUNCH_APPROVED=true`, and the
   [opening deployment](https://github.com/curtcox/tally/actions/runs/49053586176) passed.
   Public checks verified the expected commit, production issuer/audience and `topups_open: true`.
   The signed-in page has enabled card payment controls. Authenticated operator books sum to zero;
   the deep invariant check has no problems and the loss budget is clear. Local-dev authentication
   and writes, unauthenticated top-ups and unsigned Stripe webhooks were refused as expected.
   Final checks started no payment and moved no credit.

## Legacy payment integration follow-up

All four services' legacy live Stripe webhooks were disabled on 2026-12-13, and their unused
Worker bindings and GitHub configuration copies were removed. Tally's nine-event live webhook
remains active and production top-ups remain open. See the
[retirement evidence](LEGACY_STRIPE_RETIREMENT.md); owner sign-off is tracked in TASKS.md.
Hashbin's owner-approved live $1 purchase and immediate settlement passed on 2026-12-13;
see [service acceptance](SERVICE_ACCEPTANCE.md).
Cronly's owner-approved allowance move, first DBA link, live HTTP 200 run and both settlements
also passed. Its normal settlement policy was restored and production top-ups stayed open.
The owner approved the completed checks on 2026-12-13 and explicitly closed the corresponding
service migration, Stripe retirement and policy sign-offs in TASKS.md. The existing $500 loss
cutoff is now owner-confirmed, and provider email alerts are verified; see
[loss monitoring](LOSS_MONITORING.md). Production top-ups remain open.

## If something goes wrong

- **Stop new money:** set the `production` environment variable `TALLY_LAUNCH_APPROVED=false`
  and deploy. Top-ups, paid sign-ups and scheduled auto-recharges (including retries) stop.
  Stripe webhooks still record payments already sent. Balances and spending go on.
- **Stop a service:** register it again with `"status": "suspended"`.
- **Stop an account:** `POST /v1/admin/freeze`.
- **A wrong posting:** `POST /v1/admin/reversals`. Nothing is ever edited.
- **Top-ups answer `loss_budget_reached`:** payments have lost more than
  `LOSS_BUDGET_MICRODOLLARS` (`loss_budget` in `/v1/admin/books`). Find out why before raising it.
