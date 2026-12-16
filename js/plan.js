// Investment plan data model: accounts you type in by hand, each with holdings, plus the
// assumptions the projection uses. Pure functions, no DOM, so it runs in Node tests.
// Money is integer cents, like the rest of the app. Percentages are plain numbers (7 means 7%).

export const KINDS = { stock: 'Stock fund', bond: 'Bond fund', mm: 'Money market fund', cash: 'Cash / savings' };
export const ACCOUNT_TYPES = ['Roth IRA', 'Taxable brokerage', 'Traditional IRA', '401(k)', 'Roth 401(k)', 'HSA', '529 education', 'Other'];

/**
 * How each account type is treated in the after-tax view.
 *  free: withdrawals assumed tax-free (Roth accounts; HSA used for medical costs)
 *  pretax: every dollar is taxed at the retirement tax rate when withdrawn
 *  taxable: gains above cost basis are taxed at the capital gains rate, plus a yearly tax drag
 *  edu: 529 education savings, counted in full because growth is tax-free when spent on qualified education.
 *      Non-qualified withdrawals tax and penalize the earnings, which this estimate ignores. Earmarked for
 *      education, so the retirement run leaves it out.
 *  asis: counted as is, because the app cannot know
 */
export const TAX_BUCKET = {
  'Roth IRA': 'free', 'Roth 401(k)': 'free', HSA: 'free',
  'Traditional IRA': 'pretax', '401(k)': 'pretax',
  'Taxable brokerage': 'taxable', '529 education': 'edu', Other: 'asis',
};
export const BUCKETS = { free: 'Tax-free (Roth, HSA)', pretax: 'Tax-deferred (Traditional IRA, 401(k))', taxable: 'Taxable brokerage', edu: '529 (education)', asis: 'Other' };
export const DEFAULT_TAX = { retireRatePct: 15, capGainsPct: 15, dragPct: 0.3 };

/**
 * IRS contribution limits, in cents. Editable on the Assumptions tab, so a new year is one more row.
 * Sources: IRS news releases for 2026 (401(k) $24,500, IRA $7,500) and 2027 (401(k) $25,500, IRA $7,500).
 * catch50: extra allowed from the year you turn 50. catch6063: replaces catch50 in the years you turn 60 to 63.
 */
export const DEFAULT_LIMITS = [
  { year: 2026, ira: 750000, iraCatch50: 110000, k401: 2450000, k401Catch50: 800000, k401Catch6063: 1125000 },
  { year: 2027, ira: 750000, iraCatch50: 110000, k401: 2550000, k401Catch50: 850000, k401Catch6063: 1175000 },
];
const LIMIT_KEYS = ['ira', 'iraCatch50', 'k401', 'k401Catch50', 'k401Catch6063'];
export const IRA_TYPES = ['Roth IRA', 'Traditional IRA'];
export const K401_TYPES = ['401(k)', 'Roth 401(k)'];

/** Phase 3 defaults: retirement spending, other income, and a glide path. See retirement.js for the math. */
export const MAX_INCOME = 10;
export const DEFAULT_RETIREMENT = { spending: 4000000, endAge: 95 }; // $40,000 a year in today's dollars, to age 95
export const DEFAULT_GLIDE = { enabled: false, fromAge: 50, toAge: 65, startStockPct: null, endStockPct: 50 };

export function newIncome() {
  return { id: '', name: '', amount: 0, startAge: 67, cola: true };
}

/**
 * Phase 4: planned one-off and repeating expenses (a car, a child's college) and a reserve to keep untouched.
 * expense: { id, name, amount (cents, today's dollars, per payment), startAge, years (consecutive yearly payments,
 *   1 = a one-off, 4 = four years of tuition), repeatEvery (years between starts, 0 = never repeats),
 *   untilAge (last age a payment may start, null = your plan-until age), source ('portfolio' = any account,
 *   an account id = that account first, 'outside' = paid from savings the plan does not track) }
 * reserve: { amount (cents, today's dollars) kept untouched, topUp (cents a year, today's dollars, added to the target) }
 */
