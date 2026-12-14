// Hand-rolled SVG charts. No libraries, no inline styles (the page CSP forbids them), so all
// styling is via classes and SVG attributes. Colors come from CSS variables in styles.css.

import { esc, fmtMoney, fmtCompact, fmtCompactBig, monthShort, monthLong } from './util.js';

const niceMax = (v) => {
  if (v <= 0) return 100000;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 8 ? 8 : 10) * pow;
};

/** Grouped bars per month: income (series 1) vs spending (series 2). Amounts are cents. */
export function trendChart(data, W = 640) {
  const H = 230;
  const pad = { l: 44, r: 8, t: 10, b: 26 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...data.flatMap((d) => [d.income, d.spending]), 1));
  const y = (v) => pad.t + ih - (Math.max(v, 0) / max) * ih;
  const slot = iw / data.length;
  const bw = Math.min(14, slot * 0.34);
  const parts = [];

  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    parts.push(`<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`);
    parts.push(`<text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmtCompact(v)}</text>`);
  }
  data.forEach((d, i) => {
    const cx = pad.l + slot * i + slot / 2;
    const tip = `${monthLong(d.month)}|Income ${fmtMoney(d.income)}|Spending ${fmtMoney(d.spending)}`;
    parts.push(`<g class="hit" data-tip="${esc(tip)}">`);
    parts.push(`<rect class="hitbox" x="${cx - slot / 2}" y="${pad.t}" width="${slot}" height="${ih + pad.b}"/>`);
    const bar = (cls, v, x) => {
      const h = Math.max(ih + pad.t - y(v), v > 0 ? 1 : 0);
      return `<path class="${cls}" d="M${x} ${pad.t + ih}V${y(v) + Math.min(3, h)}Q${x} ${y(v)} ${x + 2} ${y(v)}H${x + bw - 2}Q${x + bw} ${y(v)} ${x + bw} ${y(v) + Math.min(3, h)}V${pad.t + ih}Z"/>`;
    };
    parts.push(bar('s1', d.income, cx - bw - 1));
    parts.push(bar('s2', d.spending, cx + 1));
    parts.push('</g>');
    if (data.length <= 14 || i % 2 === 0) {
      parts.push(`<text class="axis" x="${cx}" y="${H - 8}" text-anchor="middle">${monthShort(d.month)}</text>`);
    }
  });
  parts.push(`<line class="baseline" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>`);

  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly income and spending">${parts.join('')}</svg>`;
}

/** Horizontal bar list. items: [{label, value (cents), sub?}] */
export function barList(items, { sub = false } = {}) {
  const max = Math.max(...items.map((i) => i.value), 1);
  return `<ul class="bars">${items.map((i) => {
    const pct = ((i.value / max) * 100).toFixed(1);
    return `<li class="hit" data-tip="${esc(`${i.label}|${fmtMoney(i.value)}${i.sub ? '|' + i.sub : ''}`)}">
      <span class="bar-label">${esc(i.label)}</span>
      <svg class="bar-track" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
        <rect class="bar-bg" x="0" y="0" width="100" height="10" rx="2"/>
        <rect class="s1" x="0" y="0" width="${pct}" height="10" rx="2"/>
      </svg>
      <span class="bar-value">${fmtMoney(i.value)}</span>
    </li>`;
  }).join('')}</ul>`;
}

/**
 * Fan chart for a projection: a median line with a middle-half band and an 80% band.
 * rows[y] = [10th, 25th, median, 75th, 90th] in cents, goal[y] = goal line in cents (optional), age0 = age at year 0,
 * retireAt = year index to mark with a vertical line (optional).
 */
