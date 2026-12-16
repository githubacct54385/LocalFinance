// Retirement phase of the projection: a glide path toward bonds, other income (Social Security, a pension),
// and withdrawals, run as one Monte Carlo over your whole life from today to your planning age.
// Pure functions, no DOM.
//
// ESTIMATES, NOT ADVICE. This answers "how likely is the money to last", using assumptions you can see and
// change. It is a model, not a forecast.
//
// Model, per month, on top of projection.js (same returns, same fees, same random numbers):
//  - Until retirement: contributions land at the end of each month, exactly as in the accumulation projection.
//    With the glide path off and no withdrawals, the balance at retirement equals projection.js's.
//  - Glide path: once a year, from the glide's start age, each account's stock and bond money is rebalanced
//    to the stock share for that age, moving in a straight line to the end share and holding there after.
//    Cash and money market holdings are left alone. An account with only stock funds gets a bond
//    sleeve (and the reverse) so it has somewhere to move to. Rebalancing is assumed to cost no tax.
//  - Retirement spending is in today's dollars and rises with inflation. Other income is in today's dollars:
//    "adjusts with inflation" rises every year from today, otherwise it is fixed at the amount it was worth
//    in dollars at the age it starts. The portfolio pays spending minus other income, if positive, taken
//    from every holding in proportion to its balance. Taxes are not taken out: enter spending as the amount
//    you need to withdraw, before tax.
//  - Healthcare (plan.health, when enabled) is added to the monthly need: the pre-65 gap, Medicare costs from 65, and
//    the optional long-term care scenario, each in today's dollars grown at the healthcare inflation rate. It is
//    paid on top of retirement spending, so leave healthcare out of the spending you enter. See health.js.
//  - Housing (plan.housing, see housing.js): when set, spending above means everything except housing, and the month's
//    rent or mortgage payment plus ownership costs are added to the need. A mortgage stops paying at its payoff month.
//  - Planned expenses (plan.expenses) are paid in the first month of the year they fall in, in today's dollars
//    inflated to that year. An expense paid from an account takes from that account first and from the rest of
//    the portfolio for any shortfall. One marked as paid by outside savings never touches the portfolio. The reserve
//    (plan.reserve) is a floor: a month's spending or expense that would take the portfolio below it counts as
//    running out of money, so the reserve is never spent.
//  - Money runs out the first month the portfolio cannot cover that month's need. Later months stay at zero.

import { holdingsFor, normals, DEFAULT_PATHS, DEFAULT_SEED, PERCENTILES } from './projection.js';
import { stockShare, TAX_BUCKET } from './plan.js';
import { healthNominal, healthSummary } from './health.js';
import { housingMonthly, housingSummary } from './housing.js';

/**
 * Years from today (0 = this year) in which an expense is paid, each in the first month of that year.
 * A payment series starts at startAge and runs `years` years; with repeatEvery it starts again every that many
 * years, up to untilAge (default: the year before your plan-until age). Years before today are skipped.
 */
export function expenseYears(item, plan, age, horizon) {
  const last = item.untilAge ?? plan.retirement.endAge - 1;
  const out = [];
  for (let s = item.startAge; s <= last; s += item.repeatEvery || Infinity) {
    for (let j = 0; j < item.years; j++) {
      const y = s + j - age;
      if (y >= 0 && y < horizon) out.push(y);
    }
    if (!item.repeatEvery) break;
  }
  return out;
}

/** The reserve to keep untouched, in nominal dollars, at the start of year y. */
export function reserveFloor(plan, y) {
  const r = plan.reserve ?? { amount: 0, topUp: 0 };
  return (r.amount + r.topUp * y) * (1 + plan.inflationPct / 100) ** y;
}

const monthlyRate = (annual) => (1 + annual) ** (1 / 12);
export const MAX_PLAN_YEARS = 80;

/** What other income is worth per year, in nominal dollars, when you are `atAge` (0 before it starts). */
export function incomeNominal(item, plan, age, atAge) {
  if (atAge < item.startAge) return 0;
  const infl = 1 + plan.inflationPct / 100;
  const yearsFromNow = (a) => a - age;
  return item.cola
    ? item.amount * infl ** yearsFromNow(atAge)
    : item.amount * infl ** yearsFromNow(item.startAge);
}

