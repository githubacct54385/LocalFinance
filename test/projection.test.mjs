import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { defaultPlan, newHolding, normalizePlan, allocation, goalTarget, planBalance, planYearly, accountYearly } from '../js/plan.js';
import { simulate, steadyPath, project, goalOutcome, toToday, mulberry32, PERCENTILES } from '../js/projection.js';

const NOW = new Date(2026, 11, 14);
const holding = (over = {}) => ({ ...newHolding('stock'), id: 'h', name: 'Fund', ...over });
const planWith = (holdings, over = {}) => {
  const p = defaultPlan(NOW);
  p.accounts = [{ id: 'a', name: 'Acct', type: 'Taxable brokerage', asOf: '', growthPct: 0, costBasis: null, holdings }];
  return Object.assign(p, over);
};
const flat = (p) => { p.assumptions.stockSd = 0; p.assumptions.bondSd = 0; return p; };

test('steady path matches the closed-form compound interest formula', () => {
  const p = flat(planWith([holding({ balance: 1000000, expenseRatio: 0, contrib: Array(12).fill(50000) })]));
  const years = 10;
  const r = (1 + 0.07) ** (1 / 12);
  const n = years * 12;
  const expected = 1000000 * r ** n + 50000 * (r ** n - 1) / (r - 1);
  const s = steadyPath(p, { years });
  assert.ok(Math.abs(s.byYear[years] - expected) < 1, `${s.byYear[years]} vs ${expected}`);
  assert.equal(Math.round(s.contributed), 50000 * n);
});

test('with no volatility every simulated path equals the steady path', () => {
  const p = flat(planWith([holding({ balance: 500000, expenseRatio: 0.2, contrib: Array(12).fill(20000) })]));
  const sim = simulate(p, { years: 8, paths: 50 });
  const s = steadyPath(p, { years: 8 });
  for (const v of sim.percentiles[8]) assert.ok(Math.abs(v - s.byYear[8]) < 1e-6 * s.byYear[8]);
});

test('percentiles are ordered, and the same seed gives the same result', () => {
  const p = planWith([holding({ balance: 1000000, contrib: Array(12).fill(30000) })]);
  const a = simulate(p, { years: 20, paths: 400 });
  const b = simulate(p, { years: 20, paths: 400 });
  assert.deepEqual(a.percentiles, b.percentiles);
  for (const row of a.percentiles) for (let i = 1; i < row.length; i++) assert.ok(row[i] >= row[i - 1]);
  assert.ok(a.percentiles[20][0] < a.percentiles[20][4]);
  const c = simulate(p, { years: 20, paths: 400, seed: 7 });
  assert.notDeepEqual(a.percentiles, c.percentiles);
  assert.equal(PERCENTILES.length, 5);
});

test('average simulated growth is close to the expected return', () => {
  const p = planWith([holding({ balance: 1000000, expenseRatio: 0 })]);
  const sim = simulate(p, { years: 10, paths: 4000 });
  const avg = sim.byYear[10].reduce((s, v) => s + v, 0) / 4000;
  const expected = 1000000 * 1.07 ** 10;
  assert.ok(Math.abs(avg / expected - 1) < 0.05, `avg ${avg} expected ${expected}`);
});

test('higher expense ratio lowers the result by about the expected amount', () => {
  const lo = flat(planWith([holding({ balance: 1000000, expenseRatio: 0 })]));
  const hi = flat(planWith([holding({ balance: 1000000, expenseRatio: 1 })]));
  const a = steadyPath(lo, { years: 20 });
  const b = steadyPath(hi, { years: 20 });
  assert.ok(b.byYear[20] < a.byYear[20]);
  assert.ok(Math.abs(b.byYear[20] / a.byYear[20] - 0.99 ** 20) < 1e-9);
  assert.ok(b.fees > 0 && a.fees === 0);
});

test('money market holdings grow at their own yield with no randomness and no fee tally', () => {
  const p = planWith([holding({ kind: 'mm', balance: 1000000, yieldPct: 4, expenseRatio: 0.5 })]);
  const sim = simulate(p, { years: 5, paths: 30 });
  const expected = 1000000 * 1.04 ** 5;
  for (const v of sim.percentiles[5]) assert.ok(Math.abs(v - expected) < 1);
  assert.equal(steadyPath(p, { years: 5 }).fees, 0);
});

test('irregular monthly contributions follow the calendar from the start month', () => {
  const contrib = Array(12).fill(0); contrib[0] = 120000; // January only
  const p = flat(planWith([holding({ balance: 0, expenseRatio: 0, contrib })]));
  p.assumptions.stockMu = 0;
  assert.equal(Math.round(steadyPath(p, { years: 1, startMonth: 0 }).contributed), 120000);
  assert.equal(Math.round(steadyPath(p, { years: 1, startMonth: 5 }).contributed), 120000); // January still falls inside any 12 months
  assert.equal(Math.round(steadyPath(p, { years: 2, startMonth: 5 }).byYear[2]), 240000);
});

test('contributions rise by the account yearly increase', () => {
  const p = flat(planWith([holding({ expenseRatio: 0, contrib: Array(12).fill(10000) })]));
  p.assumptions.stockMu = 0;
  p.accounts[0].growthPct = 10;
  const s = steadyPath(p, { years: 2 });
  assert.equal(Math.round(s.contributed), 120000 + 132000);
});

