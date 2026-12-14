// Investment plan data model: accounts you type in by hand, each with holdings, plus the
// assumptions the projection uses. Pure functions, no DOM, so it runs in Node tests.
// Money is integer cents, like the rest of the app. Percentages are plain numbers (7 means 7%).

export const KINDS = { stock: 'Stock fund', bond: 'Bond fund', mm: 'Money market fund', cash: 'Cash / savings' };
export const ACCOUNT_TYPES = ['Roth IRA', 'Taxable brokerage', 'Traditional IRA', '401(k)', 'HSA', 'Other'];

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

export function newHolding(kind = 'stock') {
  return { id: '', name: '', kind, balance: 0, expenseRatio: kind === 'mm' || kind === 'cash' ? 0 : 0.05, yieldPct: kind === 'mm' ? 4 : 0, contrib: Array(12).fill(0) };
}

export function newAccount(type = 'Taxable brokerage') {
  return { id: '', name: '', type, asOf: '', growthPct: 3, holdings: [newHolding()] };
}

export function defaultPlan(now = new Date()) {
  return {
    v: 1,
    birthYear: now.getFullYear() - 35,
    retireAge: 65,
    inflationPct: 2.5,
    withdrawalPct: 4,
    goal: { type: 'amount', amount: 100000000, income: 4000000 }, // $1,000,000 or $40,000 a year
    assumptions: { ...DEFAULT_ASSUMPTIONS },
    accounts: [],
  };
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

/** Sanitize a plan from storage or from a backup file (which is outside input). Never throws. */
export function normalizePlan(raw, now = new Date()) {
  const base = defaultPlan(now);
  if (!raw || typeof raw !== 'object') return base;
  const a = raw.assumptions ?? {};
  const g = raw.goal ?? {};
  return {
    v: 1,
    birthYear: Math.round(clamp(raw.birthYear, 1900, now.getFullYear(), base.birthYear)),
    retireAge: Math.round(clamp(raw.retireAge, 30, 90, base.retireAge)),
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
      asOf: /^\d{4}-\d{2}-\d{2}$/.test(x?.asOf) ? x.asOf : '',
      growthPct: clamp(x?.growthPct, 0, 30, 0),
      holdings: (Array.isArray(x?.holdings) ? x.holdings : []).slice(0, MAX_HOLDINGS).map(normalizeHolding),
    })),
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