export const MAX_EXPENSES = 30;
export const DEFAULT_RESERVE = { amount: 0, topUp: 0 };
/**
 * Phase 5: healthcare costs. All money is cents in today's dollars; the simulation grows it at its own
 * healthcare inflation rate (health.inflationPct), which defaults higher than general inflation.
 * health: { enabled (off = healthcare is not modeled, as before; turn it on and leave healthcare out of
 *   retirement spending), workingCost (what you pay a year for employer coverage while working, informational only),
 *   gap: { premium, oop } (a year, from retirement until Medicare at 65), medicare: { supplement (Medigap or
 *   Advantage premium, a year), oop (a year), premiumOverride (a year, replaces Part B + D from the table, e.g. for an
 *   income-based surcharge; null = use the table) }, inflationPct,
 *   ltc: { enabled, startAge, years, cost (a year), premium (a year of insurance, paid from retirement until care starts) },
 *   premiums: dated table of the standard Medicare premiums, monthly cents }
 */
export const MEDICARE_AGE = 65;
/**
 * Standard Medicare premiums, monthly, in cents. Editable on the Retirement tab, so a new year is one more row.
 * Source: CMS 2026 announcements (Part B standard premium $202.90; Part D national base beneficiary premium $38.99).
 * Verify on medicare.gov. Your own Part D plan and any income-based surcharge will differ.
 */
export const DEFAULT_MEDICARE_PREMIUMS = [{ year: 2026, partB: 20290, partD: 3899 }];
export const DEFAULT_HEALTH = {
  enabled: false,
  workingCost: 0,
  gap: { premium: 1000000, oop: 300000 }, // $10,000 premiums + $3,000 out of pocket, a year
  medicare: { supplement: 250000, oop: 250000, premiumOverride: null },
  inflationPct: 5,
  ltc: { enabled: false, startAge: 82, years: 3, cost: 10000000, premium: 0 },
};
export const MAX_PREMIUM_ROWS = 30;
export function newHealth() {
  return { ...JSON.parse(JSON.stringify(DEFAULT_HEALTH)), premiums: DEFAULT_MEDICARE_PREMIUMS.map((r) => ({ ...r })) };
}

export function newExpense() {
  return { id: '', name: '', amount: 0, startAge: 40, years: 1, repeatEvery: 0, untilAge: null, source: 'portfolio' };
}

/**
 * Housing (plan data v5). type 'none' keeps retirement spending as one flat number, as before.
 * With rent, a mortgage or an owned home, `retirement.spending` means everything except housing and the housing
 * cost is added on top. Dollar fields are cents; rent, tax, insurance, upkeep and HOA are today's dollars, the mortgage
 * payment is a fixed monthly amount. See housing.js for the math.
 */
export const DEFAULT_HOUSING = {
  type: 'none', rentMonthly: 0, rentGrowthPct: 3,
  balance: 0, ratePct: 6, payment: 0,
  propertyTax: 0, insurance: 0, upkeepMode: 'pct', upkeepPct: 1, upkeepAmount: 0, hoa: 0,
  homeValue: 0, appreciationPct: 3,
};

export const MAX_HISTORY = 2000;
export const MAX_BASELINE_YEARS = 61;

export const DEFAULT_ASSUMPTIONS = { stockMu: 7, stockSd: 16, bondMu: 4, bondSd: 6, corr: 0.2 };
export const MAX_ACCOUNTS = 20;
export const MAX_HOLDINGS = 20;
export const MAX_CENTS = 1e12; // $10 billion, far above anything real, keeps the math finite

const clamp = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const cents = (v) => Math.round(clamp(v, 0, MAX_CENTS, 0));
const str = (v, max, fallback = '') => (typeof v === 'string' ? v.slice(0, max) : fallback);

/** Starting yields (%). For stock and bond funds this is for reference only; for money market it drives growth. */
export const DEFAULT_YIELD = { stock: 1.3, bond: 3.5, mm: 4, cash: 0 };

export function newHolding(kind = 'stock') {
  return { id: '', name: '', kind, balance: 0, expenseRatio: kind === 'mm' || kind === 'cash' ? 0 : 0.05, yieldPct: DEFAULT_YIELD[kind] ?? 0, contrib: Array(12).fill(0) };
}

