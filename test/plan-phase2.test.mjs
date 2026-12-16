import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {
  defaultPlan, newHolding, normalizePlan, DEFAULT_LIMITS, recordBalance, historyTotals, baselineAt, progressStatus,
  applyWhatIf, stockShare, limitChecks, limitsFor, planYearly, TAX_BUCKET,
} from '../js/plan.js';
import { simulate, steadyPath, project, makeBaseline, afterTaxValue } from '../js/projection.js';

const NOW = new Date(2026, 11, 14);
const holding = (over = {}) => ({ ...newHolding('stock'), id: 'h', name: 'Fund', expenseRatio: 0, ...over });
const acct = (type, holdings, over = {}) => ({ id: type, name: type, type, asOf: '', growthPct: 0, costBasis: null, holdings, ...over });
const planWith = (accounts, over = {}) => Object.assign(defaultPlan(NOW), { accounts }, over);
const flat = (p) => { p.assumptions.stockSd = 0; p.assumptions.bondSd = 0; return p; };

test('after tax: Roth counts in full, Traditional loses the retirement rate, taxable loses tax on gains only', () => {
  const tax = { retireRatePct: 20, capGainsPct: 15, dragPct: 0 };
  assert.equal(afterTaxValue('free', 1000, 0, tax), 1000);
  assert.equal(afterTaxValue('pretax', 1000, 0, tax), 800);
  assert.equal(afterTaxValue('taxable', 1000, 400, tax), 1000 - 600 * 0.15);
  assert.equal(afterTaxValue('taxable', 300, 400, tax), 300); // a loss is not taxed
  assert.equal(TAX_BUCKET['Roth 401(k)'], 'free');
  assert.equal(TAX_BUCKET['401(k)'], 'pretax');
});

test('after-tax simulation equals the closed form for Roth and Traditional with no volatility', () => {
  const mk = (type) => flat(planWith([acct(type, [holding({ balance: 1000000 })])]));
  const roth = simulate(mk('Roth IRA'), { years: 10, paths: 20, afterTax: true });
  const trad = simulate(mk('Traditional IRA'), { years: 10, paths: 20, afterTax: true });
  const pre = simulate(mk('Traditional IRA'), { years: 10, paths: 20 });
  assert.ok(Math.abs(trad.percentiles[10][2] - roth.percentiles[10][2] * 0.85) < 1);
  assert.ok(Math.abs(pre.percentiles[10][2] - roth.percentiles[10][2]) < 1);
  assert.ok(Math.abs(trad.start - 850000) < 1e-6);
});

test('taxable after-tax view: cost basis counts contributions, and the tax drag lowers growth', () => {
  const p = flat(planWith([acct('Taxable brokerage', [holding({ balance: 1000000, contrib: Array(12).fill(10000) })], { costBasis: 800000 })]));
  p.tax.dragPct = 0;
  const sim = simulate(p, { years: 5, paths: 10, afterTax: true });
  const steady = steadyPath(p, { years: 5 }).byYear[5];
  const basis = 800000 + 10000 * 60;
  assert.ok(Math.abs(sim.percentiles[5][2] - (steady - (steady - basis) * 0.15)) < 1);
  p.tax.dragPct = 1;
  assert.ok(simulate(p, { years: 5, paths: 10, afterTax: true }).percentiles[5][2] < sim.percentiles[5][2]);
});

test('bucket medians are reported per account type group', () => {
  const p = flat(planWith([acct('Roth IRA', [holding({ balance: 500000 })]), acct('401(k)', [holding({ balance: 500000 })])]));
  const s = simulate(p, { years: 5, paths: 10 });
  assert.deepEqual(Object.keys(s.bucketMedians).sort(), ['free', 'pretax']);
  assert.ok(s.bucketMedians.pretax.after < s.bucketMedians.pretax.before);
  assert.equal(s.bucketMedians.free.after, s.bucketMedians.free.before);
});

test('balance history: one entry per account per date, newest wins, totals use the latest balance per account', () => {
  let h = [];
  h = recordBalance(h, 'a', '2026-01-01', 100);
  h = recordBalance(h, 'b', '2026-02-01', 50);
  h = recordBalance(h, 'a', '2026-03-01', 130);
  h = recordBalance(h, 'a', '2026-03-01', 140);
  assert.equal(h.length, 3);
  const p = planWith([acct('Roth IRA', [], { id: 'a' }), acct('401(k)', [], { id: 'b' })], { history: h });
  assert.deepEqual(historyTotals(p), [
    { date: '2026-01-01', total: 100 }, { date: '2026-02-01', total: 150 }, { date: '2026-03-01', total: 190 }]);
  p.accounts = [p.accounts[0]]; // a deleted account no longer counts
  assert.deepEqual(historyTotals(p).map((t) => t.total), [100, 140]);
});

