# EliCloud Smart Connect

A small static page that checks the EliCloud gateways from the visitor's own
browser and sends them to the best verified one, immediately. Manual links are
always available and work without JavaScript. No runtime dependencies, no
analytics, nothing stored except two preferences (mode and theme).

## How it works

```text
index.html  ──registry──►  app.js (DOM glue)
 gateway links               │
                             ▼
                      controller.js   lifecycle: one run, no stale updates, one navigation
                             │
                             ▼
                      selection.js    bounded race: when is it safe to decide?
                             │
                             ▼
                      connection.js   one hardened status.php probe per gateway
                      preferences.js  validated localStorage, never throws
```

`scripts/build.mjs` inlines the modules into one `dist/index.html` and adds a
hash-based Content-Security-Policy. That file is what gets deployed.

### Gateway registry

The `<a data-gateway="id" data-name="Name" href="https://host/">` links in
`index.html` are the only registry: the no-JavaScript path, the automatic path,
the CSP `connect-src` and the `preconnect` hints all derive from them. Each
gateway also needs `#id-status` and `#id-card` elements. Automatic routing
accepts only HTTPS origins with no credentials, path, query or fragment.
Add `data-limited="reason"` to a link to record a known functional limitation
(see below).

### Selection algorithm

All gateways are probed concurrently. Each result renders as soon as it
arrives. The decision is made at the first moment it is safe:

| Rule | Reason | Typical case |
| --- | --- | --- |
| Dominance | A verified unrestricted gateway cannot be beaten by pending gateways that are all `limited` | India verified, Europe pending: go now |
| Excellent | A verified unrestricted answer ≤ 250 ms starts a 100 ms grace window for faster rivals | Two unrestricted gateways |
| Complete | Every probe has finished | Nothing hangs |
| Deadline | 2.5 s soft budget passed and at least one gateway is verified | One gateway is slow |

If nothing is verified when the budget ends, waiting continues up to each
probe's own 4 s timeout instead of rejecting a usable slow gateway, and the first
verified answer then wins at once. If nothing is verified at all the page stays
put, explains why, and offers **Check again (longer wait)** with a 10 s timeout.
Ties resolve by registry order. Unneeded probes are cancelled and shown as
"Not needed", never as failures. There is no countdown. The values are starting
points in `selection.js`, not measurements; they are unit tested with a virtual clock.

A verified answer is always fresh from this visit. No history, scoring or
smoothing is kept: with two gateways it would add state and risk without
changing a decision that fresh probes already make correctly.

### Probe states

`healthy`, `timeout`, `unverifiable`, `unhealthy` (not installed), `maintenance`,
`upgrade-required`, `http-error`, `invalid-response`, `cancelled`, `skipped`.
Only `healthy` is selectable. `cancelled` and `skipped` are never failures.
A fetch `TypeError` is `unverifiable` because the browser cannot say whether the
cause is CORS, DNS, TLS, offline or a captive portal. Responses are limited to
4 KiB, must be JSON-typed, must come from the gateway's own origin, and must have
the documented boolean fields. Redirects are rejected, and requests omit
credentials and referrer.

### Lifecycle

`controller.js` has no DOM access. Phases: `idle`, `probing`, `navigating`,
`manual`, `paused`, `failed`, `offline`, `hidden`.

- A run counter discards results from superseded runs; there is at most one active run.
- Navigation happens at most once. If the page is still visible 8 s after
  asking the browser to navigate, it returns to a usable `paused` state.
- Pause, choosing a gateway yourself, and **Connect automatically** off all
  prevent automatic navigation. The preference persists; turning it on again
  re-verifies before connecting.
- Back/forward (including BFCache) pauses and never redirects again.
- Offline tabs and hidden tabs send no probes until online/visible.
- `pagehide` aborts in-flight probes and clears timers.
- Corrupt or unavailable storage falls back to defaults.

### Measurement terminology

The number shown is the **response time**: the browser's duration for the health
check, including scheduling, DNS, connection setup, gateway/tunnel transit,
origin processing and JSON parsing. It is not a ping, and it says nothing about
upload or download throughput. Diagnostics shows DNS/connect/TLS/wait/transfer
only if the gateway sends `Timing-Allow-Origin`; otherwise the page says the
detail is not exposed instead of showing misleading zeros.

## Known limitations

- **Europe uploads:** authenticated tests showed the European ingress returns
  HTTP 413 for uploads of 2 MiB or more (1 MiB succeeded) while its health check passes. The
  page cannot detect this, so the Europe link is marked `data-limited`; it is
  chosen automatically only when no unrestricted gateway is verified, and the
  card says so. Remove the attribute when the provider raises the limit.
- **Fallback route:** the third card points at a published port on a host that pauses when idle. It is `data-limited="fallback"`, so it is chosen only when nothing else verifies, and the scheduled monitor reports but never alerts on it.
- **Health is not capability.** A passing `status.php` does not prove WebDAV,
  sync or large transfers work.
- **No post-navigation failover.** Once the browser leaves this origin the page
  cannot observe the destination. Hostnames do not share sessions; switching may
  require another login.
- **Cross-origin reads need CORS.** If a gateway does not allow this origin,
  every probe is `unverifiable` and the visitor chooses manually.
