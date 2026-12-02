import assert from "node:assert/strict";
import test from "node:test";
import {
  ProbeState,
  isHealthyNextcloudStatus,
  makeStatusUrl,
  probeGateway,
  selectFastestGateway
} from "../connection.js";

const india = { id: "india", url: "https://in.elicohen.dynv6.net" };
const europe = { id: "europe", url: "https://cloud.elicohen.dynv6.net" };
const ready = { installed: true, maintenance: false, needsDbUpgrade: false };

test("keeps the endpoint host while probing Nextcloud status", () => {
  assert.equal(makeStatusUrl(india.url), "https://in.elicohen.dynv6.net/status.php");
  assert.equal(makeStatusUrl(europe.url), "https://cloud.elicohen.dynv6.net/status.php");
});

test("accepts only a ready Nextcloud status", () => {
  assert.equal(isHealthyNextcloudStatus(ready), true);
  assert.equal(isHealthyNextcloudStatus({ ...ready, maintenance: true }), false);
  assert.equal(isHealthyNextcloudStatus({ installed: true }), false);
});

test("uses only verified results when routing", () => {
  const best = selectFastestGateway([
    { gateway: india, state: ProbeState.UNVERIFIABLE },
    { gateway: europe, state: ProbeState.HEALTHY, latency: 91 },
    { gateway: india, state: ProbeState.HEALTHY, latency: 44 }
  ]);
  assert.equal(best.gateway, india);
});

test("reports a valid CORS-readable status as healthy", async () => {
  const result = await probeGateway(india, {
    fetchImpl: async () => ({ ok: true, json: async () => ready })
  });
  assert.equal(result.state, ProbeState.HEALTHY);
  assert.equal(result.gateway, india);
});

test("does not label a browser fetch failure as an endpoint outage", async () => {
  const result = await probeGateway(india, {
    fetchImpl: async () => { throw new TypeError("Failed to fetch"); }
  });
  assert.equal(result.state, ProbeState.UNVERIFIABLE);
});

test("reports an aborted request as a timeout", async () => {
  const result = await probeGateway(india, {
    timeoutMs: 1,
    fetchImpl: (_, options) => new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")));
    })
  });
  assert.equal(result.state, ProbeState.TIMEOUT);
});

test("does not treat an explicit cancellation as a timeout", async () => {
  const controller = new AbortController();
  const request = probeGateway(india, {
    signal: controller.signal,
    fetchImpl: (_, options) => new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")));
    })
  });
  controller.abort();
  assert.equal((await request).state, ProbeState.CANCELLED);
});