test('baseline: saved from the projection, interpolated by date, and compared with a status', () => {
  const p = planWith([acct('Roth IRA', [holding({ balance: 1000000, contrib: Array(12).fill(20000) })])]);
  const b = makeBaseline(p, NOW, { paths: 200 });
  assert.equal(b.date, '2026-12-14');
  assert.equal(b.rows.length, p.retireAge - 35 + 1);
  assert.equal(b.start, 1000000);
  assert.deepEqual(baselineAt(b, '2026-12-14'), b.rows[0]);
  const mid = baselineAt(b, '2027-06-14');
  assert.ok(mid[2] > b.rows[0][2] && mid[2] < b.rows[1][2]);
  assert.equal(baselineAt(b, '2026-01-01'), null);
  assert.equal(baselineAt(b, '2200-01-01'), null);
  const [p10, p25, med, p75, p90] = baselineAt(b, '2028-12-14');
  assert.equal(progressStatus(b, '2028-12-14', p10 - 1).level, 'well-behind');
  assert.equal(progressStatus(b, '2028-12-14', (p10 + p25) / 2).level, 'behind');
  assert.equal(progressStatus(b, '2028-12-14', med).level, 'on-track');
  assert.equal(progressStatus(b, '2028-12-14', (p75 + p90) / 2).level, 'ahead');
  assert.equal(progressStatus(b, '2028-12-14', p90 + 1).level, 'well-ahead');
  assert.equal(makeBaseline(defaultPlan(NOW), NOW), null);
});

test('what-if: changes a copy and leaves the plan alone', () => {
  const p = planWith([acct('Roth IRA', [holding({ balance: 800000, contrib: Array(12).fill(10000) }), holding({ kind: 'bond', balance: 200000 })])]);
  const before = JSON.stringify(p);
  assert.equal(stockShare(p), 80);
  const w = applyWhatIf(p, { stockPct: 50, retireAge: 70, extraMonthly: 20000, stockMuDelta: -1 });
  assert.equal(JSON.stringify(p), before);
  assert.equal(w.retireAge, 70);
  assert.equal(w.assumptions.stockMu, 6);
  const main = w.accounts[0];
  const bal = main.holdings.reduce((s, h) => s + h.balance, 0);
  assert.equal(bal, 1000000);
  assert.equal(main.holdings.find((h) => h.kind === 'stock').balance, 500000);
  assert.equal(main.holdings.reduce((s, h) => s + h.contrib[0], 0), 10000); // contributions re-split, not changed
  assert.equal(planYearly(w) - planYearly(p), 20000 * 12);
});

test('what-if: saving more or retiring later raises the typical result; more stocks has a higher median', () => {
  const p = planWith([acct('Roth IRA', [holding({ balance: 500000, contrib: Array(12).fill(10000) }), holding({ kind: 'bond', balance: 500000 })])]);
  const base = project(p, { age: 35, paths: 300 });
  const more = project(applyWhatIf(p, { extraMonthly: 20000 }), { age: 35, paths: 300 });
  const later = project(applyWhatIf(p, { retireAge: 70 }), { age: 35, paths: 300 });
  const stocky = project(applyWhatIf(p, { stockPct: 100 }), { age: 35, paths: 300 });
  const med = (r) => r.sim.percentiles[r.years][2];
  assert.ok(med(more) > med(base) && med(later) > med(base) && med(stocky) > med(base));
  assert.ok(more.goal.chance >= base.goal.chance);
});

test('contribution limits: IRA shared across Roth and Traditional, 401(k) own deferrals, catch-ups by age', () => {
  const p = planWith([
    acct('Roth IRA', [holding({ contrib: Array(12).fill(40000) })]), // $4,800 a year
    acct('Traditional IRA', [holding({ contrib: Array(12).fill(30000) })]), // $3,600 a year, together $8,400
    acct('401(k)', [holding({ contrib: Array(12).fill(200000) })]), // $24,000 a year
  ], { birthYear: 1990 });
  const get = (kind, year) => limitChecks(p, NOW).find((c) => c.kind === kind && c.year === year);
  assert.equal(get('ira', 2026).planned, 840000);
  assert.equal(get('ira', 2026).limit, 750000);
  assert.equal(get('ira', 2026).over, true);
  assert.equal(get('401k', 2026).limit, 2450000);
  assert.equal(get('401k', 2026).over, false);
  assert.equal(get('401k', 2027).limit, 2550000);
  p.birthYear = 1975; // 51 in 2026, 52 in 2027
  assert.equal(get('ira', 2026).limit, 750000 + 110000);
  assert.equal(get('ira', 2026).over, false);
  assert.equal(get('401k', 2026).limit, 2450000 + 800000);
  p.birthYear = 1965; // 61 in 2026
  assert.equal(get('401k', 2026).limit, 2450000 + 1125000);
  p.birthYear = 1962; // 64 in 2026, back to the ordinary catch-up
  assert.equal(get('401k', 2026).limit, 2450000 + 800000);
});

test('contribution limits: no checks without IRA or 401(k) accounts, stand-in year flagged, table editable', () => {
  assert.deepEqual(limitChecks(planWith([acct('Taxable brokerage', [holding({ contrib: Array(12).fill(1e6) })])]), NOW), []);
  const p = planWith([acct('Roth IRA', [holding({ contrib: Array(12).fill(10000) })])]);
  assert.equal(limitsFor(p, 2030).standIn, true);
  assert.equal(limitsFor(p, 2030).year, 2027);
  assert.equal(limitsFor(p, 2026).standIn, false);
  p.limits = [];
  assert.equal(limitChecks(p, NOW)[0].limit, null);
  assert.equal(limitsFor(p, 2026), null);
});