/** Target stock share (0 to 1) at an age, or null when the glide path does nothing yet. */
export function glideShare(plan, atAge, startShare) {
  const g = plan.glide;
  if (!g.enabled || atAge < g.fromAge) return null;
  const s0 = g.startStockPct == null ? startShare : g.startStockPct / 100;
  if (s0 == null) return null;
  const s1 = g.endStockPct / 100;
  if (atAge >= g.toAge || g.toAge <= g.fromAge) return s1;
  return s0 + (s1 - s0) * ((atAge - g.fromAge) / (g.toAge - g.fromAge));
}

/**
 * The holdings the lifetime run uses. With the glide path on, accounts that hold only stock funds (or
 * only bond funds) get an empty fund of the other kind with the account's average expense ratio.
 */
function lifeHoldings(plan) {
  const hs = holdingsFor(plan).filter((h) => h.bucket !== 'edu'); // 529 money is earmarked for education
  if (!plan.glide.enabled) return hs;
  const extra = [];
  for (const id of new Set(hs.map((h) => h.acct))) {
    const mk = hs.filter((h) => h.acct === id && (h.kind === 'stock' || h.kind === 'bond'));
    if (!mk.length) continue;
    const er = mk.reduce((s, h) => s + h.er, 0) / mk.length;
    for (const kind of ['stock', 'bond']) {
      if (!mk.some((h) => h.kind === kind)) {
        extra.push({ ...mk[0], kind, balance: 0, er, yld: 0, contrib: Array(12).fill(0), basis: 0 });
      }
    }
  }
  return hs.concat(extra);
}

/**
 * Run the whole life: contributions to retirement, then withdrawals to the planning age.
 * @returns {{ok:false, reason:string} | {ok:true, years:number, accYears:number, paths:number, byYear:Float64Array[],
 *   percentiles:number[][], success:number, depletedAge:(number|null)[], start:number}}
 *   byYear[y][p]: nominal value of path p after y years (0 once the money has run out).
 *   success: share of paths that paid every month through the planning age.
 *   depletedAge[p]: the age at which path p ran out, or null.
 */
