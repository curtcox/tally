/**
 * The bills that arrive whether or not anyone uses the services (PRINCIPLES §4.2.2a): the one
 * checked-in source, published by `GET /v1/prices` and used by the books (src/books.js).
 * docs/FIXED_COSTS.md says how each was verified and what was left out.
 *
 * `service` is who the bill belongs to: `tally` for bills the services share, or a service id. Only
 * bills seen on a provider's page or confirmed by the owner belong here, never planned ones. These are
 * this deployment's bills: a self-hosted one lists its own (docs/SELF_HOSTING.md).
 */
import { ceilDiv, sum } from './ledger/money.js';

const yearly = (service, name, annual_microdollars) => Object.freeze({ service, name, annual_microdollars, billed: 'yearly' });

export const FIXED_COSTS = Object.freeze({
  checked_on: '2026-12-15',
  items: Object.freeze([
    Object.freeze({ service: 'tally', name: 'Cloudflare Workers Paid ($5 a month)', annual_microdollars: 60_000_000, billed: 'monthly' }),
    yearly('dba', 'devicebasedauth.org', 11_200_000),
    yearly('hashbin', 'hashbin.org', 11_200_000),
    yearly('hashbin', '256t.us', 6_500_000),
    yearly('hashbin', 'hashbin.app', 14_200_000),
    yearly('hashbin', 'hashbin.page', 10_200_000),
    yearly('hashbin', 'hashbin.us', 6_500_000),
    yearly('cronly', 'cronly.org', 11_200_000),
    yearly('subetha', 'subetha.us', 6_500_000),
    yearly('subetha', 'Apple Developer Program', 99_000_000),
    Object.freeze({ service: 'subetha', name: 'Twilio phone numbers ($4.20 a month)', annual_microdollars: 50_400_000, billed: 'monthly' })
  ])
});

/** A year of fixed costs for one service, or for all of them. */
export function annualFixedCosts(service = null) {
  return sum(FIXED_COSTS.items.filter(i => service === null || i.service === service).map(i => i.annual_microdollars));
}

/** One month's share of a year, rounded up. */
export const monthlyShare = annual => ceilDiv(annual, 12);
