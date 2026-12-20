// The Timeline page: drag life events (wedding, college, a house...) onto a timeline of your years and see
// what they do to the investment projection. Estimates, not advice, and the screen says so.
// Nothing here talks to a network. The math is in timeline.js and projection.js.

import { esc, fmtMoney, fmtCompactBig, addMonths, monthLong } from './util.js';
import { toToday } from './projection.js';
import { DISCLAIMER } from './plan-view.js';
import {
  PRESETS, SHAPES, SOURCES, MAX_EVENTS, eventsFromPreset, eventTotal, projectTimeline, monthsBetween, ymOf,
} from './timeline.js';

const money = (c) => fmtMoney(c, { whole: true });
const SHORT = { paycheck: 'Paycheck', savings: 'Savings', '529': '529 plan', investments: 'Investments' };
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const PAD = { l: 48, r: 14, t: 14 };
const CHART_H = 200;
const LANE_H = 24;

const niceMax = (v) => {
  if (v <= 0) return 100000;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 4 ? 4 : n <= 5 ? 5 : n <= 8 ? 8 : 10) * pow;
};

/**
 * @param {object} deps
 *   getPlan(), savePlan(plan)   getTimeline(), saveTimeline(timeline) (async)   rerender(), toast(msg), hasView(name)
 */
