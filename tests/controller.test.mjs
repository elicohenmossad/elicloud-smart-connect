import assert from "node:assert/strict";
import test from "node:test";
import { ProbeState } from "../connection.js";
import { Phase, createController } from "../controller.js";
import { raceGateways } from "../selection.js";
import { fakeClock, fakeProbe } from "./helpers/fake-clock.mjs";

const india = { id: "india", name: "India", url: "https://in.example.net/" };
const europe = { id: "europe", name: "Europe", url: "https://cloud.example.net/", limited: true };

function setup(plan, options = {}) {
  const clock = fakeClock();
  const calls = [];
  const events = { navigations: [], results: [], statuses: [], controls: [], checking: 0 };
  const env = { mode: "auto", online: true, visible: true, plan };
  const controller = createController({
    gateways: [india, europe],
    probe: (gateway, probeOptions) => fakeProbe(clock, env.plan, calls)(gateway, probeOptions),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    race: (gateways, raceOptions) => raceGateways(gateways, { ...raceOptions, setTimer: clock.setTimer, clearTimer: clock.clearTimer }),
    navigate: (url) => events.navigations.push(url),
    getMode: () => env.mode,
    isOnline: () => env.online,
    isVisible: () => env.visible,
    ui: {
      checking: () => { events.checking += 1; },
      result: (result) => events.results.push(result),
      selected() {},
      paused() {},
      controls: (state) => events.controls.push(state),
      status: (code, data) => events.statuses.push(code)
    },
    ...options
  });
  return { clock, calls, events, env, controller };
}
const last = (list) => list[list.length - 1];

test("navigates once, the moment the decision is safe, with no countdown", async () => {
  const { clock, controller, events } = setup({ india: { at: 126 }, europe: { at: 840 } });
  controller.start();
  await clock.advance(125);
  assert.deepEqual(events.navigations, []);
  await clock.advance(2);
  assert.deepEqual(events.navigations, [india.url]);
  assert.equal(controller.phase, Phase.NAVIGATING);
  await clock.advance(10000);
  assert.equal(events.navigations.length, 1, "no duplicate redirect");
});

test("pausing while probing prevents any navigation", async () => {
  const { clock, controller, events } = setup({ india: { at: 126 }, europe: { at: 840 } });
  controller.start();
  await clock.advance(50);
  controller.pause();
  await clock.advance(10000);
  assert.deepEqual(events.navigations, []);
  assert.equal(controller.phase, Phase.PAUSED);
  assert.equal(events.results.length, 0, "stale probe results are not rendered after pause");
});

test("choosing a gateway manually cannot be overridden by the automatic run", async () => {
  const { clock, controller, events } = setup({ india: { at: 126 }, europe: { at: 840 } });
  controller.start();
  await clock.advance(50);
  controller.userChose(europe);
  await clock.advance(10000);
  assert.deepEqual(events.navigations, []);
  assert.equal(last(events.statuses), "chose");
});

test("manual mode shows every result and never navigates", async () => {
  const { clock, controller, events, env } = setup({ india: { at: 126 }, europe: { at: 840 } });
  env.mode = "manual";
  controller.start();
  await clock.advance(5000);
  assert.deepEqual(events.navigations, []);
  assert.equal(controller.phase, Phase.MANUAL);
  assert.equal(events.results.length, 2, "both gateways were measured and displayed");
  assert.equal(last(events.statuses), "manual-ready");
});

test("switching to manual mid-run suppresses the pending navigation", async () => {
  const { clock, controller, events, env } = setup({ india: { at: 126 }, europe: { at: 840 } });
  controller.start();
  await clock.advance(50);
  env.mode = "manual";
  controller.modeChanged();
  await clock.advance(5000);
  assert.deepEqual(events.navigations, []);
});

test("switching back to auto re-verifies before navigating", async () => {
  const { clock, controller, events, env, calls } = setup({ india: { at: 126 }, europe: { at: 840 } });
  env.mode = "manual";
  controller.start();
  await clock.advance(5000);
  const before = calls.length;
  env.mode = "auto";
  controller.modeChanged();
  await clock.advance(5000);
  assert.ok(calls.length > before, "fresh probes, not stale results");
  assert.deepEqual(events.navigations, [india.url]);
});

test("rapid retries never create overlapping runs", async () => {
  const { clock, controller, calls } = setup({ india: { at: 3000, state: ProbeState.TIMEOUT }, europe: { at: 3000, state: ProbeState.TIMEOUT } });
  controller.start();
  for (let i = 0; i < 10; i += 1) controller.retry();
  await clock.advance(10);
  assert.equal(calls.length, 2, "one probe per gateway");
  await clock.advance(5000);
  assert.equal(controller.phase, Phase.FAILED);
});

test("a superseded run cannot mutate the UI or navigate", async () => {
  const { clock, controller, events, env } = setup({ india: { at: 500 }, europe: { at: Infinity } });
  controller.start();
  await clock.advance(100);
  controller.pause();
  env.plan = { india: { at: 50 }, europe: { at: Infinity } };
  const started = controller.retry();
  await clock.advance(1000);
  await started;
  assert.deepEqual(events.navigations, [india.url]);
  assert.equal(events.results.filter((r) => r.latency === 500).length, 0);
});

