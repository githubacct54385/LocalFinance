import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlan, newHolding, normalizePlan, DEFAULT_GLIDE } from '../js/plan.js';
import { simulate } from '../js/projection.js';
import { lifecycle, glideShare, incomeNominal, retirementSummary, sustainableSpending } from '../js/retirement.js';

const NOW = new Date(2026, 11, 14);
const cash = (over = {}) => ({ ...newHolding('cash'), id: 'c', name: 'Cash', yieldPct: 0, expenseRatio: 0, ...over });
const stock = (over = {}) => ({ ...newHolding('stock'), id: 's', name: 'S', expenseRatio: 0, ...over });
const bond = (over = {}) => ({ ...newHolding('bond'), id: 'b', name: 'B', expenseRatio: 0, ...over });
const acct = (holdings, type = 'Taxable brokerage') => ({ id: 'a1', name: 'A', type, asOf: '', growthPct: 0, costBasis: null, holdings });
const planWith = (holdings, over = {}) => {
  const p = Object.assign(defaultPlan(NOW), { accounts: [acct(holdings)], inflationPct: 0, retireAge: 65 }, over);
  p.assumptions.stockSd = 0; p.assumptions.bondSd = 0;
  return p;
};

test('old v2 plans load with Phase 3 defaults, and bad Phase 3 values are cleaned', () => {
  const v2 = { v: 2, birthYear: 1990, retireAge: 62, accounts: [] };
  const n = normalizePlan(v2, NOW);
  assert.equal(n.v, 3);
  assert.equal(n.retireAge, 62);
  assert.equal(n.retirement.endAge, 95);
  assert.deepEqual(n.income, []);
  assert.equal(n.glide.enabled, false);
  assert.ok(n.glide.toAge >= n.glide.fromAge);
  const bad = normalizePlan({ retirement: { spending: -5, endAge: 500 }, income: [{ name: 'x'.repeat(500), amount: 'abc', startAge: 1, cola: 'no' }, ...Array(40).fill({})],
    glide: { enabled: 'yes', fromAge: 70, toAge: 10, endStockPct: 900, startStockPct: -3 } }, NOW);
  assert.equal(bad.retirement.spending, 0);
  assert.equal(bad.retirement.endAge, 110);
  assert.equal(bad.income.length, 10);
  assert.equal(bad.income[0].name.length, 80);
  assert.equal(bad.income[0].amount, 0);
  assert.equal(bad.income[0].startAge, 40);
  assert.equal(bad.glide.enabled, false);
  assert.ok(bad.glide.toAge >= bad.glide.fromAge);
  assert.equal(bad.glide.endStockPct, 100);
  assert.equal(bad.glide.startStockPct, 0);
  assert.deepEqual(normalizePlan(null, NOW).glide, { ...DEFAULT_GLIDE, toAge: 65 });
});

test('without glide or withdrawals the balance at retirement matches the accumulation projection', () => {
  const p = planWith([stock({ balance: 5000000, contrib: Array(12).fill(50000) }), bond({ balance: 2000000 })]);
  p.assumptions.stockSd = 16; p.assumptions.bondSd = 6;
  const age = 40;
  const a = simulate(p, { years: 25, paths: 200 });
  const l = lifecycle(p, { age, paths: 200 });
  assert.ok(l.ok);
  assert.equal(l.accYears, 25);
  for (let q = 0; q < 5; q++) assert.ok(Math.abs(l.percentiles[25][q] - a.percentiles[25][q]) < 1e-3);
});

test('no volatility, no inflation, no income: money lasts exactly balance divided by spending', () => {
  // $600,000 in cash earning 0%, retired now at 65, spending $40,000 a year: 15 years, so it runs out at 80.
  const p = planWith([cash({ balance: 60000000 })], { retireAge: 65 });
  p.retirement = { spending: 4000000, endAge: 90 };
  const l = lifecycle(p, { age: 65, paths: 10 });
  assert.equal(l.success, 0);
  assert.ok(Math.abs(l.depletedAge[0] - 80) < 0.1, `ran out at ${l.depletedAge[0]}`);
  assert.equal(l.percentiles[15][2] <= 1e-6, true);
  assert.ok(Math.abs(l.percentiles[10][2] - 20000000) < 1);
  p.retirement.endAge = 80; // asking for exactly 15 years works
  assert.equal(lifecycle(p, { age: 65, paths: 10 }).success, 1);
});

