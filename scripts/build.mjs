#!/usr/bin/env node
// Builds dist/index.html: one self-contained document.
//  - all modules inlined, so app and engine can never be served from different cache generations
//  - no module waterfall, one request
//  - a Content-Security-Policy <meta> whose hashes are computed from the exact inline content
// No dependencies. Usage: node scripts/build.mjs [outDir]
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(process.argv[2] ?? join(root, "dist"));
// Dependency order: every module only imports modules that appear before it.
const MODULES = ["connection.js", "selection.js", "preferences.js", "controller.js", "app.js"];

const sha256 = (text) => "'sha256-" + createHash("sha256").update(text, "utf8").digest("base64") + "'";

export function bundle(sources) {
  const seen = new Set();
  const parts = MODULES.map((name) => {
    let code = sources[name];
    // Remove import statements (named imports from sibling modules only).
    code = code.replace(/^import\s+(?:[\w\s{},*]+)\s+from\s+["']\.\/([\w.-]+)["'];?\s*$/gm, (match, file) => {
      if (!MODULES.includes(file)) throw new Error(name + " imports unknown module " + file);
      if (!seen.has(file)) throw new Error(name + " imports " + file + " before it is bundled");
      return "";
    });
    if (/^\s*import[\s({"']/m.test(code)) throw new Error(name + " has an import the bundler cannot inline");
    // Drop `export` keywords; names stay in one shared scope, so collisions are checked below.
    code = code.replace(/^export\s+(?=(?:async\s+)?function|const|let|class)/gm, "");
    if (/^\s*export\b/m.test(code)) throw new Error(name + " has an export form the bundler cannot inline");
    seen.add(name);
    return "// ---- " + name + "\n" + code.trim() + "\n";
  });
  const bundled = parts.join("\n");
  const declared = [...bundled.matchAll(/^(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const dupes = declared.filter((n, i) => declared.indexOf(n) !== i);
  if (dupes.length) throw new Error("Top-level name collision after bundling: " + [...new Set(dupes)].join(", "));
  return bundled;
}

export function transformHtml(html, script) {
  const origins = [...html.matchAll(/<a\b[^>]*\bdata-gateway\b[^>]*\bhref="(https:\/\/[^"/]+)\/?"/g)].map((m) => m[1]);
  if (!origins.length) throw new Error("No gateway links found; refusing to build a CSP without a registry");

  let out = html
    .replace(/^\s*<link rel="modulepreload"[^>]*>\n/gm, "")
    .replace('<script type="module" src="app.js"></script>', () => "<script type=\"module\">\n" + script + "</script>");
  if (out.includes('src="app.js"')) throw new Error("app.js script tag was not inlined");

  const styles = [...out.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const inline = [...out.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (inline.length !== 1) throw new Error("Expected exactly one inline script");
  const csp = [
    "default-src 'none'",
    "script-src " + inline.map(sha256).join(" "),
    "style-src " + styles.map(sha256).join(" "),
    "img-src data:",
    "connect-src " + [...new Set(origins)].join(" "),
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'"
  ].join("; ");
  return out.replace(/(\s*)<meta name="referrer"/, (m, ws) => ws + '<meta http-equiv="Content-Security-Policy" content="' + csp + '">' + m);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sources = Object.fromEntries(await Promise.all(MODULES.map(async (n) => [n, await readFile(join(root, n), "utf8")])));
  const html = transformHtml(await readFile(join(root, "index.html"), "utf8"), bundle(sources));
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "index.html"), html);
  console.log("built " + join(outDir, "index.html") + " (" + Buffer.byteLength(html) + " bytes)");
}
