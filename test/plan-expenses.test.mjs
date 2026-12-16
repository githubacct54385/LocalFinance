import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlan, newHolding, newExpense, normalizePlan } from '../js/plan.js';
import { lifecycle, expenseYears, reserveFloor, expensesSummary } from '../js/retirement.js';

const NOW = new Date(2026, 11, 14);
const cash = (bal) => ({ ...newHolding('cash'), id: 'c', name: 'Cash', yieldPct: 0, expenseRatio: 0, balance: bal });
const acct = (id, bal) => ({ id, name: id, type: 'Taxable brokerage', asOf: '', growthPct: 0, costBasis: null, holdings: [{ ...cash(bal), id: 'h' + id }] });
const planWith = (accounts, over = {}) => {
  const p = Object.assign(defaultPlan(NOW), { accounts, inflationPct: 0, retireAge: 65, birthYear: 1991 }, over); // age 35
  p.retirement = { spending: 0, endAge: 70 };
  return p;
};
const exp = (over) => ({ ...newExpense(), id: 'e', name: 'x', ...over });

test('old plans load with no expenses, and bad expense values are cleaned', () => {
  const n = normalizePlan({ v: 3, accounts: [] }, NOW);
  assert.equal(n.v, 5);
  assert.deepEqual(n.expenses, []);
  assert.deepEqual(n.reserve, { amount: 0, topUp: 0 });
  const bad = normalizePlan({ expenses: [{ name: 'y'.repeat(500), amount: 'abc', startAge: -4, years: 900, repeatEvery: 2, untilAge: 'z', source: 5 }, ...Array(60).fill({})], reserve: { amount: -1, topUp: 'q' } }, NOW);
  assert.equal(bad.expenses.length, 30);
  assert.equal(bad.expenses[0].name.length, 80);
  assert.equal(bad.expenses[0].amount, 0);
  assert.equal(bad.expenses[0].startAge, 0);
  assert.equal(bad.expenses[0].years, 40);
  assert.equal(bad.expenses[0].repeatEvery, 40); // never overlaps its own payments
  assert.equal(bad.expenses[0].source, 'portfolio');
  assert.deepEqual(bad.reserve, { amount: 0, topUp: 0 });
});

test('repeat intervals and multi-year payments', () => {
  const p = planWith([acct('a', 1e8)]);
  assert.deepEqual(expenseYears(exp({ startAge: 40 }), p, 35, 30), [5]);
  assert.deepEqual(expenseYears(exp({ startAge: 40, repeatEvery: 10 }), p, 35, 40), [5, 15, 25]); // 40, 50, 60 (until 69)
  assert.deepEqual(expenseYears(exp({ startAge: 40, years: 3, repeatEvery: 10, untilAge: 50 }), p, 35, 40), [5, 6, 7, 15, 16, 17]);
  assert.deepEqual(expenseYears(exp({ startAge: 30, repeatEvery: 10 }), p, 35, 40), [5, 15, 25]); // 30 is in the past
  assert.deepEqual(expenseYears(exp({ startAge: 30 }), p, 35, 40), []);
});

test('an expense lowers the end balance by its inflated amount', () => {
  const base = planWith([acct('a', 5000000)], { inflationPct: 2 });
  const none = lifecycle(base, { age: 35 });
  const withE = lifecycle({ ...base, expenses: [exp({ amount: 1000000, startAge: 45 })] }, { age: 35 });
  assert.ok(none.ok && withE.ok);
  const y = 10; // age 45
  const gap = none.percentiles[y + 1][2] - withE.percentiles[y + 1][2];
  assert.ok(Math.abs(gap - 1000000 * 1.02 ** y) < 1, `gap ${gap}`);
  assert.equal(withE.success, 1);
});

test('too large an expense runs the money out; an outside expense does not touch the plan', () => {
  const base = planWith([acct('a', 1000000)]);
  const big = lifecycle({ ...base, expenses: [exp({ amount: 5000000, startAge: 40 })] }, { age: 35 });
  assert.equal(big.success, 0);
  assert.equal(Math.round(big.depletedAge[0]), 40);
  const out = lifecycle({ ...base, expenses: [exp({ amount: 5000000, startAge: 40, source: 'outside' })] }, { age: 35 });
  assert.equal(out.success, 1);
  assert.deepEqual(out.percentiles, lifecycle(base, { age: 35 }).percentiles);
});

test('an expense takes from its chosen account first, then the rest', () => {
  const base = planWith([acct('a', 1000000), acct('b', 1000000)]);
  const sim = (source, amount) => lifecycle({ ...base, expenses: [exp({ amount, startAge: 40, source })] }, { age: 35 });
  assert.equal(sim('a', 1500000).percentiles[6][2], 500000); // 500k left in total, spilled over from b
  assert.equal(sim('b', 300000).percentiles[6][2], 1700000);
  assert.equal(sim('gone', 300000).percentiles[6][2], 1700000); // a deleted account falls back to the whole plan
});

test('the reserve is never spent', () => {
  const base = planWith([acct('a', 1000000)]);
  const e = [exp({ amount: 400000, startAge: 40 })];
  assert.equal(lifecycle({ ...base, expenses: e, reserve: { amount: 600000, topUp: 0 } }, { age: 35 }).success, 1);
  assert.equal(lifecycle({ ...base, expenses: e, reserve: { amount: 700000, topUp: 0 } }, { age: 35 }).success, 0);
  assert.equal(reserveFloor({ ...base, inflationPct: 2, reserve: { amount: 100, topUp: 50 } }, 2), 200 * 1.02 ** 2);
  // a top-up raises the target over time
  assert.equal(lifecycle({ ...base, expenses: e, reserve: { amount: 590000, topUp: 5000 } }, { age: 35 }).success, 0);
});

test('summary totals payments and compares the chance with and without', () => {
  const base = planWith([acct('a', 1000000)]);
  const p = { ...base, expenses: [exp({ name: 'Car', amount: 100000, startAge: 40, repeatEvery: 10 }), exp({ amount: 50000, startAge: 50, source: 'outside' })] };
  const opts = { age: 35 };
  const sim = lifecycle(p, opts);
  const s = expensesSummary(p, 35, opts, sim.success);
  assert.equal(s.items[0].payments, 3);
  assert.equal(s.total, 300000 + 50000);
  assert.equal(s.fromPortfolio, 300000);
  assert.equal(s.chanceWithout, 1);
  assert.equal(expensesSummary(base, 35, opts, 1).chanceWithout, null);
});

test('an expense paid from a 529 uses that account first and the rest falls on the portfolio', () => {
  const edu = { ...acct('e', 300000), type: '529 education' };
  const base = planWith([acct('a', 1000000), edu]);
  const sim = (amount) => lifecycle({ ...base, expenses: [exp({ amount, startAge: 40, source: 'e' })] }, { age: 35 });
  assert.equal(sim(200000).percentiles[6][2], 1000000); // fully covered by the 529
  assert.equal(sim(500000).percentiles[6][2], 800000); // 200k beyond the 529's 300k comes from the portfolio
});
