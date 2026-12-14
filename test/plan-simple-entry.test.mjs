import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { newHolding, newAccount, normalizePlan, defaultPlan, holdingYearly, DEFAULT_YIELD } from '../js/plan.js';
import { project } from '../js/projection.js';

const NOW = new Date(2026, 11, 14);

test('a new holding starts with zero contributions and a sensible yield', () => {
  const h = newHolding('stock');
  assert.equal(holdingYearly(h), 0);
  assert.deepEqual(h.contrib, Array(12).fill(0));
  assert.equal(h.yieldPct, DEFAULT_YIELD.stock);
  assert.ok(h.yieldPct >= 1 && h.yieldPct <= 1.5);
  assert.equal(newHolding('mm').yieldPct, 4);
  assert.equal(newHolding('cash').yieldPct, 0);
});

test('old saved plans load unchanged, and missing contributions or yield become zero', () => {
  const old = { v: 3, accounts: [{ id: 'a', name: 'Old', type: 'Taxable brokerage', holdings: [
    { id: 'h1', name: 'Fund', kind: 'stock', balance: 500000, expenseRatio: 0.04, yieldPct: 2.2, contrib: [10000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    { id: 'h2', name: 'Bare', kind: 'stock', balance: 100000 },
  ] }] };
  const p = normalizePlan(old);
  const [a, b] = p.accounts[0].holdings;
  assert.equal(a.yieldPct, 2.2);
  assert.equal(a.contrib[0], 10000);
  assert.equal(b.yieldPct, 0);
  assert.equal(holdingYearly(b), 0);
});

test('a brokerage with only balance and expense ratio still projects', () => {
  const acct = { ...newAccount(), id: 'a', name: 'Brokerage', holdings: [{ ...newHolding('stock'), id: 'h', name: 'VTI', balance: 10000000, expenseRatio: 0.03 }] };
  const plan = Object.assign(defaultPlan(NOW), { accounts: [acct] });
  const r = project(plan, { age: 40, startMonth: 0, extraMonthly: 0, afterTax: false });
  assert.equal(r.steady.contributed, 0);
  assert.ok(r.steady.byYear.at(-1) > 10000000);
});

test('yield is optional for fund holdings and explained, with no network use', () => {
  const src = readFileSync(new URL('../js/plan-view.js', import.meta.url), 'utf8');
  assert.match(src, /Advanced: dividend yield/);
  assert.match(src, /Monthly contributions \(optional\)/);
  assert.match(src, /1 to 1\.5 percent/);
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|WebSocket/);
});
