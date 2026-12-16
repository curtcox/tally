/** The public books page: draws `GET /v1/books`. Text only, so nothing in it is parsed as HTML. */
import { formatDollars } from './money.js';

const money = micro => (micro === null ? 'Not verified' : formatDollars(micro));

const MONTH_COLUMNS = [
  ['Revenue', m => m.service_revenue_microdollars], ['Top-up fees', m => m.topup_fees_microdollars], ['Kept', m => m.revenue_kept_microdollars],
  ['Fixed costs', m => m.shared_fixed_costs_microdollars + m.service_fixed_costs_microdollars],
  ['Usage costs', m => m.usage_costs_microdollars], ['Surplus', m => m.surplus_microdollars]
];

/** The page's tables as `{ months, reserve, fixed }`, each `{ head, rows }` of strings. */
export function tables(books) {
  const { parts, ...reserve } = books.reserve;
  return {
    months: { head: ['Month', ...MONTH_COLUMNS.map(([name]) => name)], rows: [...books.months].reverse().map(m => [m.month, ...MONTH_COLUMNS.map(([, of]) => money(of(m)))]) },
    reserve: { head: ['Part', 'Amount'], rows: [
      ['Twelve months of shared bills', money(parts.shared_fixed_costs_12_months_microdollars)],
      ['Work the services may still owe, at most', money(parts.service_obligations_microdollars)],
      ['Chargebacks', money(parts.chargeback_buffer_microdollars)],
      ['Incidents and bill spikes', money(parts.incident_buffer_microdollars)],
      reserve.target_microdollars === null ? ['Target so far (known parts)', money(reserve.known_parts_microdollars)] : ['Target', money(reserve.target_microdollars)],
      ['Held', reserve.held_microdollars === null ? 'Not verified' : `${money(reserve.held_microdollars)} (confirmed ${reserve.held_confirmed_on})`]
    ] },
    fixed: { head: ['Bill', 'For', 'A year'], rows: books.fixed_costs.items.map(i => [i.name, i.service === 'tally' ? 'all services' : i.service, money(i.annual_microdollars)]) }
  };
}

function draw(id, { head, rows }, empty) {
  const box = document.getElementById(id);
  if (!rows.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = empty; box.replaceChildren(p); return; }
  const table = document.createElement('table');
  const line = (section, cells, tag) => {
    const tr = section.insertRow();
    cells.forEach((text, i) => { const cell = document.createElement(tag); cell.textContent = text; if (i > 0) cell.className = 'num'; tr.append(cell); });
  };
  line(table.createTHead(), head, 'th');
  const body = table.createTBody(); for (const row of rows) line(body, row, 'td');
  box.replaceChildren(table);
}

if (typeof document !== 'undefined') {
  try {
    const res = await fetch('/v1/books');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const t = tables(await res.json());
    draw('months', t.months, 'No month has finished yet. tally opened in December 2026, so the first appears in January 2027.');
    draw('reserve', t.reserve); draw('fixed', t.fixed);
  } catch { document.getElementById('months').textContent = 'The books could not be loaded. Try again in a minute.'; }
}
