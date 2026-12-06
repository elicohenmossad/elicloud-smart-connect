import assert from "node:assert/strict";
import test from "node:test";
import { loadPreference, savePreference } from "../preferences.js";

const memory = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (key) => data[key] ?? null, setItem: (key, value) => { data[key] = String(value); } };
};

test("round-trips valid preferences", () => {
  const store = memory();
  assert.equal(loadPreference("mode", store), "auto");
  assert.equal(savePreference("mode", "manual", store), true);
  assert.equal(loadPreference("mode", store), "manual");
  assert.equal(savePreference("theme", "dark", store), true);
  assert.equal(loadPreference("theme", store), "dark");
});

test("corrupted or hostile stored values fall back to defaults", () => {
  const store = memory({ "elicloud.mode": "<img src=x onerror=alert(1)>", "elicloud.theme": "{\"a\":1}" });
  assert.equal(loadPreference("mode", store), "auto");
  assert.equal(loadPreference("theme", store), "system");
});

test("rejects values outside the allowed set", () => {
  const store = memory();
  assert.equal(savePreference("mode", "turbo", store), false);
  assert.equal(savePreference("unknown", "x", store), false);
  assert.deepEqual(store.data, {});
});

test("blocked, full or missing storage never throws", () => {
  const throwing = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("quota"); } };
  assert.equal(loadPreference("mode", throwing), "auto");
  assert.equal(savePreference("mode", "manual", throwing), false);
  assert.equal(loadPreference("theme", null), "system");
  assert.equal(savePreference("theme", "dark", null), false);
});