export function createTimelineUi(deps) {
  const ui = { real: true, sel: null, cache: null };
  const plan = () => deps.getPlan();
  const tl = () => deps.getTimeline();
  let drag = null;

  /* ---------- data ---------- */

  function projection() {
    const p = plan();
    const t = tl();
    const key = JSON.stringify([t, p.retireAge, p.birthYear, p.inflationPct, p.assumptions, p.accounts, ymOf(new Date())]);
    if (ui.cache?.key !== key) ui.cache = { key, r: projectTimeline(p, t) };
    return ui.cache.r;
  }

  async function setEvents(events) {
    await deps.saveTimeline({ ...tl(), events });
  }

  /* ---------- chart ---------- */

  function chart(r, W) {
    const p = plan();
    const infl = p.inflationPct;
    const show = (v, y) => (ui.real ? toToday(v, y, infl) : v);
    const A = r.withEvents.map((row, y) => row.map((v) => show(v, y)));
    const B = r.base.map((row, y) => row.map((v) => show(v, y)));
    const events = [...tl().events].sort((a, b) => a.start.localeCompare(b.start));
    const iw = W - PAD.l - PAD.r;
    const H = r.H;
    const N = r.years;
    const x = (m) => PAD.l + (Math.min(Math.max(m, 0), H) / H) * iw;
    const max = niceMax(Math.max(...A.map((row) => row[4]), ...B.map((row) => row[2])) * 1.05);
    const y = (v) => PAD.t + CHART_H - Math.min(Math.max(v, 0) / max, 1) * CHART_H;
    const f = (n) => n.toFixed(1);
    const line = (get) => A.map((row, i) => `${i ? 'L' : 'M'}${f(x(i * 12))} ${f(y(get(row, i)))}`).join('');
    const parts = [];
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      parts.push(`<line class="grid" x1="${PAD.l}" x2="${W - PAD.r}" y1="${f(y(v))}" y2="${f(y(v))}"/>`);
      parts.push(`<text class="axis" x="${PAD.l - 6}" y="${f(y(v) + 4)}" text-anchor="end">${fmtCompactBig(v)}</text>`);
    }
    const step = N > 30 ? 5 : N > 16 ? 4 : 2;
    for (let i = 0; i <= N; i += step) {
      if (N - i < step / 2 && i !== N) continue;
      parts.push(`<text class="axis" x="${f(x(i * 12))}" y="${PAD.t + CHART_H + 16}" text-anchor="middle">${r.age + i}</text>`);
    }
    if (N % step) parts.push(`<text class="axis" x="${f(x(H))}" y="${PAD.t + CHART_H + 16}" text-anchor="middle">${r.age + N}</text>`);
    const band = `${A.map((row, i) => `${i ? 'L' : 'M'}${f(x(i * 12))} ${f(y(row[4]))}`).join('')}${A.map((_, i) => `L${f(x((N - i) * 12))} ${f(y(A[N - i][0]))}`).join('')}Z`;
    parts.push(`<path class="fan-band1" d="${band}"/>`);
    parts.push(`<path class="tl-base" d="${B.map((row, i) => `${i ? 'L' : 'M'}${f(x(i * 12))} ${f(y(row[2]))}`).join('')}"/>`);
    parts.push(`<path class="fan-median" d="${line((row) => row[2])}"/>`);
    parts.push(`<line class="fan-retire" x1="${f(x(H))}" x2="${f(x(H))}" y1="${PAD.t}" y2="${PAD.t + CHART_H}"/>`);
    parts.push(`<text class="axis" x="${f(x(H) - 4)}" y="${PAD.t + 10}" text-anchor="end">retire ${p.retireAge}</text>`);
    parts.push(`<line class="baseline" x1="${PAD.l}" x2="${W - PAD.r}" y1="${PAD.t + CHART_H}" y2="${PAD.t + CHART_H}"/>`);
    const w = iw / Math.max(N, 1);
    A.forEach((row, i) => {
      const tip = `Age ${r.age + i}|Bad (10th): ${money(row[0])}|Median: ${money(row[2])}|Good (90th): ${money(row[4])}|Median without events: ${money(B[i][2])}`;
      parts.push(`<g class="hit" data-tip="${esc(tip)}"><rect class="hitbox" x="${f(x(i * 12) - w / 2)}" y="${PAD.t}" width="${f(w)}" height="${CHART_H}"/></g>`);
    });

    // Lanes for the events, packed so overlapping ones sit on different rows.
    const laneTop = PAD.t + CHART_H + 30;
    const ends = [];
    const bars = events.map((ev) => {
      const m0 = monthsBetween(r.nowYm, ev.start);
      const m1 = ev.end ? monthsBetween(r.nowYm, ev.end) + 1 : m0;
      const x0 = x(m0);
      const x1 = ev.shape === 'once' ? x0 : Math.max(x(m1), x0 + 10);
      const label = ev.name;
      const reach = (ev.shape === 'once' ? x0 + 10 : x1) + (ev.shape === 'once' || x1 - x0 < label.length * 6.5 ? label.length * 6.2 + 8 : 0);
      let lane = ends.findIndex((e) => e < x0 - 4);
      if (lane < 0) lane = ends.length;
      ends[lane] = reach;
      return { ev, x0, x1, lane, m0, m1 };
    });
    const lanes = Math.max(ends.length, 1);
    bars.forEach(({ ev, x0, x1, lane, m0 }) => {
      const cy = laneTop + lane * LANE_H;
      const out = m0 >= H;
      const cls = `tl-ev${ev.id === ui.sel ? ' sel' : ''}${ev.source === 'paycheck' ? ' paycheck' : ''}${out ? ' out' : ''}`;
      const when = ev.shape === 'once' ? monthLong(ev.start) : `${monthLong(ev.start)} to ${monthLong(ev.end)}`;
      const aria = `${ev.name}, ${when}. Press Enter to edit.`;
      if (ev.shape === 'once') {
        parts.push(`<g class="${cls}" data-ev="${esc(ev.id)}" tabindex="0" role="button" aria-label="${esc(aria)}"><path class="tl-mark" d="M${f(x0)} ${cy + 3}l8 8l-8 8l-8 -8z"/><text class="tl-label" x="${f(x0 + 12)}" y="${cy + 15}">${esc(ev.name)}</text></g>`);
      } else {
        const fits = x1 - x0 > ev.name.length * 6.5 + 8;
        parts.push(`<g class="${cls}" data-ev="${esc(ev.id)}" tabindex="0" role="button" aria-label="${esc(aria)}"><rect class="tl-bar" x="${f(x0)}" y="${cy + 2}" width="${f(x1 - x0)}" height="${LANE_H - 6}" rx="5"/><text class="tl-label${fits ? ' in' : ''}" x="${f(fits ? x0 + 6 : x1 + 5)}" y="${cy + 15}">${esc(ev.name)}</text></g>`);
      }
    });
    const H2 = laneTop + lanes * LANE_H + 6;
    parts.push(`<line class="tl-guide" id="tl-guide" x1="0" x2="0" y1="${PAD.t}" y2="${laneTop + lanes * LANE_H}" visibility="hidden"/>`);
    const label = 'Net worth in investments by age, with the range of outcomes, and your life events below';
    return `<svg class="chart tl-chart" id="tl-chart" viewBox="0 0 ${W} ${H2}" role="img" aria-label="${label}" data-w="${W}" data-padl="${PAD.l}" data-iw="${iw}" data-months="${H}">${parts.join('')}</svg>`;
  }

  /* ---------- page ---------- */

  const sorted = () => [...tl().events].sort((a, b) => a.start.localeCompare(b.start));

  function empty(title, body, btn = '') {
    return `<section class="card empty"><h2>${title}</h2><p>${body}</p>${btn}</section>`;
  }

  function editor(r) {
    const ev = tl().events.find((e) => e.id === ui.sel);
    if (!ev) return '';
    const once = ev.shape === 'once';
    const opt = (map, cur) => Object.entries(map).map(([k, v]) => `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const amountLabel = ev.shape === 'once' ? 'Cost (today\'s dollars)' : ev.shape === 'span' ? 'Total cost (today\'s dollars)' : 'Payment each month';
    return `<section class="card" id="tl-editor"><div class="row between"><h2>Edit event</h2><button class="btn secondary small" data-action="tl-done">Done</button></div>
      <div class="form">
        <label>Name<input type="text" maxlength="60" data-tl="name" value="${esc(ev.name)}"></label>
        <div class="plan-grid3">
          <label>Type<select data-tl="shape">${opt(SHAPES, ev.shape)}</select></label>
          <label>${amountLabel}<input type="number" min="0" step="1" inputmode="decimal" data-tl="amount" value="${ev.amount / 100}"></label>
          <label>${once ? 'When' : 'Starts'}<input type="month" min="${esc(r.nowYm)}" placeholder="YYYY-MM" data-tl="start" value="${esc(ev.start)}"></label>
          ${once ? '' : `<label>${ev.shape === 'ongoing' ? 'Last payment' : 'Ends'}<input type="month" min="${esc(ev.start)}" placeholder="YYYY-MM" data-tl="end" value="${esc(ev.end)}"></label>`}
        </div>
        <label>Paid from<select data-tl="source">${opt(SOURCES, ev.source)}</select></label>
        <label class="check"><input type="checkbox" data-tl="inflate"${ev.inflate ? ' checked' : ''}> Cost rises with inflation (turn off for a fixed payment such as a mortgage)</label>
        <p class="hint">${ev.source === 'paycheck' ? 'Paid from your paycheck, so it does not take money out of your investments and the line does not move. It still shows on the timeline.' : 'Takes money out of the simulated portfolio on these dates, in the order listed, so the projection drops.'}</p>
        <p><button class="btn danger small" data-action="tl-del">Delete event</button></p>
      </div></section>`;
  }

  function eventsCard(r) {
    const p = plan();
    const evs = sorted();
    if (!evs.length) return '';
    const rows = evs.map((ev) => {
      const total = eventTotal(ev, r.nowYm);
      const when = ev.shape === 'once' ? monthLong(ev.start) : `${monthLong(ev.start)} to ${monthLong(ev.end)}`;
      const late = monthsBetween(r.nowYm, ev.start) >= r.H;
      const imp = r.impacts[ev.id] ?? 0;
      const eff = ev.source === 'paycheck' ? 'none' : late ? 'after retirement' : imp > 0 ? '-' + money(toToday(imp, r.years, p.inflationPct)) : 'none';
      return `<tr class="tl-row" data-action="tl-sel" data-id="${esc(ev.id)}" tabindex="0" role="button"><td>${esc(ev.name)}</td><td>${esc(when)}</td><td class="num">${money(total)}</td><td>${esc(SHORT[ev.source])}</td><td class="num">${eff}</td></tr>`;
    }).join('');
    return `<section class="card"><h2>Your events</h2><div class="scroll-x"><table class="t"><thead><tr><th>Event</th><th>When</th><th class="num">Total cost</th><th>Paid from</th><th class="num">Lowers median at ${p.retireAge}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="hint">Costs are in today's dollars. The last column is the drop in the median projection at retirement from that one event alone, in today's dollars. Events paid from your paycheck show no drop, because the simulation only tracks your investments.</p></section>`;
  }

  function render() {
    const p = plan();
    const r = projection();
    const planBtn = deps.hasView('plan') ? '<p><button class="btn" data-view="plan">Go to Plan</button></p>' : '<p class="hint">The Plan page is turned off. Turn it on in Settings to add accounts.</p>';
    if (!r.ok) {
      return r.reason === 'no-accounts'
        ? empty('Add an account first', 'The timeline draws on the investment accounts and contributions you enter on the Plan page. It needs at least one account with a balance.', planBtn)
        : empty('Check your ages', `Your retirement age (${p.retireAge}) must be after your current age (${r.age}). Fix your birth year or retirement age on the Plan page.`, planBtn);
    }
    const infl = p.inflationPct;
    const a = r.withEvents[r.years];
    const b = r.base[r.years];
    const sh = (v) => (ui.real ? toToday(v, r.years, infl) : v);
    const cost = Math.max(sh(b[2]) - sh(a[2]), 0);
    const narrow = window.matchMedia('(max-width: 599px)').matches;
    const ages = [];
    for (let g = Math.max(r.age + 1, 40); g <= 80; g++) ages.push(`<option${g === p.retireAge ? ' selected' : ''}>${g}</option>`);
    const chips = PRESETS.map((x) => `<button type="button" class="btn secondary small tl-chip" data-chip="${x.key}">${esc(x.label)}</button>`).join('');
    const none = !tl().events.length;
    const dollars = ui.real ? "today's" : 'future';
    return `<section class="kpis four">
        <div class="kpi"><div class="label">Median at ${p.retireAge}</div><div class="value">${fmtCompactBig(sh(a[2]))}</div><div class="hint">with your events, ${dollars} dollars</div></div>
        <div class="kpi"><div class="label">Cost of your events</div><div class="value${cost > 0 ? ' neg' : ''}">${cost > 0 ? '-' : ''}${fmtCompactBig(cost)}</div><div class="hint">vs ${fmtCompactBig(sh(b[2]))} with none</div></div>
        <div class="kpi"><div class="label">Bad case (10th)</div><div class="value small">${fmtCompactBig(sh(a[0]))}</div><div class="hint">vs ${fmtCompactBig(sh(b[0]))} with none</div></div>
        <div class="kpi"><div class="label">Good case (90th)</div><div class="value small">${fmtCompactBig(sh(a[4]))}</div><div class="hint">vs ${fmtCompactBig(sh(b[4]))} with none</div></div></section>
      <section class="card"><div class="row between"><h2>Life timeline</h2>
          <span class="seg" role="group" aria-label="Dollar type">
            <button class="btn small${ui.real ? '' : ' secondary'}" data-action="tl-real" data-real="1" aria-pressed="${ui.real}">Today's dollars</button>
            <button class="btn small${ui.real ? ' secondary' : ''}" data-action="tl-real" data-real="0" aria-pressed="${!ui.real}">Future dollars</button></span></div>
        <p class="hint">${none ? 'Drag an event onto the timeline below (or tap it to add it one year from now). Then edit the amount, date and where the money comes from.' : 'Drag an event to add it. Drag one already on the timeline to move it, or tap it to edit.'}</p>
        <div class="tl-palette" role="group" aria-label="Life events you can add">${chips}</div>
        <div class="legend"><span><i class="l-median"></i>With your events</span><span><i class="l-band1"></i>Bad to good range</span><span><i class="l-base"></i>Without events</span></div>
        ${chart(r, narrow ? 360 : 640)}
        <div class="row between"><label class="inline">Retire at age <select data-tl="retireAge">${ages.join('')}</select></label>
          <span class="hint">You are ${r.age} now.</span></div>
        <p class="hint">Your investments as one number. The solid line is the median with your events and the shaded area is the range from a bad case (10th percentile) to a good case (90th). The faint line is the median without any events, so the gap is what the events cost. Same simulation and assumptions as the Plan page. Events after retirement are not modeled, and neither is spending in retirement (see the Retirement section of the Plan page).</p>
        <details><summary>View as table</summary><div class="scroll-x"><table class="t"><thead><tr><th>Age</th><th class="num">Bad (10th)</th><th class="num">Median</th><th class="num">Good (90th)</th><th class="num">Median without events</th></tr></thead><tbody>
          ${r.withEvents.map((row, y) => (y % 5 === 0 || y === r.years ? `<tr><td>${r.age + y}</td><td class="num">${money(ui.real ? toToday(row[0], y, infl) : row[0])}</td><td class="num">${money(ui.real ? toToday(row[2], y, infl) : row[2])}</td><td class="num">${money(ui.real ? toToday(row[4], y, infl) : row[4])}</td><td class="num">${money(ui.real ? toToday(r.base[y][2], y, infl) : r.base[y][2])}</td></tr>` : '')).join('')}</tbody></table></div></details>
      </section>
      ${editor(r)}${eventsCard(r)}
      <section class="card"><p class="hint">${DISCLAIMER} Event costs are typical round numbers, not quotes. Change them to match your life.</p></section>`;
  }

  /* ---------- editing ---------- */

  async function addPreset(key, startYm) {
    const t = tl();
    const made = eventsFromPreset(key, startYm);
    if (t.events.length + made.length > MAX_EVENTS) { deps.toast(`That is the most events (${MAX_EVENTS}). Delete one first.`); return; }
    ui.sel = made[0].id;
    await setEvents([...t.events, ...made]);
    deps.rerender();
    queueMicrotask(() => document.getElementById('tl-editor')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  async function patch(id, fn) {
    await setEvents(tl().events.map((e) => (e.id === id ? fn({ ...e }) : e)));
    deps.rerender();
  }

  async function click(a) {
    const act = a.dataset.action;
    if (act === 'tl-real') { ui.real = a.dataset.real === '1'; deps.rerender(); return true; }
    if (act === 'tl-sel') { ui.sel = a.dataset.id; deps.rerender(); document.getElementById('tl-editor')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); return true; }
    if (act === 'tl-done') { ui.sel = null; deps.rerender(); return true; }
    if (act === 'tl-del') { const id = ui.sel; ui.sel = null; await setEvents(tl().events.filter((e) => e.id !== id)); deps.rerender(); return true; }
    return false;
  }

  /** A control on this page changed. Returns true when it was one of ours. */
  async function change(t) {
    const k = t.dataset?.tl;
    if (!k) return false;
    if (k === 'retireAge') {
      await deps.savePlan({ ...plan(), retireAge: Math.round(+t.value) });
      deps.rerender();
      return true;
    }
    const id = ui.sel;
    if (!id) return true;
    if (k === 'name') await patch(id, (e) => { e.name = t.value.trim().slice(0, 60) || 'Event'; return e; });
    else if (k === 'shape') {
      await patch(id, (e) => {
        e.shape = t.value;
        if (e.shape === 'once') e.end = null;
        else if (!e.end) e.end = addMonths(e.start, e.shape === 'ongoing' ? 11 : 47);
        return e;
      });
    } else if (k === 'amount') {
      const v = Math.round(Math.max(0, +t.value || 0) * 100);
      await patch(id, (e) => { e.amount = Math.min(v, 1e12); return e; });
    } else if (k === 'start' || k === 'end') {
      if (!YM.test(t.value)) { deps.toast('Enter the month as YYYY-MM, for example 2031-06.'); deps.rerender(); return true; }
      await patch(id, (e) => {
        const shift = k === 'start' && e.end ? monthsBetween(e.start, e.end) : 0;
        e[k] = t.value;
        if (k === 'start' && e.end) e.end = addMonths(e.start, shift); // moving the start slides the whole event
        if (e.end && e.end < e.start) e.end = e.start;
        return e;
      });
    } else if (k === 'source') await patch(id, (e) => { e.source = t.value; return e; });
    else if (k === 'inflate') await patch(id, (e) => { e.inflate = t.checked; return e; });
    return true;
  }

  /* ---------- pointer drag (mouse and touch) ---------- */

  function geometry() {
    const svg = document.getElementById('tl-chart');
    if (!svg) return null;
    const box = svg.getBoundingClientRect();
    const W = +svg.dataset.w;
    const scale = box.width / W;
    return { svg, box, W, scale, padl: +svg.dataset.padl, iw: +svg.dataset.iw, H: +svg.dataset.months };
  }

  /** Month offset (0 = this month) under a client x, or null when the pointer is not over the chart. */
  function monthAt(clientX, clientY, g, clamp = false) {
    const inside = clientX >= g.box.left && clientX <= g.box.right && clientY >= g.box.top && clientY <= g.box.bottom;
    if (!inside && !clamp) return null;
    const px = (clientX - g.box.left) / g.scale - g.padl;
    return Math.min(Math.max(Math.round((px / g.iw) * g.H), 0), g.H - 1);
  }

  function showGuide(g, m) {
    const line = document.getElementById('tl-guide');
    if (!line) return;
    if (m === null) { line.setAttribute('visibility', 'hidden'); return; }
    const gx = g.padl + (m / g.H) * g.iw;
    line.setAttribute('x1', gx);
    line.setAttribute('x2', gx);
    line.setAttribute('visibility', 'visible');
  }

  function endDrag() {
    if (drag?.ghost) drag.ghost.remove();
    drag = null;
    document.getElementById('tl-guide')?.setAttribute('visibility', 'hidden');
  }

  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button > 0 || !document.getElementById('tl-chart')) return;
    const chip = e.target.closest?.('[data-chip]');
    const evEl = e.target.closest?.('#tl-chart [data-ev]');
    if (chip) drag = { type: 'new', key: chip.dataset.chip, label: chip.textContent };
    else if (evEl) {
      const ev = tl().events.find((x) => x.id === evEl.dataset.ev);
      if (!ev) return;
      drag = { type: 'move', id: ev.id, ev, from: Math.max(monthsBetween(ymOf(new Date()), ev.start), 0), label: ev.name };
    } else return;
    Object.assign(drag, { x0: e.clientX, y0: e.clientY, moved: false, pid: e.pointerId });
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 6) return;
    drag.moved = true;
    e.preventDefault();
    const g = geometry();
    if (!g) return;
    if (drag.type === 'new') {
      if (!drag.ghost) {
        drag.ghost = document.createElement('div');
        drag.ghost.className = 'tl-ghost';
        drag.ghost.textContent = drag.label;
        document.body.append(drag.ghost);
      }
      drag.ghost.style.transform = `translate(${e.clientX + 10}px, ${e.clientY + 10}px)`;
      showGuide(g, monthAt(e.clientX, e.clientY, g));
    } else {
      const delta = Math.round(((e.clientX - drag.x0) / g.scale / g.iw) * g.H);
      drag.m = Math.min(Math.max(drag.from + delta, 0), g.H - 1);
      showGuide(g, drag.m);
    }
  }, { passive: false });

  document.addEventListener('pointerup', async (e) => {
    if (!drag || e.pointerId !== drag.pid) return;
    const d = drag;
    const g = geometry();
    endDrag();
    const now = ymOf(new Date());
    if (d.type === 'new') {
      if (!d.moved) { await addPreset(d.key, addMonths(now, 12)); return; } // a tap adds it a year out
      const m = g ? monthAt(e.clientX, e.clientY, g) : null;
      if (m === null) { deps.toast('Drop the event on the timeline.'); return; }
      await addPreset(d.key, addMonths(now, m));
    } else if (!d.moved) {
      ui.sel = d.id; deps.rerender();
      document.getElementById('tl-editor')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (d.m !== undefined && d.m !== d.from) {
      const dm = d.m - d.from;
      ui.sel = d.id;
      await patch(d.id, (ev) => {
        ev.start = addMonths(ev.start < now ? now : ev.start, dm);
        if (ev.end) ev.end = addMonths(ev.end, dm);
        return ev;
      });
    }
  });

  document.addEventListener('pointercancel', endDrag);

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('#tl-chart [data-ev]')) {
      e.preventDefault();
      ui.sel = e.target.dataset.ev;
      deps.rerender();
      document.getElementById('tl-editor')?.scrollIntoView({ block: 'nearest' });
    }
  });

  return { render, click, change };
}
