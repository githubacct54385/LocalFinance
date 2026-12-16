// The Plan tab: investment accounts you enter by hand, a projection of their growth, and the
// assumptions behind it. All numbers are estimates from a simulation, not advice, and the screen says so.
// Nothing here talks to a network: balances are typed in, and the math is in projection.js.

import { esc, fmtMoney, uuid } from './util.js';
import { fanChart, progressChart } from './charts.js';
import {
  KINDS, ACCOUNT_TYPES, DEFAULT_YIELD, DEFAULT_ASSUMPTIONS, MAX_ACCOUNTS, MAX_HOLDINGS,
  newAccount, newHolding, normalizePlan, accountBalance, accountYearly, holdingYearly,
  planBalance, planYearly, allocation, ageNow, goalTarget,
  BUCKETS, DEFAULT_TAX, DEFAULT_LIMITS, recordBalance, historyTotals, yearsBetween, baselineAt, progressStatus,
  applyWhatIf, stockShare, limitChecks, newIncome, MAX_INCOME, newExpense, MAX_EXPENSES, DEFAULT_GLIDE, DEFAULT_RETIREMENT, DEFAULT_HOUSING,
  newHealth, MEDICARE_AGE, MAX_PREMIUM_ROWS,
} from './plan.js';
import { project, toToday, makeBaseline } from './projection.js';
import { parseHoldingsText, combineRows, matchHoldings, applyImport, feeSummary, MAX_IMPORT_CHARS } from './holdings-import.js';
import { fullRetirementMonths, ageLabel, creditCheck, compareClaimAges, monthlyBenefit, incomeEntry, MIN_CLAIM_AGE, MAX_CLAIM_AGE } from './social-security.js';
import { housingSummary } from './housing.js';
import { lifecycle, retirementSummary, sustainableSpending, expensesSummary } from './retirement.js';
import { healthCostToday, healthNominal, ltcStress } from './health.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const money = (c) => fmtMoney(c, { whole: true });
const compact = (c) => {
  const v = c / 100;
  return v >= 1e6 ? '$' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M' : v >= 1e3 ? '$' + Math.round(v / 1e3) + 'K' : '$' + Math.round(v);
};

export const DISCLAIMER = '<b>Estimates, not financial advice.</b> These are simulated ranges built from the assumptions you can see and change. Real markets do not follow a model, and actual results can land well outside the ranges shown. Taxes, your own situation, and future rule changes are not fully reflected.';

/**
 * @param {object} deps
 *   getPlan(): the current plan   savePlan(plan): persist it (async)
 *   getInvesting(): active recurring investing rows from the bank data   rerender(), toast(msg), askConfirm(msg, label)
 */
