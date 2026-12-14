// The Plan tab: investment accounts you enter by hand, a projection of their growth, and the
// assumptions behind it. All numbers are estimates from a simulation, not advice, and the screen says so.
// Nothing here talks to a network: balances are typed in, and the math is in projection.js.

import { esc, fmtMoney, uuid } from './util.js';
import { fanChart } from './charts.js';
import {
  KINDS, ACCOUNT_TYPES, DEFAULT_ASSUMPTIONS, MAX_ACCOUNTS, MAX_HOLDINGS,
  newAccount, newHolding, normalizePlan, accountBalance, accountYearly, holdingYearly,
  planBalance, planYearly, allocation, ageNow, goalTarget,
} from './plan.js';
import { project, toToday } from './projection.js';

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
  const ui = { sub: 'accounts', editing: null, real: true, extra: 0 };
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

  function accountsView() {
    const p = plan();
    const sim = hasAccounts(p) ? project(p, inputs()) : null;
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
          <label>Account type<select data-d="type">${ACCOUNT_TYPES.map((t) => `<option${t === d.type ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        </div>
        <div class="plan-grid2">
          <label>Balances are as of<input type="date" data-d="asOf" value="${esc(d.asOf)}"></label>
          <label>Yearly increase in contributions (%)<input type="number" step="0.5" min="0" max="30" data-d="growthPct" value="${d.growthPct}"></label>
        </div>
        <p class="hint">Contributions continue until your retirement age (${plan().retireAge}). Change it on the Assumptions tab.</p></section>
      ${d.holdings.map((h, i) => holdingCard(h, i, d.holdings.length)).join('')}
      <div class="row"><button class="btn secondary" data-action="plan-add-holding"${d.holdings.length >= MAX_HOLDINGS ? ' disabled' : ''}>+ Add a holding</button></div>
      <p class="hint">${hint}</p>
      <div class="row"><button class="btn" data-action="plan-save">Save account</button>
        <button class="btn secondary" data-action="plan-cancel">Cancel</button>
        ${ui.editing.isNew ? '' : '<button class="btn danger" data-action="plan-delete">Delete account</button>'}</div>`;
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
        <label>${market ? 'Dividend yield (%)' : 'Yield (%)'}<input type="number" min="0" max="30" step="0.1" inputmode="decimal" data-h="${i}" data-f="yieldPct" value="${h.yieldPct}"></label>
      </div>
      <p class="hint">${market
        ? 'Growth comes from the stock and bond assumptions, less the expense ratio. Dividend yield is for your reference and is already part of total return.'
        : 'Growth uses this yield, treated as already after fees, with no randomness. The expense ratio is for your reference.'}</p>
      <div><div class="row between"><span class="hint">Contributions by month ($). Use 0 for months you skip.</span>
        <button class="btn secondary small" data-action="plan-fill" data-i="${i}">Fill from my bank data</button></div>
        <div class="months">${MONTHS.map((m, k) => `<label>${m}<input type="number" min="0" step="1" inputmode="decimal" data-h="${i}" data-m="${k}" value="${h.contrib[k] / 100}"></label>`).join('')}</div>
        <p class="hint">Total per year: <b data-yr="${i}">${money(holdingYearly(h))}</b></p></div></section>`;
  }

  /* ---------- projection ---------- */

  const hasAccounts = (p) => p.accounts.some((a) => a.holdings.length);
  function inputs() {
    const now = new Date();
    return { age: ageNow(plan(), now), startMonth: (now.getMonth() + 1) % 12, extraMonthly: ui.extra * 100 };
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
        <div class="legend"><span><i class="l-median"></i>Median</span><span><i class="l-band2"></i>Middle half</span><span><i class="l-band1"></i>80% of outcomes</span><span><i class="l-goal"></i>Goal</span></div>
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
        <p class="hint">In future dollars, assuming every year earns exactly the average return. Fees are already taken out of the growth line, not subtracted twice. Money market and cash holdings are shown after fees, so no fee is counted for them.</p></section>
      <div class="banner warn">${DISCLAIMER}</div>`;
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
    const tabs = [['accounts', 'Accounts'], ['projection', 'Projection'], ['assumptions', 'Assumptions']]
      .map(([k, l]) => `<button class="btn small${ui.sub === k ? '' : ' secondary'}" data-action="plan-sub" data-sub="${k}"${ui.sub === k ? ' aria-current="true"' : ''}>${l}</button>`).join('');
    return `<div class="row">${tabs}</div>${{ accounts: accountsView, projection: projectionView, assumptions: assumptionsView }[ui.sub]()}`;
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
    if (act === 'plan-real') { ui.real = a.dataset.real === '1'; document.querySelector('#proj-out').innerHTML = resultsView(); return true; }
    if (act === 'plan-new') {
      const acct = newAccount(p.accounts.some((x) => x.type === 'Roth IRA') ? 'Taxable brokerage' : 'Roth IRA');
      ui.editing = { isNew: true, draft: { ...acct, id: uuid().slice(0, 12), asOf: new Date().toISOString().slice(0, 10) } };
    } else if (act === 'plan-edit') {
      const acct = p.accounts.find((x) => x.id === a.dataset.id);
      if (!acct) return true;
      ui.editing = { isNew: false, draft: JSON.parse(JSON.stringify(acct)) };
    } else if (act === 'plan-cancel') ui.editing = null;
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
      await save(next);
      ui.editing = null; ui.sub = 'accounts';
      deps.toast('Account saved');
    } else if (act === 'plan-delete') {
      const d = ui.editing.draft;
      if (!(await deps.askConfirm(`Remove "${d.name || 'this account'}" from your plan? Your bank data is not affected.`, 'Remove'))) return true;
      await save({ ...p, accounts: p.accounts.filter((x) => x.id !== d.id) });
      ui.editing = null;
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
      if (t.dataset.d) { d[t.dataset.d] = t.type === 'number' ? readNum() : t.value; return true; }
      if (t.dataset.h !== undefined) {
        const h = d.holdings[+t.dataset.h];
        if (t.dataset.m !== undefined) {
          h.contrib[+t.dataset.m] = Math.max(0, Math.round(readNum() * 100));
          document.querySelector(`[data-yr="${t.dataset.h}"]`).textContent = money(holdingYearly(h));
        } else {
          const f = t.dataset.f;
          h[f] = t.type === 'number' ? (t.dataset.dollars ? Math.max(0, Math.round(readNum() * 100)) : readNum()) : t.value;
          if (t.dataset.redraw) deps.rerender();
        }
        return true;
      }
      return false;
    }
    if (t.dataset.pf) {
      const next = JSON.parse(JSON.stringify(plan()));
      const raw = t.tagName === 'SELECT' || t.type === 'text' ? t.value : readNum();
      setPath(next, t.dataset.pf, t.dataset.dollars ? Math.round(raw * 100) : raw);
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