test('normalizePlan keeps phase 2 data and sanitizes it; old v1 plans still load', () => {
  const p = planWith([acct('Roth 401(k)', [holding({ balance: 1 })], { id: 'a', costBasis: 5000 })], {
    tax: { retireRatePct: 22, capGainsPct: 0, dragPct: 0.5 },
    history: [{ acct: 'a', date: '2026-01-01', balance: 100 }],
    baseline: { date: '2026-12-14', age: 35, start: 100, rows: [[1, 2, 3, 4, 5], [2, 3, 4, 5, 6]] },
  });
  assert.deepEqual(normalizePlan(JSON.parse(JSON.stringify(p)), NOW), p);
  const v1 = { v: 1, birthYear: 1990, retireAge: 65, accounts: [{ id: 'a', name: 'x', type: 'Roth IRA', holdings: [] }] };
  const n = normalizePlan(v1, NOW);
  assert.equal(n.v, 3);
  assert.deepEqual(n.tax, defaultPlan(NOW).tax);
  assert.deepEqual(n.limits, DEFAULT_LIMITS);
  assert.deepEqual(n.history, []);
  assert.equal(n.baseline, null);
  assert.equal(n.accounts[0].costBasis, null);
});

test('normalizePlan: hostile phase 2 input is clamped or dropped, never throws', () => {
  const n = normalizePlan({
    tax: { retireRatePct: 'x', capGainsPct: 999, dragPct: -3 },
    limits: [{ year: '<b>' }, { year: 2026, ira: -5, k401: 1e99 }, { year: 2026, ira: 1 }, null, 7],
    history: [{ acct: 5, date: '2026-01-01', balance: 1 }, { acct: 'a', date: '<img>', balance: 1 }, { acct: 'a', date: '2026-02-01', balance: -9 }, 'x'],
    baseline: { date: '<script>', rows: [[1]] },
    accounts: [{ id: 'a', costBasis: -4, holdings: [] }],
  }, NOW);
  assert.equal(n.tax.retireRatePct, 15);
  assert.equal(n.tax.capGainsPct, 60);
  assert.equal(n.tax.dragPct, 0);
  assert.equal(n.limits.length, 1);
  assert.equal(n.limits[0].ira, 0);
  assert.equal(n.limits[0].k401, 100000000);
  assert.deepEqual(n.history, [{ acct: 'a', date: '2026-02-01', balance: 0 }]);
  assert.equal(n.baseline, null);
  assert.equal(n.accounts[0].costBasis, 0);
  const b = normalizePlan({ baseline: { date: '2026-12-14', age: 30, start: 5, rows: [[9, 1, 5, 3, 7]] } }, NOW).baseline;
  assert.deepEqual(b.rows[0], [1, 3, 5, 7, 9]); // percentiles are put back in order
});

test('default contribution limits match the IRS announcements (verify each year)', () => {
  const y26 = DEFAULT_LIMITS.find((l) => l.year === 2026);
  const y27 = DEFAULT_LIMITS.find((l) => l.year === 2027);
  assert.deepEqual([y26.ira, y26.k401, y26.k401Catch50, y26.k401Catch6063, y26.iraCatch50], [750000, 2450000, 800000, 1125000, 110000]);
  assert.deepEqual([y27.ira, y27.k401, y27.k401Catch50, y27.k401Catch6063, y27.iraCatch50], [750000, 2550000, 850000, 1175000, 110000]);
});

test('phase 2 screens carry the disclaimer and keep to the CSP rules', () => {
  const src = readFileSync(new URL('../js/plan-view.js', import.meta.url), 'utf8');
  assert.ok((src.match(/\$\{DISCLAIMER\}/g) ?? []).length >= 4);
  assert.doesNotMatch(src, /\sstyle=/);
  const charts = readFileSync(new URL('../js/charts.js', import.meta.url), 'utf8');
  assert.doesNotMatch(charts, /\sstyle=/);
});

test('529 account: own bucket, counted in full after tax, loads from a backup, unknown types still become Other', () => {
  assert.equal(TAX_BUCKET['529 education'], 'edu');
  assert.equal(afterTaxValue('edu', 1000, 0, { retireRatePct: 20, capGainsPct: 15, dragPct: 0 }), 1000);
  const p = flat(planWith([acct('529 education', [holding({ balance: 1000000 })])]));
  const r = simulate(p, { years: 5, paths: 10, afterTax: true });
  assert.equal(Object.keys(r.bucketMedians).join(), 'edu');
  assert.equal(normalizePlan(JSON.parse(JSON.stringify(p))).accounts[0].type, '529 education');
  assert.equal(normalizePlan({ accounts: [{ ...acct('Other', [holding()]) }] }).accounts[0].type, 'Other');
});
