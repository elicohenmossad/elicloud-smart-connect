# EliCloud Smart Connect

A small, static chooser for the EliCloud India and Europe gateways. It verifies
Nextcloud's status.php response when the browser is permitted to read it, then
offers a short, cancellable automatic connection to the fastest verified
gateway. Manual links are always available.

## Important browser limitation

This page is hosted separately from both gateways. A browser may read a
cross-origin status.php response only when the gateway allows the page's origin
through CORS. For security, the browser reports CORS, DNS, TLS, captive portal,
and offline failures in nearly the same way. A static page cannot use that
result to prove that a gateway is down, and it cannot observe whether a
cross-origin navigation later succeeds.

Accordingly, Smart Connect:

- labels such a response **Can't verify**, rather than unavailable;
- auto-connects only after it receives a valid, readable Nextcloud status;
- times out a check after four seconds and lets the visitor retry or choose a
  gateway manually; and
- never changes DNS or the Nextcloud backends.

## Local checks

Requires Node.js 18 or newer. Run: npm test

The test suite covers status validation, endpoint preservation, safe selection,
and the cross-origin failure classification. It makes no network requests.

## Endpoint registry and diagnostics

The manual links in index.html are also the registry for automatic checks.
For each additional gateway, add a manual link with a unique data-gateway ID
and data-name, plus a matching status element named ID-status. Automatic routing
accepts only HTTPS origin URLs without credentials, paths, queries or fragments.
Keep the link and the status card accessible when JavaScript is unavailable.
Checks use one status request per gateway in parallel; the displayed time is a
single observed response time, not a guarantee of future performance. The
visitor can retry, pause, or navigate manually. No diagnostics or user data are
sent to an analytics service.

The chooser does not maintain a Nextcloud session, synchronize data between
regions, guarantee failover after navigation, or provide infrastructure high
availability. Switching hostnames may require another login. Automatic selection
does not persist a region across visits, and a browser cannot inspect the
outcome of navigation to a different origin.

## Review, deployment and rollback

Before release, review the actual deployed revision and compare it with this
branch. Run npm test and serve the site over HTTP locally; verify desktop and
mobile layouts, keyboard navigation, both manual links, cancellation, retry,
timeouts and CORS failure. Confirm the target Pages environment and the Actions
workflow's selected branch. A push to main triggers deployment; the workflow
also supports manual dispatch, so do not dispatch it from an unreviewed branch.

After an approved deployment, inspect the Pages Actions run and the published
site, and exercise both regional links and the automatic selection. Record the
previous deployed commit before release. If rollback is needed, revert the
release commit on main through the normal review process and verify the resulting
Pages deployment and both links. Avoid rewriting shared branch history.