export function fanChart({ rows, goal = null, age0, retireAt = null, W = 640 }) {
  const N = rows.length - 1;
  const H = 300;
  const pad = { l: 48, r: 14, t: 14, b: 42 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...rows.map((r) => r[4]), goal ? goal[N] : 0) * 1.05);
  const x = (i) => pad.l + (N ? i / N : 0) * iw;
  const y = (v) => pad.t + ih - Math.min(Math.max(v, 0) / max, 1) * ih;
  const f = (n) => n.toFixed(1);
  const band = (lo, hi) => `${rows.map((r, i) => `${i ? 'L' : 'M'}${f(x(i))} ${f(y(r[hi]))}`).join('')}${rows.map((r, i) => `L${f(x(N - i))} ${f(y(rows[N - i][lo]))}`).join('')}Z`;
  const line = (get) => rows.map((r, i) => `${i ? 'L' : 'M'}${f(x(i))} ${f(y(get(r, i)))}`).join('');
  const parts = [];
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    parts.push(`<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`);
    parts.push(`<text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmtCompactBig(v)}</text>`);
  }
  const step = N > 30 ? 5 : N > 16 ? 4 : 2;
  for (let i = 0; i <= N; i += step) {
    if (N - i < step / 2 && i !== N) continue;
    parts.push(`<text class="axis" x="${x(i)}" y="${H - 22}" text-anchor="middle">${age0 + i}</text>`);
  }
  if (N % step) parts.push(`<text class="axis" x="${x(N)}" y="${H - 22}" text-anchor="middle">${age0 + N}</text>`);
  parts.push(`<text class="axis" x="${pad.l + iw / 2}" y="${H - 6}" text-anchor="middle">your age</text>`);
  parts.push(`<path class="fan-band1" d="${band(0, 4)}"/><path class="fan-band2" d="${band(1, 3)}"/>`);
  if (goal) parts.push(`<path class="fan-goal" d="${line((r, i) => goal[i])}"/>`);
  if (retireAt !== null && retireAt > 0 && retireAt < N) parts.push(`<line class="fan-retire" x1="${f(x(retireAt))}" x2="${f(x(retireAt))}" y1="${pad.t}" y2="${pad.t + ih}"/><text class="axis" x="${f(x(retireAt) + 4)}" y="${pad.t + 10}">retire</text>`);
  parts.push(`<path class="fan-median" d="${line((r) => r[2])}"/>`);
  parts.push(`<line class="baseline" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>`);
  const w = iw / Math.max(N, 1);
  rows.forEach((r, i) => {
    const tip = `Age ${age0 + i}|Low (10th): ${fmtMoney(r[0], { whole: true })}|Median: ${fmtMoney(r[2], { whole: true })}|High (90th): ${fmtMoney(r[4], { whole: true })}`;
    parts.push(`<g class="hit" data-tip="${esc(tip)}"><rect class="hitbox" x="${f(x(i) - w / 2)}" y="${pad.t}" width="${f(w)}" height="${ih}"/></g>`);
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Projected portfolio value by age, showing the median and the likely range">${parts.join('')}</svg>`;
}

/**
 * Progress chart: the band you planned (10th to 90th, middle half, median) from a saved baseline,
 * with your actual balances drawn on top. years[i] = years since the baseline date, rows[i] = percentiles
 * in cents, points = [{t (years since baseline), v (cents), label}].
 */
export function progressChart({ years, rows, points, startLabel, W = 640 }) {
  const H = 280;
  const pad = { l: 48, r: 14, t: 14, b: 38 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const T = Math.max(years[years.length - 1], 0.01);
  const max = niceMax(Math.max(...rows.map((r) => r[4]), ...points.map((q) => q.v), 1) * 1.05);
  const x = (t) => pad.l + (t / T) * iw;
  const y = (v) => pad.t + ih - Math.min(Math.max(v, 0) / max, 1) * ih;
  const f = (n) => n.toFixed(1);
  const n = rows.length;
  const band = (lo, hi) => `${rows.map((r, i) => `${i ? 'L' : 'M'}${f(x(years[i]))} ${f(y(r[hi]))}`).join('')}${rows.map((r, i) => `L${f(x(years[n - 1 - i]))} ${f(y(rows[n - 1 - i][lo]))}`).join('')}Z`;
  const parts = [];
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    parts.push(`<line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`);
    parts.push(`<text class="axis" x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${fmtCompactBig(v)}</text>`);
  }
  for (let i = 0; i < n; i++) {
    if (n > 6 && i % Math.ceil(n / 6)) continue;
    parts.push(`<text class="axis" x="${x(years[i])}" y="${H - 20}" text-anchor="middle">${i === 0 ? esc(startLabel) : `+${years[i]}y`}</text>`);
  }
  parts.push(`<path class="fan-band1" d="${band(0, 4)}"/><path class="fan-band2" d="${band(1, 3)}"/>`);
  parts.push(`<path class="fan-median" d="${rows.map((r, i) => `${i ? 'L' : 'M'}${f(x(years[i]))} ${f(y(r[2]))}`).join('')}"/>`);
  parts.push(`<line class="baseline" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/>`);
  if (points.length > 1) parts.push(`<path class="actual-line" d="${points.map((q, i) => `${i ? 'L' : 'M'}${f(x(q.t))} ${f(y(q.v))}`).join('')}"/>`);
  points.forEach((q) => {
    const tip = `${q.label}|Actual: ${fmtMoney(q.v, { whole: true })}`;
    parts.push(`<g class="hit" data-tip="${esc(tip)}"><circle class="actual-dot" cx="${f(x(q.t))}" cy="${f(y(q.v))}" r="4"/></g>`);
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Your actual balances compared with the range you planned">${parts.join('')}</svg>`;
}
