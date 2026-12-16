// Import balances and expense ratios for the holdings in a plan from text the person supplies:
// a brokerage positions CSV, a table pasted from a web page, or a small "ticker, ratio" list.
// Everything here is pure and local. There are no lookups by ticker, every number comes from the
// user's own text, and the raw text is never stored: only the fields the plan uses are kept.

import { parseCsv } from './csv.js';
import { KINDS, MAX_HOLDINGS, newHolding } from './plan.js';

export const MAX_IMPORT_CHARS = 1_000_000;
export const MAX_IMPORT_ROWS = 500;
const MAX_ER = 5; // percent, the same ceiling the plan uses

const clean = (s) => String(s ?? '').trim();
const normName = (s) => clean(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** "$1,234.56", "(12.00)", "--" to integer cents, or null when it is not a number. */
export function parseMoney(raw) {
  let s = clean(raw).replace(/[$\s]/g, '');
  if (!s || /^(-+|n\/?a|--)$/i.test(s)) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); }
  s = s.replace(/,/g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const c = Math.round(parseFloat(s) * 100);
  return neg ? -c : c;
}

/** "0.04%", "0.04" to a percent number 0 to 5, or null. A plain 0.04 means 0.04 percent. */
export function parseRatio(raw) {
  const s = clean(raw).replace(/%$/, '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = parseFloat(s);
  return n >= 0 && n <= MAX_ER ? n : null;
}

const cleanTicker = (raw) => {
  const t = clean(raw).replace(/\*+$/, '').toUpperCase();
  return /^[A-Z0-9][A-Z0-9.\-]{0,9}$/.test(t) ? t : '';
};

const HEADERS = {
  ticker: (h) => /^(symbol|ticker|ticker symbol)$/.test(h),
  name: (h) => /^(description|name|security|security name|security description|fund|fund name|investment|investment name)$/.test(h),
  value: (h) => /^(current value|market value|value|balance|ending balance|total value|current balance)$/.test(h),
  ratio: (h) => /expense ratio|^expenses?$|^er$/.test(h),
};

function findHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const cells = rows[i].map((c) => clean(c).toLowerCase());
    const col = {};
    for (const [k, test] of Object.entries(HEADERS)) {
      const idx = cells.findIndex((c, j) => test(c) && !Object.values(col).includes(j));
      if (idx >= 0) col[k] = idx;
    }
    // Several expense columns (gross and net): prefer the net one.
    const net = cells.findIndex((c) => /net expense/.test(c));
    if (net >= 0) col.ratio = net;
    if ((col.ticker !== undefined || col.name !== undefined) && (col.value !== undefined || col.ratio !== undefined)) return { at: i, col };
  }
  return null;
}

// Summary lines such as "Total" or "Account Total". A fund called "Total Stock Market" is not one.
const isTotalRow = (s) => /^((account|grand) )?totals?\s*:?$|^(account|grand) total|^pending activity/i.test(clean(s));

/**
 * Parse pasted or file text into rows of {ticker, name, value (cents or null), expenseRatio (percent or null)}.
 * Accepts a positions table with a header row (comma or tab separated, extra columns ignored, junk lines
 * above and below allowed) or a headerless two column list of "ticker, ratio".
 * @returns {{rows: Array, skipped: number, error: string}}
 */
export function parseHoldingsText(text) {
  const out = { rows: [], skipped: 0, error: '' };
  const src = String(text ?? '');
  if (!src.trim()) { out.error = 'Nothing to read yet.'; return out; }
  if (src.length > MAX_IMPORT_CHARS) { out.error = 'That text is too large. Paste only the holdings table.'; return out; }
  const firstLines = src.split(/\r?\n/).slice(0, 10).join('\n');
  const delim = (firstLines.match(/\t/g) || []).length > (firstLines.match(/,/g) || []).length ? '\t' : ',';
  const table = parseCsv(src, delim);
  const head = findHeader(table);
  const push = (r) => {
    if (out.rows.length >= MAX_IMPORT_ROWS) { out.skipped++; return; }
    if (r.value === null && r.expenseRatio === null) { out.skipped++; return; }
    if (!r.ticker && !r.name) { out.skipped++; return; }
    out.rows.push(r);
  };

  if (head) {
    const { col } = head;
    const at = (row, k) => (col[k] === undefined ? '' : row[col[k]] ?? '');
    for (const row of table.slice(head.at + 1)) {
      const tickerRaw = at(row, 'ticker');
      const name = clean(at(row, 'name'));
      if (isTotalRow(tickerRaw) || isTotalRow(name)) { out.skipped++; continue; }
      push({ ticker: cleanTicker(tickerRaw), name: name.slice(0, 80), value: col.value === undefined ? null : parseMoney(at(row, 'value')), expenseRatio: col.ratio === undefined ? null : parseRatio(at(row, 'ratio')) });
    }
  } else {
    for (const row of table) {
      if (row.length < 2) { out.skipped++; continue; }
      const key = clean(row[0]);
      const ratio = parseRatio(row[1]);
      if (!key || ratio === null) { out.skipped++; continue; }
      const t = cleanTicker(key);
      push({ ticker: t, name: t ? '' : key.slice(0, 80), value: null, expenseRatio: ratio });
    }
  }
  if (!out.rows.length) out.error = head ? 'No usable rows found under the header.' : 'Could not find a header row. Use columns like Symbol, Description, Current Value and Expense Ratio, or a list of "ticker, ratio" lines.';
  return out;
}

