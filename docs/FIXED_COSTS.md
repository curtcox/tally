# Fixed costs and the top-up fee

The recurring bills behind tally and the services it keeps, checked on 2026-12-15 for
`recurring-bills-research`. The figures live in [`src/fixed-costs.js`](../src/fixed-costs.js), and
`GET /v1/prices` publishes them (`costs.fixed`). Change the file and this page together.

## Verified bills

All but Apple's were read on the provider's own billing or registrar page; domains have auto-renewal on.

| Bill | Belongs to | A year | Evidence |
|------|------------|--------|----------|
| Cloudflare Workers Paid | tally (shared) | $60.00 | $5.00 charged on each of the last two monthly invoices, October and November 2026; renews monthly |
| `devicebasedauth.org` | dba | $11.20 | Registrar renewal price. tally runs on a subdomain, so it has no domain bill |
| `hashbin.org` | hashbin | $11.20 | Registrar renewal price |
| `256t.us` | hashbin | $6.50 | Registrar renewal price; serves Hashbin's downloads |
| `hashbin.app` | hashbin | $14.20 | Registrar renewal price; hosted sandbox |
| `hashbin.page` | hashbin | $10.20 | Registrar renewal price; first-party editors |
| `hashbin.us` | hashbin | $6.50 | Registrar renewal price; Pages preview |
| `cronly.org` | cronly | $11.20 | Registrar renewal price |
| `subetha.us` | subetha | $6.50 | Registrar renewal price |
| Apple Developer Program | subetha | $99.00 | The owner confirmed on 2026-12-15 that it is billed; the amount is Apple's US list price |
| Twilio phone numbers | subetha | $50.40 | Twilio's usage page for November 2026: three numbers at $1.15 and one emergency-calling line at $0.75, $4.20 in all. Its chart shows the same for every month since January. The owner attributed it to SubEtha on 2026-12-16 |
| **Total** | | **$286.90** | $60.00 shared, $226.90 for single services |

Two free plans are confirmed: Clerk is on its free Hobby plan, for every application in the
workspace ($0.00 upcoming invoice), and Cloudflare's December 2026 usage was within the plan's
allowances on the day of the check ($0.00).

## Left out, and why

- **Planned, not billed:** SubEtha's cost file also lists Clerk Pro, but Clerk is on the free plan.
- **Not a separate bill:** Cloudflare Containers are used within Workers Paid and have
  [no base fee of their own](https://developers.cloudflare.com/containers/platform/pricing/).
- **Not started:** Hashbin's DMCA agent registration ($6 every three years) is still an open task there.
- **Grows with use:** card processing, storage, requests and messages belong in each service's prices.
- **Unrelated:** other products and domains on the same accounts.

Where the services' own files differ from this, theirs are the older estimates: SubEtha's says
$55.65 a month, Hashbin's counts the shared $60 as its own and leaves out three domains, and DBA's
rounds its domain to $11.04.

## The top-up fee

PRINCIPLES §4.2.2a recovers fixed costs with a fee on top-ups, beside the card cost. The owner
approved one on 2026-12-15 (DECISIONS T27): **5% of the credit, rounded up to a whole cent, at most
$5.00.**

| Credit | Fee | Card cost | The payer pays |
|--------|-----|-----------|----------------|
| $5.00 | $0.25 | $0.47 | $5.72 |
| $20.00 | $1.00 | $0.94 | $21.94 |
| $100.00 | $5.00 | $3.45 | $108.45 |
| $1,000.00 | $5.00 | $30.33 | $1,035.33 |

The card cost covers Stripe's 2.9% + 30¢ of the whole payment, the fee included. Stripe takes another
1.5% when the card was issued outside the US. tally absorbs that (DECISIONS T28): about 9¢ on a $5.00
top-up and $15.50 on $1,000.00.

At 5%, bills of $286.90 a year are covered by $5,738 of top-ups, or more where payments reach the
cap. A flat fee would take most from the smallest top-ups, and the cap is there because the bills
don't grow with a payment's size. Review the rate each quarter against the
[published books](https://tally.devicebasedauth.org/books).

`TOPUP_FEE` in [`src/prices.js`](../src/prices.js) is the rule, and `GET /v1/prices` publishes it as
`topup.topup_fee` (null where it is off).

### Turning it on

The fee is charged only where `STRIPE_TOPUP_FEE_PRODUCT_ID` is set. It was switched on in production
on 2026-12-15, in this order:

1. The services' own pages stopped promising otherwise: DBA (its sign-up quote reads the fee from
   `GET /v1/prices`), SubEtha, hashbin and cronly.
2. A Stripe product named "Fixed cost fee" in test mode, `TALLY_STRIPE_TEST_TOPUP_FEE_PRODUCT_ID` and
   the *Deploy Stripe preview* workflow. A $5 test Checkout showed $5.00 credit, $0.47 card cost and
   $0.25 fee, $5.72 in all. It was not paid, so the fee's posting from a real webhook is covered
   only by tests until the first top-up.
3. The same in live mode, with `TALLY_STRIPE_TOPUP_FEE_PRODUCT_ID` in GitHub's `production`
   environment, and a deploy. A live $5 Checkout opened with the same three lines and was closed
   unpaid.

So that nobody pays a fixed cost twice, each service also takes its own out of its action prices
(their `^fixed-costs` tasks). On 2026-12-16 DBA, hashbin and cronly had closed theirs with no price
change. SubEtha's is still open: it has cut the fixed-cost floor from ten actions, and the rest wait
for their ledger writes to be counted.

To turn it off, clear the variable and deploy. Payments already started keep the price they quoted.
