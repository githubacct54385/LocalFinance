// Life timeline model and engine: events (wedding, college, a house...) laid over the investment
// projection. Pure functions over plain data, no DOM.
//
// ESTIMATES, NOT ADVICE. Events take money out of the simulated portfolio at the dates you choose, in
// the same Monte Carlo simulation as the Plan tab (same seed, same random draws), so the "without events"
// line here matches the Plan tab. Amounts are entered in today's dollars and grown by the plan's inflation.
//
// Stored on its own (IndexedDB meta key 'timeline'), separate from the plan, so plan data versions do not clash:
//   timeline { v: 1, events: [{ id, name, shape: 'once'|'span'|'ongoing',
//                               amount (cents; once: the cost, span: the total, ongoing: per month),
//                               start 'YYYY-MM', end 'YYYY-MM' | null (once),
//                               source: 'paycheck'|'savings'|'529'|'investments', inflate: boolean }] }

import { holdingsFor, normals, DEFAULT_PATHS, DEFAULT_SEED } from './projection.js';
import { MAX_CENTS } from './plan.js';
import { addMonths, uuid } from './util.js';

export const MAX_EVENTS = 40;
export const SHAPES = { once: 'One-time cost', span: 'Spread over several years', ongoing: 'Monthly payments' };
export const SOURCES = {
  paycheck: 'Paycheck (your monthly cash flow)',
  savings: 'Savings, then investments',
  '529': '529 plan, then savings, then investments',
  investments: 'Investments, then savings',
};
// Where each source draws from, in order. Groups: edu = 529 accounts, cash = cash and money market
// holdings, invest = everything else. Paycheck draws from none, so it never moves the investment line.
const ORDER = { savings: ['cash', 'invest'], '529': ['edu', 'cash', 'invest'], investments: ['invest', 'cash'] };

/** What you can drag onto the timeline. Amounts are cents in today's dollars. Typical, not exact. */
export const PRESETS = [
  { key: 'wedding', label: 'Wedding', parts: [{ name: 'Wedding', shape: 'once', amount: 3500000, source: 'savings' }] },
  { key: 'college', label: 'College', parts: [{ name: 'College', shape: 'span', amount: 7000000, years: 4, source: '529' }] },
  { key: 'baby', label: 'New baby', parts: [{ name: 'New baby (first year)', shape: 'once', amount: 1500000, source: 'savings' }] },
  {
    key: 'house',
    label: 'Buy a house',
    parts: [
      { name: 'House down payment', shape: 'once', amount: 8000000, source: 'savings' },
      { name: 'Mortgage', shape: 'ongoing', amount: 250000, years: 30, source: 'paycheck', inflate: false },
    ],
  },
  { key: 'car', label: 'New car', parts: [{ name: 'New car', shape: 'once', amount: 3500000, source: 'savings' }] },
  { key: 'custom', label: 'Custom event', parts: [{ name: 'Custom event', shape: 'once', amount: 1000000, source: 'savings' }] },
];

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const clampInt = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.round(Math.min(hi, Math.max(lo, +v))) : d);

export const emptyTimeline = () => ({ v: 1, events: [] });

function normEvent(raw) {
  if (!raw || typeof raw !== 'object' || !YM.test(raw.start) || !(raw.shape in SHAPES)) return null;
  const shape = raw.shape;
  const start = raw.start;
  let end = null;
  if (shape !== 'once') end = YM.test(raw.end) && raw.end >= start ? raw.end : start;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : uuid(),
    name: String(raw.name ?? 'Event').slice(0, 60) || 'Event',
    shape,
    amount: clampInt(raw.amount, 0, MAX_CENTS, 0),
    start,
    end,
    source: raw.source in SOURCES ? raw.source : 'savings',
    inflate: raw.inflate !== false,
  };
}

/** Sanitize a stored or imported timeline. A file from outside must not store odd values. */
export function normalizeTimeline(raw) {
  const list = Array.isArray(raw?.events) ? raw.events : [];
  return { v: 1, events: list.slice(0, MAX_EVENTS).map(normEvent).filter(Boolean) };
}

/** Build the events a preset makes (the house makes a down payment and a mortgage) starting at `start` (YYYY-MM). */
export function eventsFromPreset(key, start) {
  const p = PRESETS.find((x) => x.key === key);
  if (!p) return [];
  return p.parts.map((part) => normEvent({
    ...part,
    id: uuid(),
    start,
    end: part.years ? addMonths(start, part.years * 12 - 1) : null,
  }));
}

export const ymOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
/** Whole months from ym `a` to ym `b`. */
export const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));

/** The months an event costs money in, as [{ m: months from now, cents: today's dollars }]. */
export function eventMonths(ev, nowYm) {
  const m0 = monthsBetween(nowYm, ev.start);
  if (ev.shape === 'once') return [{ m: m0, cents: ev.amount }];
  const n = monthsBetween(ev.start, ev.end ?? ev.start) + 1;
  const each = ev.shape === 'span' ? ev.amount / n : ev.amount;
  return Array.from({ length: n }, (_, i) => ({ m: m0 + i, cents: each }));
}

/** Total cost of an event in today's dollars (cents). */
export function eventTotal(ev, nowYm) {
  return eventMonths(ev, nowYm).reduce((s, x) => s + x.cents, 0);
}