export function lifecycle(plan, { age, startMonth = 0, paths = DEFAULT_PATHS, seed = DEFAULT_SEED, spending = plan.retirement.spending, year = new Date().getFullYear() } = {}) {
  const endAge = plan.retirement.endAge;
  if (!plan.accounts.some((a) => a.holdings.length && TAX_BUCKET[a.type] !== 'edu')) return { ok: false, reason: 'no-accounts' };
  if (!(endAge > plan.retireAge)) return { ok: false, reason: 'end-before-retire' };
  const years = Math.min(MAX_PLAN_YEARS, endAge - age);
  const accYears = Math.max(0, Math.min(years, plan.retireAge - age));
  const drawYears = years - accYears;
  if (!(drawYears >= 1)) return { ok: false, reason: 'end-before-retire' };

  const hs = lifeHoldings(plan);
  const nh = hs.length;
  const accNormals = accYears ? normals(paths, accYears * 12, seed) : null;
  const drawNormals = normals(paths, drawYears * 12, seed + 7919);

  const sS = plan.assumptions.stockSd / 100 / Math.sqrt(12);
  const sB = plan.assumptions.bondSd / 100 / Math.sqrt(12);
  const rho = plan.assumptions.corr;
  const rest = Math.sqrt(1 - rho * rho);
  const eS = monthlyRate(plan.assumptions.stockMu / 100);
  const eB = monthlyRate(plan.assumptions.bondMu / 100);
  const net = hs.map((h) => (h.kind === 'stock' || h.kind === 'bond' ? (1 - h.er) ** (1 / 12) : monthlyRate(h.yld)));
  const growthPow = hs.map((h) => Array.from({ length: Math.max(accYears, 1) }, (_, y) => (1 + h.growth) ** y));
  const infl = 1 + plan.inflationPct / 100;

  // Monthly need from the portfolio, in nominal dollars, for every retirement month. The same on every path.
  const need = new Float64Array(drawYears * 12);
  const housing = housingMonthly(plan, years * 12); // nominal cents per month from today, zero unless housing is set
  for (let k = 0; k < need.length; k++) {
    const t = (accYears * 12 + k) / 12; // years from now at the start of this month
    let n = (spending * infl ** t) / 12 + housing[accYears * 12 + k] + healthNominal(plan, age, Math.floor(age + t + 1e-9), year) / 12;
    for (const it of plan.income) n -= incomeNominal(it, plan, age, age + t + 1e-9) / 12;
    need[k] = Math.max(0, n);
  }

  // Planned expenses by year: nominal dollars taken from the whole portfolio, and per account (account first).
  const expAt = Array.from({ length: years }, () => []);
  // 529 accounts are left out of the run, so an expense paid from one uses that account's balance as it is today
  // (no growth or contributions assumed) and only the part beyond it falls on the rest of the portfolio.
  const eduPool = new Map(plan.accounts.filter((a) => TAX_BUCKET[a.type] === 'edu').map((a) => [a.id, a.holdings.reduce((t, h) => t + h.balance, 0)]));
  const due = [];
  for (const it of plan.expenses ?? []) {
    if (it.source === 'outside' || !(it.amount > 0)) continue;
    for (const y of expenseYears(it, plan, age, years)) due.push({ y, it });
  }
  due.sort((a, b) => a.y - b.y);
  for (const { y, it } of due) {
    let amt = it.amount * infl ** y;
    if (eduPool.has(it.source)) { const use = Math.min(amt, eduPool.get(it.source)); eduPool.set(it.source, eduPool.get(it.source) - use); amt -= use; }
    if (amt <= 0) continue;
    const idx = it.source === 'portfolio' ? [] : hs.map((h, i) => (h.acct === it.source ? i : -1)).filter((i) => i >= 0);
    expAt[y].push({ amt, idx });
  }

  // Groups for the yearly glide-path rebalance.
  const startShare = (() => { const s = stockShare(plan); return s == null ? null : s / 100; })();
  const groups = [...new Set(hs.map((h) => h.acct))].map((id) => {
    const idx = hs.map((h, i) => (h.acct === id ? i : -1)).filter((i) => i >= 0);
    return { stock: idx.filter((i) => hs[i].kind === 'stock'), bond: idx.filter((i) => hs[i].kind === 'bond') };
  }).filter((g) => g.stock.length && g.bond.length);

  const bal = new Float64Array(nh);
  const byYear = Array.from({ length: years + 1 }, () => new Float64Array(paths));
  const depletedAge = new Array(paths).fill(null);
  const start = hs.reduce((s, h) => s + h.balance, 0);
  byYear[0].fill(start);
  let survived = 0;

  const setSum = (idx, target) => {
    const cur = idx.reduce((s, i) => s + bal[i], 0);
    if (cur > 0) idx.forEach((i) => { bal[i] *= target / cur; });
    else idx.forEach((i) => { bal[i] = target / idx.length; });
  };

  for (let p = 0; p < paths; p++) {
    for (let i = 0; i < nh; i++) bal[i] = hs[i].balance;
    let dead = false;
    for (let y = 0; y < years; y++) {
      const accumulating = y < accYears;
      for (let m = 0; m < 12 && !dead; m++) {
        let z1; let zb;
        if (accumulating) { const k = p * accYears * 12 + y * 12 + m; z1 = accNormals.zs[k]; zb = accNormals.zb[k]; }
        else { const k = p * drawYears * 12 + (y - accYears) * 12 + m; z1 = drawNormals.zs[k]; zb = drawNormals.zb[k]; }
        const z2 = rho * z1 + rest * zb;
        const fS = eS * Math.exp(sS * z1 - 0.5 * sS * sS);
        const fB = eB * Math.exp(sB * z2 - 0.5 * sB * sB);
        let total = 0;
        for (let i = 0; i < nh; i++) {
          const h = hs[i];
          const f = h.kind === 'stock' ? fS * net[i] : h.kind === 'bond' ? fB * net[i] : net[i];
          bal[i] = bal[i] * f + (accumulating ? h.contrib[(startMonth + m) % 12] * growthPow[i][y] : 0);
          total += bal[i];
        }
        const floor = reserveFloor(plan, y);
        if (m === 0) {
          for (const e of expAt[y]) {
            if (total - floor < e.amt - 1e-6) { dead = true; break; }
            let rest = e.amt;
            if (e.idx.length) {
              const have = e.idx.reduce((s, i) => s + bal[i], 0);
              const own = Math.min(rest, have);
              if (have > 0) for (const i of e.idx) bal[i] *= 1 - own / have;
              rest -= own;
            }
            if (rest > 0) {
              const t = bal.reduce((s, v) => s + v, 0);
              for (let i = 0; i < nh; i++) bal[i] *= 1 - rest / t;
            }
            total -= e.amt;
          }
          if (dead) { depletedAge[p] = age + (y * 12 + m + 1) / 12; bal.fill(0); continue; }
        }
        if (!accumulating) {
          const n = need[(y - accYears) * 12 + m];
          if (total - floor < n - 1e-6) {
            dead = true;
            depletedAge[p] = age + (y * 12 + m + 1) / 12;
            bal.fill(0);
          } else if (n > 0) {
            const keep = 1 - n / total;
            for (let i = 0; i < nh; i++) bal[i] *= keep;
          }
        }
      }
      // Yearly rebalance toward the glide path, at the age you reach at the end of this year.
      if (!dead && groups.length) {
        const s = glideShare(plan, age + y + 1, startShare);
        if (s !== null) {
          for (const g of groups) {
            const idx = g.stock.concat(g.bond);
            const m = idx.reduce((t, i) => t + bal[i], 0);
            setSum(g.stock, m * s);
            setSum(g.bond, m * (1 - s));
          }
        }
      }
      let t = 0;
      for (let i = 0; i < nh; i++) t += bal[i];
      byYear[y + 1][p] = dead ? 0 : t;
    }
    if (!dead) survived++;
  }
  const percentiles = byYear.map((arr) => {
    const s = Float64Array.from(arr).sort();
    return PERCENTILES.map((q) => s[Math.floor(q * (paths - 1))]);
  });
  return { ok: true, years, accYears, paths, byYear, percentiles, success: survived / paths, depletedAge, start };
}

