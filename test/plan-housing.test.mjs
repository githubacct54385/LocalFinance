import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlan, newHolding, normalizePlan, DEFAULT_HOUSING } from '../js/plan.js';
import { mortgageSchedule, housingMonthly, housingByAge, housingSummary } from '../js/housing.js';
import { lifecycle, retirementSummary } from '../js/retirement.js';

const NOW = new Date(2026, 11, 14);
const cash = (bal) => ({ ...newHolding('cash'), id: 'c', yieldPct: 0, expenseRatio: 0, balance: bal });
const acct = (bal) => ({ id: 'a', name: 'a', type: 'Taxable brokerage', asOf: '', growthPct: 0, costBasis: null, holdings: [cash(bal)] });
const planWith = (housing, over = {}) => {
  const p = Object.assign(defaultPlan(NOW), { accounts: [acct(1e9)], inflationPct: 0, retireAge: 65, birthYear: 1991 }, over); // age 35
  p.retirement = { spending: 0, endAge: 70, ...over.retirement };
  p.housing = { ...DEFAULT_HOUSING, ...housing };
  return p;
};
const sum = (a) => a.reduce((s, v) => s + v, 0);

test('old plans and backups load with housing off; spending math unchanged', () => {
  const n = normalizePlan({ v: 4, accounts: [] }, NOW);
  assert.equal(n.v, 5);
  assert.deepEqual(n.housing, DEFAULT_HOUSING);
  const p = planWith({ type: 'none' }, { retirement: { spending: 4000000, endAge: 70 } });
  assert.equal(sum(housingMonthly(p, 120)), 0);
  assert.equal(housingSummary(p, 35), null);
  const q = { ...p }; delete q.housing;
  assert.equal(lifecycle(q, { age: 35 }).success, lifecycle(p, { age: 35 }).success);
});

test('bad housing values are clamped and unknown types switch housing off', () => {
  const n = normalizePlan({ housing: { type: 'castle', rentMonthly: 'x', rentGrowthPct: 900, ratePct: -3, payment: -5, upkeepMode: 'zzz', upkeepPct: 99, appreciationPct: 'q', homeValue: 1e30 } }, NOW);
  assert.equal(n.housing.type, 'none');
  assert.equal(n.housing.rentMonthly, 0);
  assert.equal(n.housing.rentGrowthPct, 20);
  assert.equal(n.housing.ratePct, 0);
  assert.equal(n.housing.payment, 0);
  assert.equal(n.housing.upkeepMode, 'pct');
  assert.equal(n.housing.upkeepPct, 10);
  assert.equal(n.housing.appreciationPct, DEFAULT_HOUSING.appreciationPct);
  assert.equal(n.housing.homeValue, 1e12);
  assert.equal(normalizePlan({ housing: 'rent' }, NOW).housing.type, 'none');
  assert.equal(normalizePlan(JSON.parse(JSON.stringify(planWith({ type: 'mortgage', balance: 1e7, payment: 5e4 }))), NOW).housing.type, 'mortgage'); // backup round trip
});

test('mortgage schedule: zero rate pays off evenly, last payment is smaller', () => {
  const s = mortgageSchedule({ balance: 120000, ratePct: 0, payment: 50000 });
  assert.equal(s.payoffMonths, 3);
  assert.deepEqual([...s.payments.slice(0, 4)], [50000, 50000, 20000, 0]);
  assert.equal(s.totalInterest, 0);
});

test('mortgage schedule matches the standard payment formula', () => {
  const bal = 30000000, rate = 6, n = 360;
  const r = rate / 1200;
  const pmt = bal * r / (1 - (1 + r) ** -n);
  const s = mortgageSchedule({ balance: bal, ratePct: rate, payment: Math.ceil(pmt) });
  assert.equal(s.payoffMonths, 360);
  assert.ok(Math.abs(s.totalInterest - (pmt * n - bal)) < 5000, 'interest close to formula');
  assert.equal(s.never, false);
});

test('a payment that does not cover interest never pays off', () => {
  const s = mortgageSchedule({ balance: 10000000, ratePct: 12, payment: 50000 }, 600); // interest is 100000 a month
  assert.equal(s.payoffMonths, null);
  assert.equal(s.never, true);
  const none = mortgageSchedule({ balance: 0, ratePct: 5, payment: 100 });
  assert.equal(none.payoffMonths, 0);
});

