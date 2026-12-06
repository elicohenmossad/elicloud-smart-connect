import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_STATUS_BYTES,
  ProbeState,
  classifyStatus,
  isHealthyNextcloudStatus,
  isTrustedGatewayUrl,
  makeStatusUrl,
  probeGateway,
  readResourceTiming,
  selectFastestGateway
} from "../connection.js";

const india = { id: "india", url: "https://in.elicohen.dynv6.net" };
const europe = { id: "europe", url: "https://cloud.elicohen.dynv6.net" };
const ready = { installed: true, maintenance: false, needsDbUpgrade: false, version: "35.0.3.2" };
const json = (body, init = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), {
  status: 200, headers: { "content-type": "application/json; charset=utf-8" }, ...init
});
const probe = (fetchImpl, options = {}) => probeGateway(india, { fetchImpl, ...options });
const hangUntilAbort = (_, options) => new Promise((_, reject) => {
  options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
});

test("keeps the endpoint host while probing Nextcloud status", () => {
  assert.equal(makeStatusUrl(india.url), "https://in.elicohen.dynv6.net/status.php");
  assert.equal(makeStatusUrl(europe.url), "https://cloud.elicohen.dynv6.net/status.php");
});

test("classifies every documented status shape", () => {
  assert.equal(classifyStatus(ready), ProbeState.HEALTHY);
  assert.equal(classifyStatus({ ...ready, maintenance: true }), ProbeState.MAINTENANCE);
  assert.equal(classifyStatus({ ...ready, needsDbUpgrade: true }), ProbeState.UPGRADE_REQUIRED);
  assert.equal(classifyStatus({ ...ready, installed: false }), ProbeState.UNHEALTHY);
  for (const bad of [null, undefined, [], "ok", 5, {}, { installed: true }, { ...ready, maintenance: "no" }]) {
    assert.equal(classifyStatus(bad), ProbeState.INVALID_RESPONSE);
  }
  assert.equal(isHealthyNextcloudStatus(ready), true);
  assert.equal(isHealthyNextcloudStatus({ installed: true }), false);
});

test("only plain HTTPS origins are trusted gateway destinations", () => {
  assert.equal(isTrustedGatewayUrl("https://in.elicohen.dynv6.net/"), true);
  for (const bad of ["http://in.example.net/", "https://u:p@in.example.net/", "https://in.example.net/path",
    "https://in.example.net/?q=1", "https://in.example.net/#x", "javascript:alert(1)", "//evil.example", "", "not a url"]) {
    assert.equal(isTrustedGatewayUrl(bad), false, bad);
  }
});

test("routing considers verified results only and breaks ties by order", () => {
  const best = selectFastestGateway([
    { gateway: india, state: ProbeState.UNVERIFIABLE },
    { gateway: europe, state: ProbeState.HEALTHY, latency: 91 },
    { gateway: india, state: ProbeState.HEALTHY, latency: 44 }
  ]);
  assert.equal(best.gateway, india);
  const tie = selectFastestGateway([
    { gateway: europe, state: ProbeState.HEALTHY, latency: 50 },
    { gateway: india, state: ProbeState.HEALTHY, latency: 50 }
  ]);
  assert.equal(tie.gateway, europe);
  assert.equal(selectFastestGateway([]), null);
});

test("a valid readable status is healthy and the request is credential-free", async () => {
  let seen;
  const result = await probe(async (url, options) => { seen = { url, options }; return json(ready); });
  assert.equal(result.state, ProbeState.HEALTHY);
  assert.equal(result.gateway, india);
  assert.equal(typeof result.latency, "number");
  assert.equal(seen.url, "https://in.elicohen.dynv6.net/status.php");
  assert.equal(seen.options.credentials, "omit");
  assert.equal(seen.options.redirect, "error");
  assert.equal(seen.options.mode, "cors");
  assert.equal(seen.options.cache, "no-store");
  assert.equal(seen.options.referrerPolicy, "no-referrer");
});

test("a browser fetch failure is unverifiable, not an outage", async () => {
  for (const error of [new TypeError("Failed to fetch"), new TypeError("redirect mode is error")]) {
    const result = await probe(async () => { throw error; });
    assert.equal(result.state, ProbeState.UNVERIFIABLE);
  }
});

test("HTTP errors are reported distinctly with their status", async () => {
  const result = await probe(async () => json({}, { status: 503 }));
  assert.equal(result.state, ProbeState.HTTP_ERROR);
  assert.equal(result.reason, "HTTP 503");
});