export function newAccount(type = 'Taxable brokerage') {
  return { id: '', name: '', type, asOf: '', growthPct: 3, costBasis: null, holdings: [newHolding()] };
}

export function defaultPlan(now = new Date()) {
  return {
    v: 6,
    birthYear: now.getFullYear() - 35,
    retireAge: 65,
    inflationPct: 2.5,
    withdrawalPct: 4,
    goal: { type: 'amount', amount: 100000000, income: 4000000 }, // $1,000,000 or $40,000 a year
    assumptions: { ...DEFAULT_ASSUMPTIONS },
    accounts: [],
    tax: { ...DEFAULT_TAX },
    limits: DEFAULT_LIMITS.map((l) => ({ ...l })),
    history: [], // { acct, date 'YYYY-MM-DD', balance (cents) }: each balance you entered, kept for the progress chart
    retirement: { ...DEFAULT_RETIREMENT }, // spending is cents a year in today's dollars
    income: [], // other income in retirement: { id, name, amount (cents a year, today's dollars), startAge, cola }
    expenses: [], // planned expenses, see newExpense()
    housing: { ...DEFAULT_HOUSING }, // rent or mortgage and ownership costs, see DEFAULT_HOUSING
    reserve: { ...DEFAULT_RESERVE }, // money to keep untouched
    glide: { ...DEFAULT_GLIDE }, // stock share of stocks+bonds shifts from startStockPct (null = what you hold now) to endStockPct
    health: newHealth(), // healthcare costs, see newHealth()
    baseline: null, // { date, age, start, rows: [[10th, 25th, median, 75th, 90th] nominal cents, per year] }
  };
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = (v) => (typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v)) ? v : '');

function normalizeLimits(raw) {
  if (!Array.isArray(raw)) return DEFAULT_LIMITS.map((l) => ({ ...l }));
  const seen = new Set();
  const out = [];
  for (const r of raw.slice(0, 50)) {
    const year = Math.round(clamp(r?.year, 2000, 2100, NaN));
    if (!Number.isFinite(year) || seen.has(year)) continue;
    seen.add(year);
    const row = { year };
    for (const k of LIMIT_KEYS) row[k] = Math.round(clamp(r?.[k], 0, 100000000, 0));
    out.push(row);
  }
  return out.sort((a, b) => a.year - b.year);
}

function normalizePremiums(raw) {
  if (!Array.isArray(raw)) return DEFAULT_MEDICARE_PREMIUMS.map((r) => ({ ...r }));
  const seen = new Set();
  const out = [];
  for (const r of raw.slice(0, MAX_PREMIUM_ROWS)) {
    const year = Math.round(clamp(r?.year, 2000, 2100, NaN));
    if (!Number.isFinite(year) || seen.has(year)) continue;
    seen.add(year);
    out.push({ year, partB: Math.round(clamp(r?.partB, 0, 10000000, 0)), partD: Math.round(clamp(r?.partD, 0, 10000000, 0)) });
  }
  return out.sort((a, b) => a.year - b.year);
}

function normalizeHealth(h) {
  const d = DEFAULT_HEALTH;
  h = h && typeof h === 'object' ? h : {};
  const gap = h.gap ?? {};
  const mc = h.medicare ?? {};
  const l = h.ltc ?? {};
  const money = (v, dflt) => cents(v ?? dflt);
  return {
    enabled: h.enabled === true,
    workingCost: money(h.workingCost, d.workingCost),
    gap: { premium: money(gap.premium, d.gap.premium), oop: money(gap.oop, d.gap.oop) },
    medicare: {
      supplement: money(mc.supplement, d.medicare.supplement),
      oop: money(mc.oop, d.medicare.oop),
      premiumOverride: mc.premiumOverride == null || mc.premiumOverride === '' ? null : cents(mc.premiumOverride),
    },
    inflationPct: clamp(h.inflationPct, 0, 15, d.inflationPct),
    ltc: {
      enabled: l.enabled === true,
      startAge: Math.round(clamp(l.startAge, 40, 110, d.ltc.startAge)),
      years: Math.round(clamp(l.years, 1, 20, d.ltc.years)),
      cost: money(l.cost, d.ltc.cost),
      premium: money(l.premium, d.ltc.premium),
    },
    premiums: normalizePremiums(h.premiums),
  };
}