test('other income lowers what the portfolio pays, and it starts at its start age', () => {
  const p = planWith([cash({ balance: 60000000 })], { retireAge: 65 });
  p.retirement = { spending: 4000000, endAge: 90 };
  p.income = [{ id: 'ss', name: 'Social Security', amount: 2000000, startAge: 70, cola: true }];
  const l = lifecycle(p, { age: 65, paths: 10 });
  // Five years at $40,000, then $20,000 a year from 70: 600,000 - 200,000 = 400,000 left at 70, which lasts 20 more years.
  assert.ok(Math.abs(l.percentiles[5][2] - 40000000) < 1);
  assert.equal(l.success, 1);
  assert.ok(Math.abs(l.percentiles[25][2] - 0) < 1 || l.percentiles[25][2] >= 0);
  const s = retirementSummary(p, l, 65);
  assert.equal(s.otherIncome, 0); // not started at 65
  assert.equal(s.fromPortfolio, 4000000);
  p.income[0].startAge = 65;
  const s2 = retirementSummary(p, lifecycle(p, { age: 65, paths: 10 }), 65);
  assert.equal(s2.otherIncome, 2000000);
  assert.equal(s2.fromPortfolio, 2000000);
});

test('income that does not adjust with inflation loses buying power; one that does keeps it', () => {
  const p = planWith([], { inflationPct: 3 });
  const fixed = { amount: 1000000, startAge: 60, cola: false };
  const cola = { amount: 1000000, startAge: 60, cola: true };
  assert.equal(incomeNominal(fixed, p, 50, 59), 0);
  const f60 = incomeNominal(fixed, p, 50, 60);
  assert.ok(Math.abs(f60 - 1000000 * 1.03 ** 10) < 1e-6);
  assert.equal(incomeNominal(fixed, p, 50, 70), f60);
  assert.ok(Math.abs(incomeNominal(cola, p, 50, 70) - 1000000 * 1.03 ** 20) < 1e-6);
});

test('spending rises with inflation', () => {
  const p = planWith([cash({ balance: 100000000 })], { inflationPct: 2 });
  p.retirement = { spending: 1200000, endAge: 70 };
  const l = lifecycle(p, { age: 65, paths: 5 });
  // Cash earns 0%, so the drop in year one is $12,000 inflated by up to a year.
  const drop = l.percentiles[0][2] - l.percentiles[1][2];
  assert.ok(drop > 1200000 && drop < 1200000 * 1.021, `drop ${drop}`);
});

test('glide path: share moves in a straight line, holds after, and does nothing before it starts', () => {
  const p = planWith([stock({ balance: 1 })]);
  p.glide = { enabled: true, fromAge: 50, toAge: 60, startStockPct: 90, endStockPct: 40 };
  assert.equal(glideShare(p, 49, 0.9), null);
  assert.equal(glideShare(p, 50, 0.9), 0.9);
  assert.ok(Math.abs(glideShare(p, 55, 0.9) - 0.65) < 1e-12);
  assert.equal(glideShare(p, 60, 0.9), 0.4);
  assert.equal(glideShare(p, 80, 0.9), 0.4);
  p.glide.startStockPct = null;
  assert.ok(Math.abs(glideShare(p, 55, 0.8) - 0.6) < 1e-12);
  p.glide.enabled = false;
  assert.equal(glideShare(p, 55, 0.8), null);
});

test('glide path moves money into bonds, and with no volatility the result matches the closed form', () => {
  // All stocks, 7% a year, glide to 0% stocks over one year starting at 41: after year 1 everything is in bonds.
  const p = planWith([stock({ balance: 10000000 })], { retireAge: 45 });
  p.assumptions.stockMu = 7; p.assumptions.bondMu = 3;
  p.retirement = { spending: 0, endAge: 50 };
  p.glide = { enabled: true, fromAge: 40, toAge: 41, startStockPct: null, endStockPct: 0 };
  const l = lifecycle(p, { age: 40, paths: 5 });
  const expected = 10000000 * 1.07 * 1.03 ** 9; // year 1 at 7% (rebalance happens at its end), then 9 years at 3%
  assert.ok(Math.abs(l.percentiles[10][2] - expected) < 2, `${l.percentiles[10][2]} vs ${expected}`);
  // Without the glide it would have earned 7% throughout.
  p.glide.enabled = false;
  const plain = lifecycle(p, { age: 40, paths: 5 });
  assert.ok(Math.abs(plain.percentiles[10][2] - 10000000 * 1.07 ** 10) < 2);
});