test('what-if extra monthly amount adds to the result', () => {
  const p = flat(planWith([holding({ balance: 100000 })]));
  assert.ok(steadyPath(p, { years: 10, extraMonthly: 50000 }).byYear[10] > steadyPath(p, { years: 10 }).byYear[10]);
});

test('goal chance: certain when far below, impossible when far above, and income goals use the withdrawal rate', () => {
  const p = flat(planWith([holding({ balance: 10000000, expenseRatio: 0 })]));
  const age = 35;
  p.retireAge = 45;
  p.goal = { type: 'amount', amount: 1000000, income: 0 };
  assert.equal(goalOutcome(simulate(p, { years: 10, paths: 20 }), p, age).chance, 1);
  p.goal.amount = 100000000000;
  const out = goalOutcome(simulate(p, { years: 10, paths: 20 }), p, age);
  assert.equal(out.chance, 0);
  assert.equal(out.reachAge, null);
  p.goal = { type: 'income', amount: 0, income: 4000000 };
  p.withdrawalPct = 4;
  assert.equal(goalTarget(p), 100000000);
});

test('inflation: today\'s dollars divide by the compounded rate', () => {
  assert.ok(Math.abs(toToday(110250, 2, 5) - 100000) < 1e-6);
});

test('project: asks for sensible inputs and reports a result', () => {
  const p = planWith([holding({ balance: 1000000, contrib: Array(12).fill(10000) })]);
  assert.deepEqual({ ok: false, reason: 'retire-before-now' }, project(p, { age: 70, paths: 10 }));
  assert.deepEqual({ ok: false, reason: 'no-accounts' }, project(defaultPlan(NOW), { age: 35, paths: 10 }));
  const r = project(p, { age: 35, paths: 100 });
  assert.equal(r.ok, true);
  assert.equal(r.years, 30);
  assert.equal(r.sim.percentiles.length, 31);
  assert.ok(r.goal.chance >= 0 && r.goal.chance <= 1);
});

test('plan helpers: totals, allocation, per-year contributions', () => {
  const p = planWith([
    holding({ balance: 600000, contrib: Array(12).fill(1000) }),
    holding({ kind: 'bond', balance: 300000 }),
    holding({ kind: 'mm', balance: 100000, contrib: [5000, ...Array(11).fill(0)] }),
  ]);
  assert.equal(planBalance(p), 1000000);
  assert.equal(planYearly(p), 17000);
  assert.equal(accountYearly(p.accounts[0]), 17000);
  const a = allocation(p.accounts[0]);
  assert.deepEqual([a.stock, a.bond, a.cash], [0.6, 0.3, 0.1]);
  assert.deepEqual(allocation({ holdings: [] }), { stock: 0, bond: 0, cash: 0 });
});

test('normalizePlan: rejects junk, clamps numbers, keeps good data, never throws', () => {
  assert.deepEqual(normalizePlan(null, NOW), defaultPlan(NOW));
  assert.deepEqual(normalizePlan('x', NOW), defaultPlan(NOW));
  const good = planWith([holding({ balance: 12345, contrib: Array(12).fill(100) })]);
  assert.deepEqual(normalizePlan(JSON.parse(JSON.stringify(good)), NOW), good);
  const bad = normalizePlan({
    birthYear: 'abc', retireAge: 5000, inflationPct: -4, goal: { type: '<img>', amount: 'x' },
    assumptions: { stockSd: 9999, corr: 7 },
    accounts: [{ id: 5, name: '<script>', type: 'nope', asOf: '<b>', growthPct: 1e9, holdings: [{ kind: 'evil', balance: -5, contrib: ['a', 1.6, null], expenseRatio: 99 }] }, null],
  }, NOW);
  assert.equal(bad.retireAge, 90);
  assert.equal(bad.inflationPct, 0);
  assert.equal(bad.goal.type, 'amount');
  assert.equal(bad.assumptions.stockSd, 60);
  assert.equal(bad.assumptions.corr, 1);
  assert.equal(bad.accounts[0].type, 'Other');
  assert.equal(bad.accounts[0].asOf, '');
  assert.equal(bad.accounts[0].growthPct, 30);
  const h = bad.accounts[0].holdings[0];
  assert.equal(h.kind, 'stock');
  assert.equal(h.balance, 0);
  assert.equal(h.expenseRatio, 5);
  assert.deepEqual(h.contrib.slice(0, 3), [0, 2, 0]);
  assert.equal(h.contrib.length, 12);
  assert.equal(bad.accounts.length, 2);
});

test('mulberry32 is deterministic and in [0, 1)', () => {
  const a = mulberry32(5); const b = mulberry32(5);
  for (let i = 0; i < 100; i++) { const v = a(); assert.equal(v, b()); assert.ok(v >= 0 && v < 1); }
});

test('Plan screens carry the not-financial-advice note and use no inline styles (the CSP forbids them)', () => {
  const src = readFileSync(new URL('../js/plan-view.js', import.meta.url), 'utf8');
  assert.match(src, /Estimates, not financial advice/);
  assert.ok((src.match(/\$\{DISCLAIMER\}/g) ?? []).length >= 3); // accounts, projection results, assumptions, progress
  assert.doesNotMatch(src, /\sstyle=/);
});