test('rent steps up once a year', () => {
  const p = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 10 });
  const m = housingMonthly(p, 36);
  assert.equal(m[0], 100000);
  assert.equal(m[11], 100000);
  assert.ok(Math.abs(m[12] - 110000) < 1e-6);
  assert.ok(Math.abs(m[24] - 121000) < 1e-6);
});

test('owner costs keep going after the mortgage ends; mortgage payment stays fixed', () => {
  const p = planWith({ type: 'mortgage', balance: 240000, ratePct: 0, payment: 10000, propertyTax: 120000, insurance: 60000, hoa: 5000, upkeepMode: 'amount', upkeepAmount: 60000 }, { inflationPct: 0 });
  const rows = housingByAge(p, 35, 4);
  assert.equal(rows[0].mortgage, 120000);       // 12 payments of $100
  assert.equal(rows[1].mortgage, 120000);       // 24 payments pay off $2400
  assert.equal(rows[2].mortgage, 0);
  assert.equal(rows[0].owner, 120000 + 60000 + 60000 + 60000); // tax + insurance + upkeep + 12 x HOA
  assert.equal(rows[3].owner, rows[0].owner);
  const hs = housingSummary(p, 35);
  assert.equal(hs.payoff.months, 24);
  assert.equal(hs.payoff.age, 37);
  assert.equal(hs.paidOffBeforeRetire, true);
});

test('inflation raises ownership costs but a fixed mortgage payment loses value in today\'s dollars', () => {
  const p = planWith({ type: 'mortgage', balance: 1e8, ratePct: 0, payment: 10000, propertyTax: 120000 }, { inflationPct: 10 });
  const rows = housingByAge(p, 35, 3);
  assert.ok(Math.abs(rows[2].owner - rows[0].owner) < rows[0].owner * 0.06); // roughly flat in today's dollars (monthly steps vs year-mean)
  assert.ok(Math.abs(rows[2].mortgage - rows[0].mortgage / 1.21) < 1);
});

test('upkeep as a share of home value grows with appreciation', () => {
  const p = planWith({ type: 'owned', homeValue: 100000000, upkeepMode: 'pct', upkeepPct: 1, appreciationPct: 0 });
  assert.ok(Math.abs(sum(housingMonthly(p, 12)) - 1000000) < 1);
  const g = planWith({ type: 'owned', homeValue: 100000000, upkeepMode: 'pct', upkeepPct: 1, appreciationPct: 5 });
  assert.ok(housingMonthly(g, 120)[119] > housingMonthly(p, 120)[119]);
});

test('housing is added to retirement spending in the simulation', () => {
  // $500k in cash, 0% growth, retire now-ish: spend $0 plus $1,000 a month rent for 5 years = $60,000
  const p = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 }, { accounts: [acct(5000000)], retireAge: 35, retirement: { endAge: 40 } });
  const r = lifecycle(p, { age: 35, paths: 50 });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.percentiles[1][2] - (5000000 - 1200000)) < 5);
  assert.ok(r.success === 0 || r.success === 1);
  const tight = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 }, { accounts: [acct(5900000)], retireAge: 35, retirement: { endAge: 40 } }); // 5 years of rent is $60,000
  assert.equal(lifecycle(tight, { age: 35, paths: 50 }).success, 0);
  const ok = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 }, { accounts: [acct(6100000)], retireAge: 35, retirement: { endAge: 40 } });
  assert.equal(lifecycle(ok, { age: 35, paths: 50 }).success, 1);
});

test('a mortgage that ends before retirement does not cost anything in retirement', () => {
  const base = { type: 'mortgage', balance: 240000, ratePct: 0, payment: 10000 };
  const p = planWith(base, { accounts: [acct(1e9)] });
  const s = retirementSummary(p, lifecycle(p, { age: 35, paths: 20 }), 35);
  assert.equal(s.housing, 0);
  const rent = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 }, { retirement: { spending: 2000000, endAge: 70 } });
  const sr = retirementSummary(rent, lifecycle(rent, { age: 35, paths: 20 }), 35);
  assert.equal(sr.housing, 1200000);
  assert.equal(sr.everythingElse, 2000000);
  assert.equal(sr.spending, 3200000);
  assert.equal(sr.fromPortfolio, 3200000);
});

test('housing split in the summary', () => {
  const p = planWith({ type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 }, { retirement: { spending: 1200000, endAge: 70 } });
  const hs = housingSummary(p, 35);
  assert.equal(hs.atRetire, 1200000);
  assert.equal(hs.share, 0.5);
  assert.equal(hs.rows.length, 35);
});