function normalizeBaseline(b) {
  if (!b || typeof b !== 'object' || !isoDate(b.date) || !Array.isArray(b.rows) || !b.rows.length) return null;
  const rows = b.rows.slice(0, MAX_BASELINE_YEARS).map((r) => {
    const v = (Array.isArray(r) ? r : []).slice(0, 5).map((x) => cents(x));
    while (v.length < 5) v.push(0);
    return v.sort((x, y) => x - y);
  });
  return { date: b.date, age: Math.round(clamp(b.age, 0, 120, 0)), start: cents(b.start), rows };
}

function normalizeHolding(h, i) {
  const kind = Object.hasOwn(KINDS, h?.kind) ? h.kind : 'stock';
  const contrib = Array.isArray(h?.contrib) ? h.contrib.slice(0, 12).map(cents) : [];
  while (contrib.length < 12) contrib.push(0);
  return {
    id: str(h?.id, 40) || `h${i}`,
    name: str(h?.name, 80),
    kind,
    balance: cents(h?.balance),
    expenseRatio: clamp(h?.expenseRatio, 0, 5, 0),
    yieldPct: clamp(h?.yieldPct, 0, 30, 0),
    contrib,
  };
}

function normalizeHousing(raw) {
  const x = raw && typeof raw === 'object' ? raw : {};
  const D = DEFAULT_HOUSING;
  return {
    type: ['rent', 'mortgage', 'owned'].includes(x.type) ? x.type : 'none',
    rentMonthly: cents(x.rentMonthly),
    rentGrowthPct: clamp(x.rentGrowthPct, 0, 20, D.rentGrowthPct),
    balance: cents(x.balance),
    ratePct: clamp(x.ratePct, 0, 25, D.ratePct),
    payment: cents(x.payment),
    propertyTax: cents(x.propertyTax),
    insurance: cents(x.insurance),
    upkeepMode: x.upkeepMode === 'amount' ? 'amount' : 'pct',
    upkeepPct: clamp(x.upkeepPct, 0, 10, D.upkeepPct),
    upkeepAmount: cents(x.upkeepAmount),
    hoa: cents(x.hoa),
    homeValue: cents(x.homeValue),
    appreciationPct: clamp(x.appreciationPct, -5, 15, D.appreciationPct),
  };
}

