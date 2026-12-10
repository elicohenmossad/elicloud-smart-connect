import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const GATEWAYS = { cloudflare: "https://cloud.elicloud.dpdns.org", private: "https://nextcloud-server.tail13c256.ts.net:8443", funnel: "https://nextcloud-server.tail13c256.ts.net:10000", india: "https://in.elicohen.dynv6.net", europe: "https://cloud.elicohen.dynv6.net", fallback: "https://8080-agretau4jzh556zbyikcepzgja.instabox.tech" };
const READY = { installed: true, maintenance: false, needsDbUpgrade: false, version: "35.0.3.2", productname: "Nextcloud" };

/** Serves the built page exactly as GitHub Pages would (no special headers). */
export async function serveDist() {
  const html = await readFile(join(root, "dist", "index.html"));
  const server = createServer((req, res) => {
    if (req.url === "/" || req.url.startsWith("/?")) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "max-age=600" });
      res.end(html);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: "http://127.0.0.1:" + server.address().port + "/", close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Mocks one gateway. behaviour: { delay, kind } where kind is
 * ok | maintenance | upgrade | http503 | badjson | html | abort | hang | huge
 * Returns a counter of status requests and navigations.
 */
export async function mockGateway(context, id, behaviour) {
  const origin = GATEWAYS[id];
  const seen = { status: 0, navigations: 0 };
  await context.route(origin + "/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (new URL(request.url()).pathname !== "/status.php") {
      seen.navigations += 1;
      return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>" + id + " login</title><h1>Nextcloud login " + id + "</h1>" });
    }
    seen.status += 1;
    const { delay = 0, kind = "ok" } = behaviour;
    if (kind === "hang") return; // never answers; the browser or probe must give up
    await sleep(delay);
    const json = (body, extra = {}) => route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(body), ...extra });
    switch (kind) {
      case "ok": return json(READY);
      case "maintenance": return json({ ...READY, maintenance: true });
      case "upgrade": return json({ ...READY, needsDbUpgrade: true });
      case "http503": return route.fulfill({ status: 503, headers: { ...cors, "content-type": "application/json" }, body: "{}" });
      case "badjson": return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: "{oops" });
      case "html": return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/html" }, body: "<html>portal</html>" });
      case "huge": return json({ ...READY, padding: "x".repeat(50000) });
      case "abort": return route.abort("connectionrefused");
    }
  });
  return seen;
}

export const statusText = (page, id) => page.locator("#" + id + "-status").innerText();
