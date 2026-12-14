// Investment projection engine: a Monte Carlo simulation over plain data. Pure functions, no DOM.
//
// ESTIMATES, NOT ADVICE. The output is a range of simulated outcomes built from assumptions the
// user can see and change. It is not a forecast and not financial advice.
//
// Model (all per month):
//  - Stock and bond funds grow by a lognormal factor whose average equals the expected annual return
//    (annual effective rate, not continuously compounded), times (1 - expense ratio) over a year.
//  - Stock and bond shocks are correlated (assumptions.corr). Every stock fund shares the same shock.
//  - Money market and cash funds grow at their own yield, treated as already after fees, with no randomness.
//  - Contributions land at the end of each month, from the 12 monthly amounts, rising by the account's
//    yearly increase. They stop at retirement, which is where the simulation ends.
// Money is integer cents in and out. The simulation itself runs in floating point.

import { goalTarget } from './plan.js';

export const DEFAULT_PATHS = 1000;
export const DEFAULT_SEED = 20261214;
export const PERCENTILES = [0.1, 0.25, 0.5, 0.75, 0.9];

/** Small, fast, seedable generator, so the same inputs always give the same chart. */
export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cache = { key: '', zs: null, zb: null };
/** Two arrays of standard normal draws, paths x months, cached so dragging a slider is cheap. */
export function normals(paths, months, seed) {
  const key = `${paths}|${months}|${seed}`;
  if (cache.key === key) return cache;
  const rnd = mulberry32(seed);
  const n = paths * months;
  const zs = new Float32Array(n);
  const zb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r1 = Math.sqrt(-2 * Math.log(rnd() || 1e-12));
    const r2 = Math.sqrt(-2 * Math.log(rnd() || 1e-12));
    zs[i] = r1 * Math.cos(2 * Math.PI * rnd());
    zb[i] = r2 * Math.cos(2 * Math.PI * rnd());
  }
  cache.key = key; cache.zs = zs; cache.zb = zb;
  return cache;
}

/** Flatten a plan into the holdings the engine runs, optionally adding a what-if monthly amount. */
export function holdingsFor(plan, extraMonthly = 0) {
  const hs = plan.accounts.flatMap((a) => a.holdings.map((h) => ({
    kind: h.kind, balance: h.balance, er: h.expenseRatio / 100, yld: h.yieldPct / 100, contrib: h.contrib, growth: a.growthPct / 100,
  })));
  if (extraMonthly > 0) hs.push({ kind: 'stock', balance: 0, er: 0.0005, yld: 0, contrib: Array(12).fill(Math.round(extraMonthly)), growth: 0 });
  return hs;
}

const isMarket = (h) => h.kind === 'stock' || h.kind === 'bond';
const mean = (plan, kind) => (kind === 'stock' ? plan.assumptions.stockMu : plan.assumptions.bondMu) / 100;
const monthlyRate = (annual) => (1 + annual) ** (1 / 12);

/**
 * The steady path: every month earns exactly its average return, no randomness.
 * Returns the ending value by year (cents), what was contributed, and fees paid.
 */
export function steadyPath(plan, { years, startMonth = 0, extraMonthly = 0 }) {
  const hs = holdingsFor(plan, extraMonthly);
  const bal = hs.map((h) => h.balance);
  const byYear = [bal.reduce((s, b) => s + b, 0)];
  let contributed = 0;
  let fees = 0;
  for (let y = 0; y < years; y++) {
    for (let m = 0; m < 12; m++) {
      hs.forEach((h, i) => {
        if (isMarket(h)) {
          const gross = monthlyRate(mean(plan, h.kind));
          const net = gross * (1 - h.er) ** (1 / 12);
          fees += bal[i] * (gross - net);
          bal[i] *= net;
        } else {
          bal[i] *= monthlyRate(h.yld);
        }
        const c = h.contrib[(startMonth + m) % 12] * (1 + h.growth) ** y;
        bal[i] += c;
        contributed += c;
      });
    }
    byYear.push(bal.reduce((s, b) => s + b, 0));
  }
  return { byYear, contributed, fees };
}

/**
 * Run the simulation.
 * @returns {{years:number, paths:number, byYear:Float64Array[], percentiles:number[][], start:number}}
 *   byYear[y][p] is path p's nominal value after y years; percentiles[y] is [10th, 25th, median, 75th, 90th].
 */
