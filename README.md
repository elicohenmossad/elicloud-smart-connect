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