/** Sanitize a plan from storage or from a backup file (which is outside input). Never throws. */
export function normalizePlan(raw, now = new Date()) {
  const base = defaultPlan(now);
  if (!raw || typeof raw !== 'object') return base;
  const a = raw.assumptions ?? {};
  const g = raw.goal ?? {};
  const r = raw.retirement ?? {};
  const gl = raw.glide ?? {};
  const retireAge = Math.round(clamp(raw.retireAge, 30, 90, base.retireAge));
  const fromAge = Math.round(clamp(gl.fromAge, 18, 110, DEFAULT_GLIDE.fromAge));
  return {
    v: 6,
    birthYear: Math.round(clamp(raw.birthYear, 1900, now.getFullYear(), base.birthYear)),
    retireAge,
    inflationPct: clamp(raw.inflationPct, 0, 15, base.inflationPct),
    withdrawalPct: clamp(raw.withdrawalPct, 1, 15, base.withdrawalPct),
    goal: {
      type: g.type === 'income' ? 'income' : 'amount',
      amount: cents(g.amount ?? base.goal.amount),
      income: cents(g.income ?? base.goal.income),
    },
    assumptions: {
      stockMu: clamp(a.stockMu, -5, 20, DEFAULT_ASSUMPTIONS.stockMu),
      stockSd: clamp(a.stockSd, 0, 60, DEFAULT_ASSUMPTIONS.stockSd),
      bondMu: clamp(a.bondMu, -5, 20, DEFAULT_ASSUMPTIONS.bondMu),
      bondSd: clamp(a.bondSd, 0, 40, DEFAULT_ASSUMPTIONS.bondSd),
      corr: clamp(a.corr, -1, 1, DEFAULT_ASSUMPTIONS.corr),
    },
    accounts: (Array.isArray(raw.accounts) ? raw.accounts : []).slice(0, MAX_ACCOUNTS).map((x, i) => ({
      id: str(x?.id, 40) || `a${i}`,
      name: str(x?.name, 80),
      type: ACCOUNT_TYPES.includes(x?.type) ? x.type : 'Other',
      asOf: isoDate(x?.asOf),
      growthPct: clamp(x?.growthPct, 0, 30, 0),
      costBasis: x?.costBasis == null || x.costBasis === '' ? null : cents(x.costBasis),
      holdings: (Array.isArray(x?.holdings) ? x.holdings : []).slice(0, MAX_HOLDINGS).map(normalizeHolding),
    })),
    tax: {
      retireRatePct: clamp(raw.tax?.retireRatePct, 0, 60, DEFAULT_TAX.retireRatePct),
      capGainsPct: clamp(raw.tax?.capGainsPct, 0, 60, DEFAULT_TAX.capGainsPct),
      dragPct: clamp(raw.tax?.dragPct, 0, 5, DEFAULT_TAX.dragPct),
    },
    limits: normalizeLimits(raw.limits),
    history: (Array.isArray(raw.history) ? raw.history : []).slice(-MAX_HISTORY)
      .filter((e) => typeof e?.acct === 'string' && isoDate(e.date))
      .map((e) => ({ acct: e.acct.slice(0, 40), date: e.date, balance: cents(e.balance) })),
    retirement: {
      spending: cents(r.spending ?? DEFAULT_RETIREMENT.spending),
      endAge: Math.round(clamp(r.endAge, 60, 110, DEFAULT_RETIREMENT.endAge)),
    },
    income: (Array.isArray(raw.income) ? raw.income : []).slice(0, MAX_INCOME).map((x, i) => ({
      id: str(x?.id, 40) || `i${i}`,
      name: str(x?.name, 80),
      amount: cents(x?.amount),
      startAge: Math.round(clamp(x?.startAge, 40, 100, 67)),
      cola: x?.cola !== false,
    })),
    expenses: (Array.isArray(raw.expenses) ? raw.expenses : []).slice(0, MAX_EXPENSES).map((x, i) => {
      const years = Math.round(clamp(x?.years, 1, 40, 1));
      const rep = Math.round(clamp(x?.repeatEvery, 0, 60, 0));
      return {
        id: str(x?.id, 40) || `e${i}`,
        name: str(x?.name, 80),
        amount: cents(x?.amount),
        startAge: Math.round(clamp(x?.startAge, 0, 110, 40)),
        years,
        repeatEvery: rep === 0 ? 0 : Math.max(rep, years),
        untilAge: x?.untilAge == null || x.untilAge === '' ? null : Math.round(clamp(x.untilAge, 0, 110, 110)),
        source: str(x?.source, 40) || 'portfolio',
      };
    }),
    reserve: { amount: cents(raw.reserve?.amount), topUp: cents(raw.reserve?.topUp) },
    housing: normalizeHousing(raw.housing),
    glide: {
      enabled: gl.enabled === true,
      fromAge,
      toAge: Math.round(clamp(gl.toAge, fromAge, 110, Math.max(fromAge, retireAge))),
      startStockPct: gl.startStockPct == null || gl.startStockPct === '' ? null : Math.round(clamp(gl.startStockPct, 0, 100, 0)),
      endStockPct: Math.round(clamp(gl.endStockPct, 0, 100, DEFAULT_GLIDE.endStockPct)),
    },
    health: normalizeHealth(raw.health),
    baseline: normalizeBaseline(raw.baseline),
  };
}

export const holdingYearly = (h) => h.contrib.reduce((s, c) => s + c, 0);
export const accountBalance = (a) => a.holdings.reduce((s, h) => s + h.balance, 0);
export const accountYearly = (a) => a.holdings.reduce((s, h) => s + holdingYearly(h), 0);
export const planBalance = (p) => p.accounts.reduce((s, a) => s + accountBalance(a), 0);
export const planYearly = (p) => p.accounts.reduce((s, a) => s + accountYearly(a), 0);

