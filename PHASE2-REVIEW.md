> Historical record of the earlier phase 2 review. For current behaviour, architecture and release steps see README.md; the countdown, wait-for-all probing and separate module deployment described here have been replaced.

# Phase 2 review

GitHub's successful Pages deployment and remote main both identified b350663
at review time. The Phase 2 branch builds on the local Phase 1 redesign.

| Area | Finding and disposition |
| --- | --- |
| Interface and accessibility | Existing responsive layout, manual links, visible focus and live status retained. Real browser, keyboard, zoom and assistive-technology review remains necessary. |
| Architecture | Endpoint destinations now come from the manual links, so automatic and manual destinations have one source. New endpoints also need a matching status card. |
| Reliability | Concurrent checks have a four-second timeout. Retry is user initiated; manual links remain available if probes cannot be verified. No automatic post-navigation failover is possible in this static page. |
| Routing | Only a readable, valid Nextcloud status is eligible. A single measurement is an estimate, not a service-level guarantee. Browser errors do not establish that a server is down. |
| Session | No region preference is stored. Separate hostnames can require separate authentication; this page cannot guarantee shared sessions or replicated data. |
| Performance | No runtime dependencies, build pipeline or tracking. One request per gateway per check; adding many endpoints increases concurrent requests. |
| Security | Automatic destinations must be HTTPS origins with no credentials, path, query or fragment. The registry is trusted site content, not a remotely managed allowlist. |
| Diagnostics | Per-region state and latency are shown locally; there is no persistent monitoring, telemetry or alerting. Browser CORS failures do not expose a reliable cause. |
| Tests and release | Node tests and a non-deploying test workflow are provided. Browser and production smoke checks remain manual; see README for release and rollback steps. |

Infrastructure-level high availability, server-side monitoring and shared
session/storage design require separate infrastructure work and are outside this
frontend change.

## Release validation, 2 December 2026

- Node regression suite: nine tests pass, including the history navigation guard.
- Chromium, Firefox and WebKit reached a real regional Nextcloud login and
  returned to the selector without a second automatic redirect. Earlier Firefox
  failure involved intercepted navigation and was not reproduced on real URLs.
- Stalled browser fetches and offline retry were checked with local controlled
  responses in all three engines. Failed probes, manual links, retry,
  cancellation and no-JavaScript links were checked in browser automation.
- Mobile widths and 200% CSS scaling were checked; Chromium and Firefox keyboard
  traversal passed. WebKit's default keyboard settings did not tab to manual
  links in the test environment. Native browser zoom, assistive-technology
  announcements and OS-specific keyboard settings still need human review.
- Status uses a polite live region and text as well as color. This establishes
  markup intent, not proof of the actual screen-reader announcement.
- The site is not cached for offline launch. If already open when connectivity
  drops, manual links remain visible and the visitor can retry after recovery.
