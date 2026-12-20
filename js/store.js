// Local persistence. Everything lives in IndexedDB inside this browser; nothing is sent anywhere.
// If IndexedDB is unavailable (some private modes) we fall back to memory for the session
// and the UI warns that data will not persist.

import { normalizePlan } from './plan.js';
import { normalizeTimeline } from './timeline.js';
import { normalizePrefs } from './pages.js';

const DB_NAME = 'localfinance';
const STORES = ['accounts', 'transactions', 'meta'];

let db = null;
export let persistent = false;
const mem = { accounts: new Map(), transactions: new Map(), meta: new Map() };
const keyOf = (store, item) => (store === 'meta' ? item.key : item.id);

export async function init() {
  try {
    db = await new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore('accounts', { keyPath: 'id' });
        d.createObjectStore('transactions', { keyPath: 'id' }).createIndex('accountId', 'accountId');
        d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
    persistent = true;
  } catch {
    db = null;
    persistent = false;
  }
  return persistent;
}

function run(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const os = tx.objectStore(store);
    let result;
    try { result = fn(os); } catch (e) { reject(e); return; }
    tx.oncomplete = () => resolve(result?.result ?? undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function getAll(store) {
  if (!db) return [...mem[store].values()];
  return run(store, 'readonly', (os) => os.getAll());
}

export async function putAll(store, items) {
  if (!items.length) return;
  if (!db) { items.forEach((i) => mem[store].set(keyOf(store, i), i)); return; }
  await run(store, 'readwrite', (os) => { items.forEach((i) => os.put(i)); });
}

export async function deleteKeys(store, keys) {
  if (!keys.length) return;
  if (!db) { keys.forEach((k) => mem[store].delete(k)); return; }
  await run(store, 'readwrite', (os) => { keys.forEach((k) => os.delete(k)); });
}

export async function clearAll() {
  if (!db) { STORES.forEach((s) => mem[s].clear()); return; }
  for (const s of STORES) await run(s, 'readwrite', (os) => os.clear());
}

export async function getMeta(key, fallback) {
  const rows = await getAll('meta');
  return rows.find((r) => r.key === key)?.value ?? fallback;
}

export const setMeta = (key, value) => putAll('meta', [{ key, value }]);

/** Full backup as a plain object (written to a file you choose; never uploaded). */
export async function exportBackup() {
  return {
    app: 'localfinance',
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts: await getAll('accounts'),
    transactions: await getAll('transactions'),
    rules: await getMeta('rules', []),
    plan: await getMeta('plan', null),
    timeline: await getMeta('timeline', null),
    prefs: await getMeta('prefs', null),
  };
}

const isStr = (v) => typeof v === 'string';
const optStr = (v) => v == null || typeof v === 'string';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check the shape of every record before anything is replaced. A backup is a file from outside the
 * app, so a hand-edited or corrupted one must not be able to store odd values (for example a date
 * that is really markup) that the UI later renders.
 */
export function validateBackup(data) {
  const bad = () => { throw new Error('Not a LocalFinance backup file.'); };
  if (data?.app !== 'localfinance' || !Array.isArray(data.accounts) || !Array.isArray(data.transactions)) bad();
  for (const a of data.accounts) {
    if (!isStr(a?.id) || !isStr(a.name) || !optStr(a.type)) bad();
  }
  for (const t of data.transactions) {
    if (!isStr(t?.id) || !isStr(t.accountId) || !isStr(t.date) || !ISO_DATE.test(t.date)
      || !Number.isInteger(t.amount) || !optStr(t.description) || !optStr(t.checkNo) || !optStr(t.status)
      || !optStr(t.category) || !optStr(t.note) || !optStr(t.key)) bad();
  }
  if (data.rules != null) {
    if (!Array.isArray(data.rules)) bad();
    for (const r of data.rules) {
      if (!isStr(r?.match) || !isStr(r.category) || !optStr(r.mode)) bad();
    }
  }
}

export async function importBackup(data) {
  validateBackup(data);
  await clearAll();
  await putAll('accounts', data.accounts);
  await putAll('transactions', data.transactions);
  await setMeta('rules', Array.isArray(data.rules) ? data.rules : []);
  // Older backups have no plan. A plan from a file is sanitized because a backup is outside input.
  if (data.plan) await setMeta('plan', normalizePlan(data.plan));
  if (data.timeline) await setMeta('timeline', normalizeTimeline(data.timeline));
  if (data.prefs) await setMeta('prefs', normalizePrefs(data.prefs));
}