- **GitHub Pages cannot set response headers**, so CSP is delivered by `<meta>`.
  `frame-ancestors`, `X-Frame-Options`, HSTS and `Referrer-Policy` headers are not
  available (a `no-referrer` meta is used). Clickjacking protection is therefore
  not enforced by this page.
- Cache lifetime is Pages' 10 minutes. Because everything ships in one HTML file
  there is no mixed-version window between app and engine.
- Browser timers can be throttled in background tabs; budgets are best effort.
- WebKit leaves links out of the Tab order unless the system "Tab highlights each
  item" setting is on (Safari default); buttons and controls are reachable.
- Firefox replaces the history entry when navigation starts before `load`, so
  Back may skip the selector entirely. That cannot loop.

## Security model

Hash-only `script-src`/`style-src`, `default-src 'none'`, `connect-src` limited
to the registry origins, `no-referrer`, DOM written only via `textContent`,
credential-free redirect-rejecting probes, size-bounded responses, validated
storage. Threats considered: malicious or compromised gateway (bounded, typed,
origin-checked, shape-checked responses; only HTTPS origin registry entries),
oversized or malformed bodies, storage poisoning (allow-listed values), DOM
injection (no HTML sinks; `npm run check` forbids them), stale cached modules
(single-file bundle), probe flooding (one request per gateway per run, retries
are user-initiated, rapid clicks are ignored while probing), and misleading
health (unverifiable is never shown as down, nor selected). A compromised DNS
record for a gateway still controls where that name points; TLS validation is
never disabled and HTTPS is mandatory. The registry is trusted site content.

## Develop and test

Requires Node.js 20+.

```text
npm ci
npm run verify        # build + static checks + unit tests (fast, no browsers)
npm run test:browser  # Chromium, Firefox, WebKit with mocked gateways
                      # BROWSERS=chromium to limit; first run: npx playwright install
npm run bench         # time-to-gateway, previous main vs. this build (mocked)
npm run lighthouse    # mobile Lighthouse budget on dist/ (gateway domains blocked)
```

Serve the repository root (for example `python -m http.server`) to run the
unmodified modules. Browser tests exercise `dist/` and never touch the real
gateways. Unit tests use a virtual clock, so decision timing is asserted exactly.
Opt-in live check of the published site (one request per gateway):
`node scripts/smoke.mjs https://connect.elicohen.dynv6.net/ --gateways` after
`npm run build`.

## Automation

- **CI** (`test.yml`): static checks + unit tests, browser/accessibility tests on three
  engines, and a Lighthouse budget (performance ≥ 90, accessibility ≥ 95, LCP ≤ 2.5 s,
  CLS ≤ 0.1, TBT ≤ 200 ms). All gateways are mocked or blocked, so CI sends no
  production traffic.
- **Gateway monitor** (`gateway-monitor.yml`): every 6 hours, one `status.php` request
  per gateway (up to 3 attempts), using the same health rules as the page. It opens a
  `gateway-down` issue on failure and closes it when healthy. It checks availability
  only, not uploads or sync. Scheduled workflows run from the default branch only and
  GitHub pauses them after 60 days without repository activity.
- **Dependabot** keeps the pinned action SHAs and dev tooling current, weekly.

## Deploy and roll back

Pushing to `main` runs `.github/workflows/static.yml`: build, static checks and
unit tests, then deploy `dist/`, then a smoke test that the published page is
byte-identical to the build. The custom domain is a Pages setting and is
unaffected. Manual dispatch deploys the selected ref, so dispatch from `main` only.
Actions are pinned to commit SHAs.

Before releasing, note the currently deployed commit. To roll back, revert the
release commit on `main` (no history rewriting) and let the workflow redeploy;
then confirm the smoke step passed and both links open. A failed smoke step means
the published page is not the built one: investigate before relying on it.

No page can prove its own deployment on a CDN before it happens, so after a
release also open the site in a private window and check the status line.

## Cloudflare Workers Static Assets deployment

Use the existing GitHub repository with Workers & Pages, root `/`, build command
`npm run verify`, deploy command `npx wrangler deploy`, preview builds disabled.
Select the Free plan and add `connect.elicloud.dpdns.org` as a custom domain
only after the workers.dev deployment works. Existing GitHub Pages remains a
separate fallback. Only `dist/` is published; source files are not served.

The registry now includes the permanent Cloudflare tunnel, private Tailscale
Serve and public Funnel in addition to India, Europe and Instabox. The temporary
Quick Tunnel is deliberately omitted because its URL changes. Browser checks
still require CORS permission on each status.php endpoint; private checks require
an active tailnet. Public monitoring excludes private endpoints and treats
limited routes as optional. No automatic session migration or server-side proxy
is provided. Existing GitHub Actions performs scheduled monitoring; no Cloudflare
Cron or paid storage is required. Latency-based selection remains unchanged.

## Smart Connect 3.0

Responsive access portal with a wider desktop layout, a branded hero, visible route inventory and connection controls above the routes. Existing automatic navigation, diagnostics, preferences and health validation are unchanged. Both deployed selector origins must be permitted by gateway CORS policies for credential-free status.php requests. Do not add wildcard CORS to authenticated Nextcloud routes. Verify the deployed site in a real browser; unit tests do not establish live gateway compatibility.