export function createPlanUi(deps) {
  const ui = { sub: 'accounts', editing: null, real: true, afterTax: false, extra: 0, cmp: null, sustain: null, imp: null, ss: { est: null, claim: null, worked: null, cut: 0 } };
  const plan = () => deps.getPlan();
  const save = (p) => deps.savePlan(p);

  /* ---------- accounts ---------- */

  function allocBar(a) {
    const al = allocation(a);
    const label = `Allocation: ${Math.round(al.stock * 100)}% stocks, ${Math.round(al.bond * 100)}% bonds, ${Math.round(al.cash * 100)}% cash`;
    let x = 0;
    const rects = ['stock', 'bond', 'cash'].map((k) => { const w = al[k] * 100; const r = `<rect class="alloc-${k}" x="${x}" y="0" width="${w}" height="8"/>`; x += w; return r; }).join('');
    return `<svg class="alloc" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="${label}"><rect class="bar-bg" x="0" y="0" width="100" height="8"/>${rects}</svg>`;
  }

  const KIND_NAME = { ira: 'IRA (all your IRAs together)', '401k': '401(k) (your own deferrals)' };
  function limitsBanner(p) {
    const checks = limitChecks(p);
    const over = checks.filter((c) => c.over);
    const missing = checks.filter((c) => c.limit === null);
    const lines = over.map((c) => `<li><b>${c.year} ${KIND_NAME[c.kind]}:</b> you plan ${money(c.planned)}, which is ${money(c.planned - c.limit)} over the ${money(c.limit)} limit${c.standIn ? ' (using an earlier year\'s limit, because that year is not in your table)' : ''}. Contributions over the limit can mean extra tax. Check with the plan administrator or a tax professional.</li>`).join('');
    const near = checks.filter((c) => !c.over && c.limit && c.planned >= c.limit * 0.9 && c.planned > 0)
      .map((c) => `<li>${c.year} ${KIND_NAME[c.kind]}: ${money(c.planned)} of ${money(c.limit)}, close to the limit.</li>`).join('');
    const none = missing.length ? '<li>No contribution limits are saved for these years. Add them on the Assumptions tab.</li>' : '';
    if (!lines && !near && !none) return '';
    return `<div class="banner warn limit-warn"><b>Contribution limits</b><ul class="steps">${lines}${near}${none}</ul>
      <span class="hint">Based on your monthly contributions and the limits table on the Assumptions tab. Employer contributions, income limits, and Roth eligibility are not checked.</span></div>`;
  }

  function feeCard(p, sim) {
    const f = feeSummary(p);
    if (!f.balance) return '';
    const life = sim?.ok ? ` On the steady path, fees add up to about <b>${compact(sim.steady.fees)}</b> by age ${p.retireAge} (future dollars).` : '';
    return `<section class="card"><h2>Fund fees</h2>
      <p>Your stock and bond funds cost about <b>${f.avgPct.toFixed(2)}%</b> a year on average, weighted by balance. That is roughly <b>${money(f.yearly * 100)}</b> a year on today's balances.${life}</p>
      <p class="hint">An estimate from the expense ratios you entered. Money market and cash holdings are treated as already after fees. Estimates, not financial advice.</p></section>`;
  }

  function accountsView() {
    const p = plan();
    const sim = hasAccounts(p) ? project(p, { ...inputs(), afterTax: false }) : null;
    const typical = sim?.ok ? compact(toToday(sim.sim.percentiles[sim.years][2], sim.years, p.inflationPct)) : '—';
    const rows = p.accounts.map((a) => `<div class="acct plan-acct" data-action="plan-edit" data-id="${esc(a.id)}" tabindex="0" role="button">
      <span class="name">${esc(a.name || 'Untitled account')}</span><span class="bal">${money(accountBalance(a))}</span>
      ${allocBar(a)}
      <span class="sub">${esc(a.type)} · ${a.holdings.length} holding${a.holdings.length === 1 ? '' : 's'}${a.asOf ? ` · balances as of ${esc(a.asOf)}` : ''} · adding ${money(accountYearly(a))}/yr</span></div>`).join('');
    return `<section class="kpis">
        <div class="kpi"><div class="label">Invested today</div><div class="value">${money(planBalance(p))}</div></div>
        <div class="kpi"><div class="label">Adding per year</div><div class="value">${money(planYearly(p))}</div></div>
        <div class="kpi"><div class="label">Typical at retirement</div><div class="value">${typical}</div><div class="hint">today's dollars</div></div></section>
      <section class="card"><div class="row between"><h2>Your investment accounts</h2>
        <button class="btn small" data-action="plan-new"${p.accounts.length >= MAX_ACCOUNTS ? ' disabled' : ''}>+ Add account</button></div>
        ${rows || '<p class="hint">No accounts yet. Add one, such as a Roth IRA or a brokerage account, and type in what you have. Nothing connects to your brokerage.</p>'}
        ${rows ? `<div class="legend"><span><i class="l-stock"></i>Stocks</span><span><i class="l-bond"></i>Bonds</span><span><i class="l-cash"></i>Cash and money market</span></div>` : ''}
        <p class="hint">You type in balances yourself, and they stay on this device. Update a balance whenever you like and the projection follows.</p></section>
      ${feeCard(p, sim)}
      ${limitsBanner(p)}
      ${rows ? '<p><button class="btn" data-action="plan-sub" data-sub="projection">See the projection</button></p>' : ''}
      <div class="banner warn">${DISCLAIMER}</div>`;
  }

  /* ---------- account editor ---------- */

  const kindOptions = (k) => Object.entries(KINDS).map(([v, l]) => `<option value="${v}"${v === k ? ' selected' : ''}>${l}</option>`).join('');

  function editorView() {
    const d = ui.editing.draft;
    const invest = deps.getInvesting();
    const hint = invest.length
      ? `Your bank data shows recurring investing of about ${money(invest.reduce((s, r) => s + r.monthlyCost, 0))} a month.`
      : 'Import bank CSVs on the Data tab and recurring investing can be suggested here.';
    return `<div class="row between"><button class="btn secondary small" data-action="plan-cancel">&larr; Accounts</button>
        <span class="hint">${ui.editing.isNew ? 'New account' : 'Editing account'}</span></div>
      <section class="card form"><h2>Account</h2>
        <div class="plan-grid2">
          <label>Name<input type="text" data-d="name" value="${esc(d.name)}" maxlength="80" autocomplete="off"></label>
          <label>Account type<select data-d="type" data-redraw="1">${ACCOUNT_TYPES.map((t) => `<option${t === d.type ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        </div>
        <div class="plan-grid2">
          <label>Balances are as of<input type="date" data-d="asOf" value="${esc(d.asOf)}"></label>
          <label>Yearly increase in contributions (%)<input type="number" step="0.5" min="0" max="30" data-d="growthPct" value="${d.growthPct}"></label>
        </div>
        ${d.type === 'Taxable brokerage' ? `<label>Cost basis, what you paid in total ($, optional)<input type="number" min="0" step="1" inputmode="decimal" data-d="costBasis" data-dollars="1" value="${d.costBasis == null ? '' : d.costBasis / 100}" placeholder="Leave blank if unsure"></label>
        <p class="hint">Used only for the after-tax view: gains above your cost basis are taxed at the capital gains rate. Blank means no gains yet.</p>` : ''}
        <p class="hint">Contributions continue until your retirement age (${plan().retireAge}). Change it on the Assumptions tab.</p></section>
      ${importCard(d)}
      ${d.holdings.map((h, i) => holdingCard(h, i, d.holdings.length)).join('')}
      <div class="row"><button class="btn secondary" data-action="plan-add-holding"${d.holdings.length >= MAX_HOLDINGS ? ' disabled' : ''}>+ Add a holding</button></div>
      <p class="hint">${hint}</p>
      <div class="row"><button class="btn" data-action="plan-save">Save account</button>
        <button class="btn secondary" data-action="plan-cancel">Cancel</button>
        ${ui.editing.isNew ? '' : '<button class="btn danger" data-action="plan-delete">Delete account</button>'}</div>`;
  }

  /* ---------- import balances and expense ratios ---------- */

  const erText = (c) => (c ? `${c.from}% to <b>${c.to}%</b>` : '<span class="hint">no change</span>');
  const balText = (c) => (c ? `${money(c.from)} to <b>${money(c.to)}</b>` : '<span class="hint">no change</span>');

  function showImportPreview() {
    ui.imp = { ...(ui.imp ?? { text: '', ratios: '' }), open: true, shown: true, pick: new Set() };
    const m = matchHoldings(ui.editing.draft.holdings, combineRows(parseHoldingsText(ui.imp.text).rows, parseHoldingsText(ui.imp.ratios).rows));
    m.changes.forEach((_, k) => ui.imp.pick.add(`c${k}`)); // changes to holdings you already have start ticked
  }

  function importPreview(d) {
    const im = ui.imp;
    const a = parseHoldingsText(im.text);
    const b = im.ratios.trim() ? parseHoldingsText(im.ratios) : { rows: [], skipped: 0, error: '' };
    if (a.error && !b.rows.length) return `<p class="banner warn">${esc(a.error)}</p>`;
    if (b.error && im.ratios.trim() && !a.rows.length) return `<p class="banner warn">${esc(b.error)}</p>`;
    const rows = combineRows(a.rows, b.rows);
    const m = matchHoldings(d.holdings, rows);
    const changeRows = m.changes.map((c, k) => `<tr><td><label class="check"><input type="checkbox" data-imp-pick="c${k}"${im.pick.has(`c${k}`) ? ' checked' : ''}> ${esc(d.holdings[c.holding].name)}</label>
        <div class="hint">matched ${esc(c.row.ticker || c.row.name)}</div></td><td>${balText(c.balance)}</td><td>${erText(c.expenseRatio)}</td></tr>`).join('');
    const newRows = m.unmatched.map((r, k) => `<tr><td><label class="check"><input type="checkbox" data-imp-pick="n${k}"${im.pick.has(`n${k}`) ? ' checked' : ''}> Add ${esc(r.ticker || r.name)} as a new holding</label>
        ${r.name && r.ticker ? `<div class="hint">${esc(r.name)}</div>` : ''}</td><td>${r.value === null ? '<span class="hint">no balance</span>' : money(r.value)}</td><td>${r.expenseRatio === null ? '<span class="hint">no ratio</span>' : `${r.expenseRatio}%`}</td></tr>`).join('');
    const table = changeRows || newRows
      ? `<table class="t"><thead><tr><th>Holding</th><th>Balance</th><th>Expense ratio</th></tr></thead><tbody>${changeRows}${newRows}</tbody></table>
        <div class="row"><button class="btn" data-action="plan-imp-apply">Apply ticked changes</button><button class="btn secondary" data-action="plan-imp-clear">Clear</button></div>
        <p class="hint">Applying updates the holdings below. Nothing is kept until you save the account.</p>`
      : `<p class="hint">Nothing to change: ${m.unchanged ? `${m.unchanged} matched holding${m.unchanged === 1 ? ' already has' : 's already have'} these numbers.` : 'no rows matched your holdings.'}</p>`;
    const skipped = a.skipped + b.skipped;
    return `<h3>Preview</h3>${table}${skipped ? `<p class="hint">${skipped} line${skipped === 1 ? ' was' : 's were'} skipped (totals, blanks, or rows with nothing to import).</p>` : ''}`;
  }

  function importCard(d) {
    const im = ui.imp ?? { text: '', ratios: '', open: false, shown: false, pick: new Set() };
    return `<section class="card form"><details class="advanced"${im.open ? ' open' : ''} data-imp-details><summary>Import balances and expense ratios (optional)</summary>
      <p class="hint">Paste the positions table from your brokerage, or choose its CSV file. It is read on this device only, and the text is thrown away as soon as you leave this screen. Only the balance and expense ratio of holdings you tick are used. Nothing is looked up online, so expense ratios must come from your own file or list.</p>
      <label>Positions CSV or pasted table<textarea rows="5" maxlength="${MAX_IMPORT_CHARS}" data-imp="text" autocomplete="off" spellcheck="false" placeholder="Symbol,Description,Current Value,Expense Ratio">${esc(im.text)}</textarea></label>
      <label>Or choose a file<input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" data-imp-file="1"></label>
      <label>Expense ratios, if your file has none (one "ticker, ratio" per line)<textarea rows="3" data-imp="ratios" autocomplete="off" spellcheck="false" placeholder="VTI, 0.03">${esc(im.ratios)}</textarea></label>
      <div class="row"><button class="btn secondary" data-action="plan-imp-preview">Preview changes</button></div>
      ${im.shown ? importPreview(d) : ''}</details></section>`;
  }

  function holdingCard(h, i, count) {
    const market = h.kind === 'stock' || h.kind === 'bond';
    return `<section class="card holding form">
      <div class="row between"><h2>Holding ${i + 1}</h2>${count > 1 ? `<button class="btn secondary small" data-action="plan-del-holding" data-i="${i}">Remove</button>` : ''}</div>
      <div class="plan-grid2">
        <label>Name<input type="text" data-h="${i}" data-f="name" value="${esc(h.name)}" maxlength="80" autocomplete="off"></label>
        <label>Kind<select data-h="${i}" data-f="kind" data-redraw="1">${kindOptions(h.kind)}</select></label>
      </div>
      <div class="plan-grid3">
        <label>Balance ($)<input type="number" min="0" step="1" inputmode="decimal" data-h="${i}" data-f="balance" data-dollars="1" value="${h.balance / 100}"></label>
        <label>Expense ratio (%)<input type="number" min="0" max="5" step="0.01" inputmode="decimal" data-h="${i}" data-f="expenseRatio" value="${h.expenseRatio}"></label>
        ${market ? '' : `<label>Yield (%)<input type="number" min="0" max="30" step="0.1" inputmode="decimal" data-h="${i}" data-f="yieldPct" value="${h.yieldPct}"></label>`}
      </div>
      <p class="hint">${market
        ? 'Just enter what you hold today. Growth comes from the stock and bond assumptions, less the expense ratio. The expense ratio is on your fund\'s page, and 0.03% to 0.10% is typical for a broad index fund.'
        : 'Growth uses this yield, treated as already after fees, with no randomness. The expense ratio is for your reference.'}</p>
      ${market ? `<details class="advanced"><summary>Advanced: dividend yield</summary>
        <label>Dividend yield (%)<input type="number" min="0" max="30" step="0.1" inputmode="decimal" data-h="${i}" data-f="yieldPct" value="${h.yieldPct}"></label>
        <p class="hint">A dividend is the cash a fund pays out to its owners, and the yield is that cash as a percent of the fund's value each year. A total stock market index fund typically yields about 1 to 1.5 percent, and a bond fund about 3 to 4 percent. You can leave this alone: dividends are already part of the growth assumptions, and the number is only for your reference.</p></details>` : ''}
      <details class="advanced"${holdingYearly(h) > 0 ? ' open' : ''}><summary>Monthly contributions (optional)</summary>
        <div class="row between"><span class="hint">Leave these at 0 if you add money irregularly. Your plan then grows from what you hold today. To see how adding more would help, use the What-if box on the projection.</span>
        <button class="btn secondary small" data-action="plan-fill" data-i="${i}">Fill from my bank data</button></div>
        <div class="months">${MONTHS.map((m, k) => `<label>${m}<input type="number" min="0" step="1" inputmode="decimal" data-h="${i}" data-m="${k}" value="${h.contrib[k] / 100}"></label>`).join('')}</div>
        <p class="hint">Total per year: <b data-yr="${i}">${money(holdingYearly(h))}</b></p></details></section>`;
  }

  /* ---------- projection ---------- */

  const hasAccounts = (p) => p.accounts.some((a) => a.holdings.length);
  function inputs() {
    const now = new Date();
    return { age: ageNow(plan(), now), startMonth: (now.getMonth() + 1) % 12, extraMonthly: ui.extra * 100, afterTax: ui.afterTax };
  }

  function projectionView() {
    const p = plan();
    const ages = [];
    for (let a = 40; a <= 80; a++) ages.push(`<option${a === p.retireAge ? ' selected' : ''}>${a}</option>`);
    const isAmount = p.goal.type === 'amount';
    return `<section class="card"><h2>What if</h2><div class="form">
        <div class="plan-grid3">
          <label>Retire at age<select data-pf="retireAge">${ages.join('')}</select></label>
          <label>Goal is<select data-pf="goal.type"><option value="amount"${isAmount ? ' selected' : ''}>A total amount</option><option value="income"${isAmount ? '' : ' selected'}>Yearly income</option></select></label>
          <label>${isAmount ? 'Target' : 'Income per year'} (today's $)<input type="number" min="0" step="5000" inputmode="decimal" data-pf="goal.${isAmount ? 'amount' : 'income'}" data-dollars="1" value="${(isAmount ? p.goal.amount : p.goal.income) / 100}"></label>
        </div>
        <label>Extra invested each month: <b id="extra-lbl">${money(ui.extra * 100)}</b><input type="range" min="0" max="2000" step="50" value="${ui.extra}" data-extra="1"></label>
      </div></section>
      <div id="proj-out" class="stack">${resultsView()}</div>`;
  }

  function resultsView() {
    const p = plan();
    const now = new Date();
    const age = ageNow(p, now);
    if (!hasAccounts(p)) return `<section class="card empty"><h2>Add an account first</h2><p>The projection needs at least one account with a balance.</p><button class="btn" data-action="plan-sub" data-sub="accounts">Go to Accounts</button></section>`;
    const r = project(p, inputs());
    if (!r.ok) return `<section class="card empty"><h2>Check your ages</h2><p>Your retirement age (${p.retireAge}) must be after your current age (${age}). Set your birth year and retirement age on the Assumptions tab.</p><button class="btn" data-action="plan-sub" data-sub="assumptions">Open Assumptions</button></section>`;

    const real = ui.real;
    const infl = p.inflationPct;
    const N = r.years;
    const show = (v, y) => (real ? toToday(v, y, infl) : v);
    const rows = r.sim.percentiles.map((row, y) => row.map((v) => show(v, y)));
    const target = r.goal.target;
    const goalLine = rows.map((_, y) => (real ? target : target * (1 + infl / 100) ** y));
    const end = rows[N];
    const pct = Math.round(r.goal.chance * 100);
    const tone = pct >= 70 ? ' pos' : pct < 40 ? ' neg' : '';
    const steadyEnd = r.steady.byYear[N];
    const growth = Math.max(steadyEnd - r.sim.start - r.steady.contributed, 0);
    const items = [['You start with', r.sim.start], ['You contribute', r.steady.contributed], ['Growth, after fees', growth], ['Fees paid along the way', r.steady.fees]];
    const bmax = Math.max(...items.map((i) => i[1]), 1);
    const tableAges = [...new Set([0, ...Array.from({ length: Math.floor(N / 5) }, (_, i) => (i + 1) * 5), N])];
    const reach = r.goal.reachAge === null ? `The middle path does not reach it by age ${p.retireAge}.` : r.goal.reachAge <= age ? 'You are already past it.' : `The middle path reaches it around age ${r.goal.reachAge}.`;

    return `<section class="kpis four">
        <div class="kpi"><div class="label">Typical at ${p.retireAge}</div><div class="value">${compact(end[2])}</div><div class="hint">median, ${real ? "today's" : 'future'} dollars</div></div>
        <div class="kpi"><div class="label">Likely range (80%)</div><div class="value small">${compact(end[0])} to ${compact(end[4])}</div><div class="hint">10th to 90th percentile</div></div>
        <div class="kpi"><div class="label">Chance of your goal</div><div class="value${tone}">${pct}%</div><div class="hint">${compact(target)} in today's dollars</div></div>
        <div class="kpi"><div class="label">You will contribute</div><div class="value">${compact(r.steady.contributed)}</div><div class="hint">over ${N} years</div></div></section>
      <section class="card"><div class="row between"><h2>Projected portfolio value</h2>
          <span class="seg" role="group" aria-label="Dollar type">
            <button class="btn small${real ? '' : ' secondary'}" data-action="plan-real" data-real="1" aria-pressed="${real}">Today's dollars</button>
            <button class="btn small${real ? ' secondary' : ''}" data-action="plan-real" data-real="0" aria-pressed="${!real}">Future dollars</button></span></div>
        <div class="row between"><span class="seg" role="group" aria-label="Tax view">
            <button class="btn small${ui.afterTax ? ' secondary' : ''}" data-action="plan-tax" data-tax="0" aria-pressed="${!ui.afterTax}">Before taxes</button>
            <button class="btn small${ui.afterTax ? '' : ' secondary'}" data-action="plan-tax" data-tax="1" aria-pressed="${ui.afterTax}">After-tax estimate</button></span></div>
        ${ui.afterTax ? `<p class="hint">After-tax view: Roth, HSA and 529 (for education costs) count in full, Traditional IRA and 401(k) money is reduced by your ${p.tax.retireRatePct}% retirement tax rate, and taxable gains by ${p.tax.capGainsPct}%, with a ${p.tax.dragPct}% yearly tax drag on taxable accounts. Change these on the Assumptions tab.</p>` : ''}
        <div class="legend"><span><i class="l-median"></i>Median${ui.afterTax ? ' (after tax)' : ''}</span><span><i class="l-band2"></i>Middle half</span><span><i class="l-band1"></i>80% of outcomes</span><span><i class="l-goal"></i>Goal</span></div>
        ${fanChart({ rows, goal: goalLine, age0: age, W: window.matchMedia('(max-width: 599px)').matches ? 360 : 640 })}
        <p class="hint">${real ? `Today's dollars removes ${infl}% a year of assumed inflation, so you can compare with what money buys now.` : `Future dollars are what a statement would show, inflated by ${infl}% a year, so the goal line rises too.`}
          In 9 of 10 simulated futures you end between ${money(end[0])} and ${money(end[4])}. Half end above ${money(end[2])}.</p>
        <details><summary>View as table</summary><div class="scroll-x"><table class="t"><thead><tr><th>Age</th><th class="num">Low (10th)</th><th class="num">25th</th><th class="num">Median</th><th class="num">75th</th><th class="num">High (90th)</th></tr></thead><tbody>
          ${tableAges.map((y) => `<tr><td>${age + y}</td>${rows[y].map((v) => `<td class="num">${money(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details></section>
      <section class="card"><h2>Your goal</h2>
        <div class="big${tone}">${pct}%</div>
        <p class="hint">estimated chance of reaching ${money(target)} (today's dollars) by age ${p.retireAge}</p>
        <svg class="meter" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${pct} percent"><rect class="bar-bg" x="0" y="0" width="100" height="12" rx="3"/><rect class="s1" x="0" y="0" width="${pct}" height="12" rx="3"/></svg>
        <p class="hint">${p.goal.type === 'income' ? `${money(p.goal.income)} a year at a ${p.withdrawalPct}% withdrawal rate needs ${money(goalTarget(p))}. ` : ''}${reach} Try the controls above: retiring later or investing more each month moves this number.</p></section>
      <section class="card"><h2>Where the money comes from (steady-return path)</h2>
        <ul class="bars">${items.map(([l, v]) => `<li><span class="bar-label">${l}</span>
          <svg class="bar-track" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="bar-bg" x="0" y="0" width="100" height="10" rx="2"/><rect class="s1" x="0" y="0" width="${(v / bmax * 100).toFixed(1)}" height="10" rx="2"/></svg>
          <span class="bar-value">${money(v)}</span></li>`).join('')}</ul>
        <p class="hint">In future dollars, before taxes, assuming every year earns exactly the average return. Fees are already taken out of the growth line, not subtracted twice. Money market and cash holdings are shown after fees, so no fee is counted for them.</p></section>
      ${taxCard(r, show, p)}
      ${compareCard(p, r, show, age)}
      <div class="banner warn">${DISCLAIMER}</div>`;
  }

  /** Roth versus Traditional: what each kind of account is worth before and after the taxes due on withdrawal. */
  function taxCard(r, show, p) {
    const N = r.years;
    const entries = Object.entries(r.sim.bucketMedians);
    if (!entries.length) return '';
    const rows = entries.map(([k, v]) => `<tr><td>${BUCKETS[k]}</td><td class="num">${money(show(v.before, N))}</td><td class="num">${money(show(v.after, N))}</td></tr>`).join('');
    const tb = entries.reduce((s, [, v]) => s + v.before, 0);
    const ta = entries.reduce((s, [, v]) => s + v.after, 0);
    const lost = tb ? Math.round((1 - ta / tb) * 100) : 0;
    return `<section class="card"><h2>Roth and Traditional, after taxes</h2>
      <div class="scroll-x"><table class="t"><thead><tr><th>Account type</th><th class="num">Before tax</th><th class="num">After-tax estimate</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint">Median value at age ${p.retireAge} for each group. A rough rule of thumb is that about ${lost}% of this mix would go to taxes at your rates. A dollar in a Roth is worth a full dollar, while a dollar in a Traditional account is worth ${(100 - p.tax.retireRatePct)} cents at a ${p.tax.retireRatePct}% retirement tax rate. This is a simplified estimate: it ignores required withdrawals, tax brackets, state taxes, and today's tax deduction for Traditional contributions, which is the usual reason to prefer it.</p></section>`;
  }

  /** Side-by-side what-if: your plan against one changed scenario. Nothing is saved. */
  function compareCard(p, r, show, age) {
    const c = ui.cmp;
    if (!c) return `<section class="card"><h2>Compare a what-if</h2><p class="hint">Try one change at a time and see the new range and goal chance next to your plan, such as saving $200 more a month, retiring 3 years later, or a different stock and bond mix. Nothing is saved.</p><button class="btn" data-action="plan-cmp-on">Compare a change</button></section>`;
    const share = stockShare(p);
    const ages = [];
    for (let a = 40; a <= 80; a++) ages.push(`<option${a === c.retireAge ? ' selected' : ''}>${a}</option>`);
    const p2 = applyWhatIf(p, { retireAge: c.retireAge, extraMonthly: c.extra * 100, stockPct: c.stockPct ?? undefined, stockMuDelta: c.muDelta });
    const r2 = project(p2, inputs());
    const form = `<div class="form"><div class="plan-grid2">
        <label>Retire at age<select data-cmp="retireAge">${ages.join('')}</select></label>
        <label>Extra each month ($)<input type="number" min="0" max="10000" step="50" inputmode="decimal" data-cmp="extra" value="${c.extra}"></label></div>
        <div class="plan-grid2">
        <label>Stocks as % of stocks and bonds${share === null ? '' : ` (now ${share}%)`}<input type="number" min="0" max="100" step="5" inputmode="decimal" data-cmp="stockPct" value="${c.stockPct ?? ''}" placeholder="${share ?? ''} (unchanged)"></label>
        <label>Stock return, points above or below the assumption<input type="number" min="-5" max="5" step="0.5" inputmode="decimal" data-cmp="muDelta" value="${c.muDelta}"></label></div></div>`;
    let body = '<p class="hint">Check the scenario ages: the retirement age must be after your current age.</p>';
    if (r2.ok) {
      const N1 = r.years; const N2 = r2.years;
      const a1 = r.sim.percentiles[N1].map((v) => show(v, N1));
      const a2 = r2.sim.percentiles[N2].map((v) => show(v, N2));
      const delta = (d, fmt) => `<span class="delta ${d > 0 ? 'pos' : d < 0 ? 'neg' : ''}">${d > 0 ? '+' : d < 0 ? '−' : ''}${fmt(Math.abs(d))}</span>`;
      const col = (title, ret, arr, chance) => `<div class="kpi"><div class="label">${title}</div>
        <div class="value">${compact(arr[2])}</div><div class="hint">typical at ${ret}</div>
        <div class="hint">${compact(arr[0])} to ${compact(arr[4])}</div>
        <div class="value${chance >= 70 ? ' pos' : chance < 40 ? ' neg' : ''}">${chance}%</div><div class="hint">chance of goal</div></div>`;
      const c1 = Math.round(r.goal.chance * 100); const c2 = Math.round(r2.goal.chance * 100);
      body = `<div class="compare">${col('Your plan', p.retireAge, a1, c1)}${col('With the change', p2.retireAge, a2, c2)}</div>
        <p class="hint">Typical result ${delta(a2[2] - a1[2], (v) => compact(v))}, chance of your goal ${delta(c2 - c1, (v) => v + ' points')}. ${p2.retireAge !== p.retireAge ? 'Different retirement ages mean the amounts are at different dates, so read the goal chance first.' : ''}</p>`;
    }
    return `<section class="card"><div class="row between"><h2>Compare a what-if</h2><button class="btn secondary small" data-action="plan-cmp-off">Close</button></div>${form}<div id="cmp-out">${body}</div></section>`;
  }

  /* ---------- progress against the plan ---------- */

  const STATUS = {
    'well-behind': ['well behind', 'neg', 'Below the 10th percentile of what you planned for.'],
    behind: ['behind', 'neg', 'Below the middle half of what you planned for, but inside the 80% range.'],
    'on-track': ['on track', 'pos', 'Inside the middle half of what you planned for.'],
    ahead: ['ahead', 'pos', 'Above the middle half of what you planned for.'],
    'well-ahead': ['well ahead', 'pos', 'Above the 90th percentile of what you planned for.'],
  };

  function progressView() {
    const p = plan();
    const b = p.baseline;
    const totals = historyTotals(p);
    const tableRows = totals.slice().reverse().map((t) => `<tr><td>${esc(t.date)}</td><td class="num">${money(t.total)}</td></tr>`).join('');
    if (!b) return `<section class="card empty"><h2>No saved plan yet</h2>
        <p>${hasAccounts(p) ? 'Save today\'s projection as the plan to measure against. Each time you update a balance, it is plotted against the range you planned.' : 'Add an account first. Your first projection is saved automatically.'}</p>
        ${hasAccounts(p) ? '<button class="btn" data-action="plan-baseline">Save today\'s projection as my plan</button>' : '<button class="btn" data-action="plan-sub" data-sub="accounts">Go to Accounts</button>'}</section>
        <div class="banner warn">${DISCLAIMER}</div>`;
    const pts = totals.filter((t) => t.date >= b.date).map((t) => ({ t: yearsBetween(b.date, t.date), v: t.total, label: t.date }));
    const lastT = pts.length ? pts[pts.length - 1].t : 0;
    const horizon = Math.min(b.rows.length - 1, Math.max(2, Math.ceil(lastT) + 1));
    const years = Array.from({ length: horizon + 1 }, (_, i) => i);
    const rows = years.map((i) => b.rows[i]);
    const latest = totals[totals.length - 1];
    const st = latest ? progressStatus(b, latest.date, latest.total) : null;
    const [word, tone, expl] = st ? STATUS[st.level] : ['', '', ''];
    const diff = st ? st.diff : 0;
    const note = !st ? 'Your latest balance is dated before the saved plan, so it cannot be compared yet.' : `${expl} The middle of the plan for ${esc(latest.date)} was ${money(st.median)}, and you have ${money(latest.total)}, which is ${money(Math.abs(diff))} ${diff >= 0 ? 'above' : 'below'} it.`;
    return `<section class="kpis">
        <div class="kpi"><div class="label">Your plan was saved</div><div class="value small">${esc(b.date)}</div><div class="hint">starting at ${compact(b.start)}</div></div>
        <div class="kpi"><div class="label">Latest balance</div><div class="value">${latest ? compact(latest.total) : '—'}</div><div class="hint">${latest ? esc(latest.date) : 'none yet'}</div></div>
        <div class="kpi"><div class="label">Compared with plan</div><div class="value${tone ? ' ' + tone : ''}">${word || '—'}</div></div></section>
      <section class="card"><h2>Actual balances against your plan</h2>
        <div class="legend"><span><i class="l-median"></i>Planned median</span><span><i class="l-band2"></i>Middle half</span><span><i class="l-band1"></i>80% of outcomes</span><span><i class="l-actual"></i>Your balances</span></div>
        ${progressChart({ years, rows, points: pts, startLabel: b.date.slice(0, 4), W: window.matchMedia('(max-width: 599px)').matches ? 360 : 640 })}
        <p class="hint">${note} The band is future dollars from the plan as it was saved, so later changes to your inputs do not move it. Balances only count contributions and growth, so a big withdrawal will show as behind.</p>
        <details><summary>View as table</summary><div class="scroll-x"><table class="t"><thead><tr><th>Date</th><th class="num">Total balance</th></tr></thead><tbody>${tableRows || '<tr><td colspan="2">No balances yet</td></tr>'}</tbody></table></div></details></section>
      <section class="card"><h2>Keep it current</h2>
        <p class="hint">Open an account, change its balances, and save. Each save adds a point to this chart, dated by the account's "balances are as of" date. Changing the plan's inputs does not move the saved band. Save a fresh plan whenever you change course.</p>
        <div class="row"><button class="btn secondary" data-action="plan-baseline">Replace saved plan with today's projection</button></div></section>
      <div class="banner warn">${DISCLAIMER}</div>`;
  }


  /* ---------- retirement: spending, other income, glide path ---------- */

  const sigOf = (p) => JSON.stringify({ ...p, baseline: null, history: null });

  /** Healthcare inputs: the gap before Medicare, Medicare, a care scenario, and the dated premium table. */
  function healthCard(p) {
    const h = p.health;
    const d = (path, v, step = 100) => `<input type="number" min="0" step="${step}" inputmode="decimal" data-pf="${path}" data-dollars="1" value="${v / 100}">`;
    const gapWarn = h.enabled && p.retireAge < MEDICARE_AGE
      ? `<div class="banner warn"><b>Coverage gap risk:</b> you plan to retire at ${p.retireAge}, ${MEDICARE_AGE - p.retireAge} year${MEDICARE_AGE - p.retireAge === 1 ? '' : 's'} before Medicare starts at ${MEDICARE_AGE}. Private or marketplace coverage in those years can cost a lot and is easy to underestimate. Get a real quote for your area.</div>` : '';
    const body = h.enabled ? `${gapWarn}
        <h3>While you work</h3>
        <label>Your yearly cost for employer coverage, today's $ (for your information; it is not part of the retirement run)${d('health.workingCost', h.workingCost)}</label>
        <h3>Retired before ${MEDICARE_AGE} (until Medicare)</h3>
        <div class="plan-grid2"><label>Premiums per year, today's $${d('health.gap.premium', h.gap.premium)}</label>
          <label>Out-of-pocket per year, today's $${d('health.gap.oop', h.gap.oop)}</label></div>
        <h3>From ${MEDICARE_AGE} (Medicare)</h3>
        <div class="plan-grid3"><label>Supplement or Advantage premium per year${d('health.medicare.supplement', h.medicare.supplement)}</label>
          <label>Out-of-pocket per year${d('health.medicare.oop', h.medicare.oop)}</label>
          <label>Part B + D per year (blank = standard table below)<input type="number" min="0" step="100" inputmode="decimal" data-pf="health.medicare.premiumOverride" data-dollars="1" value="${h.medicare.premiumOverride === null ? '' : h.medicare.premiumOverride / 100}" placeholder="standard"></label></div>
        <p class="hint">Type a number in the last box if your own Part B and D premiums are higher, for example because of the income-based surcharge. Medicare itself does not cover most long-term care.</p>
        <label>Healthcare inflation (% a year)<input type="number" min="0" max="15" step="0.5" inputmode="decimal" data-pf="health.inflationPct" value="${h.inflationPct}"></label>
        <p class="hint">Healthcare costs have usually risen faster than prices in general (your general inflation is ${p.inflationPct}%). All amounts above are today's prices and grow at this rate.</p>
        <h3>Long-term care (a stress scenario)</h3>
        <label class="check"><input type="checkbox" data-pf="health.ltc.enabled"${h.ltc.enabled ? ' checked' : ''}> Add a period of paid care to the plan</label>
        ${h.ltc.enabled ? `<div class="plan-grid3"><label>Care starts at age<input type="number" min="40" max="110" step="1" inputmode="numeric" data-pf="health.ltc.startAge" value="${h.ltc.startAge}"></label>
          <label>Years of care<input type="number" min="1" max="20" step="1" inputmode="numeric" data-pf="health.ltc.years" value="${h.ltc.years}"></label>
          <label>Cost per year, today's $${d('health.ltc.cost', h.ltc.cost, 1000)}</label></div>
          <label>Insurance premium per year, until care starts (optional)${d('health.ltc.premium', h.ltc.premium)}</label>
          <p class="hint">This asks "what if I needed this much care", not "will I". Many people need none and some need much more. Insurance payouts are not modeled, so enter the care cost you would pay yourself.</p>` : ''}
        <details><summary>Standard Medicare premiums by year</summary>
          <div class="scroll-x"><table class="t tight-table"><thead><tr><th>Year</th><th>Part B (per month)</th><th>Part D (per month)</th></tr></thead><tbody>
          ${h.premiums.map((r, i) => `<tr><td><input type="number" min="2000" max="2100" step="1" data-pf="health.premiums.${i}.year" value="${r.year}" aria-label="Year"></td><td>${d(`health.premiums.${i}.partB`, r.partB, 0.1)}</td><td>${d(`health.premiums.${i}.partD`, r.partD, 0.1)}</td></tr>`).join('')}</tbody></table></div>
          <p class="hint">From CMS announcements for 2026. Verify them on medicare.gov and add a row each year. Your own Part D plan will differ. ${h.premiums.length >= MAX_PREMIUM_ROWS ? '' : '<button class="btn secondary small" data-action="plan-premium-add">+ Add a year</button>'}</p></details>` : '<p class="hint">Off: healthcare is not modeled, and spending is whatever you enter below. Turn it on to add the cost of health coverage before and after 65, kept separate from your other spending.</p>';
    return `<section class="card form"><h2>Healthcare costs</h2>
        <label class="check"><input type="checkbox" data-pf="health.enabled"${h.enabled ? ' checked' : ''}> Model healthcare costs separately</label>
        ${h.enabled ? '<p class="hint">Healthcare is paid on top of your retirement spending, so leave it out of that number to avoid counting it twice. Defaults are placeholders, not quotes.</p>' : ''}${body}</section>`;
  }

  /** What covers spending, healthcare by age, and the care stress comparison. */
  function healthResults(p, age, sum, opts) {
    const hs = sum.health;
    if (!hs) return '';
    const ages = [...new Set([p.retireAge, Math.min(MEDICARE_AGE, p.retirement.endAge - 1), ...Array.from({ length: 12 }, (_, i) => Math.ceil(p.retireAge / 5) * 5 + i * 5)])]
      .filter((a) => a >= p.retireAge && a < p.retirement.endAge).sort((a, b) => a - b);
    const infl = 1 + p.inflationPct / 100;
    const row = (a) => {
      const c = healthCostToday(p, a);
      const real = healthNominal(p, age, a) / infl ** (a - age); // today's dollars
      const scale = c.total ? real / c.total : 0;
      const part = (v) => (v ? money(v * scale) : '—');
      return `<tr><td>${a}</td><td class="num">${part(c.gap)}</td><td class="num">${part(c.medicare)}</td><td class="num">${part(c.ltc + c.ltcPremium)}</td><td class="num"><b>${money(real)}</b></td></tr>`;
    };
    const stress = ltcStress(p, (pl) => lifecycle(pl, opts));
    const pc = (v) => Math.round(v * 100) + '%';
    return `<section class="card"><h2>Healthcare in retirement</h2>
        <ul class="steps"><li>Year you retire (${p.retireAge}): <b>${money(hs.atRetire)}</b> a year, in today's dollars</li>
          ${hs.gapYears ? `<li><b>${hs.gapYears} year${hs.gapYears === 1 ? '' : 's'} before Medicare</b>: about ${money(hs.gapTotal)} in total, ${money(hs.gapCostYear)} the first year</li>` : `<li>No gap: you retire at or after ${MEDICARE_AGE}</li>`}
          <li>Added up from ${p.retireAge} to ${p.retirement.endAge}: about ${money(hs.lifetime)}, in today's dollars</li>
          ${hs.workingCost ? `<li>While working you pay about ${money(hs.workingCost)} a year for employer coverage (not in the retirement run)</li>` : ''}</ul>
        ${stress ? `<p><b>Care stress test:</b> ${hs.careYear ? `${p.health.ltc.years} years of care from ${p.health.ltc.startAge} (about ${money(hs.careYear)} the first year, today's dollars)` : ''} moves the chance the money lasts from <b>${pc(stress.chanceWithout)}</b> without care to <b>${pc(stress.chanceWith)}</b> with it. This is a what-if, not a prediction.</p>` : ''}
        <details><summary>Healthcare by age</summary><div class="scroll-x"><table class="t"><thead><tr><th>Age</th><th class="num">Before Medicare</th><th class="num">Medicare</th><th class="num">Care</th><th class="num">Total</th></tr></thead><tbody>${ages.map(row).join('')}</tbody></table></div>
        <p class="hint">Today's dollars, including healthcare costs rising faster than general inflation. A real year varies a lot with your health.</p></details></section>`;
  }

  function expensesCard(p, age, opts, success) {
    if (!p.expenses.length && !p.reserve.amount && !p.reserve.topUp) return '';
    const e = expensesSummary(p, age, opts, success);
    const pct = (x) => Math.round(x * 100) + '%';
    const lines = e.items.map((x) => `<li>${esc(x.name || 'Expense')}: ${x.payments ? `${x.payments} payment${x.payments > 1 ? 's' : ''}, ${money(x.total)} in today's dollars${x.outside ? ' (paid outside this plan)' : ''}` : 'no payment falls in your plan years'}</li>`).join('');
    return `<section class="card"><h2>Effect of planned expenses</h2>
        <ul class="steps">${lines}<li><b>Total: ${money(e.total)}</b> in today's dollars, ${money(e.fromPortfolio)} from your investments</li>
          ${e.chanceWithout === null ? '' : `<li>Chance the money lasts: <b>${pct(e.chanceWith)}</b> with these expenses and reserve, ${pct(e.chanceWithout)} without</li>`}</ul>
        <p class="hint">An estimate from the same simulation, not advice. Real costs change, and these are only the amounts you typed.</p></section>`;
  }


  /** The Social Security helper. Its inputs are kept only while the page is open: the plan stores just the Other income entry. */
  function socialSecurityCard(p, age) {
    const s = ui.ss;
    const fra = fullRetirementMonths(p.birthYear);
    const worked = s.worked ?? Math.max(0, age - 22);
    const left = Math.max(0, p.retireAge - age);
    const cr = creditCheck(worked, s.left ?? left);
    const claim = s.claim ?? fra;
    const est = s.est;
    let body = '<p class="hint">Enter your estimated monthly benefit at full retirement age from your own statement to see the comparison.</p>';
    if (est > 0) {
      const cmp = compareClaimAges(est * 100, p.birthYear, s.cut);
      const be = (x) => (x === null ? 'no break-even' : `about age ${x}`);
      const chosen = monthlyBenefit(est * 100, p.birthYear, claim, s.cut);
      body = `<div class="scroll-x"><table class="t"><thead><tr><th>Claim at</th><th>Per month</th><th>Per year</th></tr></thead><tbody>
          ${cmp.rows.map((r) => `<tr><td>${r.label}</td><td>${money(r.monthly)}</td><td>${money(r.monthly * 12)}</td></tr>`).join('')}</tbody></table></div>
        <p class="hint">Waiting from 62 to ${ageLabel(fra)} pays more in total after ${be(cmp.breakEven.fraVs62)}, and waiting from there to 70 after ${be(cmp.breakEven.seventyVsFra)}. This ignores inflation adjustments and investment returns, and it says nothing about how long you will live.</p>
        <p>Claiming at age ${Math.floor(claim / 12)}${claim % 12 ? ' and ' + (claim % 12) + ' months' : ''}: <b>${money(chosen)} a month</b>, ${money(chosen * 12)} a year in today's dollars.</p>
        <div class="row"><button class="btn small" data-action="plan-ss-apply">Use this in my plan</button></div>
        <p class="hint">Adds or updates a "Social Security" entry above. It starts at age ${Math.ceil(claim / 12)}, since the plan works in whole years, and rises with inflation.</p>`;
    }
    return `<section class="card form"><h2>Social Security helper</h2>
        <div class="plan-grid3">
          <label>Monthly benefit at full retirement age, today's $<input type="number" min="0" step="50" inputmode="decimal" data-ss="est" value="${est ?? ''}"></label>
          <label>Claim at age (months allowed)<select data-ss="claim">${Array.from({ length: (MAX_CLAIM_AGE - MIN_CLAIM_AGE) * 12 + 1 }, (_, i) => MIN_CLAIM_AGE * 12 + i).filter((m) => m % 12 === 0 || m === fra).map((m) => `<option value="${m}"${m === claim ? ' selected' : ''}>${ageLabel(m)}${m === fra ? ' (full retirement age)' : ''}</option>`).join('')}</select></label>
          <label>Benefit cut to test (%)<input type="number" min="0" max="100" step="5" inputmode="decimal" data-ss="cut" value="${s.cut}"></label></div>
        <div class="plan-grid2">
          <label>Years you have worked in US-covered jobs<input type="number" min="0" max="60" step="1" inputmode="numeric" data-ss="worked" value="${worked}"></label>
          <label>Years you still expect to work<input type="number" min="0" max="60" step="1" inputmode="numeric" data-ss="left" value="${s.left ?? left}"></label></div>
        <p class="hint">${cr.eligible ? `Likely eligible: about ${cr.total} of the 40 work credits needed by the time you stop working.` : `Not yet eligible at this pace: about ${cr.total} of 40 credits by the time you stop working, so roughly ${cr.shortfallYears} more year${cr.shortfallYears === 1 ? '' : 's'} of covered work.`} You earn up to 4 credits a year, so 40 credits is 10 years. Work outside the US is not counted, and no totalization agreement is assumed.</p>
        ${body}
        <p class="hint">Your estimate comes from the statement in your own account at ssa.gov, which you open yourself: this app makes no requests. Your full retirement age is ${ageLabel(fra)}. The numbers are estimates from your own entry, not advice, and they ignore taxes on benefits, spousal and survivor benefits, work-while-claiming limits, and future law changes. The cut test lowers every amount above by that percentage to see how much your plan relies on it.</p></section>`;
  }

  function housingCard(p) {
    const h = p.housing;
    const d = (k, step = 100) => `<input type="number" min="0" step="${step}" inputmode="decimal" data-pf="housing.${k}" data-dollars="1" value="${h[k] / 100}">`;
    const n = (k, min, max, step) => `<input type="number" min="${min}" max="${max}" step="${step}" inputmode="decimal" data-pf="housing.${k}" value="${h[k]}">`;
    const own = h.type === 'mortgage' || h.type === 'owned';
    const typeSel = `<label>Housing in retirement<select data-pf="housing.type">${[['none', 'Not modeled (included in my spending)'], ['rent', 'Rent'], ['mortgage', 'Own, with a mortgage'], ['owned', 'Own outright']].map(([v, l]) => `<option value="${v}"${h.type === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
    let fields = '';
    if (h.type === 'rent') fields = `<div class="plan-grid2"><label>Rent per month, today's $${d('rentMonthly')}</label><label>Yearly rent increase (%)${n('rentGrowthPct', 0, 20, 0.5)}</label></div>`;
    if (h.type === 'mortgage') fields += `<div class="plan-grid3"><label>Balance left, $${d('balance', 1000)}</label><label>Interest rate (%)${n('ratePct', 0, 25, 0.125)}</label><label>Payment per month, $${d('payment')}</label></div>`;
    if (own) fields += `<div class="plan-grid3"><label>Property tax per year, today's $${d('propertyTax', 100)}</label><label>Insurance per year, today's $${d('insurance', 100)}</label><label>HOA per month, today's $${d('hoa')}</label></div>
      <div class="plan-grid3"><label>Upkeep based on<select data-pf="housing.upkeepMode"><option value="pct"${h.upkeepMode === 'pct' ? ' selected' : ''}>A share of home value</option><option value="amount"${h.upkeepMode === 'amount' ? ' selected' : ''}>A yearly amount</option></select></label>
        ${h.upkeepMode === 'pct' ? `<label>Upkeep (% of value per year)${n('upkeepPct', 0, 10, 0.25)}</label>` : `<label>Upkeep per year, today's $${d('upkeepAmount', 100)}</label>`}
        <label>Home value, today's $${d('homeValue', 5000)}</label></div>
      ${h.upkeepMode === 'pct' ? `<div class="plan-grid2"><label>Home value growth per year (%)${n('appreciationPct', -5, 15, 0.5)}</label></div>` : ''}`;
    const hint = h.type === 'none' ? 'Off: your spending below is one flat number that rises with inflation. Turn this on to model rent or a mortgage separately.'
      : `Your spending number below now means everything except housing. ${h.type === 'rent' ? 'Rent steps up each year by the increase you type.' : h.type === 'mortgage' ? 'The mortgage payment stays fixed and stops when the loan is paid off. Property tax, insurance, HOA and upkeep keep going and rise with inflation.' : 'Property tax, insurance, HOA and upkeep rise with inflation.'} Home value is only used to size upkeep. It is never counted as money you can spend. Enter your own numbers, nothing is looked up.`;
    return `<section class="card form"><h2>Housing</h2>${typeSel}${fields}<p class="hint">${hint}</p></section>`;
  }

  function housingResult(p, age) {
    const hs = housingSummary(p, age);
    if (!hs) return '';
    const pct = hs.share === null ? '' : ` (${Math.round(hs.share * 100)}% of the total)`;
    let loan = '';
    if (hs.payoff) {
      const pf = hs.payoff;
      loan = pf.never ? `<li>The mortgage payment does not cover the monthly interest, so the loan never pays off as entered. Check the balance, rate and payment.</li>`
        : pf.months === null ? '<li>The mortgage runs past 100 years as entered. Check the payment.</li>'
        : pf.months === 0 ? '<li>No mortgage balance entered.</li>'
        : `<li>Mortgage paid off in about <b>${Math.floor(pf.months / 12)} years ${pf.months % 12} months</b> (age ${Math.round(pf.age * 10) / 10}), ${hs.paidOffBeforeRetire ? 'before you retire' : 'after you retire'}. Interest still to pay: <b>${money(pf.totalInterest)}</b> in the dollars of each payment, not adjusted for inflation.</li>`;
    }
    const step = Math.max(1, Math.ceil(hs.rows.length / 12));
    const rows = hs.rows.filter((r, i) => i % step === 0 || r.age === p.retireAge).map((r) => `<tr><td>${r.age}${r.age === p.retireAge ? ' (retire)' : ''}</td><td class="num">${money(r.total)}</td><td class="num">${money(r.rent + r.mortgage)}</td><td class="num">${money(r.owner)}</td></tr>`).join('');
    return `<section class="card"><h2>Housing in retirement</h2>
        <ul class="steps"><li>First year of retirement (age ${p.retireAge}): housing <b>${money(hs.atRetire)}</b>, everything else ${money(hs.everythingElse)}, total ${money(hs.totalSpending)} a year${pct}. Today's dollars.</li>${loan}</ul>
        <details><summary>Housing cost by age</summary><div class="scroll-x"><table class="t"><thead><tr><th>Age</th><th class="num">Total a year</th><th class="num">${p.housing.type === 'rent' ? 'Rent' : 'Mortgage'}</th><th class="num">Ownership costs</th></tr></thead><tbody>${rows}</tbody></table></div></details>
        <p class="hint">Today's dollars a year. A fixed mortgage payment is worth less each year in today's dollars. An estimate from the numbers you entered, not advice.</p></section>`;
  }

  function retirementView() {
    const p = plan();
    const now = new Date();
    const age = ageNow(p, now);
    const g = p.glide;
    const share = stockShare(p);
    const incomeRows = p.income.map((it, i) => `<div class="card holding form">
        <div class="row between"><h2>${esc(it.name || 'Income ' + (i + 1))}</h2><button class="btn secondary small" data-action="plan-income-del" data-i="${i}">Remove</button></div>
        <div class="plan-grid3">
          <label>Name<input type="text" data-pf="income.${i}.name" value="${esc(it.name)}" maxlength="80" autocomplete="off" placeholder="Social Security"></label>
          <label>Per year, today's $<input type="number" min="0" step="500" inputmode="decimal" data-pf="income.${i}.amount" data-dollars="1" value="${it.amount / 100}"></label>
          <label>Starts at age<input type="number" min="40" max="100" step="1" inputmode="numeric" data-pf="income.${i}.startAge" value="${it.startAge}"></label></div>
        <label class="check"><input type="checkbox" data-pf="income.${i}.cola"${it.cola ? ' checked' : ''}> Rises with inflation (like Social Security)</label>
        <p class="hint">${it.cola ? 'Keeps its buying power: it is worth the same in today\'s dollars every year.' : `Fixed in dollars from the day it starts, so inflation erodes it. It is the amount shown, in today's dollars, as of age ${it.startAge}.`}</p></div>`).join('');
    const srcOpts = (sel) => `<option value="portfolio"${sel === 'portfolio' ? ' selected' : ''}>Any account</option>${p.accounts.map((a) => `<option value="${esc(a.id)}"${sel === a.id ? ' selected' : ''}>${esc(a.name || a.type)} first</option>`).join('')}<option value="outside"${sel === 'outside' ? ' selected' : ''}>Savings outside this plan</option>`;
    const expenseRows = p.expenses.map((it, i) => `<div class="card holding form">
        <div class="row between"><h2>${esc(it.name || 'Expense ' + (i + 1))}</h2><button class="btn secondary small" data-action="plan-expense-del" data-i="${i}">Remove</button></div>
        <div class="plan-grid3">
          <label>Name<input type="text" data-pf="expenses.${i}.name" value="${esc(it.name)}" maxlength="80" autocomplete="off" placeholder="Replacement car"></label>
          <label>Each payment, today's $<input type="number" min="0" step="500" inputmode="decimal" data-pf="expenses.${i}.amount" data-dollars="1" value="${it.amount / 100}"></label>
          <label>First paid at age<input type="number" min="0" max="110" step="1" inputmode="numeric" data-pf="expenses.${i}.startAge" value="${it.startAge}"></label></div>
        <div class="plan-grid3">
          <label>Paid each year for<input type="number" min="1" max="40" step="1" inputmode="numeric" data-pf="expenses.${i}.years" value="${it.years}"></label>
          <label>Repeats every (years, 0 = never)<input type="number" min="0" max="60" step="1" inputmode="numeric" data-pf="expenses.${i}.repeatEvery" value="${it.repeatEvery}"></label>
          <label>Last start age (blank = to the end)<input type="number" min="0" max="110" step="1" inputmode="numeric" data-pf="expenses.${i}.untilAge" value="${it.untilAge ?? ''}"></label></div>
        <label>Paid from<select data-pf="expenses.${i}.source">${srcOpts(it.source)}</select></label>
        <p class="hint">${it.years > 1 ? `${it.years} yearly payments, like tuition. ` : 'A one-time payment. '}Each payment is taken in the first month of its year and grows with inflation to then. ${it.source === 'outside' ? 'Paid from savings outside this plan, so it is listed but does not change the results.' : 'If the chosen account runs short, the rest comes from your other accounts.'}</p></div>`).join('');
    const rs = p.reserve;
    const expenseCards = `<section class="card"><div class="row between"><h2>Planned expenses</h2><button class="btn small" data-action="plan-expense-add"${p.expenses.length >= MAX_EXPENSES ? ' disabled' : ''}>+ Add expense</button></div>
        <p class="hint">${p.expenses.length ? '' : 'One-off or repeating costs: a car every 10 years, a child\'s college (set it to pay for 4 years from a 529 account), a home repair. '}Enter today's prices. Nothing is looked up for you.</p>${expenseRows}</section>
      <section class="card form"><h2>Reserve to keep untouched</h2>
        <div class="plan-grid2">
          <label>Keep at least, today's $<input type="number" min="0" step="1000" inputmode="decimal" data-pf="reserve.amount" data-dollars="1" value="${rs.amount / 100}"></label>
          <label>Raise it each year by, today's $<input type="number" min="0" step="500" inputmode="decimal" data-pf="reserve.topUp" data-dollars="1" value="${rs.topUp / 100}"></label></div>
        <p class="hint">A flexible family or emergency fund. The simulation never spends it: any month when spending or an expense would take your investments below the reserve counts as the money running out. It stays invested and is part of your balances on the chart.</p></section>`;
    const setup = `<section class="card form"><h2>Retirement spending</h2>
        <div class="plan-grid3">
          <label>${p.housing.type === 'none' ? 'Spend per year' : 'Other spending per year (not housing)'}, today's $<input type="number" min="0" step="1000" inputmode="decimal" data-pf="retirement.spending" data-dollars="1" value="${p.retirement.spending / 100}"></label>
          <label>Retire at age<input type="number" min="30" max="90" step="1" inputmode="numeric" data-pf="retireAge" value="${p.retireAge}"></label>
          <label>Plan until age<input type="number" min="60" max="110" step="1" inputmode="numeric" data-pf="retirement.endAge" value="${p.retirement.endAge}"></label></div>
        <p class="hint">Spending rises with inflation (${p.inflationPct}% a year) and is taken from your investments as the amount you withdraw, before any tax. If you think of spending as after-tax, raise it by roughly your tax rate. Planning to a later age is safer: nobody knows how long retirement lasts. ${p.accounts.some((a) => a.type === '529 education' && a.holdings.length) ? '529 accounts are earmarked for education, so they are left out of this retirement projection.' : ''}
          ${p.goal.type === 'income' ? ` Your goal income is ${money(p.goal.income)} a year.` : ''}
          <button class="btn secondary small" data-action="plan-spend-from-goal"${p.goal.type === 'income' ? '' : ' disabled'}>Use my goal income</button></p></section>
      ${housingCard(p)}
      <section class="card"><div class="row between"><h2>Other income</h2><button class="btn small" data-action="plan-income-add"${p.income.length >= MAX_INCOME ? ' disabled' : ''}>+ Add income</button></div>
        <p class="hint">${p.income.length ? 'Other income lowers what your investments must pay.' : 'Social Security, a pension, or part-time work. Type in the estimate from your own statement, in today\'s dollars. Nothing is looked up for you.'}</p>${incomeRows}</section>
      ${socialSecurityCard(p, age)}
      ${expenseCards}
      ${healthCard(p)}
      <section class="card form"><h2>Glide path: shift toward bonds over time</h2>
        <label class="check"><input type="checkbox" data-pf="glide.enabled"${g.enabled ? ' checked' : ''}> Move money from stocks to bonds as I get older</label>
        ${g.enabled ? `<div class="plan-grid2">
          <label>Start at age<input type="number" min="18" max="110" step="1" inputmode="numeric" data-pf="glide.fromAge" value="${g.fromAge}"></label>
          <label>Reach the target by age<input type="number" min="18" max="110" step="1" inputmode="numeric" data-pf="glide.toAge" value="${g.toAge}"></label></div>
          <div class="plan-grid2">
          <label>Stocks at the start (% of stocks and bonds)<input type="number" min="0" max="100" step="5" inputmode="decimal" data-pf="glide.startStockPct" value="${g.startStockPct ?? ''}" placeholder="${share ?? ''} (what I hold now)"></label>
          <label>Stocks at the end (%)<input type="number" min="0" max="100" step="5" inputmode="decimal" data-pf="glide.endStockPct" value="${g.endStockPct}"></label></div>
          <p class="hint">Once a year, each account's stock and bond money is rebalanced to the share for your age, moving in a straight line and then holding at the end share. Cash and money market holdings are left alone, and rebalancing is assumed to cost no tax. Less stock usually means a narrower range of outcomes but a lower average.</p>
          ${share === null ? '<p class="hint">Add a stock or bond fund to an account for this to do anything.</p>' : ''}` : '<p class="hint">Off: your stock and bond funds simply grow at their own rates, with no rebalancing.</p>'}
        <div class="row"><button class="btn secondary" data-action="plan-reset-retirement">Reset retirement settings</button></div></section>`;
    if (!hasAccounts(p)) return `<section class="card empty"><h2>Add an account first</h2><p>The retirement projection needs at least one account with a balance.</p><button class="btn" data-action="plan-sub" data-sub="accounts">Go to Accounts</button></section>${setup}`;
    const opts = { age, startMonth: (now.getMonth() + 1) % 12 };
    const sim = lifecycle(p, opts);
    if (!sim.ok) {
      const why = sim.reason === 'end-before-retire' ? `Your plan-until age (${p.retirement.endAge}) must be after your retirement age (${p.retireAge}).` : 'Check your ages.';
      return `<section class="card empty"><h2>Check your ages</h2><p>${why}</p></section>${setup}<div class="banner warn">${DISCLAIMER}</div>`;
    }
    const sum = retirementSummary(p, sim, age);
    const infl = p.inflationPct;
    const real = ui.real;
    const show = (v, y) => (real ? toToday(v, y, infl) : v);
    const rows = sim.percentiles.map((row, y) => row.map((v) => show(v, y)));
    const N = sim.years;
    const chance = Math.round(sim.success * 100);
    const tone = chance >= 85 ? ' pos' : chance < 60 ? ' neg' : '';
    const atRetire = rows[sim.accYears];
    const when = (a) => (a === null ? 'does not run out' : `runs out by about age ${Math.round(a)}`);
    const tableYears = [...new Set([0, sim.accYears, ...Array.from({ length: Math.floor(N / 5) }, (_, i) => (i + 1) * 5), N])].sort((a, b) => a - b);
    const sust = ui.sustain && ui.sustain.sig === sigOf(p) ? ui.sustain : null;
    const incomeLines = sum.income.length ? sum.income.map((x) => `<li>${esc(x.name || 'Other income')}: ${x.today > 0 ? money(x.today) + ' a year' : `starts at ${x.startAge}, after you retire`}</li>`).join('') : '<li>No other income entered</li>';
    return `${setup}
      <section class="kpis four">
        <div class="kpi"><div class="label">Chance the money lasts</div><div class="value${tone}">${chance}%</div><div class="hint">to age ${p.retirement.endAge}</div></div>
        <div class="kpi"><div class="label">Typical at ${p.retireAge}</div><div class="value">${compact(atRetire[2])}</div><div class="hint">median, ${real ? "today's" : 'future'} dollars</div></div>
        <div class="kpi"><div class="label">Investments must pay</div><div class="value">${money(sum.fromPortfolio)}</div><div class="hint">per year at ${p.retireAge}, today's $</div></div>
        <div class="kpi"><div class="label">First-year withdrawal</div><div class="value">${sum.withdrawalRate === null ? '—' : (sum.withdrawalRate * 100).toFixed(1) + '%'}</div><div class="hint">of the typical balance</div></div></section>
      <section class="card"><div class="row between"><h2>Your money through retirement</h2>
          <span class="seg" role="group" aria-label="Dollar type">
            <button class="btn small${real ? '' : ' secondary'}" data-action="plan-real" data-real="1" aria-pressed="${real}">Today's dollars</button>
            <button class="btn small${real ? ' secondary' : ''}" data-action="plan-real" data-real="0" aria-pressed="${!real}">Future dollars</button></span></div>
        <div class="legend"><span><i class="l-median"></i>Median</span><span><i class="l-band2"></i>Middle half</span><span><i class="l-band1"></i>80% of outcomes</span></div>
        ${fanChart({ rows, age0: age, retireAt: sim.accYears, W: window.matchMedia('(max-width: 599px)').matches ? 360 : 640 })}
        <p class="hint">Every simulated future starts with ${money(sim.start)} today, adds your contributions until ${p.retireAge}, then pays for ${money(sum.spending)} a year of spending${p.housing.type === 'none' ? '' : ' including housing'} (today's dollars)${p.income.length ? ' less your other income' : ''}.
          The paths that run out of money stay at zero, so the lower bands reach zero before the median does.
          ${chance >= 100 ? 'No simulated future ran out.' : `In ${100 - chance}% of the futures the money ran out before ${p.retirement.endAge}; the unluckiest 10% ${when(sum.ranOutBy.tenth)}.`}</p>
        <details><summary>View as table</summary><div class="scroll-x"><table class="t"><thead><tr><th>Age</th><th class="num">Low (10th)</th><th class="num">25th</th><th class="num">Median</th><th class="num">75th</th><th class="num">High (90th)</th></tr></thead><tbody>
          ${tableYears.map((y) => `<tr><td>${age + y}${y === sim.accYears ? ' (retire)' : ''}</td>${rows[y].map((v) => `<td class="num">${money(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details></section>
      <section class="card"><h2>What covers spending at ${p.retireAge}</h2>
        <ul class="steps"><li>Spending: ${money(sum.spending)} a year (today's dollars)</li>${incomeLines}
          ${sum.housing > 0 ? `<li>Housing: ${money(sum.housing)} a year, plus everything else ${money(sum.everythingElse)}</li>` : ''}
          ${sum.health ? `<li>Healthcare: ${money(sum.health.atRetire)} a year (separate, added on top)</li>` : ''}
          <li><b>From your investments: ${money(sum.fromPortfolio)} a year</b></li></ul>
        <p class="hint">Rule-of-thumb check: ${sum.withdrawalRate === null ? 'there is no typical balance to compare with.' : `taking ${(sum.withdrawalRate * 100).toFixed(1)}% of the typical balance in year one. Many planners treat about 4% as a starting point for a 30-year retirement, and less for a longer one. This is a rule of thumb, not a guarantee.`}
          Other income that starts after you retire is not counted in this first year, but it is in the simulation.</p></section>
      ${housingResult(p, age)}
      ${healthResults(p, age, sum, opts)}
      ${expensesCard(p, age, opts, sim.success)}
      <section class="card"><h2>How much could you spend?</h2>
        ${sust ? `<ul class="steps"><li>With a 90% chance the money lasts: about <b>${money(sust.s90)}</b> a year</li><li>With a 75% chance: about <b>${money(sust.s75)}</b> a year</li><li>With a 50% chance: about <b>${money(sust.s50)}</b> a year</li></ul>
          <p class="hint">Today's dollars, rising with inflation, with the same assumptions, housing and other income as above. This is the part of spending that is not housing. Higher spending means a lower chance.</p>` : '<p class="hint">Find the yearly spending that gives a 90%, 75%, or 50% chance of the money lasting to your plan-until age.</p>'}
        <button class="btn secondary" data-action="plan-sustain">${sust ? 'Recalculate' : 'Calculate'}</button></section>
      <div class="banner warn">${DISCLAIMER} Retirement results also depend on how long you live, what you spend, taxes, ${p.health.enabled ? 'how your health costs actually turn out' : 'health costs (not modeled while healthcare is off)'}, and the order of good and bad years, none of which a model can know.</div>`;
  }

  /* ---------- assumptions ---------- */

  function assumptionsView() {
    const p = plan();
    const a = p.assumptions;
    const f = (path, v, step, min, max) => `<input type="number" step="${step}" min="${min}" max="${max}" inputmode="decimal" data-pf="${path}" value="${v}">`;
    return `<section class="card form"><h2>About you</h2>
        <div class="plan-grid2"><label>Year you were born${f('birthYear', p.birthYear, 1, 1900, new Date().getFullYear())}</label>
          <label>Retire at age${f('retireAge', p.retireAge, 1, 30, 90)}</label></div>
        <p class="hint">Age now: ${ageNow(p)}. Contributions stop at retirement and the projection ends there.</p></section>
      <section class="card form"><h2>Market assumptions</h2>
        <p class="hint">Per year, before inflation. The defaults are modest long-run guesses, not predictions. Change them to see how much the answer depends on them.</p>
        <div class="scroll-x"><table class="t"><thead><tr><th>Asset class</th><th>Expected return (%)</th><th>Volatility (%)</th></tr></thead><tbody>
          <tr><td>Stocks</td><td>${f('assumptions.stockMu', a.stockMu, 0.5, -5, 20)}</td><td>${f('assumptions.stockSd', a.stockSd, 0.5, 0, 60)}</td></tr>
          <tr><td>Bonds</td><td>${f('assumptions.bondMu', a.bondMu, 0.5, -5, 20)}</td><td>${f('assumptions.bondSd', a.bondSd, 0.5, 0, 40)}</td></tr>
          <tr><td>Money market and cash</td><td colspan="2" class="hint">Uses the yield you enter on each holding</td></tr></tbody></table></div>
        <div class="plan-grid3"><label>Inflation (%)${f('inflationPct', p.inflationPct, 0.1, 0, 15)}</label>
          <label>Withdrawal rate (%)${f('withdrawalPct', p.withdrawalPct, 0.1, 1, 15)}</label>
          <label>Stock and bond correlation${f('assumptions.corr', a.corr, 0.1, -1, 1)}</label></div>
        <div class="row"><button class="btn secondary" data-action="plan-reset">Reset market assumptions</button></div></section>
      <section class="card form"><h2>Taxes (after-tax view)</h2>
        <div class="plan-grid3"><label>Tax rate on Traditional withdrawals (%)${f('tax.retireRatePct', p.tax.retireRatePct, 1, 0, 60)}</label>
          <label>Capital gains rate, taxable account (%)${f('tax.capGainsPct', p.tax.capGainsPct, 1, 0, 60)}</label>
          <label>Yearly tax drag on taxable (%)${f('tax.dragPct', p.tax.dragPct, 0.1, 0, 5)}</label></div>
        <p class="hint">Your average tax rate in retirement, not your top bracket. The drag is tax paid on dividends and interest each year in a taxable account. Defaults are placeholders: set them to what fits you.</p>
        <div class="row"><button class="btn secondary" data-action="plan-reset-tax">Reset tax assumptions</button></div></section>
      <section class="card form"><h2>Contribution limits (dollars per year)</h2>
        <div class="scroll-x"><table class="t tight-table"><thead><tr><th>Year</th><th>IRA</th><th>IRA 50+ extra</th><th>401(k)</th><th>401(k) 50+ extra</th><th>401(k) 60-63 extra</th></tr></thead><tbody>
          ${p.limits.map((l, i) => `<tr><td><input type="number" min="2000" max="2100" step="1" data-pf="limits.${i}.year" value="${l.year}" aria-label="Year"></td>${['ira', 'iraCatch50', 'k401', 'k401Catch50', 'k401Catch6063'].map((k) => `<td><input type="number" min="0" step="100" inputmode="decimal" data-pf="limits.${i}.${k}" data-dollars="1" value="${l[k] / 100}" aria-label="${k}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <p class="hint">From IRS announcements for 2026 and 2027. Verify them on irs.gov, and add a row each year when the IRS announces new numbers. The IRA limit covers all your IRAs together, and the 401(k) limit is what you defer, not what an employer adds. The 60-63 extra replaces the 50+ extra in those years.</p>
        <div class="row"><button class="btn secondary" data-action="plan-limit-add">Add next year</button><button class="btn secondary" data-action="plan-reset-limits">Reset limits</button></div></section>
      <section class="card"><h2>How the simulation works</h2>
        <ul class="steps"><li>It plays out 1,000 possible futures month by month, with random good and bad markets drawn from the numbers above.</li>
          <li>Each month it adds your contributions, using the monthly amounts you entered, and takes out each fund's expense ratio.</li>
          <li>The chart shows where those futures land: the median, the middle half, and the range of 80%.</li>
          <li>It uses the same random numbers every time, so the picture only changes when you change an input.</li>
          <li>Everything runs on this device. No prices or other data are downloaded.</li></ul></section>
      <div class="banner warn">${DISCLAIMER}</div>`;
  }

  /* ---------- screen ---------- */

  ui.render = () => {
    if (ui.editing) return editorView();
    const tabs = [['accounts', 'Accounts'], ['projection', 'Projection'], ['retirement', 'Retirement'], ['progress', 'Progress'], ['assumptions', 'Assumptions']]
      .map(([k, l]) => `<button class="btn small${ui.sub === k ? '' : ' secondary'}" data-action="plan-sub" data-sub="${k}"${ui.sub === k ? ' aria-current="true"' : ''}>${l}</button>`).join('');
    return `<div class="row">${tabs}</div>${{ accounts: accountsView, projection: projectionView, retirement: retirementView, progress: progressView, assumptions: assumptionsView }[ui.sub]()}`;
  };

  /* ---------- events (return true when handled) ---------- */

  const setPath = (obj, path, value) => {
    const keys = path.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => o[k], obj)[last] = value;
  };

  ui.click = async (a) => {
    const act = a.dataset.action;
    if (!act?.startsWith('plan-')) return false;
    const p = plan();
    if (act === 'plan-sub') { ui.sub = a.dataset.sub; deps.rerender(); return true; }
    if (act === 'plan-real') { ui.real = a.dataset.real === '1'; if (ui.sub === 'retirement') deps.rerender(); else document.querySelector('#proj-out').innerHTML = resultsView(); return true; }
    if (act === 'plan-sustain') {
      const now = new Date();
      const o = { age: ageNow(p, now), startMonth: (now.getMonth() + 1) % 12 };
      ui.sustain = { sig: sigOf(p), s90: sustainableSpending(p, o, 0.9), s75: sustainableSpending(p, o, 0.75), s50: sustainableSpending(p, o, 0.5) };
      deps.rerender(); return true;
    }
    if (act === 'plan-income-add') { await save({ ...p, income: [...p.income, { ...newIncome(), id: uuid().slice(0, 12), name: p.income.length ? '' : 'Social Security' }] }); deps.rerender(); return true; }
    if (act === 'plan-ss-apply') {
      const s = ui.ss;
      if (!(s.est > 0)) return true;
      const e = incomeEntry(s.est * 100, p.birthYear, s.claim ?? fullRetirementMonths(p.birthYear), s.cut);
      const at = p.income.findIndex((x) => x.name === 'Social Security');
      if (at < 0 && p.income.length >= MAX_INCOME) { deps.toast('Remove an income entry first.'); return true; }
      const income = at < 0 ? [...p.income, { ...newIncome(), id: uuid().slice(0, 12), ...e }] : p.income.map((x, i) => (i === at ? { ...x, ...e } : x));
      await save({ ...p, income }); deps.toast('Social Security added to Other income'); deps.rerender(); return true;
    }
    if (act === 'plan-income-del') { await save({ ...p, income: p.income.filter((_, i) => i !== +a.dataset.i) }); deps.rerender(); return true; }
    if (act === 'plan-expense-add') { await save({ ...p, expenses: [...p.expenses, { ...newExpense(), id: uuid().slice(0, 12) }] }); deps.rerender(); return true; }
    if (act === 'plan-expense-del') { await save({ ...p, expenses: p.expenses.filter((_, i) => i !== +a.dataset.i) }); deps.rerender(); return true; }
    if (act === 'plan-premium-add') {
      const last = p.health.premiums.at(-1);
      await save({ ...p, health: { ...p.health, premiums: [...p.health.premiums, { year: (last?.year ?? new Date().getFullYear()) + 1, partB: last?.partB ?? 0, partD: last?.partD ?? 0 }] } });
      deps.rerender(); return true;
    }
    if (act === 'plan-spend-from-goal') { await save({ ...p, retirement: { ...p.retirement, spending: p.goal.income } }); deps.rerender(); return true; }
    if (act === 'plan-reset-retirement') {
      await save({ ...p, retirement: { ...DEFAULT_RETIREMENT }, glide: { ...DEFAULT_GLIDE, toAge: p.retireAge }, income: [], expenses: [], reserve: { amount: 0, topUp: 0 }, housing: { ...DEFAULT_HOUSING }, health: newHealth() });
      deps.toast('Retirement settings reset'); deps.rerender(); return true;
    }
    const redrawResults = () => { document.querySelector('#proj-out').innerHTML = resultsView(); return true; };
    if (act === 'plan-tax') { ui.afterTax = a.dataset.tax === '1'; return redrawResults(); }
    if (act === 'plan-cmp-on') { ui.cmp = { retireAge: Math.min(90, p.retireAge + 3), extra: 200, stockPct: null, muDelta: 0 }; return redrawResults(); }
    if (act === 'plan-cmp-off') { ui.cmp = null; return redrawResults(); }
    if (act === 'plan-baseline') {
      if (p.baseline && !(await deps.askConfirm('Replace your saved plan with today\'s projection? Past balances stay, but they will be measured against the new range.', 'Replace'))) return true;
      const b = makeBaseline(p);
      if (!b) { deps.toast('Add an account and check your ages first.'); return true; }
      await save({ ...p, baseline: b });
      deps.toast('Saved today\'s projection as your plan');
    } else if (act === 'plan-reset-tax') {
      await save({ ...p, tax: { ...DEFAULT_TAX } });
      deps.toast('Tax assumptions reset to the defaults');
    } else if (act === 'plan-reset-limits') {
      await save({ ...p, limits: DEFAULT_LIMITS.map((l) => ({ ...l })) });
      deps.toast('Contribution limits reset. Verify them on irs.gov.');
    } else if (act === 'plan-limit-add') {
      const last = p.limits[p.limits.length - 1] ?? DEFAULT_LIMITS[DEFAULT_LIMITS.length - 1];
      await save({ ...p, limits: [...p.limits, { ...last, year: last.year + 1 }] });
      deps.toast(`Added ${last.year + 1}, copied from ${last.year}. Update the amounts when the IRS announces them.`);
    } else if (act === 'plan-new') {
      const acct = newAccount(p.accounts.some((x) => x.type === 'Roth IRA') ? 'Taxable brokerage' : 'Roth IRA');
      ui.editing = { isNew: true, draft: { ...acct, id: uuid().slice(0, 12), asOf: new Date().toISOString().slice(0, 10) } };
    } else if (act === 'plan-edit') {
      const acct = p.accounts.find((x) => x.id === a.dataset.id);
      if (!acct) return true;
      ui.editing = { isNew: false, draft: JSON.parse(JSON.stringify(acct)) };
    } else if (act === 'plan-imp-preview') {
      showImportPreview();
    } else if (act === 'plan-imp-clear') ui.imp = null;
    else if (act === 'plan-imp-apply') {
      const im = ui.imp;
      const m = matchHoldings(ui.editing.draft.holdings, combineRows(parseHoldingsText(im.text).rows, parseHoldingsText(im.ratios).rows));
      const changes = m.changes.filter((_, k) => im.pick.has(`c${k}`));
      const added = m.unmatched.filter((_, k) => im.pick.has(`n${k}`));
      if (!changes.length && !added.length) { deps.toast('Tick at least one change first.'); return true; }
      ui.editing.draft.holdings = applyImport(ui.editing.draft.holdings, changes, added, () => uuid().slice(0, 12));
      ui.imp = null;
      deps.toast(`Applied ${changes.length + added.length} change${changes.length + added.length === 1 ? '' : 's'}. Save the account to keep them.`);
    } else if (act === 'plan-cancel') { ui.editing = null; ui.imp = null; }
    else if (act === 'plan-add-holding') ui.editing.draft.holdings.push({ ...newHolding(), id: uuid().slice(0, 12) });
    else if (act === 'plan-del-holding') ui.editing.draft.holdings.splice(+a.dataset.i, 1);
    else if (act === 'plan-fill') {
      const invest = deps.getInvesting();
      if (!invest.length) { deps.toast('No recurring investing found in your bank data yet.'); return true; }
      const monthly = Math.round(invest.reduce((s, r) => s + r.monthlyCost, 0));
      ui.editing.draft.holdings[+a.dataset.i].contrib = Array(12).fill(monthly);
      deps.toast(`Filled ${money(monthly)} a month from your recurring investing. Edit any month.`);
    } else if (act === 'plan-save') {
      const d = ui.editing.draft;
      if (!d.name.trim()) { deps.toast('Give the account a name.'); return true; }
      const next = normalizePlan({ ...p, accounts: ui.editing.isNew ? [...p.accounts, d] : p.accounts.map((x) => (x.id === d.id ? d : x)) });
      // Keep a history point whenever the balance changes, dated by the "as of" date (or today).
      const saved = next.accounts.find((x) => x.id === d.id);
      if (saved) {
        const date = saved.asOf || new Date().toISOString().slice(0, 10);
        const prev = next.history.filter((e) => e.acct === saved.id).pop();
        if (!prev || prev.balance !== accountBalance(saved) || prev.date !== date) next.history = recordBalance(next.history, saved.id, date, accountBalance(saved));
      }
      if (!next.baseline) next.baseline = makeBaseline(next);
      await save(next);
      ui.editing = null; ui.imp = null; ui.sub = 'accounts';
      deps.toast('Account saved');
    } else if (act === 'plan-delete') {
      const d = ui.editing.draft;
      if (!(await deps.askConfirm(`Remove "${d.name || 'this account'}" from your plan? Your bank data is not affected.`, 'Remove'))) return true;
      await save({ ...p, accounts: p.accounts.filter((x) => x.id !== d.id), history: p.history.filter((e) => e.acct !== d.id) });
      ui.editing = null; ui.imp = null;
    } else if (act === 'plan-reset') {
      await save({ ...p, assumptions: { ...DEFAULT_ASSUMPTIONS } });
      deps.toast('Market assumptions reset to the defaults');
    } else return false;
    deps.rerender();
    window.scrollTo(0, 0);
    return true;
  };

  /** Text, number, and select edits. Returns true when handled. */
  ui.change = async (t) => {
    const readNum = (fallback = 0) => { const n = parseFloat(t.value); return Number.isFinite(n) ? n : fallback; };
    if (ui.editing) {
      const d = ui.editing.draft;
      if (t.dataset.imp || t.dataset.impFile || t.dataset.impPick) {
        ui.imp ??= { text: '', ratios: '', open: true, shown: false, pick: new Set() };
        if (t.dataset.imp) ui.imp[t.dataset.imp] = t.value.slice(0, MAX_IMPORT_CHARS);
        else if (t.dataset.impPick) { if (t.checked) ui.imp.pick.add(t.dataset.impPick); else ui.imp.pick.delete(t.dataset.impPick); }
        else {
          const f = t.files[0];
          t.value = '';
          if (!f) return true;
          if (f.size > MAX_IMPORT_CHARS) { deps.toast('That file is too large. Paste only the holdings table.'); return true; }
          ui.imp.text = (await f.text()).slice(0, MAX_IMPORT_CHARS);
          showImportPreview();
          deps.rerender();
        }
        return true;
      }
      if (t.dataset.d) {
        if (t.dataset.dollars) d[t.dataset.d] = t.value === '' ? null : Math.max(0, Math.round(readNum() * 100));
        else d[t.dataset.d] = t.type === 'number' ? readNum() : t.value;
        if (t.dataset.redraw) deps.rerender();
        return true;
      }
      if (t.dataset.h !== undefined) {
        const h = d.holdings[+t.dataset.h];
        if (t.dataset.m !== undefined) {
          h.contrib[+t.dataset.m] = Math.max(0, Math.round(readNum() * 100));
          document.querySelector(`[data-yr="${t.dataset.h}"]`).textContent = money(holdingYearly(h));
        } else {
          const f = t.dataset.f;
          const oldKind = h.kind;
          h[f] = t.type === 'number' ? (t.dataset.dollars ? Math.max(0, Math.round(readNum() * 100)) : readNum()) : t.value;
          // Changing the kind swaps in that kind's usual yield, unless the person typed their own.
          if (f === 'kind' && h.yieldPct === (DEFAULT_YIELD[oldKind] ?? 0)) h.yieldPct = DEFAULT_YIELD[h.kind] ?? 0;
          if (t.dataset.redraw) deps.rerender();
        }
        return true;
      }
      return false;
    }
    if (t.dataset.ss) {
      const k = t.dataset.ss;
      if (k === 'est') ui.ss.est = t.value === '' ? null : Math.max(0, readNum());
      else if (k === 'claim') ui.ss.claim = Math.round(readNum());
      else if (k === 'cut') ui.ss.cut = Math.min(100, Math.max(0, readNum()));
      else ui.ss[k] = Math.max(0, Math.floor(readNum()));
      deps.rerender();
      return true;
    }
    if (t.dataset.cmp) {
      const f = t.dataset.cmp;
      if (f === 'stockPct') ui.cmp.stockPct = t.value === '' ? null : Math.min(100, Math.max(0, readNum()));
      else if (f === 'retireAge') ui.cmp.retireAge = Math.round(readNum(plan().retireAge));
      else ui.cmp[f] = readNum();
      document.querySelector('#proj-out').innerHTML = resultsView();
      return true;
    }
    if (t.dataset.pf) {
      const next = JSON.parse(JSON.stringify(plan()));
      const raw = t.type === 'checkbox' ? t.checked : t.tagName === 'SELECT' || t.type === 'text' ? t.value : t.value === '' && /^(glide\.startStockPct|expenses\.\d+\.untilAge|health\.medicare\.premiumOverride)$/.test(t.dataset.pf) ? null : readNum();
      setPath(next, t.dataset.pf, t.dataset.dollars && raw !== null ? Math.round(raw * 100) : raw);
      const clean = normalizePlan(next);
      await save(clean);
      deps.rerender();
      return true;
    }
    return false;
  };

  /** Live updates for the what-if slider. */
  ui.input = (t) => {
    if (!t.dataset.extra) return false;
    ui.extra = Number(t.value);
    document.querySelector('#extra-lbl').textContent = money(ui.extra * 100);
    document.querySelector('#proj-out').innerHTML = resultsView();
    return true;
  };

  return ui;
}