test('glide path is deterministic, keeps total money, and lowers the spread of outcomes near the end', () => {
  const mk = (glide) => {
    const p = planWith([stock({ balance: 20000000, contrib: Array(12).fill(100000) }), bond({ balance: 5000000 })], { retireAge: 60 });
    p.assumptions.stockSd = 16; p.assumptions.bondSd = 6; p.assumptions.stockMu = 7; p.assumptions.bondMu = 4;
    p.retirement = { spending: 0, endAge: 61 };
    p.glide = { ...DEFAULT_GLIDE, enabled: glide, fromAge: 45, toAge: 60, endStockPct: 30 };
    return p;
  };
  const a = lifecycle(mk(true), { age: 40, paths: 400 });
  const b = lifecycle(mk(true), { age: 40, paths: 400 });
  assert.deepEqual(a.percentiles, b.percentiles);
  const off = lifecycle(mk(false), { age: 40, paths: 400 });
  const spread = (r) => (r.percentiles[20][4] - r.percentiles[20][0]) / r.percentiles[20][2];
  assert.ok(spread(a) < spread(off), 'less stock risk should narrow the range');
  assert.ok(a.percentiles[20][2] < off.percentiles[20][2], 'and trade away some expected growth');
});

test('worse markets and higher spending both lower the chance the money lasts', () => {
  const mk = (spending, mu) => {
    const p = planWith([stock({ balance: 60000000 }), bond({ balance: 40000000 })], { retireAge: 65, inflationPct: 2.5 });
    p.assumptions.stockSd = 16; p.assumptions.bondSd = 6; p.assumptions.stockMu = mu;
    p.retirement = { spending, endAge: 95 };
    return lifecycle(p, { age: 65, paths: 500 }).success;
  };
  const base = mk(4000000, 7);
  assert.ok(mk(6000000, 7) < base);
  assert.ok(mk(4000000, 4) < base);
  assert.ok(base > 0 && base <= 1);
});

test('sustainable spending is monotone in the chance asked for, and zero when nothing is saved', () => {
  const p = planWith([stock({ balance: 80000000 }), bond({ balance: 20000000 })], { retireAge: 65, inflationPct: 2.5 });
  p.assumptions.stockSd = 16; p.assumptions.bondSd = 6;
  p.retirement = { spending: 4000000, endAge: 95 };
  const opts = { age: 65, paths: 300 };
  const s90 = sustainableSpending(p, opts, 0.9);
  const s50 = sustainableSpending(p, opts, 0.5);
  assert.ok(s50 > s90 && s90 > 0);
  assert.ok(lifecycle(p, { ...opts, spending: s90 }).success >= 0.9);
  const empty = planWith([cash({ balance: 0 })], { retireAge: 65 });
  empty.retirement = { spending: 4000000, endAge: 90 };
  assert.equal(sustainableSpending(empty, { age: 65, paths: 20 }, 0.9), 0);
});

test('bad inputs return a reason instead of throwing', () => {
  const p = planWith([cash({ balance: 100 })]);
  p.retirement = { spending: 1, endAge: 60 };
  assert.equal(lifecycle(p, { age: 40 }).reason, 'end-before-retire');
  assert.equal(lifecycle(defaultPlan(NOW), { age: 40 }).reason, 'no-accounts');
});

test('529 money is left out of the retirement withdrawal pool', async () => {
  const { lifecycle } = await import('../js/retirement.js');
  const { defaultPlan, newHolding } = await import('../js/plan.js');
  const mk = (type, bal) => ({ id: type, name: type, type, asOf: '', growthPct: 0, costBasis: null, holdings: [{ ...newHolding('stock'), id: type, expenseRatio: 0, balance: bal }] });
  const p = defaultPlan(new Date(2026, 11, 14));
  p.accounts = [mk('Roth IRA', 5000000), mk('529 education', 9000000)];
  const both = lifecycle(p, { age: 40, paths: 20 });
  p.accounts = [mk('Roth IRA', 5000000)];
  const one = lifecycle(p, { age: 40, paths: 20 });
  assert.equal(both.start, one.start);
  assert.equal(both.success, one.success);
  p.accounts = [mk('529 education', 9000000)];
  assert.deepEqual(lifecycle(p, { age: 40, paths: 20 }), { ok: false, reason: 'no-accounts' });
});