const sameFund = (a, b) => (a.ticker && b.ticker && a.ticker === b.ticker) || (!!a.name && !!b.name && normName(a.name) === normName(b.name));

/** Fill missing expense ratios in statement rows from a "ticker, ratio" list; ratio-only rows that match nothing stay as rows. */
export function combineRows(statementRows, ratioRows) {
  const rows = statementRows.map((r) => ({ ...r }));
  for (const rr of ratioRows) {
    const hit = rows.find((r) => sameFund(r, rr));
    if (!hit) { rows.push({ ...rr }); continue; }
    if (hit.expenseRatio === null) hit.expenseRatio = rr.expenseRatio;
  }
  return rows;
}

function holdingMatches(h, row) {
  const hn = normName(h.name);
  if (!hn) return false;
  if (row.ticker && row.ticker.length >= 2 && hn.split(' ').includes(row.ticker.toLowerCase())) return true;
  const rn = normName(row.name);
  if (rn && (hn === rn || (Math.min(hn.length, rn.length) >= 4 && (hn.includes(rn) || rn.includes(hn))))) return true;
  return false;
}

/**
 * Match rows to existing holdings (by ticker appearing in the holding's name, or by similar fund name).
 * Each row and each holding is used at most once.
 * @returns {{changes: Array, unchanged: number, unmatched: Array}}
 *   change: {holding (index), row, balance: {from,to}|null, expenseRatio: {from,to}|null}
 */
export function matchHoldings(holdings, rows) {
  const used = new Set();
  const changes = [];
  const unmatched = [];
  let unchanged = 0;
  for (const row of rows) {
    const i = holdings.findIndex((h, idx) => !used.has(idx) && holdingMatches(h, row));
    if (i < 0) { unmatched.push(row); continue; }
    used.add(i);
    const h = holdings[i];
    const balance = row.value !== null && row.value >= 0 && row.value !== h.balance ? { from: h.balance, to: row.value } : null;
    const expenseRatio = row.expenseRatio !== null && row.expenseRatio !== h.expenseRatio ? { from: h.expenseRatio, to: row.expenseRatio } : null;
    if (!balance && !expenseRatio) { unchanged++; continue; }
    changes.push({ holding: i, row, balance, expenseRatio });
  }
  return { changes, unchanged, unmatched };
}

/**
 * Apply the changes the person ticked, plus any unmatched rows they chose to add as new holdings.
 * Returns new holdings; the input is not modified. Only balance, expense ratio, and (for new ones) a name are taken.
 */
export function applyImport(holdings, changes, newRows = [], makeId = () => '') {
  const next = holdings.map((h) => ({ ...h, contrib: [...h.contrib] }));
  for (const c of changes) {
    const h = next[c.holding];
    if (!h) continue;
    if (c.balance) h.balance = c.balance.to;
    if (c.expenseRatio) h.expenseRatio = c.expenseRatio.to;
  }
  for (const r of newRows) {
    if (next.length >= MAX_HOLDINGS) break;
    const h = newHolding('stock');
    next.push({
      ...h,
      id: makeId(),
      name: (r.name ? (r.ticker ? `${r.name} (${r.ticker})` : r.name) : r.ticker).slice(0, 80),
      balance: r.value !== null && r.value > 0 ? r.value : 0,
      expenseRatio: r.expenseRatio ?? h.expenseRatio,
    });
  }
  return next;
}

/** Weighted-average fee across stock and bond holdings (money market and cash are treated as after fees). */
export function feeSummary(plan) {
  let bal = 0;
  let weighted = 0;
  for (const a of plan.accounts) for (const h of a.holdings) {
    if (!Object.hasOwn(KINDS, h.kind) || (h.kind !== 'stock' && h.kind !== 'bond')) continue;
    bal += h.balance;
    weighted += h.balance * h.expenseRatio;
  }
  return { balance: bal, avgPct: bal ? weighted / bal : 0, yearly: Math.round(weighted / 100) };
}
