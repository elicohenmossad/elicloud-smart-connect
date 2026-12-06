import assert from "node:assert/strict";
import test from "node:test";
import { ProbeState } from "../connection.js";
import { DEFAULT_POLICY, pickBest, raceGateways } from "../selection.js";
import { fakeClock, fakeProbe } from "./helpers/fake-clock.mjs";

const india = { id: "india", name: "India", url: "https://in.example.net/" };
const europe = { id: "europe", name: "Europe", url: "https://cloud.example.net/" };
const limitedEurope = { ...europe, limited: true };

function run(gateways, plan, { signal, policy } = {}) {
  const clock = fakeClock();
  const reported = [];
  const outcome = { value: null, at: null };
  raceGateways(gateways, {
    probe: fakeProbe(clock, plan),
    signal,
    policy,
    onResult: (result) => reported.push(result),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  }).then((value) => { outcome.value = value; outcome.at = clock.now; });
  return { clock, reported, outcome };
}

test("fast India is chosen after the grace period, not after slow Europe", async () => {
  const { clock, outcome, reported } = run([india, europe], { india: { at: 126 }, europe: { at: 840 } });
  await clock.advance(1000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.value.reason, "excellent");
  assert.equal(outcome.at, 126 + DEFAULT_POLICY.graceMs);
  assert.deepEqual(reported.map((r) => [r.gateway.id, r.state]), [
    ["india", ProbeState.HEALTHY], ["europe", ProbeState.SKIPPED]
  ]);
  assert.equal(clock.pendingTimers, 0, "no timers leak after the decision");
});

test("a verified unrestricted gateway wins at once when every pending gateway is limited", async () => {
  const { clock, outcome } = run([india, limitedEurope], { india: { at: 1800 }, europe: { at: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.value.reason, "dominant");
  assert.equal(outcome.at, 1800, "no waiting for a gateway that cannot win");
});

test("waits for a pending unrestricted rival, then decides once only limited gateways remain", async () => {
  const third = { id: "third", name: "Third", url: "https://third.example.net/" };
  const { clock, outcome } = run([india, third, limitedEurope], { india: { at: 126 }, third: { at: 150 }, europe: { at: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.reason, "dominant");
  assert.equal(outcome.value.winner.gateway, india, "decided once only limited gateways were pending");
  assert.equal(outcome.at, 150);
});

test("a fast rival inside the grace window still wins", async () => {
  const { clock, outcome } = run([india, europe], { india: { at: 200 }, europe: { at: 240 } });
  await clock.advance(1000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.value.winner.latency, 200, "lowest latency among the verified wins");
  assert.equal(outcome.at, 240, "decided as soon as the last probe finished");
});

test("Europe answering first remains eligible", async () => {
  const { clock, outcome } = run([india, europe], { europe: { at: 100 }, india: { at: 150 } });
  await clock.advance(1000);
  assert.equal(outcome.value.winner.gateway, europe);
  assert.equal(outcome.at, 150, "complete as soon as every probe answered");
});

test("India unavailable falls back to verified Europe without waiting for a timeout", async () => {
  const { clock, outcome } = run([india, europe], {
    india: { at: 50, state: ProbeState.UNVERIFIABLE }, europe: { at: 840 }
  });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, europe);
  assert.equal(outcome.value.reason, "complete");
  assert.equal(outcome.at, 840);
});

test("a hanging gateway never blocks a healthy fast one", async () => {
  const { clock, outcome } = run([india, europe], { india: { at: 126 }, europe: { at: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.at, 226);
});

test("no verified gateway means no winner", async () => {
  const { clock, outcome } = run([india, europe], {
    india: { at: 300, state: ProbeState.TIMEOUT }, europe: { at: 400, state: ProbeState.MAINTENANCE }
  });
  await clock.advance(5000);
  assert.equal(outcome.value.winner, null);
  assert.equal(outcome.value.reason, "complete");
});

test("a slow verified gateway is chosen at the decision deadline", async () => {
  const { clock, outcome } = run([india, europe], { india: { at: 1800 }, europe: { at: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.value.reason, "deadline");
  assert.equal(outcome.at, DEFAULT_POLICY.decisionMs);
});

test("when nothing is verified at the deadline the first later verified gateway wins at once", async () => {
  const { clock, outcome } = run([india, europe], { india: { at: 3000 }, europe: { at: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.at, 3000, "a usable slow gateway is not rejected by the soft deadline");
});

test("waitForAll never decides early", async () => {
  const { clock, outcome, reported } = run([india, limitedEurope], { india: { at: 100 }, europe: { at: 900 } }, { policy: { waitForAll: true, excellentMs: -Infinity, decisionMs: Infinity } });
  await clock.advance(5000);
  assert.equal(outcome.value.reason, "complete");
  assert.equal(outcome.at, 900);
  assert.equal(reported.filter((r) => r.state === ProbeState.HEALTHY).length, 2);
});

test("a gateway with a known limitation does not trigger early exit", async () => {
  const { clock, outcome } = run([india, limitedEurope], { india: { at: 180 }, europe: { at: 90 } });
  await clock.advance(1000);
  assert.equal(outcome.value.winner.gateway, india);
  assert.equal(outcome.at, 180);
});

test("a limited gateway is still used when it is the only verified one", async () => {
  const { clock, outcome } = run([india, limitedEurope], { india: { at: Infinity }, europe: { at: 90 } });
  await clock.advance(5000);
  assert.equal(outcome.value.winner.gateway, limitedEurope);
  assert.equal(outcome.value.reason, "deadline");
});

test("ties resolve by registry order", () => {
  const a = { gateway: india, state: ProbeState.HEALTHY, latency: 100 };
  const b = { gateway: europe, state: ProbeState.HEALTHY, latency: 100 };
  assert.equal(pickBest([a, b]), a);
  assert.equal(pickBest([b, a]), b);
  assert.equal(pickBest([null, { gateway: india, state: ProbeState.TIMEOUT }]), null);
});

test("cancelling reports no winner and no spurious skipped failures", async () => {
  const controller = new AbortController();
  const { clock, outcome, reported } = run([india, europe], { india: { at: 500 }, europe: { at: 600 } }, { signal: controller.signal });
  await clock.advance(100);
  controller.abort();
  await clock.advance(1000);
  assert.equal(outcome.value.winner, null);
  assert.equal(outcome.value.reason, "cancelled");
  assert.equal(reported.some((r) => r.state === ProbeState.SKIPPED), false);
  assert.equal(clock.pendingTimers, 0);
});

test("a probe that throws is an unverifiable result, not a rejection", async () => {
  const outcome = await raceGateways([india], {
    probe: async () => { throw new Error("boom"); }
  });
  assert.equal(outcome.winner, null);
  assert.equal(outcome.results[0].state, ProbeState.UNVERIFIABLE);
});

test("an already aborted signal starts no probes", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const outcome = await raceGateways([india], { signal: controller.signal, probe: async () => { calls += 1; } });
  assert.equal(outcome.reason, "cancelled");
  assert.equal(calls, 0);
});