/**
 * Plain-number summary for the screen: what retirement costs in the first year and what covers it,
 * all in today's dollars, plus the age by which the unluckiest 10% and the median failed path run out.
 */
export function retirementSummary(plan, sim, age, year = new Date().getFullYear()) {
  const infl = 1 + plan.inflationPct / 100;
  const retire = plan.retireAge;
  const yrsTo = Math.max(0, retire - age);
  const real = (nominal) => nominal / infl ** yrsTo;
  const income = plan.income.map((it) => ({ id: it.id, name: it.name, startAge: it.startAge, today: real(incomeNominal(it, plan, age, retire)) }));
  const everythingElse = plan.retirement.spending;
  const hs = housingSummary(plan, age);
  const housing = hs ? hs.atRetire : 0;
  const spending = everythingElse + housing; // total spending, housing included
  const otherIncome = income.reduce((s, x) => s + x.today, 0);
  const health = healthSummary(plan, age, year);
  const fromPortfolio = Math.max(0, spending + (health ? health.atRetire : 0) - otherIncome);
  const medianAtRetire = sim.percentiles[sim.accYears][2];
  const medianToday = real(medianAtRetire);
  const failed = sim.depletedAge.filter((a) => a !== null).sort((a, b) => a - b);
  const share = (q) => { // age at which the q-th share of ALL paths has run out, or null if fewer than that fail
    const k = Math.ceil(q * sim.paths) - 1;
    return k < failed.length ? failed[k] : null;
  };
  return {
    spending, everythingElse, housing, income, otherIncome, fromPortfolio, medianToday,
    health,
    withdrawalRate: medianToday > 0 ? fromPortfolio / medianToday : null,
    ranOutBy: { tenth: share(0.1), half: share(0.5) },
    firstFailure: failed.length ? failed[0] : null,
  };
}

/**
 * What the planned expenses add up to and what they do to the chance the money lasts.
 * Amounts are today's dollars. `outside` expenses are paid from savings the plan does not track.
 */
export function expensesSummary(plan, age, opts, chance) {
  const horizon = Math.min(MAX_PLAN_YEARS, plan.retirement.endAge - age);
  const items = (plan.expenses ?? []).map((it) => {
    const n = expenseYears(it, plan, age, horizon).length;
    return { id: it.id, name: it.name, payments: n, total: n * it.amount, outside: it.source === 'outside' };
  });
  const total = items.reduce((s, x) => s + x.total, 0);
  const outside = items.filter((x) => x.outside).reduce((s, x) => s + x.total, 0);
  let without = null;
  if (chance != null && (items.length || plan.reserve?.amount || plan.reserve?.topUp)) {
    const r = lifecycle({ ...plan, expenses: [], reserve: { amount: 0, topUp: 0 } }, opts);
    if (r.ok) without = r.success;
  }
  return { items, total, outside, fromPortfolio: total - outside, chanceWith: chance ?? null, chanceWithout: without };
}

/**
 * The most you can spend (today's dollars a year) and still have at least `chance` of the money
 * lasting, found by bisection on the same random numbers. Returns cents a year, rounded down to $100.
 */
export function sustainableSpending(plan, opts, chance = 0.9) {
  const ok = (s) => { const r = lifecycle(plan, { ...opts, spending: s }); return r.ok && r.success >= chance; };
  const covered = plan.income.reduce((s, it) => s + it.amount, 0);
  let lo = 0;
  let hi = Math.max(plan.retirement.spending * 4, covered * 2, 20000000);
  if (!ok(0)) return 0;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return Math.floor(lo / 10000) * 10000;
}
