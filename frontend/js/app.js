/**
 * The statement page: balance, allowances, top-up, transfers and history. It signs in with a
 * devicebasedauth.org device credential for tally's audience. The DBA browser SDK, served from
 * this origin and pinned by hash, keeps the key in IndexedDB, and every API call is signed with it.
 * In local mode a LocalDev account stands in.
 */
import { collectExport } from './export.js';
import { formatDollars, parseDollars } from './money.js';
import { quote } from './quote.js';

const $ = id => document.getElementById(id);
const ACTIONS = ['tally:statement:read', 'tally:topup', 'tally:allowance:write', 'tally:transfer:write'];
const LOCAL_KEY = 'tally-local-account';
let config; let dba = null; let cursor = null;

function notice(text, kind = 'info') {
  const el = $('notice');
  el.textContent = text; el.className = `notice ${kind}`; el.hidden = !text;
}
const text = (tag, value, cls) => { const el = document.createElement(tag); el.textContent = value; if (cls) el.className = cls; return el; };

async function api(method, path, body) {
  const init = { method, headers: {} };
  // Every write needs a key, a DELETE without a body too.
  if (method !== 'GET') init.headers['Idempotency-Key'] = crypto.randomUUID();
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  const local = sessionStorage.getItem(LOCAL_KEY);
  let res;
  if (config.local && local) res = await fetch(path, { ...init, headers: { ...init.headers, Authorization: `LocalDev ${local}` } });
  else res = await dba.fetch(new URL(path, location.origin).href, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data });
  return data;
}

function showSignedIn(acct) {
  $('signin').hidden = true; $('account').hidden = false;
  $('who').textContent = acct ? `Account ${acct}` : '';
}