test("both gateways failing stays on the page and offers a longer retry", async () => {
  const { clock, controller, events, calls, env } = setup({
    india: { at: 4000, state: ProbeState.TIMEOUT }, europe: { at: 100, state: ProbeState.UNVERIFIABLE }
  });
  controller.start();
  await clock.advance(5000);
  assert.deepEqual(events.navigations, []);
  assert.equal(controller.phase, Phase.FAILED);
  assert.equal(last(events.controls).extendedRetry, true);
  assert.equal(calls[0].options.timeoutMs, 4000);
  env.plan = { india: { at: 6000 }, europe: { at: Infinity } };
  controller.retry();
  await clock.advance(100);
  assert.equal(last(calls).options.timeoutMs, 10000, "the explicit retry waits longer");
  await clock.advance(10000);
  assert.deepEqual(events.navigations, [india.url], "a slow but healthy gateway is accepted on retry");
});

test("maintenance and server errors are never selected", async () => {
  const { clock, controller, events } = setup({
    india: { at: 80, state: ProbeState.MAINTENANCE }, europe: { at: 90, state: ProbeState.HTTP_ERROR, reason: "HTTP 503" }
  });
  controller.start();
  await clock.advance(5000);
  assert.deepEqual(events.navigations, []);
  assert.equal(controller.phase, Phase.FAILED);
});

test("an offline browser sends no probes until it comes back online", async () => {
  const { clock, controller, events, env, calls } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  env.online = false;
  controller.start();
  await clock.advance(1000);
  assert.equal(calls.length, 0);
  assert.equal(controller.phase, Phase.OFFLINE);
  env.online = true;
  controller.online();
  await clock.advance(1000);
  assert.deepEqual(events.navigations, [india.url]);
});

test("a hidden tab neither probes nor navigates until visible", async () => {
  const { clock, controller, events, env, calls } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  env.visible = false;
  controller.start();
  await clock.advance(1000);
  assert.equal(calls.length, 0);
  assert.equal(controller.phase, Phase.HIDDEN);
  env.visible = true;
  controller.visible();
  await clock.advance(1000);
  assert.deepEqual(events.navigations, [india.url]);
});

test("restoring from the back/forward cache pauses instead of redirecting again", async () => {
  const { clock, controller, events } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  controller.start();
  await clock.advance(1000);
  assert.equal(events.navigations.length, 1);
  controller.restored();
  await clock.advance(10000);
  assert.equal(events.navigations.length, 1);
  assert.equal(controller.phase, Phase.PAUSED);
  controller.retry();
  await clock.advance(1000);
  assert.equal(events.navigations.length, 2, "only an explicit retry may connect again");
});

test("leaving the page aborts in-flight probes and leaks no timers", async () => {
  const { clock, controller, events } = setup({ india: { at: 5000 }, europe: { at: 6000 } });
  controller.start();
  await clock.advance(100);
  controller.leave();
  await clock.advance(10);
  assert.equal(clock.pendingTimers, 0);
  assert.deepEqual(events.navigations, []);
});

test("an empty registry degrades to manual choice", async () => {
  const events = [];
  const controller = createController({
    gateways: [], probe: async () => {}, navigate() { throw new Error("must not navigate"); },
    ui: { status: (code) => events.push(code), controls() {}, checking() {}, result() {} }
  });
  await controller.start();
  assert.deepEqual(events, ["empty"]);
});

test("a navigation that never leaves the page does not strand the visitor", async () => {
  const { clock, controller, events } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  controller.start();
  await clock.advance(200);
  assert.equal(controller.phase, Phase.NAVIGATING);
  assert.equal(last(events.controls).canRetry, false);
  await clock.advance(8000);
  assert.equal(controller.phase, Phase.PAUSED);
  assert.equal(last(events.statuses), "stalled");
  assert.equal(last(events.controls).canRetry, true);
  controller.retry();
  await clock.advance(500);
  assert.equal(events.navigations.length, 2, "an explicit retry may try again");
});

test("the navigation watchdog is cleared when the page is left", async () => {
  const { clock, controller } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  controller.start();
  await clock.advance(200);
  controller.leave();
  assert.equal(clock.pendingTimers, 0);
});

test("turning automatic connection back on from paused or failed re-verifies and connects", async () => {
  const { clock, controller, events, env } = setup({ india: { at: 100 }, europe: { at: Infinity } });
  env.mode = "manual";
  controller.start();
  await clock.advance(2000);
  controller.pause();
  env.mode = "auto";
  controller.modeChanged();
  await clock.advance(2000);
  assert.deepEqual(events.navigations, [india.url]);

  const failing = setup({ india: { at: 50, state: ProbeState.HTTP_ERROR }, europe: { at: 60, state: ProbeState.HTTP_ERROR } });
  failing.controller.start();
  await failing.clock.advance(1000);
  assert.equal(failing.controller.phase, Phase.FAILED);
  failing.env.plan = { india: { at: 50 }, europe: { at: Infinity } };
  failing.controller.modeChanged();
  await failing.clock.advance(1000);
  assert.deepEqual(failing.events.navigations, [india.url]);
});

test("a throwing UI callback is contained and never becomes an unhandled rejection", async () => {
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args);
  try {
    const controller = createController({
      gateways: [india], probe: async () => ({ gateway: india, state: ProbeState.CANCELLED }), navigate() {},
      ui: { checking() { throw new Error("DOM exploded"); }, status() {}, controls() {}, result() {} }
    });
    await controller.start();
    assert.equal(controller.phase, Phase.FAILED);
    assert.equal(errors.length, 1);
  } finally {
    console.error = original;
  }
});
