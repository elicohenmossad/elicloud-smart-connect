#!/usr/bin/env node
// Post-deployment smoke test: the published page must be byte-identical to dist/index.html.
// Usage: node scripts/smoke.mjs <pageUrl> [--gateways]
//   --gateways also makes ONE status.php request per registered gateway (opt-in live traffic).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [pageUrl, ...flags] = process.argv.slice(2);
if (!pageUrl) { console.error("usage: smoke.mjs <pageUrl> [--gateways]"); process.exit(2); }
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");
const expected = await readFile(join(root, "dist", "index.html"));

let live;
for (let attempt = 1; attempt <= 12; attempt += 1) {
  const response = await fetch(pageUrl + (pageUrl.includes("?") ? "&" : "?") + "smoke=" + Date.now(), { cache: "no-store" });
  live = Buffer.from(await response.arrayBuffer());
  if (response.ok && sha(live) === sha(expected)) break;
  console.log("attempt " + attempt + ": HTTP " + response.status + ", published page does not match yet (CDN propagation?)");
  if (attempt === 12) { console.error("FAIL: published page differs from the build"); process.exit(1); }
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
console.log("page matches build " + sha(expected).slice(0, 12));

if (flags.includes("--gateways")) {
  const html = expected.toString();
  for (const [, id, href] of html.matchAll(/<a\b[^>]*\bdata-gateway="([^"]+)"[^>]*\bhref="([^"]+)"/g)) {
    const started = Date.now();
    const response = await fetch(new URL("/status.php", href), { redirect: "error", signal: AbortSignal.timeout(10000) });
    const status = await response.json();
    if (!response.ok || status.installed !== true || status.maintenance !== false || status.needsDbUpgrade !== false) {
      console.error("FAIL: gateway " + id + " is not ready: HTTP " + response.status);
      process.exitCode = 1;
    } else {
      console.log(id + ": ready (" + (Date.now() - started) + " ms from this runner)");
    }
  }
}
