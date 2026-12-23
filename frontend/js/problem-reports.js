/**
 * "Report a problem": what the page did, kept in memory, and sent to the operator only when the
 * person has read it and presses Send (SubEtha's client, vendored and pinned by hash).
 *
 * This page shows money, so the client's own removal of secrets isn't enough. An error here is kept
 * as a code or its bare name, never with an amount, an account id or anything typed. A person who
 * wants those in a report writes them in its note.
 */
import { Reporter, offerReport, openReportDialog, watchErrors } from '../vendor/subetha-reports.js';

const CODE = /^[a-z][a-z_]{0,59}$/i;
const REMOVED = '[removed]';
/** A stack frame ends in a place in a script: Chrome's `at f (url:1:2)`, or Firefox's and Safari's `f@url:1:2`. */
const FRAME = /^\s*(?:at (?:[\w$.<> ]+ \()?|[\w$./<>*]*@)https?:\/\/[^\s?#()]+:\d+:\d+\)?$/;
/** A refusal that says what to put right, such as too little credit: an offer would be in the way of it. */
const isAnswer = status => status >= 400 && status < 500 && status !== 401 && status !== 403;

/** The API's own words of a path. A service's name in one was typed by the person. */
const route = path => path.split(/[?#]/)[0].replace(/^(\/v1\/allowances\/)[^/]+/, '$1:service');
const code = value => typeof value === 'string' && CODE.test(value) ? value : undefined;

/** An error's message without numbers, quotations, or what is typed in or shown on the page. */
function cleanMessage(error, shown) {
  // The browser quotes the text it couldn't parse, which may be a statement.
  if (error?.name === 'SyntaxError') return '';
  let text = String(error?.message ?? error ?? '');
  for (const value of shown) if (value.length >= 3) text = text.replaceAll(value, REMOVED);
  // From the first quote to the last, so that quotes inside can't end it early; the apostrophe in "can't" isn't one.
  for (const quoted of [/"(.*)"/gs, /“(.*)”/gs, /`(.*)`/gs, /‘(.*)’/gs, /(?<!\w)'(.*)'/gs]) {
    text = text.replace(quoted, (all, inner) => /^[A-Za-z_$]{1,40}$/.test(inner) ? all : REMOVED);
  }
  return text
    .replace(/[$€£¥]?\s?\d[\d.,]*/g, ` ${REMOVED}`);
}

const frames = stack => typeof stack === 'string' ? stack.split('\n').filter(line => FRAME.test(line)).join('\n') : '';

/** What the person typed and the page shows: account ids, notes and amounts. */
function* onPage(doc) {
  for (const field of doc.querySelectorAll('input, textarea')) yield field.value.trim();
  for (const cell of doc.querySelectorAll('#who, #balance, #refundable, #agent-topups, #recharge-state, td')) {
    yield cell.textContent.trim();
    yield cell.textContent.trim().replace(/^Account /, '');
  }
}

export function createReports({ doc = globalThis.document, options = {} } = {}) {
  const reporter = new Reporter({ app: 'tally', ...options });
  const dialog = { readers: 'the person who runs tally', days: 30 };
  const offer = () => { if (doc) offerReport(reporter, dialog); };
  const keep = (error, requestId) => reporter.error({
    name: code(error?.name) ?? 'Error', message: cleanMessage(error, doc ? onPage(doc) : []), stack: frames(error?.stack)
  }, { requestId });
  if (doc) watchErrors({ error: error => keep(error) }, { offer });

  return {
    /** Learns from `GET /v1/config` where reports go. False when this deployment takes none. */
    configure({ build, problem_reports: settings }) {
      if (!settings) return false;
      dialog.days = settings.days;
      reporter.configure({ version: build, topic: settings.topic, key: settings.key });
      return reporter.enabled;
    },
    /** `what` and the details are fixed names and yes or no: never an amount or anything typed. */
    step: (what, detail) => reporter.step(what, detail),
    /** The id of a change is its Idempotency-Key, which the ledger keeps with what it posted. */
    request: ({ method, path, status, code: answer, requestId }) =>
      reporter.request({ method, url: route(path), status, code: code(answer), requestId }),
    failed(doing, error) {
      const { status, requestId } = error ?? {};
      reporter.step('failed', { doing, status, code: code(error?.code) });
      if (error?.expected) return;
      // A refusal's text may hold a balance, so its code stands for it.
      if (status) reporter.error({ name: 'Refused', message: code(error.code) ?? `HTTP ${status}` }, { requestId });
      else keep(error, requestId);
      if (!isAnswer(status)) offer();
    },
    open: () => openReportDialog(reporter, dialog),
    build: note => reporter.build(note),
    send: built => reporter.send(built)
  };
}
