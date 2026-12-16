# Fixed costs and the top-up fee

The recurring bills behind tally and the services it keeps, checked on 2026-12-15 for
`recurring-bills-research`. The figures live in [`src/fixed-costs.js`](../src/fixed-costs.js), and
`GET /v1/prices` publishes them (`costs.fixed`). Change the file and this page together.

## Verified bills

Each was read on the provider's own billing or registrar page, with auto-renewal on.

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
| **Total** | | **$137.50** | $60.00 shared, $77.50 for single services |

Two free plans are confirmed: Clerk is on its free Hobby plan, for every application in the
workspace ($0.00 upcoming invoice), and Cloudflare's December 2026 usage was within the plan's
allowances on the day of the check ($0.00).

## Left out, and why

- **Planned, with no sign of a bill:** SubEtha's cost file also lists Clerk Pro, a Twilio number, a
  10DLC campaign and the Apple Developer Program. Clerk is on the free plan. SubEtha's own task list
  still has the Twilio and Apple accounts to open, and no Twilio or Apple billing page was seen, so
  the owner should confirm neither charges anything today.
- **Not a separate bill:** Cloudflare Containers are used within Workers Paid and have
  [no base fee of their own](https://developers.cloudflare.com/containers/platform/pricing/).
- **Not started:** Hashbin's DMCA agent registration ($6 every three years) is still an open task there.
- **Grows with use:** card processing, storage, requests and messages belong in each service's prices.
- **Unrelated:** other products and domains on the same accounts.

Where the services' own files differ from this, theirs are the older estimates: SubEtha's says
$55.65 a month, Hashbin's counts the shared $60 as its own and leaves out three domains, and DBA's
rounds its domain to $11.04.

## The top-up fee: proposed, not live

PRINCIPLES §4.2.2a recovers fixed costs with a fee on top-ups, beside the card cost. No fee is
charged today (`tally_fee_microdollars: 0`), and none will be until the owner approves one.

The whole $137.50 a year has to come from whatever is topped up, so the fee that breaks even
depends on volume nobody can know yet:

| Fee | On $5 | On $20 | On $100 | Covers $137.50 at |
|-----|-------|--------|---------|-------------------|
| 2% of credit | $0.10 | $0.40 | $2.00 | $6,875 of credit a year |
| **5% of credit** | **$0.25** | **$1.00** | **$5.00** | **$2,750 of credit a year** |
| 10% of credit | $0.50 | $2.00 | $10.00 | $1,375 of credit a year |
| $0.50 flat | $0.50 | $0.50 | $0.50 | 275 top-ups a year |
| $1.00 flat | $1.00 | $1.00 | $1.00 | 138 top-ups a year |

The table leaves out the card processor's 2.9% on the fee itself, which the card cost rule would
add on top.

**Recommendation: 5% of credit, at most $5.00, rounded up to a whole cent.** A flat fee takes most
from the smallest top-ups: $0.50 is 10% of the $5 minimum. The cap fits because the bills don't
grow with a payment's size. Until top-ups reach a few thousand
dollars a year no reasonable fee covers the bills, and one that tried would put people off. The cap also means large top-ups cover less than the table says. Review it
each quarter against the [published books](https://tally.devicebasedauth.org/books).

Building it needs, beyond the number:

- a posting rule that credits the fee to an account of its own. Putting it in `stripe:fees` would
  hide payment losses from the loss budget;
- the fee as its own line at Checkout, for paid sign-ups and auto-recharge too, and the same
  treatment as the card cost when a payment is refunded;
- each service then taking its fixed costs out of its action prices, so nobody pays them twice.
