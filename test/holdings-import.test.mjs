import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { parseHoldingsText, parseMoney, parseRatio, combineRows, matchHoldings, applyImport, feeSummary } from '../js/holdings-import.js';
import { newHolding, newAccount, defaultPlan, normalizePlan } from '../js/plan.js';

const sample = (f) => readFileSync(new URL(`../samples/${f}`, import.meta.url), 'utf8');
const H = (name, balance, expenseRatio, kind = 'stock') => ({ ...newHolding(kind), id: name, name, balance, expenseRatio });

test('money and ratio parsing', () => {
  assert.equal(parseMoney('$20,000.00'), 2000000);
  assert.equal(parseMoney('(12.50)'), -1250);
  assert.equal(parseMoney('--'), null);
  assert.equal(parseMoney('abc'), null);
  assert.equal(parseRatio('0.015%'), 0.015);
  assert.equal(parseRatio('0.04'), 0.04);
  assert.equal(parseRatio('--'), null);
  assert.equal(parseRatio('9.5'), null);
});

test('parses a positions CSV with preamble, totals and a missing ratio', () => {
  const r = parseHoldingsText(sample('brokerage-positions.csv'));
  assert.equal(r.error, '');
  assert.deepEqual(r.rows.map((x) => [x.ticker, x.value, x.expenseRatio]), [
    ['FXAIX', 2000000, 0.015], ['FTBFX', 400000, 0.45], ['SPAXX', 100000, null],
  ]);
  assert.equal(r.skipped, 1);
});

test('parses a tab separated table pasted from a web page', () => {
  const r = parseHoldingsText('Symbol\tName\tMarket Value\tNet Expense Ratio\nVTI\tTotal Stock Market\t$1,234.56\t0.03%\n');
  assert.deepEqual(r.rows, [{ ticker: 'VTI', name: 'Total Stock Market', value: 123456, expenseRatio: 0.03 }]);
});

test('parses a ticker, ratio list and fills missing ratios', () => {
  const list = parseHoldingsText(sample('expense-ratios.txt'));
  assert.deepEqual(list.rows.map((x) => [x.ticker, x.expenseRatio]), [['VTI', 0.03], ['BND', 0.03]]);
  const st = parseHoldingsText('Symbol,Current Value\nVTI,"$1,000.00"\n');
  const rows = combineRows(st.rows, list.rows);
  assert.equal(rows[0].expenseRatio, 0.03);
  assert.equal(rows.length, 2); // BND stays as a ratio-only row
});

test('rejects unreadable text without throwing', () => {
  assert.ok(parseHoldingsText('').error);
  assert.ok(parseHoldingsText('hello world\nnothing here').error);
  assert.ok(parseHoldingsText('x'.repeat(1_100_000)).error);
});

test('matches by ticker in the holding name or by fund name, previews only real changes', () => {
  const holdings = [H('Fidelity 500 (FXAIX)', 1000000, 0.5), H('Sample Total Bond Fund', 400000, 0.45, 'bond'), H('Other fund', 5, 0.1)];
  const rows = parseHoldingsText(sample('brokerage-positions.csv')).rows;
  const m = matchHoldings(holdings, rows);
  assert.equal(m.changes.length, 1);
  assert.deepEqual(m.changes[0].balance, { from: 1000000, to: 2000000 });
  assert.deepEqual(m.changes[0].expenseRatio, { from: 0.5, to: 0.015 });
  assert.equal(m.unchanged, 1); // the bond fund already matches
  assert.equal(m.unmatched.length, 1); // SPAXX
});

test('applying changes and new holdings leaves the input untouched', () => {
  const holdings = [H('Fund (FXAIX)', 100, 0.5)];
  const rows = parseHoldingsText(sample('brokerage-positions.csv')).rows;
  const m = matchHoldings(holdings, rows);
  const next = applyImport(holdings, m.changes, [m.unmatched[1]], () => 'new1');
  assert.equal(holdings[0].balance, 100);
  assert.equal(next[0].balance, 2000000);
  assert.equal(next[0].expenseRatio, 0.015);
  assert.equal(next[1].name, 'SAMPLE MONEY MARKET (SPAXX)');
  assert.equal(next[1].balance, 100000);
  const plan = normalizePlan({ ...defaultPlan(), accounts: [{ ...newAccount(), id: 'a', name: 'A', holdings: next }] });
  assert.equal(plan.accounts[0].holdings.length, 2);
});

test('weighted average fee ignores money market and cash', () => {
  const plan = { accounts: [{ holdings: [H('a', 300000, 0.1), H('b', 100000, 0.5, 'bond'), H('c', 900000, 0.9, 'mm')] }] };
  const f = feeSummary(plan);
  assert.equal(f.balance, 400000);
  assert.ok(Math.abs(f.avgPct - 0.2) < 1e-9);
  assert.equal(f.yearly, 800); // $8.00 a year in cents
});
