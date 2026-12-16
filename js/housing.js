// Housing costs for the retirement projection: rent, or a mortgage plus ownership costs. Pure functions, no DOM.
//
// ESTIMATES, NOT ADVICE. Everything here comes from the numbers you type in. Nothing is looked up.
//
// Model (money is integer cents, but sums are plain floats until shown):
//  - Month 0 is this month. Amounts you type are in today's dollars, except a mortgage payment, which is the fixed
//    dollar amount you pay each month and never rises.
//  - Rent: the monthly amount steps up once a year by the yearly increase you give.
//  - Mortgage: the balance accrues interest monthly at rate/12 and is cut by the payment. The last payment is
//    smaller. A payment that does not cover the interest never pays the loan off (shown as "never").
//  - Ownership costs (own with a mortgage, or own outright): property tax, insurance and HOA rise with inflation.
//    Upkeep is either a share of the home's value (the value grows by the appreciation you give) or a yearly
//    amount that rises with inflation. They keep going after the mortgage ends.
//  - Home value is for the upkeep share only. It is never counted as money you can spend.

export const HOUSING_TYPES = ['none', 'rent', 'mortgage', 'owned'];
export const MAX_SCHEDULE_MONTHS = 1200; // 100 years

/** Month-by-month mortgage payments. payoffMonths is null if the balance is not gone by `months`. */
export function mortgageSchedule(m, months = MAX_SCHEDULE_MONTHS) {
  const pay = new Float64Array(months);
  let bal = m.balance;
  const r = m.ratePct / 100 / 12;
  let interest = 0;
  let payoffMonths = null;
  if (!(bal > 0.5)) return { payments: pay, payoffMonths: 0, totalInterest: 0, never: false };
  for (let k = 0; k < months; k++) {
    const i = bal * r;
    const p = Math.min(m.payment, bal + i);
    pay[k] = p;
    interest += i;
    bal = bal + i - p;
    if (bal <= 0.5) { payoffMonths = k + 1; break; }
  }
  // Never pays off: the payment does not even cover the first month's interest.
  const never = payoffMonths === null && !(m.payment > m.balance * r + 1e-9);
  return { payments: pay, payoffMonths, totalInterest: interest, never };
}

/**
 * Monthly housing cost split in three, nominal dollars (cents), for months 0..months-1:
 * { rent, mortgage, owner } as Float64Arrays. All zero when housing is not set.
 */
export function housingParts(plan, months) {
  const h = plan.housing;
  const rent = new Float64Array(months);
  const mortgage = new Float64Array(months);
  const owner = new Float64Array(months);
  if (!h || h.type === 'none') return { rent, mortgage, owner };
  const infl = 1 + plan.inflationPct / 100;
  if (h.type === 'rent') {
    for (let k = 0; k < months; k++) rent[k] = h.rentMonthly * (1 + h.rentGrowthPct / 100) ** Math.floor(k / 12);
    return { rent, mortgage, owner };
  }
  if (h.type === 'mortgage') mortgage.set(mortgageSchedule(h, months).payments.subarray(0, months));
  const fixedYear = h.propertyTax + h.insurance + (h.upkeepMode === 'amount' ? h.upkeepAmount : 0);
  for (let k = 0; k < months; k++) {
    const t = k / 12;
    let c = (fixedYear / 12 + h.hoa) * infl ** t;
    if (h.upkeepMode === 'pct') c += (h.homeValue * (h.upkeepPct / 100) / 12) * (1 + h.appreciationPct / 100) ** t;
    owner[k] = c;
  }
  return { rent, mortgage, owner };
}

/** Total monthly housing cost, nominal cents, months 0..months-1. */
export function housingMonthly(plan, months) {
  const { rent, mortgage, owner } = housingParts(plan, months);
  const out = new Float64Array(months);
  for (let k = 0; k < months; k++) out[k] = rent[k] + mortgage[k] + owner[k];
  return out;
}

/**
 * Housing cost for each year from today to the plan-until age, in today's dollars:
 * [{ age, rent, mortgage, owner, total }]. Empty when housing is not set.
 */
export function housingByAge(plan, age, years) {
  if (!plan.housing || plan.housing.type === 'none') return [];
  const n = Math.max(0, Math.min(years, 80));
  const parts = housingParts(plan, n * 12);
  const infl = 1 + plan.inflationPct / 100;
  const out = [];
  for (let y = 0; y < n; y++) {
    const sum = (a) => { let s = 0; for (let m = y * 12; m < y * 12 + 12; m++) s += a[m]; return s / infl ** y; };
    const rent = sum(parts.rent), mortgage = sum(parts.mortgage), owner = sum(parts.owner);
    out.push({ age: age + y, rent, mortgage, owner, total: rent + mortgage + owner });
  }
  return out;
}

/**
 * What housing means for the plan, in today's dollars where it is an amount.
 * payoff: for a mortgage, { age, months, totalInterest, never } (months null if it lasts beyond 100 years).
 * atRetire: housing cost in your first year of retirement; split: its share of all spending that year.
 */
export function housingSummary(plan, age) {
  const h = plan.housing;
  if (!h || h.type === 'none') return null;
  const infl = 1 + plan.inflationPct / 100;
  const yrsTo = Math.max(0, plan.retireAge - age);
  const rows = housingByAge(plan, age, Math.max(1, plan.retirement.endAge - age));
  const row = rows[Math.min(yrsTo, rows.length - 1)] ?? { total: 0 };
  let payoff = null;
  if (h.type === 'mortgage') {
    const s = mortgageSchedule(h);
    payoff = { months: s.payoffMonths, age: s.payoffMonths === null ? null : age + s.payoffMonths / 12, totalInterest: s.totalInterest, never: s.never };
  }
  const other = plan.retirement.spending;
  const total = row.total + other;
  return {
    type: h.type, payoff, rows,
    atRetire: row.total, everythingElse: other, totalSpending: total,
    share: total > 0 ? row.total / total : null,
    paidOffBeforeRetire: payoff !== null && payoff.months !== null && payoff.age <= plan.retireAge,
    infl,
  };
}
