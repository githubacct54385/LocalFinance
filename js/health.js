// Healthcare costs in retirement: the gap between retiring and Medicare at 65, Medicare premiums and
// out-of-pocket costs from 65, and an optional long-term care scenario. Pure functions, no DOM.
//
// ESTIMATES, NOT ADVICE. Costs depend on where you live, your plan, your health and your income, and the
// default figures are placeholders you should replace with quotes and statements of your own.
//
// Everything is in cents. Costs are entered in today's dollars and grow at the healthcare inflation rate
// (plan.health.inflationPct), which is separate from general inflation. Long-term care is a stress scenario:
// "what if I needed N years of care starting at age A", not a prediction that you will.
// With health.enabled off, healthcare is not modeled at all, as in earlier versions.

import { MEDICARE_AGE } from './plan.js';

/** The premium table row for a year, or the latest earlier row, or the first row, or null. */
export function premiumsFor(plan, year) {
  const rows = plan.health.premiums;
  return rows.filter((r) => r.year <= year).pop() ?? rows[0] ?? null;
}

/** Standard Medicare Part B + D premiums for a year, cents a year, or 0 with an empty table. */
export function standardMedicarePremium(plan, year) {
  const r = premiumsFor(plan, year);
  return r ? 12 * (r.partB + r.partD) : 0;
}

/**
 * What healthcare costs per year at an age, in today's dollars (before healthcare inflation), by part:
 * { gap, medicare, ltc, ltcPremium, total }. Zero before retirement, since the retirement run only pays
 * healthcare out of the portfolio from then on (working-years cost comes out of your paycheck).
 */
export function healthCostToday(plan, atAge, year = new Date().getFullYear()) {
  const h = plan.health;
  const zero = { gap: 0, medicare: 0, ltc: 0, ltcPremium: 0, total: 0 };
  if (!h.enabled || atAge < plan.retireAge) return zero;
  const out = { ...zero };
  if (atAge < MEDICARE_AGE) out.gap = h.gap.premium + h.gap.oop;
  else out.medicare = (h.medicare.premiumOverride ?? standardMedicarePremium(plan, year)) + h.medicare.supplement + h.medicare.oop;
  if (h.ltc.enabled) {
    if (atAge >= h.ltc.startAge && atAge < h.ltc.startAge + h.ltc.years) out.ltc = h.ltc.cost;
    else if (atAge < h.ltc.startAge) out.ltcPremium = h.ltc.premium; // insurance is paid until care begins
  }
  out.total = out.gap + out.medicare + out.ltc + out.ltcPremium;
  return out;
}

/** The same cost at `atAge` in the dollars of that year, grown at the healthcare inflation rate from today. */
export function healthNominal(plan, age, atAge, year) {
  const c = healthCostToday(plan, atAge, year).total;
  return c ? c * (1 + plan.health.inflationPct / 100) ** (atAge - age) : 0;
}

/**
 * Plain-number summary for the screen, in today's dollars (general inflation taken out, so healthcare
 * inflation above it shows up as a real increase). Costs are for the year you retire, the year you turn 65,
 * and the care scenario if it is on. `gapYears` counts the years between retiring and Medicare.
 */
export function healthSummary(plan, age, year = new Date().getFullYear()) {
  const h = plan.health;
  if (!h.enabled) return null;
  const real = (atAge) => healthNominal(plan, age, atAge, year) / (1 + plan.inflationPct / 100) ** (atAge - age);
  const gapYears = Math.max(0, MEDICARE_AGE - plan.retireAge);
  const atRetire = real(plan.retireAge);
  const careAge = h.ltc.enabled ? h.ltc.startAge : null;
  const careAtAge = Math.max(careAge ?? 0, plan.retireAge);
  const careYear = careAge !== null ? h.ltc.cost * ((1 + h.inflationPct / 100) / (1 + plan.inflationPct / 100)) ** (careAtAge - age) : 0;
  let lifetime = 0;
  for (let a = plan.retireAge; a < plan.retirement.endAge; a++) lifetime += real(a);
  return {
    gapYears,
    gapCostYear: gapYears ? real(plan.retireAge) : 0,
    gapTotal: gapYears ? Array.from({ length: gapYears }, (_, i) => real(plan.retireAge + i)).reduce((s, v) => s + v, 0) : 0,
    atRetire,
    atMedicare: plan.retireAge <= MEDICARE_AGE ? real(MEDICARE_AGE) : atRetire,
    careAge,
    careYear,
    lifetime,
    workingCost: h.workingCost,
  };
}

/** Chance the money lasts with and without the long-term care scenario (the stress view), or null if it is off. */
export function ltcStress(plan, simulate) {
  if (!plan.health.enabled || !plan.health.ltc.enabled) return null;
  const without = simulate({ ...plan, health: { ...plan.health, ltc: { ...plan.health.ltc, enabled: false } } });
  const withCare = simulate(plan);
  return without.ok && withCare.ok ? { chanceWith: withCare.success, chanceWithout: without.success } : null;
}
