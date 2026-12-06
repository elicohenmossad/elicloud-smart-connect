import { ProbeState } from "./connection.js";
import { raceGateways } from "./selection.js";

export const Phase = Object.freeze({
  IDLE: "idle",
  PROBING: "probing",
  NAVIGATING: "navigating",
  MANUAL: "manual",       // probed, mode is manual, waiting for the visitor
  PAUSED: "paused",
  FAILED: "failed",
  OFFLINE: "offline",
  HIDDEN: "hidden"        // tab not visible: do not probe or navigate yet
});

const EXTENDED_TIMEOUT_MS = 10000;
const NORMAL_TIMEOUT_MS = 4000;
/** If the page is still here this long after we asked the browser to navigate, stop pretending. */
const NAVIGATION_WATCHDOG_MS = 8000;

/**
 * Owns the connection lifecycle: at most one active run, no stale updates,
 * exactly one navigation, and no automatic navigation in manual/paused states.
 * It never touches the DOM; the page supplies `ui`, `navigate` and `getMode`.
 */
export function createController({
  gateways,
  probe,
  navigate,
  ui,
  getMode = () => "auto",
  isOnline = () => true,
  isVisible = () => true,
  race = raceGateways,
  policy,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let run = 0;
  let abort = null;
  let navigated = false;
  let extended = false;
  let runWasManual = false;
  let watchdog = null;
  const view = { phase: Phase.IDLE };

  const setPhase = (phase) => { view.phase = phase; };
  const controls = () => ui.controls({
    canRetry: view.phase !== Phase.PROBING && view.phase !== Phase.NAVIGATING,
    canPause: view.phase === Phase.PROBING,
    extendedRetry: extended
  });

  function invalidate() {
    clearTimer(watchdog);
    watchdog = null;
    run += 1;
    abort?.abort();
    abort = null;
  }

  async function begin() {
    invalidate();
    if (navigated) return;
    if (!gateways.length) {
      setPhase(Phase.FAILED);
      ui.status("empty");
      controls();
      return;
    }
    if (!isOnline()) {
      setPhase(Phase.OFFLINE);
      ui.status("offline");
      controls();
      return;
    }
    if (!isVisible()) {
      setPhase(Phase.HIDDEN);
      ui.status("hidden");
      controls();
      return;
    }

    const myRun = run;
    const manual = getMode() === "manual";
    runWasManual = manual;
    abort = new AbortController();
    const signal = abort.signal;
    setPhase(Phase.PROBING);
    ui.checking(gateways, { manual });
    ui.status(manual ? "checking-manual" : "checking");
    controls();

    const outcome = await race(gateways, {
      signal,
      // Manual mode wants every result and never an early decision.
      policy: manual ? { waitForAll: true, excellentMs: -Infinity, decisionMs: Infinity } : policy,
      probe: (gateway, options) => probe(gateway, {
        ...options,
        timeoutMs: extended ? EXTENDED_TIMEOUT_MS : NORMAL_TIMEOUT_MS
      }),
      onResult: (result) => { if (myRun === run) ui.result(result); }
    });
    if (myRun !== run) return; // superseded, paused, or page left

    extended = false;
    if (!outcome.winner) {
      setPhase(Phase.FAILED);
      // Only transient-looking failures are worth a longer second attempt.
      extended = outcome.results.some((r) => r && (r.state === ProbeState.TIMEOUT || r.state === ProbeState.UNVERIFIABLE));
      ui.status("failed", { results: outcome.results });
      controls();
      return;
    }
    if (manual || getMode() === "manual") {
      setPhase(Phase.MANUAL);
      ui.status("manual-ready", { winner: outcome.winner });
      controls();
      return;
    }

    navigated = true;
    setPhase(Phase.NAVIGATING);
    ui.selected(outcome.winner);
    ui.status("connecting", { winner: outcome.winner, reason: outcome.reason });
    controls();
    navigate(outcome.winner.gateway.url);
    // A blocked or failed navigation must not strand the visitor on a disabled page.
    watchdog = setTimer(() => {
      if (view.phase !== Phase.NAVIGATING) return;
      navigated = false;
      setPhase(Phase.PAUSED);
      ui.status("stalled", { winner: outcome.winner });
      ui.paused(gateways);
      controls();
    }, NAVIGATION_WATCHDOG_MS);
  }

  /** begin() never rejects: a failing UI callback must not become an unhandled rejection. */
  function start() {
    return begin().catch((error) => {
      console.error("EliCloud Smart Connect:", error);
      setPhase(Phase.FAILED);
      try { controls(); } catch { /* the UI itself is broken; manual links still work */ }
    });
  }

  return {
    get phase() { return view.phase; },
    start,

    /** Visitor pressed "Check again". Ignored while a run is already active. */
    retry() {
      if (view.phase === Phase.PROBING || view.phase === Phase.NAVIGATING) return;
      return start();
    },

    /** Visitor paused, or the page was restored from history. */
    pause() {
      invalidate();
      setPhase(Phase.PAUSED);
      ui.status("paused");
      ui.paused(gateways);
      controls();
    },

    /** Visitor chose a gateway themselves: automation must never override it. */
    userChose(gateway) {
      invalidate();
      setPhase(Phase.PAUSED);
      ui.status("chose", { gateway });
      controls();
    },

    /**
     * Switching to manual needs no restart: the outcome re-reads the mode.
     * Switching to auto is an explicit request to connect, so it re-verifies freshly
     * (after a manual run, a pause, or a failure) before navigating.
     */
    modeChanged() {
      if (getMode() !== "auto") return;
      const settled = [Phase.MANUAL, Phase.PAUSED, Phase.FAILED].includes(view.phase);
      if (settled || (view.phase === Phase.PROBING && runWasManual)) start();
    },

    /** pageshow after BFCache restore: never bounce the visitor away again. */
    restored() {
      navigated = false;
      this.pause();
    },

    /** pagehide: stop all network and timers. */
    leave() {
      invalidate();
    },

    online() {
      if (view.phase === Phase.OFFLINE) start();
    },

    visible() {
      if (view.phase === Phase.HIDDEN) start();
    }
  };
}