/** Nominal withdrawals per month, per funding source, for the months 0..H-1. Paycheck events are left out. */
export function buildFlows(events, inflationPct, nowYm, H) {
  const flows = { savings: new Float64Array(H), '529': new Float64Array(H), investments: new Float64Array(H) };
  let any = false;
  for (const ev of events) {
    const arr = flows[ev.source];
    if (!arr) continue;
    for (const { m, cents } of eventMonths(ev, nowYm)) {
      if (m < 0 || m >= H) continue;
      arr[m] += ev.inflate ? cents * (1 + inflationPct / 100) ** (m / 12) : cents;
      any = true;
    }
  }
  return any ? flows : null;
}

const monthlyRate = (a) => (1 + a) ** (1 / 12);
const PCTS = [0.1, 0.25, 0.5, 0.75, 0.9];

/**
 * Same simulation as projection.js simulate() (identical draws, so it matches the Plan tab), with money
 * leaving the portfolio per `flows`. Returns percentile rows per year: [10th, 25th, 50th, 75th, 90th], nominal cents.
 */
export function runPaths(plan, flows, { years, startMonth = 0, paths = DEFAULT_PATHS, seed = DEFAULT_SEED }) {
  const hs = holdingsFor(plan);
  const H = years * 12;
  const { zs, zb } = normals(paths, H || 1, seed);
  const sS = plan.assumptions.stockSd / 100 / Math.sqrt(12);
  const sB = plan.assumptions.bondSd / 100 / Math.sqrt(12);
  const rho = plan.assumptions.corr;
  const rest = Math.sqrt(1 - rho * rho);
  const eS = monthlyRate(plan.assumptions.stockMu / 100);
  const eB = monthlyRate(plan.assumptions.bondMu / 100);
  const net = hs.map((h) => (h.kind === 'stock' || h.kind === 'bond' ? (1 - h.er) ** (1 / 12) : monthlyRate(h.yld)));
  const groups = { edu: [], cash: [], invest: [] };
  hs.forEach((h, i) => {
    const g = h.bucket === 'edu' ? 'edu' : h.kind === 'cash' || h.kind === 'mm' ? 'cash' : 'invest';
    groups[g].push(i);
  });
  const growthPow = hs.map((h) => Array.from({ length: years }, (_, y) => (1 + h.growth) ** y));
  const byYear = Array.from({ length: years + 1 }, () => new Float64Array(paths));
  const start = hs.reduce((s, h) => s + h.balance, 0);
  byYear[0].fill(start);
  const bal = new Float64Array(hs.length);
  const sources = flows ? Object.keys(flows) : [];

  const take = (idxs, need) => {
    let tot = 0;
    for (const i of idxs) tot += bal[i];
    if (tot <= 0) return need;
    const t = Math.min(tot, need);
    const f = 1 - t / tot;
    for (const i of idxs) bal[i] *= f;
    return need - t;
  };

  for (let p = 0; p < paths; p++) {
    hs.forEach((h, i) => { bal[i] = h.balance; });
    for (let y = 0; y < years; y++) {
      for (let m = 0; m < 12; m++) {
        const k = p * H + y * 12 + m;
        const z1 = zs[k];
        const z2 = rho * z1 + rest * zb[k];
        const fS = eS * Math.exp(sS * z1 - 0.5 * sS * sS);
        const fB = eB * Math.exp(sB * z2 - 0.5 * sB * sB);
        for (let i = 0; i < hs.length; i++) {
          const h = hs[i];
          const f = h.kind === 'stock' ? fS * net[i] : h.kind === 'bond' ? fB * net[i] : net[i];
          bal[i] = bal[i] * f + h.contrib[(startMonth + m) % 12] * growthPow[i][y];
        }
        for (const s of sources) {
          let need = flows[s][y * 12 + m];
          if (need > 0) for (const g of ORDER[s]) { need = take(groups[g], need); if (need <= 0) break; }
        }
      }
      let t = 0;
      for (let i = 0; i < hs.length; i++) t += bal[i];
      byYear[y + 1][p] = t;
    }
  }
  return byYear.map((arr) => {
    const s = Float64Array.from(arr).sort();
    return PCTS.map((q) => s[Math.floor(q * (paths - 1))]);
  });
}

/**
 * Everything the Timeline page shows. `base` is the plan without events (matches the Plan tab),
 * `withEvents` the plan with them, `impacts[id]` how far that one event alone lowers the median at retirement.
 */
export function projectTimeline(plan, timeline, { now = new Date(), paths = DEFAULT_PATHS, seed = DEFAULT_SEED, impacts = true } = {}) {
  const age = now.getFullYear() - plan.birthYear;
  const years = plan.retireAge - age;
  if (!(years >= 1)) return { ok: false, reason: 'retire-before-now', age };
  if (!plan.accounts.some((a) => a.holdings.length)) return { ok: false, reason: 'no-accounts', age };
  const nowYm = ymOf(now);
  const H = years * 12;
  const opts = { years, startMonth: (now.getMonth() + 1) % 12, paths, seed };
  const base = runPaths(plan, null, opts);
  const flows = buildFlows(timeline.events, plan.inflationPct, nowYm, H);
  const withEvents = flows ? runPaths(plan, flows, opts) : base;
  const per = {};
  if (impacts) {
    for (const ev of timeline.events) {
      const f = buildFlows([ev], plan.inflationPct, nowYm, H);
      per[ev.id] = f ? base[years][2] - runPaths(plan, f, opts)[years][2] : 0;
    }
  }
  return { ok: true, age, years, nowYm, H, base, withEvents, impacts: per };
}
