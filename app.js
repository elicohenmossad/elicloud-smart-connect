import { ProbeState, probeGateway, selectFastestGateway } from "./connection.js";

// Keep these public gateway URLs stable. DNS and the Nextcloud backends are not managed here.
const gateways = Object.freeze([
  { id: "india", name: "India", location: "Bengaluru", url: "https://in.elicohen.dynv6.net" },
  { id: "europe", name: "Europe", location: "Germany", url: "https://cloud.elicohen.dynv6.net" }
]);

const retryButton = document.querySelector("#retry");
const cancelButton = document.querySelector("#cancel");
const message = document.querySelector("#message");
const state = { run: 0, controller: null, redirectTimer: null, countdownTimer: null };

function setMessage(text) {
  message.textContent = text;
}

function setMetric(gateway, text, className = "pending") {
  const metric = document.querySelector("#" + gateway.id + "-status");
  metric.className = "metric " + className;
  metric.textContent = text;
}

function stopRedirect() {
  clearTimeout(state.redirectTimer);
  clearInterval(state.countdownTimer);
  state.redirectTimer = null;
  state.countdownTimer = null;
}

function renderResult(result) {
  switch (result.state) {
    case ProbeState.HEALTHY:
      setMetric(result.gateway, result.latency + " ms", "good");
      break;
    case ProbeState.TIMEOUT:
      setMetric(result.gateway, "Timed out", "bad");
      break;
    case ProbeState.UNHEALTHY:
      setMetric(result.gateway, "Not ready", "bad");
      break;
    case ProbeState.UNVERIFIABLE:
      setMetric(result.gateway, "Can't verify", "warning");
      break;
    default:
      setMetric(result.gateway, "Paused", "pending");
  }
}

function startRedirect(result) {
  const { gateway, latency } = result;
  let secondsRemaining = 3;
  cancelButton.disabled = false;
  const updateMessage = () => setMessage(
    gateway.name + " is verified (" + latency + " ms). Connecting in " + secondsRemaining + "s…"
  );
  updateMessage();
  state.countdownTimer = setInterval(() => {
    secondsRemaining -= 1;
    if (secondsRemaining > 0) updateMessage();
  }, 1000);
  state.redirectTimer = setTimeout(() => window.location.assign(gateway.url), 3000);
}

function pauseAutomaticConnection() {
  state.run += 1;
  state.controller?.abort();
  stopRedirect();
  gateways.forEach((gateway) => setMetric(gateway, "Paused", "pending"));
  retryButton.disabled = false;
  cancelButton.disabled = true;
  setMessage("Automatic connection is paused. Choose a gateway manually or check again.");
}

async function testConnections() {
  state.run += 1;
  const run = state.run;
  state.controller?.abort();
  stopRedirect();
  state.controller = new AbortController();
  retryButton.disabled = true;
  cancelButton.disabled = false;
  gateways.forEach((gateway) => setMetric(gateway, "Checking", "pending"));
  setMessage("Checking both gateways in parallel…");

  const results = await Promise.all(
    gateways.map((gateway) => probeGateway(gateway, { signal: state.controller.signal }))
  );
  if (run !== state.run) return;

  results.forEach(renderResult);
  retryButton.disabled = false;
  const best = selectFastestGateway(results);

  if (!best) {
    cancelButton.disabled = true;
    setMessage("No gateway could be verified from this browser. This can be a network or cross-origin permission limitation; choose a region manually or check again.");
    return;
  }

  startRedirect(best);
}

retryButton.addEventListener("click", testConnections);
cancelButton.addEventListener("click", pauseAutomaticConnection);
testConnections();