export function simulate(plan, { years, startMonth = 0, extraMonthly = 0, paths = DEFAULT_PATHS, seed = DEFAULT_SEED } = {}) {
  years = Math.max(0, Math.min(60, Math.floor(years)));
  const hs = holdingsFor(plan, extraMonthly);
  const { zs, zb } = normals(paths, years * 12 || 1, seed);
  const sS = plan.assumptions.stockSd / 100 / Math.sqrt(12);
  const sB = plan.assumptions.bondSd / 100 / Math.sqrt(12);
  const rho = plan.assumptions.corr;
  const rest = Math.sqrt(1 - rho * rho);
  const eS = monthlyRate(plan.assumptions.stockMu / 100);
  const eB = monthlyRate(plan.assumptions.bondMu / 100);
  // Per-holding monthly factor pieces that do not change by path.
  const net = hs.map((h) => (h.kind === 'stock' ? (1 - h.er) ** (1 / 12) : h.kind === 'bond' ? (1 - h.er) ** (1 / 12) : monthlyRate(h.yld)));
  const start = hs.reduce((s, h) => s + h.balance, 0);
  const byYear = Array.from({ length: years + 1 }, () => new Float64Array(paths));
  byYear[0].fill(start);
  const bal = new Float64Array(hs.length);
  const growthPow = hs.map((h) => Array.from({ length: years }, (_, y) => (1 + h.growth) ** y));

  for (let p = 0; p < paths; p++) {
    hs.forEach((h, i) => { bal[i] = h.balance; });
    for (let y = 0; y < years; y++) {
      for (let m = 0; m < 12; m++) {
        const k = p * years * 12 + y * 12 + m;
        const z1 = zs[k];
        const z2 = rho * z1 + rest * zb[k];
        const fS = eS * Math.exp(sS * z1 - 0.5 * sS * sS);
        const fB = eB * Math.exp(sB * z2 - 0.5 * sB * sB);
        for (let i = 0; i < hs.length; i++) {
          const h = hs[i];
          const f = h.kind === 'stock' ? fS * net[i] : h.kind === 'bond' ? fB * net[i] : net[i];
          bal[i] = bal[i] * f + h.contrib[(startMonth + m) % 12] * growthPow[i][y];
        }
      }
      let t = 0;
      for (let i = 0; i < hs.length; i++) t += bal[i];
      byYear[y + 1][p] = t;
    }
  }
  const percentiles = byYear.map((arr) => {
    const s = Float64Array.from(arr).sort();
    return PERCENTILES.map((q) => s[Math.floor(q * (paths - 1))]);
  });
  return { years, paths, byYear, percentiles, start };
}

/** Convert a nominal value `year` years out into today's money. */
export const toToday = (value, year, inflationPct) => value / (1 + inflationPct / 100) ** year;

/**
 * Chance of reaching the goal, and the age at which the median path first does.
 * The goal is in today's dollars, so it grows with inflation in future dollars.
 */
export function goalOutcome(sim, plan, age) {
  const infl = 1 + plan.inflationPct / 100;
  const target = goalTarget(plan);
  const end = sim.byYear[sim.years];
  let hit = 0;
  for (let p = 0; p < sim.paths; p++) if (end[p] >= target * infl ** sim.years) hit++;
  let reachAge = null;
  for (let y = 0; y <= sim.years; y++) {
    if (sim.percentiles[y][2] >= target * infl ** y) { reachAge = age + y; break; }
  }
  return { target, chance: sim.paths ? hit / sim.paths : 0, reachAge };
}

/** Everything the Plan screen shows, for one set of inputs. */
export function project(plan, { age, startMonth = 0, extraMonthly = 0, paths = DEFAULT_PATHS, seed = DEFAULT_SEED }) {
  const years = plan.retireAge - age;
  if (!(years >= 1)) return { ok: false, reason: 'retire-before-now' };
  if (!plan.accounts.some((a) => a.holdings.length)) return { ok: false, reason: 'no-accounts' };
  const sim = simulate(plan, { years, startMonth, extraMonthly, paths, seed });
  const steady = steadyPath(plan, { years, startMonth, extraMonthly });
  return { ok: true, years, age, sim, steady, goal: goalOutcome(sim, plan, age) };
}
