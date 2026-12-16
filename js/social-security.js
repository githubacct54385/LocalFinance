// Social Security helper: do you have enough work credits, and how does the age you claim change the benefit?
// Pure functions, no DOM, no network.
//
// ESTIMATES, NOT ADVICE. Every number here is scaled from the benefit estimate you type in from your own
// statement (at ssa.gov, which you open yourself; this app makes no requests). The rules below are the
// published ones for people born in 1943 or later and are simplified: they ignore the earnings test,
// spousal and survivor benefits, taxes on benefits, and law changes.

export const CREDITS_NEEDED = 40;
export const CREDITS_PER_YEAR = 4;
export const MIN_CLAIM_AGE = 62;
export const MAX_CLAIM_AGE = 70;

/** Full retirement age in months, from the birth year (the 1960-and-later rule is 67). */
export function fullRetirementMonths(birthYear) {
  const y = Math.round(Number(birthYear));
  if (!Number.isFinite(y) || y >= 1960) return 67 * 12;
  if (y <= 1937) return 65 * 12;
  if (y >= 1955) return 66 * 12 + 2 * (y - 1954); // 1955: 66 and 2 months ... 1959: 66 and 10 months
  if (y >= 1943) return 66 * 12;
  return 65 * 12 + 2 * (y - 1937); // 1938: 65 and 2 months ... 1942: 65 and 10 months
}

/** Months to a "66 and 2 months" style label. */
export function ageLabel(months) {
  const y = Math.floor(months / 12);
  const m = months % 12;
  return m ? `${y} and ${m} month${m > 1 ? 's' : ''}` : String(y);
}

/**
 * Share of the full-retirement-age benefit you get by claiming at `claimMonths` (age in months, 62 to 70).
 * Early: 5/9 of 1% less per month for the first 36 months before full age, 5/12 of 1% for the rest.
 * Late: 2/3 of 1% more per month (8% a year), stopping at 70.
 */
export function claimFactor(birthYear, claimMonths) {
  const fra = fullRetirementMonths(birthYear);
  const c = Math.min(MAX_CLAIM_AGE * 12, Math.max(MIN_CLAIM_AGE * 12, Math.round(claimMonths)));
  if (c >= fra) return 1 + ((c - fra) * 2) / 300;
  const early = fra - c;
  return 1 - (Math.min(early, 36) * 5) / 900 - (Math.max(0, early - 36) * 5) / 1200;
}

/**
 * Work credits: 4 a year, and 40 are needed. `yearsWorked` is years of covered US work so far and
 * `yearsLeft` is years you still expect to work. Partial years are rounded down. Work outside the US
 * is not counted: no totalization agreement is assumed.
 */
export function creditCheck(yearsWorked, yearsLeft) {
  const clean = (x) => Math.max(0, Math.floor(Number.isFinite(+x) ? +x : 0));
  const worked = clean(yearsWorked);
  const left = clean(yearsLeft);
  const have = Math.min(CREDITS_NEEDED, worked * CREDITS_PER_YEAR);
  const total = Math.min(CREDITS_NEEDED, (worked + left) * CREDITS_PER_YEAR);
  const yearsStillNeeded = Math.max(0, Math.ceil((CREDITS_NEEDED - have) / CREDITS_PER_YEAR));
  return { have, total, eligible: total >= CREDITS_NEEDED, yearsStillNeeded, shortfallYears: Math.max(0, yearsStillNeeded - left) };
}

/** Monthly benefit (cents) when claiming at `claimMonths`, from the full-retirement-age monthly benefit, after a percentage cut. */
export function monthlyBenefit(fraMonthly, birthYear, claimMonths, cutPct = 0) {
  const cut = Math.min(100, Math.max(0, Number.isFinite(+cutPct) ? +cutPct : 0));
  return Math.round(Math.max(0, fraMonthly) * claimFactor(birthYear, claimMonths) * (1 - cut / 100));
}

/**
 * The age (in years, one decimal) after which claiming later has paid more in total than claiming earlier,
 * ignoring inflation adjustments and investment returns. null when the later claim does not pay more.
 */
export function breakEvenAge(earlyMonths, earlyBenefit, lateMonths, lateBenefit) {
  if (lateMonths <= earlyMonths || lateBenefit <= earlyBenefit) return null;
  const t = (lateBenefit * lateMonths - earlyBenefit * earlyMonths) / (lateBenefit - earlyBenefit); // age in months
  return Math.round((t / 12) * 10) / 10;
}

/** The comparison: claiming at 62, at full retirement age, and at 70. */
export function compareClaimAges(fraMonthly, birthYear, cutPct = 0) {
  const fra = fullRetirementMonths(birthYear);
  const rows = [MIN_CLAIM_AGE * 12, fra, MAX_CLAIM_AGE * 12].map((months) => ({
    months,
    label: ageLabel(months),
    monthly: monthlyBenefit(fraMonthly, birthYear, months, cutPct),
    factor: claimFactor(birthYear, months),
  }));
  const [a, b, c] = rows;
  return { rows, breakEven: { fraVs62: breakEvenAge(a.months, a.monthly, b.months, b.monthly), seventyVsFra: breakEvenAge(b.months, b.monthly, c.months, c.monthly) } };
}

/**
 * The Other income entry for the plan: yearly cents in today's dollars, starting at the claim age (whole years,
 * rounded up so a claim never starts earlier than chosen), rising with inflation.
 */
export function incomeEntry(fraMonthly, birthYear, claimMonths, cutPct = 0) {
  return {
    name: 'Social Security',
    amount: monthlyBenefit(fraMonthly, birthYear, claimMonths, cutPct) * 12,
    startAge: Math.min(MAX_CLAIM_AGE, Math.ceil(claimMonths / 12)),
    cola: true,
  };
}
