import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fullRetirementMonths, claimFactor, creditCheck, monthlyBenefit, breakEvenAge, compareClaimAges, incomeEntry, ageLabel } from '../js/social-security.js';
import { normalizePlan, defaultPlan } from '../js/plan.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('full retirement age by birth year', () => {
  assert.equal(fullRetirementMonths(1937), 65 * 12);
  assert.equal(fullRetirementMonths(1938), 65 * 12 + 2);
  assert.equal(fullRetirementMonths(1943), 66 * 12);
  assert.equal(fullRetirementMonths(1954), 66 * 12);
  assert.equal(fullRetirementMonths(1955), 66 * 12 + 2);
  assert.equal(fullRetirementMonths(1959), 66 * 12 + 10);
  assert.equal(fullRetirementMonths(1960), 67 * 12);
  assert.equal(fullRetirementMonths(1990), 67 * 12);
  assert.equal(fullRetirementMonths(NaN), 67 * 12);
  assert.equal(ageLabel(66 * 12 + 2), '66 and 2 months');
  assert.equal(ageLabel(67 * 12), '67');
});

test('claim factors: early reduction, none at full age, delayed credits capped at 70', () => {
  close(claimFactor(1990, 67 * 12), 1);
  close(claimFactor(1990, 62 * 12), 0.7); // 60 months early: 36 * 5/9% + 24 * 5/12% = 30%
  close(claimFactor(1990, 66 * 12), 1 - 12 * 5 / 900);
  close(claimFactor(1990, 70 * 12), 1.24);
  close(claimFactor(1990, 80 * 12), 1.24); // capped at 70
  close(claimFactor(1990, 50 * 12), 0.7); // floored at 62
  close(claimFactor(1955, 62 * 12), 1 - (36 * 5 / 900 + 14 * 5 / 1200)); // FRA 66 and 2, so 50 months early
  close(claimFactor(1943, 70 * 12), 1.32);
});

test('credits: 4 a year, 40 needed, never negative', () => {
  assert.deepEqual(creditCheck(10, 0), { have: 40, total: 40, eligible: true, yearsStillNeeded: 0, shortfallYears: 0 });
  const r = creditCheck(6, 2);
  assert.equal(r.total, 32); assert.equal(r.eligible, false); assert.equal(r.yearsStillNeeded, 4); assert.equal(r.shortfallYears, 2);
  assert.equal(creditCheck(4, 6).eligible, true);
  assert.equal(creditCheck(30, 0).have, 40);
  assert.equal(creditCheck(-3, 'x').total, 0);
  assert.equal(creditCheck(9.9, 0).have, 36);
});

test('monthly benefit scales from the estimate and a cut lowers it', () => {
  assert.equal(monthlyBenefit(200000, 1990, 67 * 12), 200000);
  assert.equal(monthlyBenefit(200000, 1990, 62 * 12), 140000);
  assert.equal(monthlyBenefit(200000, 1990, 70 * 12), 248000);
  assert.equal(monthlyBenefit(200000, 1990, 67 * 12, 20), 160000);
  assert.equal(monthlyBenefit(200000, 1990, 67 * 12, 500), 0);
  assert.equal(monthlyBenefit(-5, 1990, 67 * 12), 0);
});

test('break-even age', () => {
  // 62 vs 67: 1400 from 62 equals 2000 from 67 at 944 months, age 78.7
  assert.equal(breakEvenAge(62 * 12, 1400, 67 * 12, 2000), 78.7);
  assert.equal(breakEvenAge(67 * 12, 2000, 62 * 12, 1400), null);
  assert.equal(breakEvenAge(62 * 12, 1400, 67 * 12, 1400), null);
  const c = compareClaimAges(200000, 1990);
  assert.deepEqual(c.rows.map((r) => r.monthly), [140000, 200000, 248000]);
  assert.equal(c.breakEven.fraVs62, 78.7);
  assert.equal(c.breakEven.seventyVsFra, 82.5);
});

test('plan income entry survives normalizePlan', () => {
  const e = incomeEntry(200000, 1990, 67 * 12 + 0, 0);
  assert.deepEqual(e, { name: 'Social Security', amount: 2400000, startAge: 67, cola: true });
  assert.equal(incomeEntry(200000, 1955, 66 * 12 + 2).startAge, 67); // whole years, rounded up
  const p = normalizePlan({ ...defaultPlan(new Date(2026, 11, 16)), income: [{ id: 'x', ...e }] });
  assert.equal(p.v, defaultPlan(new Date(2026, 11, 16)).v); // no plan data version change
  assert.deepEqual({ ...p.income[0], id: undefined }, { id: undefined, ...e });
});

test('helper makes no network calls and the app lists it for offline use', () => {
  const src = readFileSync(new URL('../js/social-security.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /https?:\/\/|fetch\(/);
  assert.match(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), /social-security\.js/);
});
