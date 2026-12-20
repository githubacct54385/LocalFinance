// Which pages (tabs) are shown. Turning a page off only hides it: nothing it uses is deleted, and turning it
// back on brings it back as it was. Stored on its own (IndexedDB meta key 'prefs'). Pure, no DOM.

export const PAGES = [
  { id: 'overview', label: 'Overview', note: 'Income, spending and trends from your bank files.' },
  { id: 'transactions', label: 'Activity', note: 'Every transaction, with search and categories. Also turns off the Review by merchant screen.' },
  { id: 'recurring', label: 'Recurring', note: 'Subscriptions, bills and regular income found in your bank files.' },
  { id: 'plan', label: 'Plan', note: 'Investment accounts, projections and retirement. The Timeline uses the accounts you enter here.' },
  { id: 'timeline', label: 'Timeline', note: 'Drag life events onto your years and see what they do to your investments.' },
  { id: 'data', label: 'Data', locked: true, note: 'Import, backup and restore. Always on, so you can never lock yourself out of your data.' },
  { id: 'settings', label: 'Settings', locked: true, note: 'This page. Always on.' },
];

const LOCKED = new Set(PAGES.filter((p) => p.locked).map((p) => p.id));
const KNOWN = new Set(PAGES.map((p) => p.id));

export const defaultPrefs = () => ({ v: 1, hidden: [] });

/** Sanitize stored or imported prefs. Unknown ids are dropped and locked pages can never be hidden. */
export function normalizePrefs(raw) {
  const list = Array.isArray(raw?.hidden) ? raw.hidden : [];
  return { v: 1, hidden: [...new Set(list.filter((id) => typeof id === 'string' && KNOWN.has(id) && !LOCKED.has(id)))] };
}

export const isShown = (prefs, id) => !prefs.hidden.includes(id) || LOCKED.has(id);

/** Turn a page on or off. Returns new prefs. */
export function setShown(prefs, id, shown) {
  if (!KNOWN.has(id) || LOCKED.has(id)) return prefs;
  const hidden = prefs.hidden.filter((x) => x !== id);
  if (!shown) hidden.push(id);
  return { v: 1, hidden };
}

/** The page to show: the wanted one if it is on, else the first one that is. */
export function pageToShow(prefs, wanted) {
  if (isShown(prefs, wanted)) return wanted;
  return PAGES.find((p) => isShown(prefs, p.id)).id;
}
