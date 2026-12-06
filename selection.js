import { ProbeState } from "./connection.js";

/**
 * Thresholds are starting points, not measurements:
 * - excellentMs: a verified answer this fast is good enough to stop waiting.
 * - graceMs: how long a faster rival may still overtake an excellent answer.
 * - decisionMs: soft budget; after it, the first verified gateway wins.
 * If nothing is verified when the budget ends we keep waiting for the probes'
 * own timeouts instead of rejecting a slow but usable gateway.
 * waitForAll: never decide early; used when every measurement should be shown.
 */
export const DEFAULT_POLICY = Object.freeze({ excellentMs: 250, graceMs: 100, decisionMs: 2500 });

/**
 * Best verified result. Gateways flagged `limited` (known operational
 * restrictions, e.g. uploads) only win when no unrestricted one is verified.
 * Then lower latency, then registry order, so the outcome is deterministic.
 */
export function pickBest(results) {
  return results
    .map((result, index) => ({ result, index }))
    .filter(({ result }) => result?.state === ProbeState.HEALTHY)
    .sort((a, b) =>
      Number(Boolean(a.result.gateway.limited)) - Number(Boolean(b.result.gateway.limited)) ||
      a.result.latency - b.result.latency ||
      a.index - b.index)[0]?.result ?? null;
}

/**
 * Probes every gateway concurrently and resolves as soon as a decision is safe.
 * Resolves { winner, results, reason }; reason is one of
 * "excellent" | "dominant" | "complete" | "deadline" | "cancelled". Stragglers are aborted
 * and reported as SKIPPED, never as failures. Never rejects.
 */
export function raceGateways(gateways, {
  probe,
  signal,
  onResult = () => {},
  policy = {},
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  const { excellentMs, graceMs, decisionMs, waitForAll } = { ...DEFAULT_POLICY, waitForAll: false, ...policy };
  const controller = new AbortController();
  const results = new Array(gateways.length).fill(null);
  let pending = gateways.length;
  let settled = false;
  let graceTimer = null;
  let deadlineTimer = null;
  let deadlinePassed = false;

  return new Promise((resolve) => {
    const finish = (reason) => {
      if (settled) return;
      settled = true;
      clearTimer(graceTimer);
      clearTimer(deadlineTimer);
      signal?.removeEventListener("abort", onAbort);
      const winner = reason === "cancelled" ? null : pickBest(results);
      controller.abort();
      resolve({ winner, results: results.slice(), reason });
    };
    const onAbort = () => finish("cancelled");

    if (signal?.aborted || gateways.length === 0) {
      finish(signal?.aborted ? "cancelled" : "complete");
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    if (Number.isFinite(decisionMs)) {
      deadlineTimer = setTimer(() => {
        deadlinePassed = true;
        if (pickBest(results)) finish("deadline");
      }, decisionMs);
    }

    gateways.forEach((gateway, index) => {
      Promise.resolve()
        .then(() => probe(gateway, { signal: controller.signal }))
        .catch(() => ({ gateway, state: ProbeState.UNVERIFIABLE }))
        .then((result) => {
          if (settled) {
            // A straggler we aborted after deciding: not a gateway failure.
            if (result.state === ProbeState.CANCELLED && !signal?.aborted) {
              onResult({ gateway, state: ProbeState.SKIPPED });
            }
            return;
          }
          results[index] = result;
          onResult(result);
          pending -= 1;
          if (pending === 0) return finish("complete");
          if (result.state !== ProbeState.HEALTHY) return;
          // Dominance: a verified unrestricted gateway cannot be beaten by pending
          // gateways that are all flagged limited, so waiting for them gains nothing.
          const best = pickBest(results);
          if (!waitForAll && best && !best.gateway.limited && gateways.every((g, i) => results[i] !== null || g.limited)) {
            return finish("dominant");
          }
          if (deadlinePassed) return finish("deadline");
          if (result.latency <= excellentMs && !gateway.limited && graceTimer === null) {
            graceTimer = setTimer(() => finish("excellent"), graceMs);
          }
        });
    });
  });
}