async function loadStatement(append = false) {
  const s = await api('GET', `/v1/statement${append && cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
  showSignedIn(s.account);
  $('balance').textContent = formatDollars(s.balance_microdollars);
  $('refundable').textContent = formatDollars(s.refundable_microdollars);
  // Top-ups an agent browser started today (task B7): say so, in case the person did not ask.
  const agents = s.agent_topups ?? [];
  $('agent-topups').hidden = !agents.length;
  $('agent-topups').textContent = agents.length
    ? `An agent browser started ${agents.length === 1 ? 'a top-up' : `${agents.length} top-ups`} in the last 24 hours (${agents.map(a => formatDollars(a.credit_microdollars)).join(', ')}). If you did not ask for ${agents.length === 1 ? 'it' : 'them'}, do not pay.`
    : '';
  // Auto-recharge from a saved card (task B1).
  const r = s.recharge;
  $('recharge').hidden = !r?.card_saved;
  $('recharge-state').textContent = !r?.card_saved ? 'No card saved. Tick "save this card" on a top-up to use it.'
    : !r.rule ? 'A card is saved. Set when to recharge it.'
      : r.rule.status === 'paused' ? `Paused: the last charge was refused (${r.rule.paused_reason}). Save it again to resume.`
        : `On: below ${formatDollars(r.rule.below_microdollars)}, adds ${formatDollars(r.rule.amount_microdollars)}. ${r.attempts_today} of ${r.max_per_day} charges used in the last 24 hours.`;
  const holds = $('holds').tBodies[0]; holds.replaceChildren();
  for (const h of s.holds) {
    const row = document.createElement('tr');
    const rule = h.rule ? `to ${formatDollars(h.rule.refill_to)} below ${formatDollars(h.rule.when_below)}` : 'off';
    row.append(text('td', h.service), text('td', formatDollars(h.held_microdollars), 'num'), text('td', formatDollars(h.leased_microdollars), 'num'), text('td', rule), text('td', [h.withdrawal_pending && 'withdrawal waiting for the service', h.spend_only_microdollars && `${formatDollars(h.spend_only_microdollars)} is credit you can only spend there`].filter(Boolean).join('; ')));
    holds.append(row);
  }
  if (!s.holds.length) holds.append(Object.assign(text('td', 'No allowances yet.'), { colSpan: 5 }));
  const history = $('history').tBodies[0];
  if (!append) history.replaceChildren();
  for (const e of s.history) {
    const row = document.createElement('tr');
    row.append(text('td', new Date(e.created_at).toLocaleString()), text('td', e.memo || e.kind), text('td', e.account), text('td', formatDollars(e.amount_microdollars), 'num'), text('td', formatDollars(e.balance_after_microdollars), 'num'));
    history.append(row);
  }
  cursor = s.next_cursor; $('more').hidden = !cursor;
}

function amountOf(form, name = 'amount') {
  const value = parseDollars(form.elements[name].value);
  if (value === null) throw new Error(`Enter ${name.replace(/_/g, ' ')} in dollars, like 10.00`);
  return value;
}

function on(id, handler) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault();
    try { await handler(event.target, event.submitter); notice(''); await loadStatement(); } catch (error) { notice(error.message, 'error'); }
  });
}

async function start() {
  config = await (await fetch('/v1/config')).json();
  const params = new URLSearchParams(location.search);
  if (params.get('topup') === 'done') notice('Payment received. Your balance updates once the card payment is confirmed.');
  if (params.get('topup') === 'cancelled') notice('Payment cancelled; nothing was charged.');
  if (params.get('topup') === '1') notice('Add credit to continue.');

  if (config.local) {
    $('local-signin').hidden = false;
    $('local-signin').addEventListener('submit', event => { event.preventDefault(); sessionStorage.setItem(LOCAL_KEY, event.target.elements.acct.value.trim()); loadStatement().catch(e => notice(e.message, 'error')); });
    if (sessionStorage.getItem(LOCAL_KEY)) { await loadStatement(); return wire(); }
  }
  const { DBA } = await import('/vendor/devicebasedauth.js');
  dba = new DBA({ origin: config.dba_issuer, name: 'tally' });
  wire();
  $('topup-closed').hidden = config.topups_open;
  for (const input of $('topup').elements) input.disabled = !config.topups_open;
  if (await dba.ready()) { dba.autoRenew({ onError: () => {} }); await loadStatement(); return; }
  $('signin').hidden = false;
  $('signin-button').addEventListener('click', async () => {
    try {
      await dba.enroll({ aud: [config.audience], grants: [{ actions: ACTIONS }] }, { timeoutMs: Number($('approval-window').value) * 1000, onApprovalUrl: url => notice(`Approve this browser at ${url}`) });
      dba.autoRenew({ onError: () => {} });
      await loadStatement();
    } catch (error) { notice(error.message, 'error'); }
  });
}

/** Says what the payment will come to before Checkout opens. Silent if the prices can't be read. */
async function showQuote() {
  let topup;
  try { const res = await fetch('/v1/prices'); if (!res.ok) return; ({ topup } = await res.json()); } catch { return; }
  const input = $('topup').elements.amount;
  const show = () => {
    const q = quote(parseDollars(input.value), topup);
    $('topup-quote').textContent = q ? `You pay ${formatDollars(q.total)}: the credit, ${formatDollars(q.card)} card payment cost${q.fee ? ` and a ${formatDollars(q.fee)} tally fee towards our fixed bills` : ''}.` : '';
  };
  input.addEventListener('input', show); show();
}

function wire() {
  showQuote();
  on('topup', async form => {
    const r = await api('POST', '/v1/topups', { credit_microdollars: amountOf(form), return_url: `${location.origin}/`, ...(form.elements.save_card.checked ? { save_card: true } : {}) });
    location.href = r.checkout_url;
  });
  on('allocate', async (form, button) => {
    const service = form.elements.service.value.trim();
    await api('POST', `/v1/allowances/${encodeURIComponent(service)}${button?.value === 'withdraw' ? '/withdraw' : ''}`, { amount_microdollars: amountOf(form) });
  });
  on('rule', form => api('PUT', `/v1/allowances/${encodeURIComponent(form.elements.service.value.trim())}/rule`, {
    refill_to: amountOf(form, 'refill_to'), when_below: amountOf(form, 'when_below'), max_per_month: amountOf(form, 'max_per_month')
  }));
  on('recharge', form => api('PUT', '/v1/recharge', { below_microdollars: amountOf(form, 'below'), amount_microdollars: amountOf(form) }));
  $('recharge-off').addEventListener('click', () => api('DELETE', '/v1/recharge').then(() => loadStatement()).catch(e => notice(e.message, 'error')));
  on('transfer', form => api('POST', '/v1/transfers', { to: form.elements.to.value.trim(), amount_microdollars: amountOf(form), memo: form.elements.memo.value || undefined }));
  $('more').addEventListener('click', () => loadStatement(true).catch(e => notice(e.message, 'error')));
  $('export').addEventListener('click', async () => {
    $('export').disabled = true;
    try {
      const data = await collectExport(at => api('GET', `/v1/export${at ? `?cursor=${encodeURIComponent(at)}` : ''}`));
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const link = Object.assign(document.createElement('a'), { href: url, download: `tally-export-${data.exported_at.slice(0, 10)}.json` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) { notice(error.message, 'error'); } finally { $('export').disabled = false; }
  });
  $('signout').addEventListener('click', async () => { sessionStorage.removeItem(LOCAL_KEY); await dba?.forget(); location.reload(); });
}

start().catch(error => notice(error.message, 'error'));
