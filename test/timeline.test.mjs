import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlan, newAccount, newHolding } from '../js/plan.js';
import { project } from '../js/projection.js';
import {
  normalizeTimeline, eventsFromPreset, eventMonths, eventTotal, buildFlows, projectTimeline, PRESETS, MAX_EVENTS,
} from '../js/timeline.js';
import { normalizePrefs, setShown, isShown, pageToShow, PAGES } from '../js/pages.js';

const NOW = new Date(2026, 11, 20); // Dec 2026
function planWith() {
  const p = defaultPlan(NOW);
  p.birthYear = 1989; // 37
  p.retireAge = 65;
  const a = newAccount('Taxable brokerage');
  const h = newHolding('stock');
  h.balance = 20000000; // $200k
  h.contrib = Array(12).fill(100000); // $1k a month
  a.holdings = [h];
  const e = newAccount('529 education');
  const eh = newHolding('stock');
  eh.balance = 3000000;
  e.holdings = [eh];
  p.accounts = [a, e];
  return p;
}
const ev = (o) => normalizeTimeline({ events: [{ id: 'x', name: 'E', shape: 'once', amount: 5000000, start: '2030-06', source: 'investments', ...o }] });

test('presets: house makes a down payment and a mortgage paid from paycheck', () => {
  const evs = eventsFromPreset('house', '2030-03');
  assert.equal(evs.length, 2);
  assert.equal(evs[0].shape, 'once');
  assert.equal(evs[1].shape, 'ongoing');
  assert.equal(evs[1].source, 'paycheck');
  assert.equal(evs[1].end, '2060-02'); // 30 years of payments
  assert.equal(evs[1].inflate, false);
  for (const p of PRESETS) assert.ok(eventsFromPreset(p.key, '2030-01').length >= 1);
});

test('college spreads evenly over 4 years and funds from the 529 first', () => {
  const [c] = eventsFromPreset('college', '2038-09');
  assert.equal(c.source, '529');
  const months = eventMonths(c, '2026-12');
  assert.equal(months.length, 48);
  assert.ok(Math.abs(eventTotal(c, '2026-12') - c.amount) < 1e-6);
  assert.equal(months[0].m, 141);
});

test('normalizeTimeline sanitizes outside input', () => {
  const t = normalizeTimeline({ events: [
    { id: 'a', name: '<img>', shape: 'span', amount: -5, start: '2030-01', end: '2020-01', source: 'bogus' },
    { shape: 'once', amount: 1, start: 'junk' },
    { shape: 'weird', amount: 1, start: '2030-01' },
    null,
  ] });
  assert.equal(t.events.length, 1);
  assert.equal(t.events[0].amount, 0);
  assert.equal(t.events[0].end, '2030-01');
  assert.equal(t.events[0].source, 'savings');
  assert.equal(normalizeTimeline('nope').events.length, 0);
  const many = normalizeTimeline({ events: Array.from({ length: 100 }, () => ({ shape: 'once', amount: 1, start: '2030-01' })) });
  assert.equal(many.events.length, MAX_EVENTS);
});

test('no events: the baseline matches the Plan tab simulation exactly', () => {
  const p = planWith();
  const r = projectTimeline(p, normalizeTimeline(null), { now: NOW });
  assert.ok(r.ok);
  const plan = project(p, { age: 37, startMonth: (NOW.getMonth() + 1) % 12 });
  for (let y = 0; y <= r.years; y++) for (let k = 0; k < 5; k++) assert.ok(Math.abs(r.base[y][k] - plan.sim.percentiles[y][k]) < 1e-3, `y${y} k${k}`);
  assert.deepEqual(r.withEvents, r.base);
});

test('an event paid from investments lowers the line, and only after its date', () => {
  const p = planWith();
  const r = projectTimeline(p, ev({}), { now: NOW });
  const m = (2030 - 2026) + 0; // years until the event
  assert.equal(r.withEvents[2][2], r.base[2][2]); // before the event: identical
  assert.ok(r.withEvents[r.years][2] < r.base[r.years][2]);
  assert.ok(r.withEvents[m + 2][2] < r.base[m + 2][2]);
  assert.ok(r.impacts.x > 5000000); // costs more than its face value by retirement (lost growth)
});

test('paycheck-funded events do not move the line', () => {
  const r = projectTimeline(planWith(), ev({ source: 'paycheck' }), { now: NOW });
  assert.deepEqual(r.withEvents, r.base);
  assert.equal(buildFlows(ev({ source: 'paycheck' }).events, 3, '2026-12', 100), null);
});

test('529 funding spares the main investments until the 529 runs dry', () => {
  const p = planWith();
  const small = projectTimeline(p, ev({ source: '529', amount: 500000 }), { now: NOW, impacts: false });
  const inv = projectTimeline(p, ev({ source: 'investments', amount: 500000 }), { now: NOW, impacts: false });
  // total portfolio drops either way, but the 529 holds $30k so a $5k bill leaves the taxable money alone
  assert.ok(small.withEvents[r(small)][2] < small.base[r(small)][2]);
  assert.ok(Math.abs(small.base[r(small)][2] - small.withEvents[r(small)][2]) !== Math.abs(inv.base[r(inv)][2] - inv.withEvents[r(inv)][2]));
});
const r = (x) => x.years;

test('inflation: a cost in today dollars is bigger in the future', () => {
  const f = buildFlows(ev({ start: '2036-12' }).events, 3, '2026-12', 300);
  assert.ok(Math.abs(f.investments[120] - 5000000 * 1.03 ** 10) < 1);
  const fixed = buildFlows(ev({ start: '2036-12', inflate: false }).events, 3, '2026-12', 300);
  assert.equal(fixed.investments[120], 5000000);
});

test('events after retirement are ignored by the math', () => {
  const r2 = projectTimeline(planWith(), ev({ start: '2080-01' }), { now: NOW });
  assert.deepEqual(r2.withEvents, r2.base);
});

test('no accounts and bad ages report why', () => {
  const p = planWith();
  assert.equal(projectTimeline({ ...p, accounts: [] }, normalizeTimeline(null), { now: NOW }).reason, 'no-accounts');
  assert.equal(projectTimeline({ ...p, retireAge: 30 }, normalizeTimeline(null), { now: NOW }).reason, 'retire-before-now');
});

test('page prefs: hide, show, locked pages, unknown ids, fallback', () => {
  let pr = normalizePrefs({ hidden: ['plan', 'data', 'settings', 'nope', 7] });
  assert.deepEqual(pr.hidden, ['plan']);
  assert.equal(isShown(pr, 'plan'), false);
  assert.equal(isShown(pr, 'data'), true);
  pr = setShown(pr, 'overview', false);
  assert.equal(pageToShow(pr, 'overview'), 'transactions');
  assert.equal(pageToShow(pr, 'data'), 'data');
  assert.deepEqual(setShown(pr, 'data', false), pr);
  pr = setShown(pr, 'plan', true);
  assert.deepEqual(pr.hidden, ['overview']);
  const all = normalizePrefs({ hidden: PAGES.map((x) => x.id) });
  assert.equal(pageToShow(all, 'overview'), 'data'); // something is always reachable
  assert.deepEqual(normalizePrefs(null).hidden, []);
});
