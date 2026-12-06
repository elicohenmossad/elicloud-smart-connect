#!/usr/bin/env node
// Dependency-free static checks: syntax, formatting, and the security rules this page relies on.
// Usage: node scripts/check.mjs   (run `npm run build` first to also check dist/)
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES = ["connection.js", "selection.js", "preferences.js", "controller.js", "app.js", "index.html",
  "scripts/build.mjs", "scripts/check.mjs", "scripts/smoke.mjs", "scripts/bench.mjs", "scripts/monitor.mjs"];
const BUDGET_BYTES = 40 * 1024;
const problems = [];
const fail = (file, message) => problems.push(file + ": " + message);

for (const file of SOURCES) {
  if (!existsSync(join(root, file))) { fail(file, "missing"); continue; }
  const text = await readFile(join(root, file), "utf8");
  if (file.endsWith(".js") || file.endsWith(".mjs")) {
    try { execFileSync(process.execPath, ["--check", join(root, file)], { stdio: "pipe" }); }
    catch (error) { fail(file, "syntax error\n" + error.stderr); }
  }
  if (text.includes("\r")) fail(file, "CRLF line endings");
  if (/\t/.test(text)) fail(file, "tab character");
  if (/[ \t]+$/m.test(text)) fail(file, "trailing whitespace");
  if (!text.endsWith("\n")) fail(file, "missing final newline");

  if (["connection.js", "selection.js", "preferences.js", "controller.js", "app.js"].includes(file)) {
    const rules = [
      [/\beval\s*\(/, "eval"], [/\bnew\s+Function\b/, "new Function"],
      [/\.(?:inner|outer)HTML\s*=/, "innerHTML/outerHTML assignment"], [/insertAdjacentHTML/, "insertAdjacentHTML"],
      [/document\.write/, "document.write"], [/\bmode:\s*["']no-cors["']/, "no-cors fetch (opaque responses are not proof of health)"],
      [/credentials:\s*["'](?:include|same-origin)["']/, "credentialed request"], [/rejectUnauthorized|NODE_TLS/, "TLS verification override"],
      [/setAttribute\(\s*["']style["']/, "inline style attribute (blocked by CSP)"], [/\.(?:href|src)\s*=\s*[^=]/, "dynamic URL assignment (use navigate())"],
      [/localStorage\.setItem\(\s*[^"'`]/, "storage write with a dynamic key"]
    ];
    for (const [pattern, label] of rules) if (pattern.test(text)) fail(file, "forbidden: " + label);
  }
}

const html = await readFile(join(root, "index.html"), "utf8");
if (/\son[a-z]+\s*=/i.test(html)) fail("index.html", "inline event handler (blocked by CSP)");
if (/\sstyle\s*=/i.test(html)) fail("index.html", "inline style attribute (blocked by CSP)");
if ([...html.matchAll(/<script[^>]*\ssrc="(https?:)?\/\//g)].length) fail("index.html", "external script");
const links = [...html.matchAll(/<a\b[^>]*\bdata-gateway="([^"]+)"[^>]*\bhref="([^"]+)"/g)];
if (!links.length) fail("index.html", "no gateway links");
const ids = new Set();
for (const [, id, href] of links) {
  if (ids.has(id)) fail("index.html", "duplicate gateway id " + id);
  ids.add(id);
  let url;
  try { url = new URL(href); } catch { fail("index.html", "invalid gateway URL " + href); continue; }
  if (url.protocol !== "https:" || url.username || url.password || (url.pathname !== "/") || url.search || url.hash) {
    fail("index.html", "gateway " + id + " must be a plain HTTPS origin: " + href);
  }
  if (!html.includes('id="' + id + '-status"')) fail("index.html", "missing #" + id + "-status");
  if (!html.includes('id="' + id + '-card"')) fail("index.html", "missing #" + id + "-card");
}
for (const preconnect of html.matchAll(/<link rel="preconnect" href="([^"]+)"/g)) {
  if (!links.some(([, , href]) => new URL(href).origin === new URL(preconnect[1]).origin)) fail("index.html", "preconnect to a non-gateway origin " + preconnect[1]);
}
if ([...html.matchAll(/\sid="([^"]+)"/g)].some((m, i, all) => all.findIndex((n) => n[1] === m[1]) !== i)) fail("index.html", "duplicate element id");

const dist = join(root, "dist", "index.html");
if (existsSync(dist)) {
  const built = await readFile(dist, "utf8");
  const size = Buffer.byteLength(built);
  if (size > BUDGET_BYTES) fail("dist/index.html", "size budget exceeded: " + size + " > " + BUDGET_BYTES);
  const csp = built.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1];
  if (!csp) fail("dist/index.html", "no CSP");
  else {
    if (!/script-src 'sha256-[^']+'/.test(csp) || /unsafe-/.test(csp)) fail("dist/index.html", "script-src must be hash-only: " + csp);
    if (!/default-src 'none'/.test(csp)) fail("dist/index.html", "default-src 'none' missing");
  }
  if (/\ssrc="(?!data:)/.test(built) || /rel="modulepreload"/.test(built)) fail("dist/index.html", "references external module files; bundle is not self-contained");
  console.log("dist/index.html: " + size + " bytes (budget " + BUDGET_BYTES + ")");
} else {
  console.log("dist/ not built; skipped bundle checks");
}

if (problems.length) {
  console.error("\n" + problems.length + " problem(s):\n - " + problems.join("\n - "));
  process.exit(1);
}
console.log("static checks passed");
