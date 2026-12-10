import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright";
import { GATEWAYS, mockGateway, serveDist, statusText } from "./harness.mjs";

// Per-test hang guard. The CLI --test-timeout would cap the whole file on some Node versions.
const it = (name, fn) => test(name, { timeout: 30_000 }, fn);
const engines = { chromium, firefox, webkit };
const selected = (process.env.BROWSERS ?? "chromium,firefox,webkit").split(",").filter((name) => engines[name]);
const axeSource = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const goneTo = (id) => GATEWAYS[id] + "/";

let site;
before(async () => { site = await serveDist(); });
after(async () => { await site.close(); });

for (const name of selected) {
  describe(name, { concurrency: false }, () => {
    let browser;
    before(async () => { browser = await engines[name].launch(); });
    after(async () => { await browser.close(); });

    /** Fresh context per scenario: isolated storage, cookies and routes. */
    async function scenario({ india, europe, contextOptions = {}, init } = {}) {
      const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, ...contextOptions });
      if (init) await context.addInitScript(init);
      const seen = {
        india: await mockGateway(context, "india", india ?? { delay: 126 }),
        europe: await mockGateway(context, "europe", europe ?? { delay: 840 }),
        // The backup route is never healthy in these scenarios: it must not change any outcome.
        fallback: await mockGateway(context, "fallback", { kind: "abort" }),
        cloudflare: await mockGateway(context, "cloudflare", { kind: "abort" }),
        private: await mockGateway(context, "private", { kind: "abort" }),
        funnel: await mockGateway(context, "funnel", { kind: "abort" })
      };
      const page = await context.newPage();
      const problems = [];
      page.on("pageerror", (error) => problems.push("pageerror: " + error.message));
      page.on("console", (message) => { if (/content security policy|refused to/i.test(message.text())) problems.push(message.text()); });
      const open = () => page.goto(site.url);
      return { context, page, seen, problems, open, close: () => context.close() };
    }

    it("fast India is chosen without waiting for slow Europe or any countdown", async () => {
      const s = await scenario();
      const started = Date.now();
      await s.open();
      await s.page.waitForURL(goneTo("india"), { timeout: 3000 });
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 1800, "selection plus navigation took " + elapsed + " ms");
      assert.deepEqual(s.problems, []);
      await s.close();
    });

    it("verified Europe is eligible when India is unavailable", async () => {
      const s = await scenario({ india: { kind: "abort" }, europe: { delay: 150 } });
      await s.open();
      await s.page.waitForURL(goneTo("europe"), { timeout: 3000 });
      await s.close();
    });

    it("a hanging Europe never delays healthy India by the probe timeout", async () => {
      const s = await scenario({ india: { delay: 126 }, europe: { kind: "hang" } });
      const started = Date.now();
      await s.open();
      await s.page.waitForURL(goneTo("india"), { timeout: 3000 });
      assert.ok(Date.now() - started < 2000);
      await s.close();
    });

    it("Europe's known upload limitation keeps it second when both are healthy", async () => {
      const s = await scenario({ india: { delay: 300 }, europe: { delay: 60 } });
      await s.open();
      await s.page.waitForURL(goneTo("india"), { timeout: 3000 });
      await s.close();
    });

    // A missing-CORS gateway cannot be simulated here: Playwright's route.fulfill adds
    // Access-Control-Allow-Origin itself. An aborted connection reaches the page as the
    // same opaque TypeError, and connection.test.mjs covers TypeError -> unverifiable.
    for (const [kind, expected] of [
      ["maintenance", "Maintenance"], ["upgrade", "Upgrade pending"], ["http503", "Server error"],
      ["badjson", "Invalid response"], ["html", "Invalid response"], ["huge", "Invalid response"], ["abort", "Can't verify"]
    ]) {
      it("India " + kind + " and Europe " + kind + " stay on the page with a truthful label", async () => {
        const s = await scenario({ india: { kind, delay: 20 }, europe: { kind, delay: 40 } });
        await s.open();
        await s.page.waitForFunction(() => document.querySelector("#message")?.textContent.startsWith("No gateway"), null, { timeout: 5000 });
        assert.match(await statusText(s.page, "india"), new RegExp(expected));
        assert.match(await statusText(s.page, "europe"), new RegExp(expected));
        await s.page.waitForTimeout(500);
        assert.equal(new URL(s.page.url()).origin, new URL(site.url).origin, "no automatic navigation");
        assert.equal(await s.page.locator("#retry").isEnabled(), true);
        // manual links always work
        await s.page.getByRole("link", { name: "Connect via India" }).click();
        await s.page.waitForURL(goneTo("india"));
        await s.close();
      });
    }

    it("pause stops the automatic connection", async () => {
      const s = await scenario({ india: { delay: 900 }, europe: { delay: 1000 } });
      await s.open();
      await s.page.locator("#cancel").click();
      await s.page.waitForTimeout(1600);
      assert.equal(new URL(s.page.url()).origin, new URL(site.url).origin);
      assert.match(await s.page.locator("#message").innerText(), /paused/i);
      assert.match(await statusText(s.page, "india"), /Paused/);
      await s.close();
    });

    it("manual mode persists across visits and never navigates", async () => {
      // Slow gateways keep the first run in flight so unticking happens before any navigation.
      const s = await scenario({ india: { delay: 2500 }, europe: { delay: 3000 } });
      await s.open();
      await s.page.locator("#auto").uncheck();
      await s.page.waitForTimeout(100);
      await s.page.reload();
      assert.equal(await s.page.locator("#auto").isChecked(), false);
      await s.page.waitForFunction(() => /\d+ ms/.test(document.querySelector("#europe-status").textContent), null, { timeout: 8000 });
      assert.equal(new URL(s.page.url()).origin, new URL(site.url).origin, "manual mode never navigates");
      assert.match(await s.page.locator("#message").innerText(), /Automatic connection is off/);
      assert.match(await statusText(s.page, "india"), /\d+ ms/);
      assert.match(await statusText(s.page, "europe"), /\d+ ms/, "manual mode shows every measurement");
      await s.page.locator("#auto").check();
      await s.page.waitForURL(goneTo("india"), { timeout: 10000 });
      await s.close();
    });

    it("choosing a gateway yourself is never overridden by the automatic run", async () => {
      const s = await scenario({ india: { delay: 1200 }, europe: { delay: 1500 } });
      await s.open();
      await s.page.getByRole("link", { name: "Connect via Europe" }).click();
      await s.page.waitForURL(goneTo("europe"));
      await s.page.waitForTimeout(1800);
      assert.equal(s.page.url(), goneTo("europe"));
      assert.equal(s.seen.india.navigations, 0);
      await s.close();
    });

    it("back navigation pauses instead of looping", async () => {
      const s = await scenario();
      await s.open();
      await s.page.waitForURL(goneTo("india"));
      const before = s.seen.india.status;
      await s.page.goBack({ timeout: 5000 }).catch(() => {});
      if (new URL(s.page.url()).origin !== new URL(site.url).origin) {
        // Firefox replaces the history entry when a navigation starts before the page's
        // load event, so there is no selector page to return to and nothing can loop.
        assert.equal(s.page.url(), goneTo("india"));
        assert.equal(s.seen.india.status, before);
        await s.close();
        return;
      }
      await s.page.waitForFunction(() => /paused/i.test(document.querySelector("#message")?.textContent ?? ""));
      await s.page.waitForTimeout(1200);
      assert.equal(new URL(s.page.url()).origin, new URL(site.url).origin);
      assert.equal(s.seen.india.status, before, "no new probes after returning");
      await s.page.locator("#retry").click();
      await s.page.waitForURL(goneTo("india"), { timeout: 3000 });
      await s.close();
    });

    it("rapid repeated Check again clicks do not stack runs", async () => {
      const s = await scenario({ india: { kind: "http503", delay: 300 }, europe: { kind: "http503", delay: 300 } });
      await s.open();
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      const before = s.seen.india.status;
      await s.page.locator("#retry").dispatchEvent("click");
      for (let i = 0; i < 5; i += 1) await s.page.locator("#retry").dispatchEvent("click");
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      assert.equal(s.seen.india.status - before, 1);
      await s.close();
    });

    it("works when browser storage is unavailable", async () => {
      const s = await scenario({ init: () => {
        Object.defineProperty(window, "localStorage", { get() { throw new DOMException("denied", "SecurityError"); } });
      } });
      await s.open();
      await s.page.waitForURL(goneTo("india"), { timeout: 3000 });
      assert.deepEqual(s.problems, []);
      await s.close();
    });

    it("sends nothing while offline and connects once connectivity returns", async () => {
      // navigator.onLine is controlled directly: real network emulation differs per engine.
      const s = await scenario({ init: () => {
        window.__online = false;
        Object.defineProperty(navigator, "onLine", { get: () => window.__online });
      } });
      await s.open();
      await s.page.waitForFunction(() => /offline/i.test(document.querySelector("#message").textContent));
      await s.page.waitForTimeout(500);
      assert.equal(s.seen.india.status + s.seen.europe.status, 0, "no probes while offline");
      assert.equal(new URL(s.page.url()).origin, new URL(site.url).origin);
      await s.page.evaluate(() => { window.__online = true; window.dispatchEvent(new Event("online")); });
      await s.page.waitForURL(goneTo("india"), { timeout: 4000 });
      await s.close();
    });

    it("without JavaScript the manual links work and no dead controls show", async () => {
      const s = await scenario({ contextOptions: { javaScriptEnabled: false } });
      await s.open();
      assert.equal(await s.page.locator("#controls").isVisible(), false);
      assert.equal(await s.page.locator("#message").isVisible(), false);
      assert.equal(await s.page.locator("#india-status").isVisible(), false);
      await s.page.getByRole("link", { name: "Connect via Europe" }).click();
      await s.page.waitForURL(goneTo("europe"));
      await s.close();
    });

    for (const scheme of ["light", "dark"]) {
      it("no accessibility violations in the " + scheme + " theme (axe, WCAG 2.2 AA)", async () => {
        const s = await scenario({ india: { kind: "http503" }, europe: { kind: "maintenance" }, contextOptions: { colorScheme: scheme } });
        await s.open();
        await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
        await s.page.locator("details summary").click();
        await s.page.evaluate(axeSource);
        const violations = await s.page.evaluate(async () => (await axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] }
        })).violations.map((v) => v.id + ": " + v.nodes.map((n) => n.target.join(" ")).join(" | ")));
        assert.deepEqual(violations, []);
        await s.close();
      });
    }

    it("explicit theme choice overrides the system preference and persists", async () => {
      const s = await scenario({ contextOptions: { colorScheme: "light" }, india: { kind: "http503" }, europe: { kind: "http503" } });
      await s.open();
      await s.page.locator("#theme").selectOption("dark");
      assert.equal(await s.page.evaluate(() => document.documentElement.dataset.theme), "dark");
      await s.page.reload();
      assert.equal(await s.page.locator("#theme").inputValue(), "dark");
      await s.close();
    });

    it("keyboard users can reach every control in a sensible order", async () => {
      const s = await scenario({ india: { kind: "http503" }, europe: { kind: "http503" } });
      await s.open();
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      const seen = [];
      for (let i = 0; i < 9; i += 1) {
        await s.page.keyboard.press("Tab");
        seen.push(await s.page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim().slice(0, 24) || document.activeElement?.tagName));
      }
      // Safari/WebKit leaves links out of the Tab order by default (Option+Tab or a system
      // setting enables them), so only buttons and form controls are expected there.
      const expectedStops = name === "webkit" ? ["theme", "auto", "retry"] : ["theme", "Connect via India", "Connect via Europe", "auto", "retry"];
      for (const expected of expectedStops) {
        assert.ok(seen.includes(expected), expected + " not reachable by Tab: " + seen.join(", "));
      }
      await s.close();
    });

    it("touch targets are at least 44px and nothing overflows at 320px", async () => {
      const s = await scenario({ india: { kind: "http503" }, europe: { kind: "http503" }, contextOptions: { viewport: { width: 320, height: 640 } } });
      await s.open();
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      for (const selector of ["#theme", "#retry", "a[data-gateway=india]", "a[data-gateway=europe]", ".auto", "summary"]) {
        const box = await s.page.locator(selector).first().boundingBox();
        assert.ok(box.height >= 43.5 && box.width >= 43.5, selector + " is " + box.width + "x" + box.height);
      }
      const overflow = await s.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, "horizontal overflow of " + overflow + "px");
      await s.close();
    });

    it("layout is stable: no layout shift while results arrive", async () => {
      const s = await scenario({ india: { kind: "http503", delay: 200 }, europe: { kind: "http503", delay: 400 } });
      await s.context.addInitScript(() => {
        window.__cls = 0;
        new PerformanceObserver((list) => { for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; })
          .observe({ type: "layout-shift", buffered: true });
      });
      await s.open();
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      await s.page.waitForTimeout(300);
      if (name === "chromium") {
        const cls = await s.page.evaluate(() => window.__cls);
        assert.ok(cls <= 0.1, "CLS " + cls);
      }
      await s.close();
    });

    it("CSP allows the page to work and blocks inline injection", async () => {
      const s = await scenario({ india: { kind: "http503" }, europe: { kind: "http503" } });
      await s.open();
      await s.page.waitForFunction(() => /^No gateway/.test(document.querySelector("#message").textContent));
      const blocked = await s.page.evaluate(() => {
        let ran = false;
        const script = document.createElement("script");
        script.textContent = "window.__injected = true";
        document.head.append(script);
        return window.__injected === true;
      });
      assert.equal(blocked, false);
      assert.deepEqual(s.problems.filter((p) => p.startsWith("pageerror")), []);
      await s.close();
    });
  });
}
