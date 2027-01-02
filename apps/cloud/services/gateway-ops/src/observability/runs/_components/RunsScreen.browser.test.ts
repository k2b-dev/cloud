import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../../../../../packages/ui/test/icon-font";
import { fixtureList, fixtureMinutes } from "./runs-fixture-data";

// An operator narrows the runs list, the address keeps the state, and a reload shows the same runs. The test answers the
// runs API from invented runs; the screen renders the address as the page does.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_RUNS_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "RunsScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-runs-screen-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Runs screen harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let fonts: string;
beforeAll(async () => {
  harness = await buildHarness();
  // the page's fonts as Cloud serves them (Onest), the Latin faces inlined so the page needs no more files
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  fonts = (await Bun.file(fileURLToPath(plexUrl)).text()).replace(/@font-face\{[^}]*\}/g, (face) =>
    face.includes("url(") && !face.includes("-latin-") ? "" : face,
  );
  for (const match of new Set(fonts.match(/\.\/[^)"'?]+\.woff2(?:\?[^)"']*)?/g) ?? [])) {
    const file = fileURLToPath(new URL(match.replace(/\?.*$/, ""), plexUrl));
    fonts = fonts.replaceAll(match, `data:font/woff2;base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`);
  }
  const styles = [
    resolve(import.meta.dir, "../../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", appCss, globalCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const document = (locale: string, state: string) =>
  `<!doctype html><html lang="${locale}" class="light" data-state="${state}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<link rel="stylesheet" href="${origin}/fonts.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** The runs API as the server answers it: the invented runs for the address's filters. */
const answerList = (url: URL, state = "normal") => ({
  status: 200,
  json: (() => {
    const data = state === "worst" || state === "huge" || state === "lanes" ? state : "normal";
    const page = Number(url.searchParams.get("page") ?? 1);
    return url.pathname.replace(/\/$/, "").endsWith("/minutes")
      ? { minutes: fixtureMinutes(page, data) }
      : fixtureList(url.search.slice(1), page, data);
  })(),
});

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };

/** How the list API answers one call: `until` holds the answer back, `status` fails it. */
type Answer = { status?: number; until?: Promise<void>; empty?: boolean };

const open = async (view: View, address: string, options: { locale?: string; state?: string; answer?: (call: number) => Answer } = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const calls: string[] = [];
  const times: number[] = [];
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/admin/observability/runs")
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(options.locale ?? "en", options.state ?? "normal") });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname === "/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    if (/^\/api\/gateway\/runs(\/minutes)?\/?$/.test(url.pathname)) {
      calls.push(url.search);
      times.push(performance.now());
      const how = options.answer?.(calls.length) ?? {};
      if (how.until) await how.until;
      if (how.status) return route.fulfill({ status: how.status, json: { message: "Unavailable" } });
      if (how.empty) {
        const { minutes: _, ...rest } = fixtureMinutes(1);
        return route.fulfill({ json: { minutes: { ...rest, minutes: [], count: 0 } } });
      }
      const answer = answerList(url, options.state);
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, calls, times };
};

const listRequest = (request: { url(): string }) => {
  const path = new URL(request.url()).pathname.replace(/\/$/, "");
  return path === "/api/gateway/runs" || path === "/api/gateway/runs/minutes";
};
/** Every drawn row's text, found and read in one step: a row that a table removes between two steps loses its line breaks (#6799). */
const rowTexts = (tab: Page) =>
  tab.evaluate(() =>
    Array.from(
      window.document.querySelectorAll<HTMLElement>(
        '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap), [data-k2-part="Table"] [role="row"]',
      ),
      (row) => row.innerText,
    ),
  );
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the runs list on v2", () => {
  test("failed server reads keep their failure until the operator retries", async () => {
    for (const address of ["/admin/observability/runs", "/admin/observability/runs?tab=minutes"]) {
      const held = Promise.withResolvers<void>();
      const { context, tab, errors, calls } = await open(desktop, address, {
        state: "storefailed",
        answer: () => ({ until: held.promise }),
      });
      try {
        expect(calls).toEqual([]);
        const minutes = address.includes("tab=minutes");
        const failure = tab.locator(minutes ? '[data-k2-part="Failed"]' : '[data-k2-part="Notice"][data-tone="bad"]');
        await failure.waitFor({ state: "visible" });
        const strip = await failure.elementHandle();
        const height = (await failure.boundingBox())!.height;
        const row = minutes ? null : await tab.locator('[data-k2-part="Table"] tbody tr[data-virtual-index] a').first().elementHandle();
        const requested = tab.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/gateway/runs"));
        await tab.getByRole("button", { name: "Retry" }).click();
        await requested;
        await settled(tab);
        expect(await tab.locator('[data-k2-part="Empty"]').count()).toBe(0);
        expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
        // settled: the deliberately held retry must preserve the strip height before its response.
        expect((await failure.boundingBox())!.height).toBe(height);
        if (row) expect(await row.evaluate((element) => element.isConnected)).toBe(true);
        held.resolve();
        await failure.waitFor({ state: "detached" });
        expect(calls).toHaveLength(1);
        expect(errors).toEqual([]);
      } finally {
        held.resolve();
        await context.close();
      }
    }
  }, 60_000);

  for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
    for (const filter of ["kind=job", "tab=minutes"])
      test(`scroll history loads another batch for ${filter} at ${view.width}px`, async () => {
        const { tab, context, calls, errors } = await open(view, "/admin/observability/runs?" + filter, { state: "huge" });
        try {
          expect(calls).toEqual([]);
          const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").last();
          await table.evaluate(
            (element) => {
              element.scrollIntoView({ block: "end" });
              element.scrollTop = element.scrollHeight;
            },
            undefined,
            { timeout: 3500 },
          );
          await table.locator('[data-virtual-index="101"]').first().waitFor({ state: "attached", timeout: 5000 });
          expect(calls.map((call) => new URLSearchParams(call).get("page"))).toEqual(["2"]);
          if (filter === "kind=job") {
            expect(new URLSearchParams(calls[0]).get("kind")).toBe("job");
            const link = table.locator('a[href*="page=2"][href*="run="]').first();
            await link.waitFor({ state: "attached" });
            expect((await link.getAttribute("href"))!).toContain("kind=job");
          }
          // all-forms: bound every mounted row in the active table, including its offscreen buffer.
          expect(await table.locator("tr[data-virtual-index],.k2-row").count()).toBeLessThan(100);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
  }

  test("scroll history retries the failed batch and clears open details if access is lost", async () => {
    const { tab, context, calls, errors } = await open(
      desktop,
      "/admin/observability/runs?kind=job&run=job:00000000000000000000000000000000:1111111111111111",
      { state: "huge", answer: (call) => ({ status: call === 1 ? 503 : 403 }) },
    );
    try {
      await tab.getByText("index.timeout").waitFor();
      const table = tab.locator(".k2-table-scroll:visible").first();
      await table.evaluate(
        (element) => {
          element.scrollIntoView({ block: "end" });
          element.scrollTop = element.scrollHeight;
        },
        undefined,
        { timeout: 3500 },
      );
      await tab.getByRole("button", { name: /Retry|Try again/ }).click();
      await tab.getByText(/do not have permission/).waitFor();
      expect(calls.map((call) => new URLSearchParams(call).get("page"))).toEqual(["2", "2"]);
      expect(await tab.locator('[data-k2-part="Table"]').count()).toBe(0);
      expect(await tab.getByText("index.timeout").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the run and minute tables keep their place and cannot load old pages during a new search", async () => {
    for (const address of ["/admin/observability/runs?kind=job", "/admin/observability/runs?tab=minutes"]) {
      const held = Promise.withResolvers<void>();
      const { context, tab, calls } = await open(desktop, address, { state: "huge", answer: () => ({ until: held.promise }) });
      try {
        const table = tab.locator(".k2-table-scroll:visible").first();
        const original = await table.elementHandle();
        const search = tab.getByRole("searchbox", { name: "Search runs" });
        await search.fill("Postfach");
        const requested = tab.waitForRequest(listRequest);
        await search.press("Enter");
        await requested;
        expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
        await table.evaluate((element) => {
          element.scrollIntoView({ block: "end" });
          element.scrollTop = element.scrollHeight;
        });
        await settled(tab);
        expect(calls).toHaveLength(1);
        expect(new URLSearchParams(calls[0]).get("page")).toBeNull();
      } finally {
        held.resolve();
        await context.close();
      }
    }
  }, 60_000);

  test("an empty result of the minutes stays empty while another is read", async () => {
    const held = Promise.withResolvers<void>();
    const { context, tab, errors } = await open(desktop, "/admin/observability/runs?tab=minutes", {
      answer: (call) => (call === 1 ? { empty: true } : { until: held.promise }),
    });
    try {
      const search = tab.getByRole("searchbox", { name: "Search runs" });
      const form = tab.locator(".k2-fbar-search").getByRole("search", { name: "Search runs" });
      expect(await form.getAttribute("action")).toBe("/admin/observability/runs");
      expect(await form.locator('input[name="tab"]').inputValue()).toBe("minutes");
      await search.fill("nothing");
      await search.press("Enter");
      const empty = tab.getByText("No runs match these filters.");
      await empty.waitFor();
      const mounted = await empty.elementHandle();
      await search.fill("another");
      const requested = tab.waitForRequest((request) => new URL(request.url()).search.includes("another"));
      await search.press("Enter");
      await requested;
      await settled(tab);
      expect(await visibleCount(empty)).toBe(1);
      expect(await visibleCount(tab.locator('[data-k2-part="Loading"], tr[data-loading]'))).toBe(0);
      expect(await mounted!.evaluate((element) => element.isConnected)).toBe(true);
      held.resolve();
      await empty.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      held.resolve();
      await context.close();
    }
  }, 60_000);

  test("a failed search replaces the previous runs or minutes, including their figures, and retries with loading rows", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      for (const address of [
        "/admin/observability/runs?kind=job",
        "/admin/observability/runs?kind=job,delivery",
        "/admin/observability/runs?tab=minutes",
      ]) {
        const held = Promise.withResolvers<void>();
        const retryHeld = Promise.withResolvers<void>();
        const { context, tab, errors, calls } = await open(view, address, {
          answer: (call) => (call === 1 ? { status: 503, until: held.promise } : { until: retryHeld.promise }),
        });
        try {
          expect(calls).toEqual([]);
          const minutes = address.includes("tab=minutes");
          const row =
            '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap, [data-group], [data-more]), .k2-table-phone [data-k2-part="Row"]:not(.k2-virtual-end *)';
          const count = await visibleCount(tab.locator(row));
          const geometry = () =>
            tab.evaluate(
              ({ phone }) => {
                const table = window.document.querySelector('[data-k2-part="Table"]')!;
                const boxes = (elements: Element[]) =>
                  elements.map((element) => {
                    const { x, width, height } = element.getBoundingClientRect();
                    return { x, width, height };
                  });
                const phoneRows = [...window.document.querySelectorAll(".k2-table-phone .k2-row:not(.k2-virtual-end *)")];
                // On retry the failed search has no summary figures, leaving room for another row.
                // Compare all rendered row heights and the whole scroll extent independently of overscan.
                const heights = (rows: Element[]) => {
                  const sizes = rows.map((row) => row.getBoundingClientRect().height);
                  return [...new Set(sizes)].sort();
                };
                const first = phoneRows.find((row) => row.querySelector(".k2-row-l1"));
                const lead = first?.querySelector(".k2-row-l1");
                const leadBox = lead?.getBoundingClientRect();
                return phone
                  ? {
                      heights: heights(phoneRows),
                      extent: window.document.querySelector(".k2-table-phone")?.scrollHeight,
                      // Time gives way to a placeholder of variable length. The leading edge stays fixed.
                      lead: leadBox ? [{ x: leadBox.x, height: leadBox.height }] : [],
                      statusRight: first?.querySelector(".k2-row-marks")?.getBoundingClientRect().right,
                    }
                  : {
                      heads: boxes([...table.querySelectorAll("thead th")]),
                      align: [...table.querySelectorAll("thead th")].map((element) => getComputedStyle(element).textAlign),
                      tint: getComputedStyle(table.querySelector("thead th")!).backgroundColor,
                      heights: heights([...table.querySelectorAll("tbody tr:not(.k2-virtual-gap)")]),
                      extent: table.scrollHeight,
                    };
              },
              { phone: view !== desktop },
            );
          const shape = await geometry();
          const summary = () =>
            tab
              .locator(
                minutes ? '[data-k2-part="StatusRow"], .k2-fbar-results' : ".gw-rn-band, .gw-rn-cs, .gw-rn-listhead, .k2-fbar-results",
              )
              .evaluateAll((parts) =>
                parts.map((part) => {
                  const { x, y, width, height } = part.getBoundingClientRect();
                  const words = part.matches('[data-k2-part="StatusRow"]')
                    ? [...part.querySelectorAll(".k2-status-lead, .k2-status-facts")].map((node) => node.textContent)
                    : part.textContent;
                  return { x, y, width, height, words };
                }),
              );
          const before = await summary();
          const search = tab.getByRole("searchbox", { name: "Search runs" });
          await search.fill("Postfach");
          const requested = tab.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/gateway/runs"));
          await search.press("Enter");
          await requested;
          const placeholder =
            view === desktop ? '[data-k2-part="Table"] tr[data-loading]' : ".k2-table-phone.k2-loading .k2-row:not(.k2-virtual-end *)";
          expect(await visibleCount(tab.locator(placeholder)), `${address} at ${view.width}`).toBe(count);
          await settled(tab);
          expect(await summary()).toEqual(before);
          expect(await geometry(), `${address} at ${view.width}`).toEqual(shape);
          if (!minutes) await shoot(tab, `later-load-light-${view.width}`);
          held.resolve();
          const failure = tab.locator('[data-k2-part="Failed"]');
          await failure.waitFor({ state: "visible" });
          expect(await failure.innerText()).toContain(minutes ? "The counts could not be read." : "Runs could not be read.");
          expect(await failure.innerText()).not.toContain("other kinds");
          expect(await visibleCount(tab.locator(row))).toBe(0);
          expect(await tab.locator('[data-k2-part="Notice"][data-tone="bad"]').count()).toBe(0);
          expect(await tab.locator(".gw-rn-band, .gw-rn-cs").count()).toBe(0);
          expect(await tab.locator(".k2-fbar-results, .k2-status-facts").count()).toBe(0);
          expect(await tab.locator("body").innerText()).not.toContain("Suchindex nachziehen");
          if (!minutes) await shoot(tab, `failure-light-${view.width}`);
          const retried = tab.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/gateway/runs"));
          await tab.getByRole("button", { name: "Retry" }).click();
          await retried;
          await settled(tab);
          expect(await tab.locator('[data-k2-part="Failed"], [data-k2-part="Empty"]').count()).toBe(0);
          const retryRows = await visibleCount(tab.locator(placeholder));
          expect(retryRows).toBeGreaterThanOrEqual(count);
          expect(retryRows).toBeLessThan(100);
          expect(await geometry(), `${address} at ${view.width}`).toEqual(shape);
          expect(await tab.locator(".gw-rn-band, .gw-rn-cs, .k2-fbar-results, .k2-status-facts").count()).toBe(0);
          expect(await tab.locator("body").innerText()).not.toContain("Suchindex nachziehen");
          retryHeld.resolve();
          await tab.waitForFunction(() => !window.document.querySelector('[aria-busy="true"]'));
          await tab.locator(row).filter({ visible: true }).first().waitFor({ state: "visible" });
          expect(calls).toHaveLength(2);
          expect(errors).toEqual([]);
        } finally {
          held.resolve();
          retryHeld.resolve();
          await context.close();
        }
      }
    }
  }, 60_000);

  test("a failed same-source refresh keeps the run or minute row elements beside a stable retry strip", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      for (const address of ["/admin/observability/runs?kind=job", "/admin/observability/runs?tab=minutes"]) {
        const retryHeld = Promise.withResolvers<void>();
        const { context, tab, errors, calls } = await open(view, address, {
          answer: (call) => (call === 1 ? { status: 503 } : { until: retryHeld.promise }),
        });
        try {
          const row = tab
            .locator(
              '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap, [data-group], [data-more]), .k2-table-phone [data-k2-part="Row"]:not(.k2-virtual-end *)',
            )
            .filter({ visible: true })
            .first();
          const original = await row.elementHandle();
          const search = tab.getByRole("searchbox", { name: "Search runs" });
          await search.press("Enter");
          const failure = tab.locator('[data-k2-part="Notice"][data-tone="bad"]');
          await failure.waitFor({ state: "visible" });
          expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
          const strip = await failure.elementHandle();
          const height = (await failure.boundingBox())!.height;
          expect(await tab.locator('[data-k2-part="Failed"], [data-k2-part="Empty"]').count()).toBe(0);
          const requested = tab.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/gateway/runs"));
          await failure.getByRole("button", { name: "Retry" }).click();
          await requested;
          await settled(tab);
          expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
          // settled: the deliberately held retry must preserve the strip height before its response.
          expect((await failure.boundingBox())!.height).toBe(height);
          expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
          expect(await tab.locator('tr[data-loading], [data-k2-part="Loading"]:not([data-more] *, .k2-virtual-end *)').count()).toBe(0);
          retryHeld.resolve();
          await failure.waitFor({ state: "detached" });
          expect(calls).toHaveLength(2);
          expect(calls[0]).toBe(calls[1]);
          expect(errors).toEqual([]);
        } finally {
          retryHeld.resolve();
          await context.close();
        }
      }
    }
  }, 60_000);

  for (const view of [desktop, { width: 390, height: 844, touch: true }])
    test(`${view.width} px: Kind set to Jobs, which draws more lanes, and taken away again leaves the page as it was`, async () => {
      const { context, tab, errors } = await open(view, "/admin/observability/runs", { state: "lanes" });
      try {
        const stand = async () => {
          await settled(tab);
          return tab.evaluate(() => {
            const bar = window.document.querySelector<HTMLElement>(".k2-filters")!;
            // the column scrolls, or the page around it
            let offset = 0;
            for (let element = bar.parentElement; element; element = element.parentElement) offset += element.scrollTop;
            const count = window.document.querySelector(".gw-rn-listhead")!;
            return {
              offset: Math.round(offset),
              bar: Math.round(bar.getBoundingClientRect().top),
              gap: Math.round(bar.getBoundingClientRect().top - count.getBoundingClientRect().bottom),
              lanes: window.document.querySelectorAll(".gw-rn-ln").length,
            };
          });
        };
        const answered = () => tab.waitForFunction(() => !window.document.querySelector('.gw-rn-listhead[aria-busy="true"]'));
        // a phone shows the bar at its lower edge: no press has to scroll to it
        const start = await stand();
        expect(start).toMatchObject({ offset: 0, lanes: 4 });
        const pick = async () => {
          const requested = tab.waitForRequest(listRequest);
          await tab
            .getByRole("option", { name: "Jobs" })
            .or(tab.getByRole("checkbox", { name: "Jobs" }))
            .first()
            .click();
          await requested;
          await answered();
          await tab.keyboard.press("Escape");
          await settled(tab);
        };
        await tab.getByRole("button", { name: "Filter", exact: true }).filter({ visible: true }).click();
        await tab
          .getByRole("menuitem", { name: "Kind" })
          .or(tab.locator(".k2-fsheet-row", { hasText: "Kind" }))
          .click();
        await pick();
        await tab.keyboard.press("Escape");
        const jobs = await stand();
        expect(jobs).toMatchObject({ bar: start.bar, gap: start.gap, lanes: 8 });
        expect(jobs.offset).toBeGreaterThan(0);
        await shoot(tab, `lanes-${view.width}-jobs`);
        const requested = tab.waitForRequest(listRequest);
        await tab
          .getByRole("button", { name: /Remove.*Kind/ })
          .filter({ visible: true })
          .first()
          .click();
        await requested;
        await answered();
        expect(await stand()).toEqual(start);
        await shoot(tab, `lanes-${view.width}-without`);
        await tab.evaluate(() => (window.document.activeElement as HTMLElement | null)?.blur());
        expect(await stand()).toEqual(start);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a kind filter writes the address, loads the list in place, and a reload shows the same runs", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/runs");
    try {
      await tab.getByText("Show all 48 Jobs").waitFor({ state: "visible" });
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Kind" }).click();
      await tab.getByRole("option", { name: "Jobs" }).click();
      await tab.waitForURL(/kind=job/);
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => window.document.body.innerText.includes("48 of 48 runs"));
      expect(new URLSearchParams(calls.at(-1)).get("kind")).toBe("job");
      await settled(tab);
      const shown = await rowTexts(tab);
      expect(shown.length).toBeGreaterThan(0);
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await settled(tab);
      expect(await tab.getByRole("group", { name: "Filters" }).innerText()).toContain("Kind is Jobs");
      expect(await rowTexts(tab)).toEqual(shown);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, { width: 390, height: 844, touch: true }])
    for (const status of [200, 503])
      test(`${view.width} px, answer ${status}: a filter without jobs moves neither the search nor the rows, before, while and after it loads`, async () => {
        const held = Promise.withResolvers<void>();
        const { context, tab, errors } = await open(view, "/admin/observability/runs", {
          answer: () => ({ until: held.promise, status: status === 200 ? undefined : status }),
        });
        try {
          const search = tab.getByRole("searchbox", { name: "Search runs" });
          await search.scrollIntoViewIfNeeded();
          await tab.evaluate(() => {
            const bar = window.document.querySelector<HTMLElement>(".k2-filters")!;
            // the bar in the middle of a phone's screen, with half of the figures above it in view
            if (innerWidth < 1024) bar.parentElement!.scrollTop += bar.getBoundingClientRect().top - 400;
          });
          await settled(tab);
          const top = async () => {
            await settled(tab);
            return search.evaluate((element) => Math.round(element.getBoundingClientRect().top));
          };
          const before = await top();
          await tab.getByRole("button", { name: "Filter", exact: true }).filter({ visible: true }).click();
          await tab
            .getByRole("menuitem", { name: "Kind" })
            .or(tab.locator(".k2-fsheet-row", { hasText: "Kind" }))
            .click();
          const requested = tab.waitForRequest(listRequest);
          await tab
            .getByRole("option", { name: "Deliveries" })
            .or(tab.getByRole("checkbox", { name: "Deliveries" }))
            .first()
            .click();
          await requested;
          await tab.keyboard.press("Escape");
          const places = [await top()];
          // nobody uses the bar any more when the answer comes
          await tab.evaluate(() => (window.document.activeElement as HTMLElement | null)?.blur());
          places.push(await top());
          held.resolve();
          await tab.waitForFunction(() => !window.document.querySelector('.gw-rn-listhead[aria-busy="true"]'));
          places.push(await top());
          expect(places).toEqual([before, before, before]);
          // the room of the job lanes stays empty: nothing in it says what the list says, and no heading stands there alone
          expect(await tab.locator(".gw-rn-cs").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          held.resolve();
          await context.close();
        }
      }, 60_000);

  test("show all narrows to one kind; a job run opens its record beside the list and closes back", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability/runs");
    try {
      await tab.getByRole("link", { name: "Show all 30 Deliveries" }).click();
      await tab.waitForURL(/kind=delivery/);
      await tab.waitForSelector('body[data-ready="true"]');
      await tab.getByText("30 of 30 runs").waitFor({ state: "visible" });

      const jobs = await open(desktop, "/admin/observability/runs?kind=job");
      try {
        await jobs.tab
          .locator('[data-k2-part="Table"]')
          .getByRole("link", { name: /Postfach abgleichen/ })
          .first()
          .click();
        await jobs.tab.waitForURL(/run=job%3A|run=job:/);
        await jobs.tab.waitForSelector('body[data-ready="true"]');
        await jobs.tab.getByText("index.timeout").waitFor({ state: "visible" });
        await jobs.tab.getByRole("link", { name: "Close" }).click();
        await jobs.tab.waitForURL((url) => !url.search.includes("run="));
        expect(jobs.errors).toEqual([]);
      } finally {
        await jobs.context.close();
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the screen keeps the v2 rules at 1440, 1024 and 390 px", async () => {
    const cases: [string, string, View][] = [
      ["runs-all-1440", "", desktop],
      ["runs-all-1024", "", { width: 1024, height: 800, touch: false }],
      ["runs-all-390", "", { width: 390, height: 844, touch: true }],
      ["runs-jobs-1440", "kind=job", desktop],
      ["runs-jobs-1024", "kind=job", { width: 1024, height: 800, touch: false }],
      ["runs-jobs-390", "kind=job", { width: 390, height: 844, touch: true }],
      ["runs-deliveries-1440", "kind=delivery", desktop],
      ["runs-jobs-failed-1440", "kind=job&status=failed", desktop],
      ["runs-minutes-1440", "tab=minutes", desktop],
      ["runs-minutes-390", "tab=minutes", { width: 390, height: 844, touch: true }],
      ["runs-job-record-1440", `kind=job&run=job:${"0".repeat(32)}:${"3".repeat(16)}`, desktop],
      // the open run beside the list of every kind, with its group heads, as the mockup shows it
      ["runs-all-record-1440", `run=job:${"0".repeat(32)}:${"3".repeat(16)}`, desktop],
      ["runs-all-record-390", `run=job:${"0".repeat(32)}:${"3".repeat(16)}`, { width: 390, height: 844, touch: true }],
      ["runs-job-record-390", `kind=job&run=job:${"0".repeat(32)}:${"3".repeat(16)}`, { width: 390, height: 844, touch: true }],
      ["runs-empty-1440", "q=gibtesnicht", desktop],
      ["runs-schedules-1440", "tab=schedules", desktop],
      ["runs-schedules-390", "tab=schedules", { width: 390, height: 844, touch: true }],
    ];
    for (const [name, search, view] of cases) {
      const { context, tab, errors } = await open(view, `/admin/observability/runs${search ? `?${search}` : ""}`, { locale: "de" });
      try {
        const outline = await describeV2Page(tab, "#root");
        expect({ name, problems: outline.includes("Problems (") ? outline : "" }).toEqual({ name, problems: "" });
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ name, problems: layout.problems }).toEqual({ name, problems: [] });
        await shoot(tab, name);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);

  test("per minute: a filter loads the counts in place and keeps the view; a reload shows the same counts", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/runs?tab=minutes", { locale: "de" });
    try {
      const pageOne = await rowTexts(tab);
      // A direct link still opens page two, even though scrolling no longer adds a history entry.
      await tab.goto(`${origin}/admin/observability/runs?tab=minutes&page=2`);
      await tab.waitForSelector('body[data-ready="true"]');
      const first = tab.getByRole("link", { name: "Erste Seite" });
      await first.waitFor();
      const original = await rowTexts(tab);
      expect(original.length).toBeGreaterThan(0);
      expect(new URL(tab.url()).searchParams.get("tab")).toBe("minutes");
      const visits = await tab.evaluate(() => history.length);
      const searchbox = tab.getByRole("searchbox", { name: "Läufe durchsuchen" });
      await searchbox.fill("Postfach");
      await searchbox.press("Enter");
      await tab.waitForURL(/q=Postfach/);
      await first.waitFor({ state: "detached" });
      await tab.waitForFunction(() => !window.document.querySelector('[aria-busy="true"]'));
      expect(await rowTexts(tab)).not.toEqual(original);
      const url = new URL(tab.url());
      expect([url.searchParams.get("tab"), url.searchParams.get("page")]).toEqual(["minutes", null]);
      expect(calls.some((call) => new URLSearchParams(call).get("q") === "Postfach")).toBe(true);

      // Searching replaced page two. Back reaches the earlier page one and Forward restores the search.
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForURL((address) => !address.search.includes("q="));
      await tab.waitForSelector('body[data-ready="true"]');
      await first.waitFor({ state: "detached" });
      expect(await rowTexts(tab)).toEqual(pageOne);
      expect(new URL(tab.url()).searchParams.has("page")).toBe(false);
      await tab.goForward();
      await tab.waitForURL(/q=Postfach/);
      await tab.waitForFunction(() => window.document.querySelector<HTMLInputElement>("input[type=search]")?.value === "Postfach");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the worst real data keeps the v2 rules and reads right at 1440 and 390 px", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      const { context, tab, errors } = await open(view, "/admin/observability/runs", { locale: "de", state: "worst" });
      try {
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ width: view.width, problems: layout.problems }).toEqual({ width: view.width, problems: [] });
        const text = await tab.locator("#root").innerText();
        expect(text).not.toContain("1 Läufe");
        if (view === desktop) {
          expect(text).toContain("Alle 12.345 Jobs zeigen");
          expect(text).toContain("1 Tg. 3 Std.");
          expect(text).toContain("legacy-crm");
          expect(text).toContain("Kunden & Aufträge (Werkstatt Nord)");
        }
        await shoot(tab, `runs-worst-${view.width}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
      for (const [name, search] of [
        ["jobs", "kind=job"],
        ["minutes", "tab=minutes"],
      ] as const) {
        const other = await open(view, `/admin/observability/runs?${search}`, { locale: "de", state: "worst" });
        try {
          const layout = await measureV2Layout(other.tab, { root: "[data-k2-workspace]" });
          expect({ name, width: view.width, problems: layout.problems }).toEqual({ name, width: view.width, problems: [] });
          if (view === desktop && name === "minutes")
            // a duration of minutes or hours stands whole, not only one of milliseconds
            expect(
              await other.tab.locator("tbody tr", { hasText: "Postfach abgleichen" }).evaluate((row) =>
                [...row.querySelectorAll("td")].slice(-3).map((cell) => ({
                  text: cell.textContent,
                  cut: [cell, ...cell.querySelectorAll("*")].some(
                    (part) => getComputedStyle(part).overflowX !== "visible" && part.scrollWidth > part.clientWidth,
                  ),
                })),
              ),
            ).toEqual([
              { text: "10 Min. 13 Sek.", cut: false },
              { text: "17 Min. 3 Sek.", cut: false },
              { text: "10 Std. 14 Min.", cut: false },
            ]);
          await shoot(other.tab, `runs-worst-${name}-${view.width}`);
          expect(other.errors).toEqual([]);
        } finally {
          await other.context.close();
        }
      }
    }
  }, 120_000);

  test("1,000 job runs: the first batch renders a window", async () => {
    const started = performance.now();
    const { context, tab, calls, errors } = await open(desktop, "/admin/observability/runs?kind=job", { locale: "de", state: "huge" });
    try {
      const ready = performance.now() - started;
      await tab.getByText("100 von 1.000 Läufen").waitFor({ state: "visible" });
      expect(await tab.locator('[data-k2-part="Table"] table').getAttribute("aria-rowcount")).toBe("-1");
      expect(await tab.locator('[data-k2-part="Table"] tbody tr[data-virtual-index]').count()).toBeLessThan(100);
      const elements = await tab.locator("#root *").count();
      // From a fresh browser context to a settled page, including the harness's own setup. The time depends on the runner,
      // so it is only logged; the size of the page does not (#6660).
      console.info(`[scale] 1,000 job runs: ready ${Math.round(ready)} ms, ${elements} elements`);
      expect(elements).toBeLessThan(6000);
      await shoot(tab, "runs-huge-1440");
      const table = tab.locator(".k2-table-scroll:visible").first();
      for (let page = 2; page <= 10; page++) {
        await table.evaluate((element) => {
          element.scrollIntoView({ block: "end" });
          element.scrollTop = element.scrollHeight;
        });
        await table.locator(`[data-virtual-index="${(page - 1) * 100 + 1}"]`).waitFor({ state: "attached" });
      }
      await table.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      const last = table.getByText("Postfach abgleichen #1", { exact: true });
      await last.waitFor();
      expect(await last.evaluate((element) => element.closest("a")?.getAttribute("href"))).toContain("page=10");
      expect(await table.locator("tr[data-virtual-index]").count()).toBeLessThan(100);
      expect(calls.map((call) => Number(new URLSearchParams(call).get("page")))).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
