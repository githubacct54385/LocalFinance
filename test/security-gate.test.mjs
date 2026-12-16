// Security gate run on every PR. It complements privacy.test.mjs by pinning things that must not
// change silently: the exact CSP, the dependency list, workflow hardening, and secret scanning.
// A deliberate change must edit this file too, which CODEOWNERS routes to the owner for review.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const html = read('index.html');
const jsFiles = readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);

function tracked() {
  try {
    return execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch { return null; }
}

const EXPECTED_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
  "connect-src 'none'", "manifest-src 'self'", "worker-src 'self'", "base-uri 'none'", "form-action 'none'",
];

test('CSP is exactly the audited policy (any change, even a tightening, must update this test)', () => {
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(csp, 'CSP meta tag present');
  assert.deepEqual(csp.split(';').map((s) => s.trim()).filter(Boolean), EXPECTED_CSP);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
});

test('only same-origin scripts, stylesheets and links; no inline handlers', () => {
  for (const m of html.matchAll(/<(script|link|img|iframe|object|embed|form)\b[^>]*>/gi)) {
    const tag = m[0];
    assert.doesNotMatch(tag, /^<(iframe|object|embed|form)\b/i, `forbidden element: ${tag}`);
    const url = /\b(?:src|href)="([^"]*)"/i.exec(tag)?.[1];
    if (url) assert.doesNotMatch(url, /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i, `non-relative URL in ${tag}`);
  }
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'inline event handler');
  assert.doesNotMatch(html, /javascript:/i);
  for (const f of jsFiles) {
    assert.doesNotMatch(read(f), /\.setAttribute\(\s*['"]on|\bsrcdoc\b|document\.write\(|insertAdjacentHTML\(\s*['"]beforebegin/, `${f}: risky DOM API`);
    assert.doesNotMatch(read(f), /\bnew\s+Function\b|\beval\s*\(|\bsetTimeout\(\s*['"`]|\bsetInterval\(\s*['"`]/, `${f}: dynamic code execution`);
  }
});

test('the app has no dependencies of any kind', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'overrides']) {
    assert.equal(pkg[k], undefined, `package.json must not have ${k}`);
  }
  assert.equal(pkg.scripts?.preinstall ?? pkg.scripts?.install ?? pkg.scripts?.postinstall, undefined, 'no install scripts');
  const files = tracked();
  if (files) {
    const bad = files.filter((f) => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|node_modules\/)/.test(f) || /(^|\/)vendor\//.test(f));
    assert.deepEqual(bad, [], 'lockfiles, node_modules and vendored code are not allowed');
  }
});

test('JS modules only import local files', () => {
  for (const f of jsFiles) {
    for (const m of read(f).matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g)) {
      const spec = m[1] ?? m[2];
      assert.match(spec, /^\.\/[A-Za-z0-9_-]+\.js$/, `${f} imports ${spec}`);
    }
  }
});

test('service worker stays strict: same-origin GET only, no cross-origin caching, no push or sync', () => {
  const sw = read('sw.js');
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /method !== 'GET'/);
  const code = sw.replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(code, /importScripts|\beval\(|new\s+Function|['"]push['"]|['"]sync['"]|periodicsync|indexedDB|localStorage/i);
  assert.doesNotMatch(code, /https?:\/\//);
  // Only static app files are precached; never data.
  assert.doesNotMatch(code, /\.(csv|tsv|ofx|qfx|xlsx?)['"]/i);
});

test('"Delete all data" still clears every IndexedDB store', () => {
  const store = read('js/store.js');
  assert.match(store, /export async function clearAll\(\)/);
  assert.match(store, /for \(const s of STORES\) await run\(s, 'readwrite', \(os\) => os\.clear\(\)\)/);
  assert.match(read('js/app.js'), /await store\.clearAll\(\)/);
});

test('no browser storage other than IndexedDB, and no cookies', () => {
  for (const f of jsFiles) {
    assert.doesNotMatch(read(f), /\blocalStorage\b|\bsessionStorage\b|document\.cookie|navigator\.(sendBeacon|geolocation|clipboard\.readText)/, `${f} uses extra storage or sensitive API`);
  }
});

test('workflows: actions pinned by full SHA, read-only default permissions, no risky triggers', () => {
  const dir = '.github/workflows/';
  for (const f of readdirSync(new URL(dir, root)).filter((n) => /\.ya?ml$/.test(n))) {
    const y = read(dir + f);
    assert.match(y, /^permissions:\s*\n\s+contents: read\s*$/m, `${f}: top-level permissions must be contents: read`);
    assert.doesNotMatch(y, /pull_request_target|workflow_run|write-all|\n\s+(contents|actions|packages|pull-requests|issues|id-token):\s*write/, `${f}: risky trigger or write permission`);
    for (const m of y.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      assert.match(m[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${f}: ${m[1]} must be pinned to a full commit SHA`);
    }
    assert.doesNotMatch(y, /\$\{\{\s*github\.(event\.(pull_request|issue|comment|head_commit)|head_ref)/, `${f}: untrusted input in expression`);
  }
  assert.ok(read('.github/dependabot.yml').includes('github-actions'));
});

// Patterns for common secrets and for financial identifiers that should never be committed.
const SECRET_PATTERNS = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{50,}\b/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS key'],
  [/\bsk-[A-Za-z0-9_-]{32,}\b/, 'API key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
];

test('no secrets or real account identifiers committed', () => {
  const files = tracked();
  if (!files) return;
  const text = files.filter((f) => /\.(js|mjs|html|css|md|json|ya?ml|webmanifest|py|txt|csv)$/i.test(f) || !f.includes('.'));
  const problems = [];
  for (const f of text) {
    const src = read(f);
    for (const [re, name] of SECRET_PATTERNS) if (re.test(src)) problems.push(`${f}: ${name}`);
    if (!f.startsWith('test/') && /\b\d{3}-\d{2}-\d{4}\b/.test(src)) problems.push(`${f}: looks like an SSN`);
  }
  assert.deepEqual(problems, []);
});

test('sample CSVs contain only obviously fake data (no long account numbers)', () => {
  const files = tracked();
  if (!files) return;
  for (const f of files.filter((n) => n.startsWith('samples/'))) {
    assert.doesNotMatch(read(f), /\b\d{9,}\b/, `${f} contains a long digit run that could be a real account or card number`);
  }
});
