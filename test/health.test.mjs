import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlan, newHolding, normalizePlan, newHealth } from '../js/plan.js';
import { healthCostToday, healthNominal, healthSummary, ltcStress, standardMedicarePremium } from '../js/health.js';
import { lifecycle, retirementSummary } from '../js/retirement.js';

const NOW = new Date(2026, 11, 14);
const YEAR = 2026;
const cash = (bal) => ({ ...newHolding('cash'), id: 'c', name: 'Cash', yieldPct: 0, expenseRatio: 0, balance: bal });
const acct = (bal) => ({ id: 'a', name: 'a', type: 'Taxable brokerage', asOf: '', growthPct: 0, costBasis: null, holdings: [cash(bal)] });
// age 35 now, retire at 60, plan to 70, no general inflation, no spending: only healthcare is paid.
function planWith(healthOver = {}, over = {}) {
  const p = Object.assign(defaultPlan(NOW), { accounts: [acct(1e9)], inflationPct: 0, retireAge: 60, birthYear: 1991 }, over);
  p.retirement = { spending: 0, endAge: 70 };
  p.health = { ...newHealth(), enabled: true, inflationPct: 0, ...healthOver };
  return p;
}

test('old plans load with healthcare off, and bad healthcare values are cleaned', () => {
  const n = normalizePlan({ v: 5, accounts: [] }, NOW);
  assert.equal(n.v, 6);
  assert.equal(n.health.enabled, false);
  assert.deepEqual(n.health.premiums, [{ year: 2026, partB: 20290, partD: 3899 }]);
  assert.equal(n.health.inflationPct, 5);
  const bad = normalizePlan({ health: { enabled: 'yes', workingCost: -5, gap: { premium: 'x', oop: 1e99 }, medicare: { premiumOverride: '', supplement: 'q' },
    inflationPct: 99, ltc: { enabled: true, startAge: 5, years: 500, cost: 'z' }, premiums: [{ year: 2027, partB: 1 }, { year: 2027, partB: 2 }, { year: 'no' }, ...Array(60).fill({ year: 2030 })] } }, NOW);
  assert.equal(bad.health.enabled, false); // only literal true turns it on
  assert.equal(bad.health.workingCost, 0);
  assert.equal(bad.health.gap.premium, 0);
  assert.ok(bad.health.gap.oop < 1e13);
  assert.equal(bad.health.medicare.premiumOverride, null);
  assert.equal(bad.health.inflationPct, 15);
  assert.equal(bad.health.ltc.startAge, 40);
  assert.equal(bad.health.ltc.years, 20);
  assert.deepEqual(bad.health.premiums.map((r) => r.year), [2027, 2030]); // duplicates and junk dropped
  assert.deepEqual(normalizePlan(JSON.parse(JSON.stringify(bad)), NOW).health, bad.health); // survives a backup round trip
});

test('the pre-65 gap applies from retirement until Medicare, which starts at 65', () => {
  const p = planWith({ gap: { premium: 1000000, oop: 200000 }, medicare: { supplement: 100000, oop: 50000, premiumOverride: 0 } });
  assert.equal(healthCostToday(p, 59, YEAR).total, 0); // still working
  assert.equal(healthCostToday(p, 60, YEAR).gap, 1200000);
  assert.equal(healthCostToday(p, 64, YEAR).total, 1200000);
  assert.equal(healthCostToday(p, 65, YEAR).gap, 0);
  assert.equal(healthCostToday(p, 65, YEAR).total, 150000);
  const off = planWith(); off.health.enabled = false;
  assert.equal(healthCostToday(off, 62, YEAR).total, 0);
  // retiring at 67 has no gap at all
  const late = planWith({}, { retireAge: 67 });
  assert.equal(healthCostToday(late, 67, YEAR).gap, 0);
  assert.equal(healthSummary(late, 35, YEAR).gapYears, 0);
  assert.equal(healthSummary(p, 35, YEAR).gapYears, 5);
});

test('Medicare uses the dated premium table unless overridden', () => {
  const p = planWith({ medicare: { supplement: 0, oop: 0, premiumOverride: null } });
  assert.equal(standardMedicarePremium(p, 2026), 12 * (20290 + 3899));
  p.health.premiums.push({ year: 2028, partB: 30000, partD: 4000 });
  assert.equal(standardMedicarePremium(p, 2027), 12 * (20290 + 3899)); // latest earlier row
  assert.equal(standardMedicarePremium(p, 2029), 12 * 34000);
  assert.equal(healthCostToday(p, 66, 2029).medicare, 12 * 34000);
  p.health.medicare.premiumOverride = 500000; // an income-based surcharge, for example
  assert.equal(healthCostToday(p, 66, 2029).medicare, 500000);
});

test('healthcare grows at its own inflation rate, separate from general inflation', () => {
  const p = planWith({ inflationPct: 5, gap: { premium: 1000000, oop: 0 } }, { inflationPct: 2 });
  assert.ok(Math.abs(healthNominal(p, 35, 60, YEAR) - 1000000 * 1.05 ** 25) < 1);
  // in today's dollars the summary removes general inflation only, so healthcare inflation above it shows
  const s = healthSummary(p, 35, YEAR);
  assert.ok(Math.abs(s.atRetire - (1000000 * 1.05 ** 25) / 1.02 ** 25) < 1);
  assert.ok(s.atRetire > 1000000);
  const flat = planWith({ inflationPct: 2, gap: { premium: 1000000, oop: 0 } }, { inflationPct: 2 });
  assert.ok(Math.abs(healthSummary(flat, 35, YEAR).atRetire - 1000000) < 1);
});

