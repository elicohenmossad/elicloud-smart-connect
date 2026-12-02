import { ProbeState, probeGateway, selectFastestGateway } from "./connection.js";

// Manual links are the endpoint registry, keeping no-JavaScript fallback and routing aligned.
const gateways = Array.from(document.querySelectorAll("[data-gateway]"), (link) => ({
  id: link.dataset.gateway, name: link.dataset.name, url: link.href
})).filter((gateway) => {
  try {
    const url = new URL(gateway.url);
    return /^[a-z0-9-]+$/.test(gateway.id) && gateway.name &&
      url.protocol === "https:" && !url.username && !url.password &&
      url.pathname === "/" && !url.search && !url.hash &&
      document.getElementById(gateway.id + "-status");
  } catch {
    return false;
  }
});

const retryButton = document.querySelector("#retry");
const cancelButton = document.querySelector("#cancel");
const message = document.querySelector("#message");
const state = { run: 0, controller: null, redirectTimer: null, countdownTimer: null };

function setMessage(text) {
  message.textContent = text;
}

function setMetric(gateway, text, className = "pending") {
  const metric = document.getElementById(gateway.id + "-status");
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

// Returning from Nextcloud must not immediately send the visitor away again.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) pauseAutomaticConnection();
});

async function testConnections() {
  state.run += 1;
  const run = state.run;
  state.controller?.abort();
  stopRedirect();
  state.controller = new AbortController();
  retryButton.disabled = true;
  cancelButton.disabled = false;
  gateways.forEach((gateway) => setMetric(gateway, "Checking", "pending"));
  setMessage("Checking gateways in parallel…");

  if (!gateways.length) {
    retryButton.disabled = false;
    cancelButton.disabled = true;
    setMessage("Automatic checks are unavailable. Choose a region manually.");
    return;
  }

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
if (performance.getEntriesByType("navigation")[0]?.type === "back_forward") {
  pauseAutomaticConnection();
} else {
  testConnections();
}
