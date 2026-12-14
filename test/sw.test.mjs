import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(root, 'sw.js'), 'utf8');

function load({ fetchImpl, cached = {} }) {
  const store = { ...cached };
  const listeners = {};
  const cache = {
    put: async (req, res) => { store[req.url] = res; },
    match: async (req) => store[req.url],
    add: async () => {},
  };
  const fetchCalls = [];
  const ctx = {
    self: { location: { origin: 'https://x.test' }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, keys: async () => [], delete: async () => {} },
    fetch: (req, opts) => { fetchCalls.push(opts); return fetchImpl(req, opts); },
    Request: class { constructor(u, o) { this.url = u; this.opts = o; } },
    URL, Promise, setTimeout, Error,
  };
  vm.runInNewContext(src, ctx);
  const respond = (url, method = 'GET') => new Promise((resolve) => {
    listeners.fetch({ request: { url, method }, respondWith: (p) => resolve(p) });
  });
  return { respond, store, fetchCalls };
}

const ok = (body) => ({ ok: true, body, clone() { return this; } });

test('sw serves the network copy first and revalidates (bypasses HTTP cache)', async () => {
  const { respond, fetchCalls, store } = load({
    fetchImpl: async () => ok('new'),
    cached: { 'https://x.test/js/app.js': ok('old') },
  });
  const res = await (await respond('https://x.test/js/app.js'));
  assert.equal(res.body, 'new');
  assert.equal(fetchCalls[0].cache, 'no-cache');
  assert.equal(store['https://x.test/js/app.js'].body, 'new', 'cache refreshed');
});

test('sw falls back to the cached copy when offline', async () => {
  const { respond } = load({
    fetchImpl: async () => { throw new TypeError('offline'); },
    cached: { 'https://x.test/js/app.js': ok('old') },
  });
  const res = await respond('https://x.test/js/app.js');
  assert.equal(res.body, 'old');
});

test('sw ignores cross-origin and non-GET requests', () => {
  const { respond } = load({ fetchImpl: async () => ok('x') });
  const hang = Symbol();
  const race = Promise.race([respond('https://evil.test/a.js'), respond('https://x.test/a', 'POST'), new Promise((r) => setTimeout(() => r(hang), 50))]);
  return race.then((v) => assert.equal(v, hang));
});

test('every js module and the key assets are in the offline SHELL', () => {
  for (const f of readdirSync(path.join(root, 'js')).filter((n) => n.endsWith('.js'))) {
    assert.ok(src.includes(`'./js/${f}'`), `${f} missing from SHELL`);
  }
  for (const f of ['./index.html', './css/styles.css', './manifest.webmanifest']) assert.ok(src.includes(`'${f}'`), f);
});

test('registration opts out of HTTP-caching sw.js itself', () => {
  assert.match(readFileSync(path.join(root, 'js/app.js'), 'utf8'), /register\('\.\/sw\.js', \{ updateViaCache: 'none' \}\)/);
});
