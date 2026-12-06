import { ProbeState } from "../../connection.js";

const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

/** Virtual time so decision timing is asserted exactly, with no real waiting. */
export function fakeClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  const clock = {
    get now() { return now; },
    get pendingTimers() { return timers.size; },
    setTimer(fn, ms) { const id = ++nextId; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer(id) { timers.delete(id); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
      await flush();
    }
  };
  return clock;
}

/**
 * Probe stub driven by virtual time.
 * plan[id] = { at, state?, reason? } resolves after `at` ms; { at: Infinity } hangs
 * until aborted. Aborting yields CANCELLED, like the real probe.
 */
export function fakeProbe(clock, plan, calls = []) {
  return (gateway, options = {}) => new Promise((resolve) => {
    const spec = plan[gateway.id] ?? { at: Infinity };
    calls.push({ id: gateway.id, options, startedAt: clock.now });
    let timer = null;
    const onAbort = () => { clock.clearTimer(timer); resolve({ gateway, state: ProbeState.CANCELLED }); };
    if (options.signal?.aborted) return onAbort();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (spec.at === Infinity) return;
    timer = clock.setTimer(() => {
      options.signal?.removeEventListener("abort", onAbort);
      const state = spec.state ?? ProbeState.HEALTHY;
      resolve(state === ProbeState.HEALTHY
        ? { gateway, state, latency: spec.at }
        : { gateway, state, reason: spec.reason });
    }, spec.at);
  });
}