/** Share of an account's balance in stocks, bonds, and cash (money market counts as cash). Sums to 1, or all 0 if empty. */
export function allocation(a) {
  const total = accountBalance(a);
  const sum = (f) => (total ? a.holdings.filter(f).reduce((s, h) => s + h.balance, 0) / total : 0);
  return { stock: sum((h) => h.kind === 'stock'), bond: sum((h) => h.kind === 'bond'), cash: sum((h) => h.kind === 'mm' || h.kind === 'cash') };
}

/** Age this year, from a birth year. */
export const ageNow = (plan, now = new Date()) => now.getFullYear() - plan.birthYear;

/** Dollars (cents) the goal asks for, in today's money. An income goal is divided by the withdrawal rate. */
export function goalTarget(plan) {
  return plan.goal.type === 'income' ? Math.round(plan.goal.income / (plan.withdrawalPct / 100)) : plan.goal.amount;
}

/* ---------- balance history and progress ---------- */

/**
 * Record an account's balance on a date. One entry per account per date: a second update on the
 * same day replaces the first. Returns a new history array, oldest first, capped at MAX_HISTORY.
 */
export function recordBalance(history, acct, date, balance) {
  const next = history.filter((e) => !(e.acct === acct && e.date === date));
  next.push({ acct, date, balance: cents(balance) });
  next.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return next.slice(-MAX_HISTORY);
}

/**
 * Total invested on each date that has an entry: every current account counts with its latest
 * balance on or before that date (or 0 before its first entry). Accounts you deleted are left out.
 */