test("maintenance and pending upgrades are not selectable", async () => {
  assert.equal((await probe(async () => json({ ...ready, maintenance: true }))).state, ProbeState.MAINTENANCE);
  assert.equal((await probe(async () => json({ ...ready, needsDbUpgrade: true }))).state, ProbeState.UPGRADE_REQUIRED);
});

test("malformed, wrongly typed and oversized bodies are invalid responses", async () => {
  assert.equal((await probe(async () => json("{not json"))).state, ProbeState.INVALID_RESPONSE);
  assert.equal((await probe(async () => json("[1,2]"))).state, ProbeState.INVALID_RESPONSE);
  assert.equal((await probe(async () => json({}))).state, ProbeState.INVALID_RESPONSE);
  const html = new Response("<html>captive portal</html>", { headers: { "content-type": "text/html" } });
  assert.equal((await probe(async () => html)).state, ProbeState.INVALID_RESPONSE);
  const big = JSON.stringify({ ...ready, padding: "x".repeat(MAX_STATUS_BYTES) });
  assert.equal((await probe(async () => json(big))).state, ProbeState.INVALID_RESPONSE);
  const declared = json(ready, { headers: { "content-type": "application/json", "content-length": String(MAX_STATUS_BYTES + 1) } });
  assert.equal((await probe(async () => declared)).state, ProbeState.INVALID_RESPONSE);
});

test("an unbounded stream is cut off instead of buffered", async () => {
  let pulls = 0;
  const body = new ReadableStream({ pull(controller) { pulls += 1; controller.enqueue(new Uint8Array(1024)); } });
  const result = await probe(async () => new Response(body, { headers: { "content-type": "application/json" } }));
  assert.equal(result.state, ProbeState.INVALID_RESPONSE);
  assert.ok(pulls < 20, "stopped reading after the limit, pulled " + pulls);
});

test("a response from an unexpected origin is rejected", async () => {
  const response = json(ready);
  Object.defineProperty(response, "url", { value: "https://evil.example/status.php" });
  assert.equal((await probe(async () => response)).state, ProbeState.INVALID_RESPONSE);
});

test("an aborted request is a timeout", async () => {
  const result = await probe(hangUntilAbort, { timeoutMs: 5 });
  assert.equal(result.state, ProbeState.TIMEOUT);
});

test("a stalled body read also times out", async () => {
  const stalled = new ReadableStream({ start() {} });
  const response = new Response(stalled, { headers: { "content-type": "application/json" } });
  const result = await probe(async (_, options) => {
    options.signal.addEventListener("abort", () => stalled.cancel().catch(() => {}));
    return response;
  }, { timeoutMs: 20 });
  assert.equal(result.state, ProbeState.TIMEOUT);
});

test("explicit cancellation is never a timeout or a failure", async () => {
  const controller = new AbortController();
  const request = probe(hangUntilAbort, { signal: controller.signal });
  controller.abort();
  assert.equal((await request).state, ProbeState.CANCELLED);
});

test("cancelling before the request starts sends nothing", async () => {
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const result = await probe(async () => { called = true; return json(ready); }, { signal: controller.signal });
  assert.equal(result.state, ProbeState.CANCELLED);
  assert.equal(called, false);
});

test("cancelling during the body read is a cancellation", async () => {
  const controller = new AbortController();
  const stalled = new ReadableStream({ start() {} });
  const result = probe(async (_, options) => {
    options.signal.addEventListener("abort", () => stalled.cancel().catch(() => {}));
    return new Response(stalled, { headers: { "content-type": "application/json" } });
  }, { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  assert.equal((await result).state, ProbeState.CANCELLED);
});

test("resource timing is reported only when the gateway exposes it", (t) => {
  const url = "https://in.elicohen.dynv6.net/status.php";
  const restricted = { startTime: 10, requestStart: 0, domainLookupStart: 0, domainLookupEnd: 0, connectStart: 0, connectEnd: 0, secureConnectionStart: 0, responseStart: 0, responseEnd: 0 };
  t.mock.method(performance, "getEntriesByName", () => [restricted]);
  assert.equal(readResourceTiming(url, 0), null, "zeros mean restricted, not instant");
  const open = { startTime: 10, domainLookupStart: 11, domainLookupEnd: 21, connectStart: 21, connectEnd: 61, secureConnectionStart: 36, requestStart: 62, responseStart: 100, responseEnd: 103 };
  performance.getEntriesByName.mock.mockImplementation(() => [open]);
  assert.deepEqual(readResourceTiming(url, 0), { dns: 10, connect: 40, tls: 25, wait: 38, transfer: 3 });
  assert.equal(readResourceTiming(url, 500), null, "ignores entries from earlier requests");
});