test('the simulation pays healthcare on top of spending from retirement on', () => {
  const p = planWith({ gap: { premium: 1200000, oop: 0 }, medicare: { supplement: 0, oop: 0, premiumOverride: 0 } });
  const sim = lifecycle(p, { age: 35, year: YEAR });
  assert.ok(sim.ok);
  const at = (y) => sim.percentiles[y][2];
  assert.equal(at(25), 1e9); // retire at 60: nothing paid before
  // five gap years (60-64) at $12,000 a year, then nothing: Medicare costs are zero here
  assert.ok(Math.abs(at(30) - (1e9 - 5 * 1200000)) < 1, `${at(30)}`);
  assert.ok(Math.abs(at(35) - at(30)) < 1);
  // healthcare off gives the old numbers
  const off = lifecycle({ ...p, health: { ...p.health, enabled: false } }, { age: 35, year: YEAR });
  assert.equal(off.percentiles[35][2], 1e9);
  // spending and healthcare add
  const both = lifecycle({ ...p, retirement: { spending: 2400000, endAge: 70 } }, { age: 35, year: YEAR });
  assert.ok(Math.abs(both.percentiles[26][2] - (1e9 - 2400000 - 1200000)) < 1);
});

test('too little money for healthcare runs out, and an expensive gap lowers the chance', () => {
  const p = planWith({ gap: { premium: 5000000, oop: 0 } });
  p.accounts = [acct(10000000)]; // $100,000 covers two gap years
  const sim = lifecycle(p, { age: 35, year: YEAR });
  assert.equal(sim.success, 0);
  assert.equal(Math.round(sim.depletedAge[0]), 62);
});

test('long-term care is a scenario: premium until care starts, then years of care cost', () => {
  const p = planWith({ medicare: { supplement: 0, oop: 0, premiumOverride: 0 }, gap: { premium: 0, oop: 0 },
    ltc: { enabled: true, startAge: 66, years: 2, cost: 9000000, premium: 300000 } });
  assert.equal(healthCostToday(p, 62, YEAR).ltcPremium, 300000);
  assert.equal(healthCostToday(p, 66, YEAR).ltc, 9000000);
  assert.equal(healthCostToday(p, 67, YEAR).ltc, 9000000);
  assert.equal(healthCostToday(p, 68, YEAR).total, 0);
  assert.equal(healthCostToday(p, 66, YEAR).ltcPremium, 0);
  const sim = lifecycle(p, { age: 35, year: YEAR });
  const paid = 6 * 300000 + 2 * 9000000; // premiums at 60-65, care at 66 and 67
  assert.ok(Math.abs(sim.percentiles[sim.years][2] - (1e9 - paid)) < 1);
});

test('the care stress view compares the chance with and without care', () => {
  const p = planWith({ gap: { premium: 0, oop: 0 }, medicare: { supplement: 0, oop: 0, premiumOverride: 0 },
    ltc: { enabled: true, startAge: 66, years: 3, cost: 4000000, premium: 0 } });
  p.accounts = [acct(10000000)]; // $100,000: enough with no care, not with $120,000 of care
  const stress = ltcStress(p, (pl) => lifecycle(pl, { age: 35, year: YEAR }));
  assert.equal(stress.chanceWithout, 1);
  assert.equal(stress.chanceWith, 0);
  const off = planWith({ ltc: { enabled: false, startAge: 80, years: 3, cost: 1, premium: 0 } });
  assert.equal(ltcStress(off, (pl) => lifecycle(pl, { age: 35, year: YEAR })), null);
});

test('the summary adds healthcare to what the investments must pay', () => {
  const p = planWith({ gap: { premium: 1000000, oop: 0 } });
  p.retirement = { spending: 3000000, endAge: 70 };
  const sim = lifecycle(p, { age: 35, year: YEAR });
  const s = retirementSummary(p, sim, 35, YEAR);
  assert.equal(s.fromPortfolio, 4000000);
  assert.equal(s.health.gapYears, 5);
  const off = retirementSummary({ ...p, health: { ...p.health, enabled: false } }, sim, 35, YEAR);
  assert.equal(off.fromPortfolio, 3000000);
  assert.equal(off.health, null);
});

test('a v5 plan with housing keeps it and gains healthcare (off), and housing and healthcare add together', () => {
  const n = normalizePlan({ v: 5, accounts: [], housing: { type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 } }, NOW);
  assert.equal(n.v, 6);
  assert.equal(n.housing.type, 'rent');
  assert.equal(n.health.enabled, false);
  const p = planWith({ gap: { premium: 1200000, oop: 0 }, medicare: { supplement: 0, oop: 0, premiumOverride: 0 } });
  p.housing = { ...p.housing, type: 'rent', rentMonthly: 100000, rentGrowthPct: 0 };
  const sim = lifecycle(p, { age: 35, year: YEAR });
  // first retirement year (age 60): $12,000 rent + $12,000 healthcare
  assert.ok(Math.abs(sim.percentiles[26][2] - (1e9 - 2400000)) < 1, `${sim.percentiles[26][2]}`);
});