export function historyTotals(plan) {
  const ids = new Set(plan.accounts.map((a) => a.id));
  const entries = plan.history.filter((e) => ids.has(e.acct)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const dates = [...new Set(entries.map((e) => e.date))].sort();
  const latest = new Map();
  let i = 0;
  return dates.map((date) => {
    while (i < entries.length && entries[i].date <= date) { latest.set(entries[i].acct, entries[i].balance); i++; }
    let total = 0;
    for (const v of latest.values()) total += v;
    return { date, total };
  });
}

const DAY = 86400000;
/** Years between two ISO dates, as a fraction. */
export const yearsBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY / 365.25;

/** The baseline band (5 percentiles, nominal cents) at a date, interpolated between yearly points. Null outside it. */
export function baselineAt(baseline, date) {
  const t = yearsBetween(baseline.date, date);
  const n = baseline.rows.length - 1;
  if (!(t >= 0) || t > n) return null;
  if (n === 0) return baseline.rows[0].slice();
  const i = Math.min(Math.floor(t), n - 1);
  const f = t - i;
  return baseline.rows[i].map((v, k) => v + (baseline.rows[i + 1][k] - v) * f);
}

/** Where an actual total sits against the baseline band at that date. */
export function progressStatus(baseline, date, total) {
  const b = baselineAt(baseline, date);
  if (!b) return null;
  const [p10, p25, med, p75, p90] = b;
  const level = total < p10 ? 'well-behind' : total < p25 ? 'behind' : total <= p75 ? 'on-track' : total <= p90 ? 'ahead' : 'well-ahead';
  return { level, median: med, diff: total - med, band: b };
}

/* ---------- what-if ---------- */

/** Share of stock and bond money that is in stocks, across the plan (0 to 100), or null with no stock or bond funds. */
export function stockShare(plan) {
  let s = 0; let m = 0;
  for (const a of plan.accounts) for (const h of a.holdings) {
    if (h.kind === 'stock') { s += h.balance; m += h.balance; } else if (h.kind === 'bond') m += h.balance;
  }
  return m ? Math.round((s / m) * 100) : null;
}

/**
 * A copy of the plan with one or more changes applied. Nothing is saved.
 *  extraMonthly (cents): added each month to a new low-cost stock fund in a taxable account
 *  retireAge: a different retirement age
 *  stockPct (0-100): within each account, stock and bond money (balances and contributions) is
 *    re-split to this share, keeping each account's average expense ratio
 *  stockMuDelta (points): stock return assumption moved up or down
 */
export function applyWhatIf(plan, w = {}) {
  const p = JSON.parse(JSON.stringify(plan));
  if (Number.isFinite(w.retireAge)) p.retireAge = Math.round(clamp(w.retireAge, 30, 90, p.retireAge));
  if (Number.isFinite(w.stockMuDelta) && w.stockMuDelta) p.assumptions.stockMu = clamp(p.assumptions.stockMu + w.stockMuDelta, -5, 20, p.assumptions.stockMu);
  if (Number.isFinite(w.stockPct)) {
    const s = clamp(w.stockPct, 0, 100, 0) / 100;
    p.accounts = p.accounts.map((a) => {
      const mk = a.holdings.filter((h) => h.kind === 'stock' || h.kind === 'bond');
      if (!mk.length) return a;
      const bal = mk.reduce((t, h) => t + h.balance, 0);
      const contrib = Array.from({ length: 12 }, (_, m) => mk.reduce((t, h) => t + h.contrib[m], 0));
      const er = bal ? mk.reduce((t, h) => t + h.expenseRatio * h.balance, 0) / bal : mk.reduce((t, h) => t + h.expenseRatio, 0) / mk.length;
      const make = (kind, share) => ({ id: `w-${kind}`, name: `What-if ${kind}`, kind, balance: bal * share, expenseRatio: er, yieldPct: 0, contrib: contrib.map((c) => c * share) });
      return { ...a, holdings: [...a.holdings.filter((h) => !mk.includes(h)), make('stock', s), make('bond', 1 - s)] };
    });
  }
  if (w.extraMonthly > 0) {
    p.accounts.push({ id: 'w-extra', name: 'What-if extra', type: 'Taxable brokerage', asOf: '', growthPct: 0, costBasis: null,
      holdings: [{ id: 'w-extra-h', name: 'Index fund', kind: 'stock', balance: 0, expenseRatio: 0.05, yieldPct: 0, contrib: Array(12).fill(Math.round(w.extraMonthly)) }] });
  }
  return p;
}

/* ---------- contribution limits ---------- */

/** The limits row for a year, or the latest earlier row (flagged as a stand-in), or null. */
export function limitsFor(plan, year) {
  const exact = plan.limits.find((l) => l.year === year);
  if (exact) return { ...exact, standIn: false };
  const earlier = plan.limits.filter((l) => l.year < year).pop();
  return earlier ? { ...earlier, standIn: true } : null;
}

/**
 * Compare planned yearly contributions against IRS limits, for this year and next.
 * IRA limits are shared by all your IRAs (Roth and Traditional together); the 401(k) limit is your own
 * deferrals across 401(k) and Roth 401(k), not counting employer money. Catch-up amounts depend on the
 * age you reach during that year. Returns one row per check that has accounts in it.
 */
export function limitChecks(plan, now = new Date()) {
  const thisYear = now.getFullYear();
  const out = [];
  for (const year of [thisYear, thisYear + 1]) {
    const lim = limitsFor(plan, year);
    const age = year - plan.birthYear;
    const planned = (types) => plan.accounts.filter((a) => types.includes(a.type))
      .reduce((s, a) => s + accountYearly(a) * (1 + a.growthPct / 100) ** (year - thisYear), 0);
    for (const [kind, types] of [['ira', IRA_TYPES], ['401k', K401_TYPES]]) {
      if (!plan.accounts.some((a) => types.includes(a.type))) continue;
      const amount = Math.round(planned(types));
      if (!lim) { out.push({ year, kind, planned: amount, limit: null, over: false, standIn: false, age }); continue; }
      const limit = kind === 'ira'
        ? lim.ira + (age >= 50 ? lim.iraCatch50 : 0)
        : lim.k401 + (age >= 60 && age <= 63 ? lim.k401Catch6063 : age >= 50 ? lim.k401Catch50 : 0);
      out.push({ year, kind, planned: amount, limit, over: amount > limit, standIn: lim.standIn, age });
    }
  }
  return out;
}
