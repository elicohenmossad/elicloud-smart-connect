# Phase 2 review

The repository's remote main was b350663 at review time. The Phase 2 branch
builds on local Phase 1 commits, which were not present on that remote. Confirm
the actual production revision before merging or deploying this branch.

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
