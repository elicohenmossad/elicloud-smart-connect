#!/usr/bin/env node
// Time from page.goto to arriving at the gateway, old revision vs. current build, with mocked gateways.
// Usage: node scripts/bench.mjs [baselineGitRef=main] [runs=5]
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { mockGateway } from "../tests/browser/harness.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ref = process.argv[2] ?? "main";
const runs = Number(process.argv[3] ?? 5);
const git = (path) => execFileSync("git", ["show", ref + ":" + path], { cwd: root });

const old = { "/": [git("index.html"), "text/html"], "/app.js": [git("app.js"), "text/javascript"], "/connection.js": [git("connection.js"), "text/javascript"] };
const current = { "/": [await readFile(join(root, "dist", "index.html")), "text/html"] };
const serve = (files) => new Promise((resolve) => {
  const server = createServer((req, res) => {
    const file = files[req.url.split("?")[0]];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": file[1] + "; charset=utf-8" }).end(file[0]);
  }).listen(0, "127.0.0.1", () => resolve({ url: "http://127.0.0.1:" + server.address().port + "/", close: () => server.close() }));
});

const scenarios = {
  "India 126 ms, Europe 840 ms": { india: { delay: 126 }, europe: { delay: 840 } },
  "India 126 ms, Europe hangs": { india: { delay: 126 }, europe: { kind: "hang" } },
  "India down, Europe 840 ms": { india: { kind: "abort" }, europe: { delay: 840 } },
  "India 1800 ms, Europe hangs": { india: { delay: 1800 }, europe: { kind: "hang" } }
};
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const browser = await chromium.launch();
const servers = { old: await serve(old), current: await serve(current) };
const table = [];
for (const [label, plan] of Object.entries(scenarios)) {
  const row = { scenario: label };
  for (const [version, server] of Object.entries(servers)) {
    const times = [];
    for (let i = 0; i < runs; i += 1) {
      const context = await browser.newContext();
      await mockGateway(context, "india", plan.india);
      await mockGateway(context, "europe", plan.europe);
      for (const id of ["fallback", "cloudflare", "private", "funnel"]) await mockGateway(context, id, { kind: "abort" });
      const page = await context.newPage();
      const started = Date.now();
      await page.goto(server.url);
      await page.waitForURL(/dynv6\.net/, { timeout: 15000 });
      times.push(Date.now() - started);
      await context.close();
    }
    row[version + " median ms"] = median(times);
  }
  table.push(row);
}
console.table(table);
await browser.close();
Object.values(servers).forEach((s) => s.close());
