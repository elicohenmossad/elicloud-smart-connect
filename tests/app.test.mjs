import test from "node:test";
import assert from "node:assert/strict";

test("verified result presents and routes to the selected gateway", async (t) => {
  const elements = Object.fromEntries(["retry", "cancel", "message", "india-status", "europe-status"].map((id) => [id, {
    textContent: "", disabled: false, addEventListener(event, callback) { this[event] = callback; }
  }]));
  const original = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  t.after(() => Object.assign(globalThis, original));
  let redirect;
  let countdown;
  globalThis.document = {
    querySelector: (selector) => elements[selector.slice(1)],
    getElementById: (id) => elements[id],
    querySelectorAll: () => [
      { dataset: { gateway: "india", name: "India" }, href: "https://in.elicohen.dynv6.net/" },
      { dataset: { gateway: "europe", name: "Europe" }, href: "https://cloud.elicohen.dynv6.net/" }
    ]
  };
  globalThis.window = { addEventListener() {}, location: { assign: (url) => { redirect = url; } } };
  globalThis.fetch = async (url) => url.includes("in.elicohen")
    ? { ok: true, json: async () => ({ installed: true, maintenance: false, needsDbUpgrade: false }) }
    : Promise.reject(new TypeError("network"));
  globalThis.setTimeout = (callback, delay) => { if (delay === 3000) countdown = callback; return 1; };
  globalThis.clearTimeout = () => {};
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  await import("../app.js");
  await new Promise((resolve) => original.setTimeout(resolve, 0));
  assert.match(elements.message.textContent, /India is verified/);
  assert.equal(elements["europe-status"].textContent, "Can't verify");
  countdown();
  assert.equal(redirect, "https://in.elicohen.dynv6.net/");
});

test("history navigation pauses automatic checks until requested", async (t) => {
  const elements = Object.fromEntries(["retry", "cancel", "message", "india-status"].map((id) => [id, {
    textContent: "", disabled: false, addEventListener() {}
  }]));
  const original = { document: globalThis.document, window: globalThis.window, performance: globalThis.performance, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, original));
  let requests = 0;
  globalThis.document = {
    querySelector: (selector) => elements[selector.slice(1)],
    getElementById: (id) => elements[id],
    querySelectorAll: () => [{ dataset: { gateway: "india", name: "India" }, href: "https://in.elicohen.dynv6.net/" }]
  };
  globalThis.window = { addEventListener() {}, location: {} };
  globalThis.performance = { getEntriesByType: () => [{ type: "back_forward" }] };
  globalThis.fetch = () => { requests++; };
  await import("../app.js?history");
  assert.match(elements.message.textContent, /paused/);
  assert.equal(requests, 0);
});
