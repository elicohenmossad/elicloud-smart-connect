import { ProbeState, probeGateway, isTrustedGatewayUrl } from "./connection.js";
import { createController } from "./controller.js";
import { loadPreference, savePreference } from "./preferences.js";

// The manual links are the endpoint registry, so the no-JavaScript path and the
// automatic path can never disagree about destinations.
const links = Array.from(document.querySelectorAll("a[data-gateway]"));
const gateways = links.map((link) => ({
  id: link.dataset.gateway,
  name: link.dataset.name,
  url: link.href,
  limited: Boolean(link.dataset.limited)
})).filter((gateway) =>
  /^[a-z0-9-]+$/.test(gateway.id) && gateway.name && isTrustedGatewayUrl(gateway.url) &&
  document.getElementById(gateway.id + "-status"));
const byId = new Map(gateways.map((gateway) => [gateway.id, gateway]));

const $ = (selector) => document.querySelector(selector);
const message = $("#message");
const retryButton = $("#retry");
const cancelButton = $("#cancel");
const autoBox = $("#auto");
const themeSelect = $("#theme");
const diagnosticsList = $("#diagnostics-list");

// Everything below is JavaScript-only UI; without JavaScript the cards are just links.
["#controls", "#diagnostics", "#theme-wrap"].forEach((selector) => { $(selector).hidden = false; });
gateways.forEach((gateway) => { document.getElementById(gateway.id + "-status").hidden = false; });

let lastMessage = "";
function setMessage(text) {
  // Announce only real changes; the live region must not chatter.
  if (text === lastMessage) return;
  lastMessage = text;
  message.textContent = text;
}

const LABELS = {
  [ProbeState.TIMEOUT]: ["!", "Timed out", "warning"],
  [ProbeState.UNVERIFIABLE]: ["?", "Can't verify", "warning"],
  [ProbeState.UNHEALTHY]: ["✕", "Not ready", "bad"],
  [ProbeState.MAINTENANCE]: ["!", "Maintenance", "warning"],
  [ProbeState.UPGRADE_REQUIRED]: ["!", "Upgrade pending", "warning"],
  [ProbeState.HTTP_ERROR]: ["✕", "Server error", "bad"],
  [ProbeState.INVALID_RESPONSE]: ["✕", "Invalid response", "bad"],
  [ProbeState.CANCELLED]: ["–", "Paused", "pending"],
  [ProbeState.SKIPPED]: ["–", "Not needed", "pending"]
};

function setMetric(gateway, symbol, text, className, state) {
  const metric = document.getElementById(gateway.id + "-status");
  metric.className = "metric " + className;
  metric.dataset.state = state;
  metric.textContent = "";
  const mark = document.createElement("span");
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = symbol + " ";
  metric.append(mark, text);
}

function formatTiming(timing) {
  return timing
    ? " (DNS " + timing.dns + " · connect " + timing.connect + " · TLS " + timing.tls + " · wait " + timing.wait + " · transfer " + timing.transfer + " ms)"
    : " — phase detail not exposed by this gateway";
}

function setDiagnostic(gateway, text) {
  let item = diagnosticsList.querySelector('[data-id="' + gateway.id + '"]');
  if (!item) {
    item = document.createElement("li");
    item.dataset.id = gateway.id;
    diagnosticsList.append(item);
  }
  item.textContent = gateway.name + ": " + text;
}

function renderResult(result) {
  const { gateway } = result;
  if (result.state === ProbeState.HEALTHY) {
    setMetric(gateway, "✓", result.latency + " ms", "good", result.state);
    setDiagnostic(gateway, "healthy, response time " + result.latency + " ms" + formatTiming(result.timing));
    return;
  }
  const [symbol, text, className] = LABELS[result.state] ?? ["?", "Can't verify", "warning"];
  setMetric(gateway, symbol, text, className, result.state);
  setDiagnostic(gateway, result.state + (result.reason ? " (" + result.reason + ")" : ""));
}

const ui = {
  checking(list) {
    diagnosticsList.textContent = "";
    list.forEach((gateway) => {
      setMetric(gateway, "…", "Checking", "pending", "probing");
      document.getElementById(gateway.id + "-card")?.classList.remove("selected-card");
    });
  },
  result: renderResult,
  selected(result) {
    document.getElementById(result.gateway.id + "-card")?.classList.add("selected-card");
    setMetric(result.gateway, "✓", "Selected · " + result.latency + " ms", "good", "selected");
  },
  paused(list) {
    list.forEach((gateway) => {
      setMetric(gateway, "–", "Paused", "pending", "paused");
      document.getElementById(gateway.id + "-card")?.classList.remove("selected-card");
    });
  },
  controls({ canRetry, canPause, extendedRetry }) {
    retryButton.disabled = !canRetry;
    cancelButton.disabled = !canPause;
    retryButton.textContent = extendedRetry ? "Check again (longer wait)" : "Check again";
  },
  status(code, data = {}) {
    const winner = data.winner;
    switch (code) {
      case "checking": return setMessage("Checking gateways…");
      case "checking-manual": return setMessage("Checking gateways. Automatic connection is off.");
      case "connecting": return setMessage("Connecting to " + winner.gateway.name + " (" + winner.latency + " ms)…");
      case "manual-ready": return setMessage(winner.gateway.name + " is the fastest verified gateway (" + winner.latency + " ms). Automatic connection is off, so choose a gateway below.");
      case "stalled": return setMessage("Still on this page after connecting to " + winner.gateway.name + ". Choose a gateway below or check again.");
      case "paused": return setMessage("Automatic connection is paused. Choose a gateway below or check again.");
      case "chose": return setMessage("Opening " + data.gateway.name + ".");
      case "offline": return setMessage("You appear to be offline. Checking resumes when your connection returns; gateways below still work once you are online.");
      case "hidden": return setMessage("Waiting for this tab to become visible before checking.");
      case "empty": return setMessage("Automatic checks are unavailable. Choose a gateway below.");
      case "failed": return setMessage("No gateway could be verified from this browser. That can be a network or cross-origin limitation, not proof a gateway is down. Choose a gateway below or check again.");
    }
  }
};

const mode = () => (autoBox.checked ? "auto" : "manual");
autoBox.checked = loadPreference("mode") === "auto";

const controller = createController({
  gateways,
  probe: probeGateway,
  navigate: (url) => window.location.assign(url),
  ui,
  getMode: mode,
  isOnline: () => navigator.onLine !== false,
  isVisible: () => document.visibilityState !== "hidden"
});

retryButton.addEventListener("click", () => controller.retry());
cancelButton.addEventListener("click", () => controller.pause());
autoBox.addEventListener("change", () => {
  savePreference("mode", mode());
  controller.modeChanged();
});
links.forEach((link) => link.addEventListener("click", () => {
  const gateway = byId.get(link.dataset.gateway);
  if (gateway) controller.userChose(gateway);
}));

function applyTheme(theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}
themeSelect.value = loadPreference("theme");
applyTheme(themeSelect.value);
themeSelect.addEventListener("change", () => {
  savePreference("theme", themeSelect.value);
  applyTheme(themeSelect.value);
});

// Returning from Nextcloud (BFCache or normal back) must never bounce the visitor away again.
window.addEventListener("pageshow", (event) => { if (event.persisted) controller.restored(); });
window.addEventListener("pagehide", () => controller.leave());
window.addEventListener("online", () => controller.online());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") controller.visible();
});

if (performance.getEntriesByType("navigation")[0]?.type === "back_forward") controller.pause();
else controller.start();
