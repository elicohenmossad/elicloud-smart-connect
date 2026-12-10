#!/usr/bin/env node
// Scheduled availability check: one status.php request per registered gateway (retried up to 3 times,
// 20 s apart, so a single blip does not raise an alarm). Uses the same health rules as the page.
// Exits 1 if any gateway is not ready. This checks availability only, not WebDAV or uploads.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ProbeState, classifyStatus, isTrustedGatewayUrl, makeStatusUrl } from "../connection.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = await readFile(join(root, "index.html"), "utf8");
// data-limited="fallback" marks a backup route on a host that may legitimately be paused:
// it is reported but never raises an incident.
const gateways = [...html.matchAll(/<a\b[^>]*\bdata-gateway="([^"]+)"[^>]*\bhref="([^"]+)"/g)]
  .map(([tag, id, url]) => ({ id, url, fallback: /\bdata-limited=/.test(tag), private: /\bdata-private=/.test(tag) }))
  .filter((gateway) => !gateway.private && isTrustedGatewayUrl(gateway.url));
if (!gateways.length) { console.error("no gateways in registry"); process.exit(2); }

const ATTEMPTS = Number(process.env.MONITOR_ATTEMPTS ?? 3);
const GAP_MS = Number(process.env.MONITOR_GAP_MS ?? 20000);

async function check(gateway) {
  let last = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    const started = Date.now();
    try {
      const response = await fetch(makeStatusUrl(gateway.url), { redirect: "error", signal: AbortSignal.timeout(10000) });
      if (!response.ok) last = "HTTP " + response.status;
      else {
        const state = classifyStatus(await response.json());
        if (state === ProbeState.HEALTHY) return { ok: true, ms: Date.now() - started };
        last = "status.php says " + state;
      }
    } catch (error) {
      last = error?.name === "TimeoutError" ? "no response within 10 s" : "request failed (" + (error?.cause?.code ?? error?.name) + ")";
    }
    if (attempt < ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, GAP_MS));
  }
  return { ok: false, reason: last };
}

const results = await Promise.all(gateways.map(async (gateway) => [gateway, await check(gateway)]));
const failed = results.filter(([gateway, result]) => !result.ok && !gateway.fallback);
for (const [gateway, result] of results) {
  console.log(gateway.id + " " + gateway.url + ": " + (result.ok ? "ready (" + result.ms + " ms from the runner)" : (gateway.fallback ? "not ready (fallback, ignored), " : "NOT READY, ") + result.reason));
}
if (failed.length) {
  console.log("\nSUMMARY: " + failed.map(([g, r]) => g.id + " (" + r.reason + ")").join("; "));
  process.exit(1);
}
