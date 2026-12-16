# Security model and CI gate

## Promise
Data you import or enter lives only in your browser's IndexedDB. It is never sent anywhere.

## What every PR must pass
Required status checks on `main`:

| Check | What it proves |
| --- | --- |
| `data-never-leaves-browser` | CSP is exactly the audited policy (`connect-src 'none'`, `default-src 'none'`, no inline or third-party script); no network, navigation, WebRTC, eval or dynamic-import APIs; service worker is same-origin GET only; no new dependencies, lockfiles or vendored code; no localStorage, cookies or beacons; "Delete all data" still clears every store; no secrets or data files (CSV, OFX, backups) committed. |
| `test` | Syntax check and the full unit suite. |
| `analyze` | CodeQL `security-extended` scan of the JavaScript. |

Workflows use a read-only token, actions are pinned to full commit SHAs, and Dependabot proposes SHA updates weekly. CODEOWNERS routes changes to CI, tests, `sw.js`, `index.html` and `package.json` to the owner. Changing the CSP deliberately means editing `test/security-gate.test.mjs`, which is visible in review.

Limits: these checks are static. They cannot prove a browser has no bugs, and they cannot see a malicious change that is allowed through by a reviewer. Review the diff of any change under `test/` or `.github/` carefully.

## Branch protection (settings, not files)
In GitHub: Settings > Branches > add rule for `main`: require a pull request, require status checks `data-never-leaves-browser`, `test` and `analyze` to pass with branches up to date, require review from code owners, block force pushes and deletion, include administrators. Also turn on 2FA on the account, secret scanning with push protection, and Dependabot alerts (Settings > Code security).

## Other sites on githubacct54385.github.io
Browser storage is isolated by origin (scheme + host + port). Every repo that uses GitHub Pages on this account shares the origin `https://githubacct54385.github.io`, and so share IndexedDB.

- Someone else, on another browser, computer or IP address, cannot read your data. It exists only inside your own browser profile; nothing is on a server.
- The risk is code running in *your* browser: any other page or project site on the same github.io origin that you open in the same browser profile can run script that opens this app's IndexedDB and reads it. Only the account owner controls those repos, so the risk is a bug or compromise in one of them (for example a third-party script, or an XSS), not a stranger.
- The CSP does not help here, because it protects this page, not the sibling's.

Recommendations, strongest first:
1. Serve the app from its own origin: a custom domain (repo Settings > Pages > Custom domain, then enforce HTTPS), or a separate GitHub account or organization used only for this app. Existing data does not migrate across origins: export a backup, then import it at the new address.
2. Until then, keep other Pages sites on the account free of third-party scripts, or unpublish them, and use a separate browser profile for the finance app.
3. Keep making backups; they are your only copy.

A page's own `frame-ancestors` and `X-Frame-Options` cannot be set on GitHub Pages (no custom headers, and a meta CSP ignores `frame-ancestors`), so clickjacking protection is limited to the CSP having no `frame-src`/embeds and the page doing nothing destructive without a user gesture. A custom domain behind a host that can send headers (for example Cloudflare) would allow `frame-ancestors 'none'`.
