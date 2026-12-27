import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { LOGS_PER_PAGE, logSearchOf, logsApiParams, logsQuery, parseLogsAddress } from "../query";
import { FIXTURE_NOW, fixtureEntries, fixtureSearch } from "./logs-fixture-data";

// An operator filters the log list, the address keeps the state, and a reload shows the same entries. The test answers
// the list API from invented entries; the screen renders the address as the page does.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_LOGS_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "LogsScreen.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-logs-screen-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Logs screen harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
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
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

/** The list API as the server answers it: the same declaration reads the query, the invented entries stand in for the store. */
const answerList = (url: URL) => {
  const params = logsApiParams(url.searchParams, FIXTURE_NOW);
  const address = parseLogsAddress(logsQuery("en"), params, FIXTURE_NOW);
  if (address.issues.length > 0) return { status: 400, json: { message: "Invalid log filter" } };
  const perPage = Number(url.searchParams.get("per_page") ?? LOGS_PER_PAGE);
  const data = fixtureSearch(logSearchOf(address.state, FIXTURE_NOW), address.page);
  return {
    status: 200,
    json: {
      entries: data.entries,
      levels: data.levels,
      pagination: {
        page: address.page,
        per_page: perPage,
        total: data.total,
        total_pages: Math.ceil(data.total / perPage),
        has_next: false,
      },
    },
  };
};

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };

/** How the list API answers one call: `delay` holds the answer back, `status` fails it. */
type Answer = { delay?: number; status?: number; until?: Promise<void> };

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
    if (url.pathname === "/admin/observability/logs")
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: document(options.locale ?? "en", options.state ?? "normal") });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname === "/api/logging/sources")
      return route.fulfill({ json: { sources: [...new Set(fixtureEntries.map((entry) => entry.source))].sort() } });
    if (url.pathname === "/api/logging" || url.pathname === "/api/logging/") {
      calls.push(url.search);
      times.push(performance.now());
      const how = options.answer?.(calls.length) ?? {};
      if (how.until) await how.until;
      if (how.delay) await new Promise((done) => setTimeout(done, how.delay));
      if (how.status) return route.fulfill({ status: how.status, json: { message: "Unavailable" } });
      const answer = answerList(url);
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

const listRequest = (request: { url(): string }) => new URL(request.url()).pathname.replace(/\/$/, "") === "/api/logging";
const rowTexts = (tab: Page) =>
  tab.locator('[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap), [data-k2-part="Table"] [role="row"]').allInnerTexts();
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the log list on v2", () => {
  test("a failed server read waits for Retry, including when live is on", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?time=last-15m", { state: "loadfail" });
    try {
      expect(calls).toEqual([]);
      await tab.locator('[data-k2-part="Failed"]').waitFor({ state: "visible" });
      expect(await tab.locator('[data-k2-part="Empty"]').count()).toBe(0);
      await tab.clock.install();
      await tab.clock.fastForward(6_000);
      expect(calls).toEqual([]);
      await tab.getByRole("button", { name: "Retry" }).click();
      await tab.locator("[data-k2-part=Table]").waitFor();
      expect(calls).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("later filters replace the current rows in place and supersede an older read", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      // The test answers the two reads, the newer one first.
      const older = Promise.withResolvers<void>();
      const newer = Promise.withResolvers<void>();
      const { context, tab, errors, calls } = await open(view, "/admin/observability/logs?time=last-15m&live=off", {
        answer: (call) => ({ until: call === 1 ? older.promise : newer.promise }),
      });
      try {
        expect(calls).toEqual([]);
        const row = view === desktop ? '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap)' : '.k2-table-phone [data-k2-part="Row"]';
        const count = await tab.locator(row).count();
        const rowBox = (await tab.locator(row).first().boundingBox())!;
        const top = rowBox.y;
        const head = await tab.locator('[data-k2-part="Table"] thead th').evaluateAll((cells) =>
          cells.map((cell) => {
            const { x, width, height } = cell.getBoundingClientRect();
            return { x, width, height };
          }),
        );
        const lead = (await tab
          .locator(view === desktop ? `${row} td` : `${row} .k2-row-l1`)
          .first()
          .boundingBox())!.x;
        const search = tab.getByRole("searchbox", { name: "Search messages" });
        await search.fill("Greylisting");
        const requested = tab.waitForRequest(listRequest);
        await search.press("Enter");
        await requested;
        await settled(tab);
        const placeholder = view === desktop ? '[data-k2-part="Table"] tr[data-loading]' : ".k2-table-phone.k2-loading .k2-row";
        expect(await tab.locator(placeholder).count()).toBe(count);
        expect(await tab.locator(row).count()).toBe(view === desktop ? count : 0);
        // settled: the deliberately held later read is the subject; its replacement starts at the same place.
        expect((await tab.locator(placeholder).first().boundingBox())!.y).toBe(top);
        // Phone wrapping is covered by the explicit shared Loading-height regression below.
        if (view === desktop) expect((await tab.locator(placeholder).first().boundingBox())!.height).toBe(rowBox.height);
        expect(
          await tab.locator('[data-k2-part="Table"] thead th').evaluateAll((cells) =>
            cells.map((cell) => {
              const { x, width, height } = cell.getBoundingClientRect();
              return { x, width, height };
            }),
          ),
        ).toEqual(head);
        expect(
          (await tab
            .locator(view === desktop ? `${placeholder} td` : `${placeholder} .k2-row-l1`)
            .first()
            .boundingBox())!.x,
        ).toBe(lead);
        await shoot(tab, `later-load-light-${view.width}`);
        await search.fill("Upstream mail");
        await search.press("Enter");
        newer.resolve();
        await tab.getByText("1 of 1 entries").waitFor();
        await tab.waitForFunction(() => !window.document.querySelector('[aria-busy="true"]'));
        expect(await visibleCount(tab.getByRole("row", { name: /Greylisting/ }))).toBe(0);
        expect(calls).toHaveLength(2);
        expect(errors).toEqual([]);
      } finally {
        older.resolve();
        newer.resolve();
        await context.close();
      }
    }
  }, 60_000);

  test("grouped later reads reserve the visible group heads as well as entries", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      for (const group of ["minute", "source"]) {
        const held = Promise.withResolvers<void>();
        const { context, tab } = await open(view, `/admin/observability/logs?time=last-15m&live=off&group=${group}`, {
          answer: () => ({ until: held.promise }),
        });
        try {
          const visible =
            view === desktop
              ? '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap)'
              : '.k2-table-phone [data-k2-part="List"] [data-k2-part="Row"], .k2-table-phone [data-k2-part="List"] > .k2-bar[role="presentation"]';
          const count = await visibleCount(tab.locator(visible));
          const heads = tab.locator(
            view === desktop ? '[data-k2-part="Table"] tr[data-group]' : '.k2-table-phone .k2-bar[role="presentation"]',
          );
          const heights = await heads.evaluateAll((heads) => heads.map((head) => head.getBoundingClientRect().height));
          const search = tab.getByRole("searchbox", { name: "Search messages" });
          await search.fill("Greylisting");
          const requested = tab.waitForRequest(listRequest);
          await search.press("Enter");
          await requested;
          await settled(tab);
          const placeholder = view === desktop ? '[data-k2-part="Table"] tr[data-loading]' : ".k2-table-phone.k2-loading .k2-row";
          expect((await visibleCount(tab.locator(placeholder))) + (await visibleCount(heads))).toBe(count);
          expect(await heads.evaluateAll((heads) => heads.map((head) => head.getBoundingClientRect().height))).toEqual(heights);
          held.resolve();
          await tab.getByText("3 of 3 entries").waitFor();
        } finally {
          held.resolve();
          await context.close();
        }
      }
    }
  }, 60_000);

  // A message that wraps is not known before the read; every row on one line keeps its height exactly.
  test("later loading rows keep the heights of the rows whose message stands on one line", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      const held = Promise.withResolvers<void>();
      const { context, tab } = await open(view, "/admin/observability/logs?time=last-15m&live=off", {
        answer: () => ({ until: held.promise }),
      });
      try {
        const row = view === desktop ? '[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap)' : '.k2-table-phone [data-k2-part="Row"]';
        const heights = (rows: Element[]) =>
          rows.map((row) => {
            const title = row.querySelector(".k2-row-l1") ?? row;
            const oneLine = title.getBoundingClientRect().height < 1.5 * Number.parseFloat(getComputedStyle(title).lineHeight);
            return { height: row.getBoundingClientRect().height, oneLine: oneLine || row.tagName === "TR" };
          });
        const loaded = await tab.locator(row).evaluateAll(heights);
        expect(loaded.filter((entry) => entry.oneLine).length).toBeGreaterThan(0);
        const search = tab.getByRole("searchbox", { name: "Search messages" });
        await search.fill("Greylisting");
        const requested = tab.waitForRequest(listRequest);
        await search.press("Enter");
        await requested;
        await settled(tab);
        const placeholder = view === desktop ? '[data-k2-part="Table"] tr[data-loading]' : ".k2-table-phone.k2-loading .k2-row";
        // settled: the deliberately held later read is the state whose geometry must match.
        const pending = await tab.locator(placeholder).evaluateAll(heights);
        expect(pending).toHaveLength(loaded.length);
        for (const [index, entry] of loaded.entries()) if (entry.oneLine) expect(pending[index]!.height).toBe(entry.height);
      } finally {
        held.resolve();
        await context.close();
      }
    }
  }, 60_000);

  test("a live confirmation read keeps the mounted row and keyboard focus", async () => {
    const asked = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const { context, tab, errors } = await open(desktop, "/admin/observability/logs?time=last-15m", {
      answer: () => {
        asked.resolve();
        return { until: held.promise };
      },
    });
    try {
      const button = tab.getByRole("row", { name: /Upstream mail: Zeitüberschreitung nach 30 s/ }).getByRole("button", { name: "7f3a9c" });
      await button.focus();
      const original = await button.elementHandle();
      await asked.promise;
      await settled(tab);
      expect(await tab.locator("tr[data-loading]").count()).toBe(0);
      expect(await original!.evaluate((element) => element.isConnected && element === window.document.activeElement)).toBe(true);
      const answered = tab.waitForResponse((response) => listRequest(response.request()));
      held.resolve();
      await answered;
      await settled(tab);
      expect(await original!.evaluate((element) => element.isConnected && element === window.document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      held.resolve();
      await context.close();
    }
  }, 60_000);

  test("an empty result stays empty during the next read", async () => {
    const held = Promise.withResolvers<void>();
    const { context, tab, errors } = await open(desktop, "/admin/observability/logs?time=last-15m&live=off&q=nothing-here", {
      answer: () => ({ until: held.promise }),
    });
    try {
      const search = tab.getByRole("searchbox", { name: "Search messages" });
      await search.fill("Greylisting");
      const requested = tab.waitForRequest(listRequest);
      await search.press("Enter");
      await requested;
      await settled(tab);
      await tab.getByText("No entries match these filters.").waitFor({ state: "visible" });
      expect(await tab.locator('tr[data-loading], [data-k2-part="Loading"]').count()).toBe(0);
      held.resolve();
      await tab.getByText("3 of 3 entries").waitFor();
      expect(errors).toEqual([]);
    } finally {
      held.resolve();
      await context.close();
    }
  }, 60_000);

  test("cleanup after a failed server read leaves one failure and no false live retry claim", async () => {
    const { context, tab, calls } = await open(desktop, "/admin/observability/logs?time=last-15m", {
      state: "loadfail",
      answer: () => ({ status: 503 }),
    });
    try {
      await tab.route(`${origin}/api/logging/cleanup?**`, (route) => route.fulfill({ json: { deleted: 2 } }));
      await tab.getByRole("button", { name: "More log actions" }).click();
      await tab.getByRole("menuitem", { name: "Clean up old entries…" }).click();
      const response = tab.waitForResponse((response) => listRequest(response.request()));
      await tab.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await response;
      await settled(tab);
      expect(calls).toHaveLength(1);
      expect(await tab.locator('[data-k2-part="Failed"]').count()).toBe(1);
      expect(await tab.getByText("Live: the log store does not answer, trying again").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a confirmed cleanup stays successful when its quiet confirming read fails", async () => {
    const retryHeld = Promise.withResolvers<void>();
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?live=off", {
      answer: (call) => (call === 1 ? { status: 503 } : { until: retryHeld.promise }),
    });
    try {
      const original = await tab.getByRole("row", { name: /Upstream mail: Zeitüberschreitung nach 30 s/ }).elementHandle();
      await tab.route(`${origin}/api/logging/cleanup?**`, (route) => route.fulfill({ json: { deleted: 2 } }));
      await tab.getByRole("button", { name: "More log actions" }).click();
      await tab.getByRole("menuitem", { name: "Clean up old entries…" }).click();
      await tab.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await tab.getByText("Deleted 2 entries").waitFor();
      const failure = tab.locator('[data-k2-part="Notice"][data-tone="bad"]');
      await failure.waitFor({ state: "visible" });
      expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
      const strip = await failure.elementHandle();
      const height = (await failure.boundingBox())!.height;
      expect(await tab.locator('[data-k2-part="Failed"]').count()).toBe(0);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      const requested = tab.waitForRequest(listRequest);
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
      expect(errors).toEqual([]);
    } finally {
      retryHeld.resolve();
      await context.close();
    }
  }, 60_000);

  test("a failed search replaces the old logs and retries with loading rows for that search", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      const held = Promise.withResolvers<void>();
      const retryHeld = Promise.withResolvers<void>();
      const { context, tab, errors, calls } = await open(view, "/admin/observability/logs?time=last-15m&live=off", {
        answer: (call) => (call === 1 ? { status: 503, until: held.promise } : { until: retryHeld.promise }),
      });
      try {
        const row = tab.locator('[data-k2-part="Table"] tbody tr:not(.k2-virtual-gap), .k2-table-phone [data-k2-part="Row"]');
        const count = await visibleCount(row);
        const summary = () =>
          tab.locator('[data-k2-part="StatusRow"], .k2-fbar-results').evaluateAll((parts) =>
            parts.map((part) => {
              const { x, y, width, height } = part.getBoundingClientRect();
              const words = part.matches('[data-k2-part="StatusRow"]')
                ? [...part.querySelectorAll(".k2-status-lead, .k2-status-facts")].map((node) => node.textContent)
                : part.textContent;
              return { x, y, width, height, words };
            }),
          );
        const before = await summary();
        const search = tab.getByRole("searchbox", { name: "Search messages" });
        await search.fill("Greylisting");
        const loading = tab.waitForRequest(listRequest);
        await search.press("Enter");
        await loading;
        await settled(tab);
        expect(await summary()).toEqual(before);
        held.resolve();
        const failure = tab.locator('[data-k2-part="Failed"]');
        await failure.waitFor({ state: "visible" });
        expect(await visibleCount(row)).toBe(0);
        expect(await tab.locator('[data-k2-part="Notice"][data-tone="bad"]').count()).toBe(0);
        expect(await tab.locator(".k2-fbar-results, .k2-status-facts").count()).toBe(0);
        expect(await tab.locator(".k2-status-lead").innerText()).toBe("Entries unavailable");
        expect(await tab.locator("body").innerText()).not.toContain("Upstream mail: Zeitüberschreitung nach 30 s");
        const requested = tab.waitForRequest(listRequest);
        await failure.getByRole("button", { name: "Retry" }).click();
        await requested;
        // Retry remounts the table; its phone rows appear in the first resize delivery.
        // Hold the answer until every assertion on that loading state has finished.
        await settled(tab);
        expect(await tab.locator('[data-k2-part="Failed"], [data-k2-part="Empty"]').count()).toBe(0);
        const placeholder = view === desktop ? '[data-k2-part="Table"] tr[data-loading]' : ".k2-table-phone.k2-loading .k2-row";
        expect(await visibleCount(tab.locator(placeholder))).toBe(count);
        expect(await tab.locator(".k2-fbar-results, .k2-status-facts").count()).toBe(0);
        expect(await tab.locator(".k2-status-lead").innerText()).toBe("Entries unavailable");
        expect(await tab.locator("body").innerText()).not.toContain("Upstream mail: Zeitüberschreitung nach 30 s");
        retryHeld.resolve();
        await tab.getByText("3 of 3 entries").waitFor({ state: "visible" });
        expect(calls).toHaveLength(2);
        expect(errors).toEqual([]);
      } finally {
        held.resolve();
        retryHeld.resolve();
        await context.close();
      }
    }
  }, 60_000);

  test("a row's request ID shows only that request, in the address and after a reload", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?time=last-15m");
    try {
      await tab
        .getByRole("row", { name: /Upstream mail: Zeitüberschreitung nach 30 s/ })
        .getByRole("button", { name: "7f3a9c" })
        .click();
      await tab.waitForURL(/request=7f3a9c/);
      await tab.waitForFunction(() => window.document.body.innerText.includes("2 of 2 entries"));
      expect(new URLSearchParams(calls.at(-1)).get("request")).toBe("7f3a9c");
      const rows = await rowTexts(tab);
      expect(rows.filter((text) => text.includes("ms"))).toHaveLength(2);
      for (const text of rows.filter((row) => row.includes("ms"))) expect(text).toContain("7f3a9c");
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      expect(await tab.getByRole("group", { name: "Filters" }).innerText()).toContain("Request ID is 7f3a9c");
      expect(await tab.getByText("2 of 2 entries").isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an open entry shows only its request on the desktop and on the phone, and stays open", async () => {
    for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
      const { context, tab, errors } = await open(view, "/admin/observability/logs?time=last-15m&entry=9002");
      try {
        await tab.getByRole("button", { name: "Show only this request" }).click();
        await tab.waitForURL(/request=704879/);
        expect(new URL(tab.url()).searchParams.get("entry")).toBe("9002");
        expect(await tab.getByText("smtp.example.org").or(tab.getByText("info@stadtwerke.example")).first().isVisible()).toBe(true);
        if (view === desktop) await tab.waitForFunction(() => window.document.body.innerText.includes("1 of 1 entries"));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the request ID editor names its field once", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability/logs?time=last-15m&request=7f3a9c");
    try {
      await tab.getByRole("button", { name: "Edit filter Request ID is 7f3a9c" }).click();
      const editor = tab.locator('[data-k2-part="FilterEditor"]');
      await editor.waitFor();
      await settled(tab);
      // seen once: the editor's head names the field; the field's own label is there for assistive technology only
      const seen = await editor.evaluate(
        (root) =>
          [...root.querySelectorAll("*")].filter((node) => {
            const own = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim() === "Request ID");
            const box = node.getBoundingClientRect();
            return own && box.width > 2 && box.height > 2;
          }).length,
      );
      expect(seen).toBe(1);
      // the field keeps its name for assistive technology
      expect(await editor.getByRole("textbox", { name: "Request ID" }).inputValue()).toBe("7f3a9c");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, { width: 390, height: 844, touch: true }]) {
    for (const focused of [false, true]) {
      test(`log history${focused ? " with a focused first row" : ""} loads older matches and links to their page at ${view.width}px`, async () => {
        const { tab, context, calls, errors } = await open(view, "/admin/observability/logs?source=sync");
        try {
          const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
          expect(calls).toEqual([]);
          if (focused) await table.locator('a[href*="entry=8000"]').first().focus();
          await table.evaluate((element) => {
            element.scrollIntoView({ block: "end" });
            element.scrollTop = element.scrollHeight;
          });
          await settled(tab);
          await tab.getByText("110 of 110 entries", { exact: true }).first().waitFor({ state: "attached", timeout: 5000 });
          await table.evaluate((element) => {
            element.scrollIntoView({ block: "end" });
            element.scrollTop = element.scrollHeight;
          });
          const link = table.locator('a[href*="entry=8109"]').first();
          await link.waitFor({ state: "visible" });
          const href = new URL((await link.getAttribute("href"))!, origin);
          expect(Object.fromEntries(href.searchParams)).toMatchObject({ source: "sync", entry: "8109", page: "2" });
          expect(calls.map((call) => Object.fromEntries(new URLSearchParams(call)))).toMatchObject([
            { source: "sync", page: "2", per_page: "100" },
          ]);
          await tab.clock.install();
          await tab.clock.fastForward(6000);
          expect(calls).toHaveLength(1);
          const newest = tab.getByRole("button", { name: "Newest entries" });
          // A click without a preceding pointer down leaves the first row focused outside the window.
          if (focused) await newest.dispatchEvent("click");
          else await newest.click();
          await tab.getByText("100 of 110 entries", { exact: true }).first().waitFor({ state: "attached", timeout: 5000 });
          await settled(tab);
          expect(calls).toHaveLength(2);
          expect(new URLSearchParams(calls.at(-1)).has("page")).toBe(false);
          expect(await table.locator('a[href*="entry=8000"]').count()).toBeGreaterThan(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    }
  }

  test("log history clears the list and the open entry on loss of access", async () => {
    const { tab, context, errors } = await open(desktop, "/admin/observability/logs?entry=9001&live=off", {
      answer: () => ({ status: 403 }),
    });
    try {
      expect(await tab.getByText(/smtp.example.org/).count()).toBeGreaterThan(0);
      await tab
        .locator(".k2-table-scroll:visible")
        .first()
        .evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
      await tab
        .locator('[data-k2-part="Failed"]')
        .getByText(/permission/)
        .first()
        .waitFor({ timeout: 5000 });
      expect(await tab.getByText(/smtp.example.org/).count()).toBe(0);
      expect(await tab.locator(".k2-table-scroll:visible").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a pure group change on page 2 keeps the page and its rows", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?page=2&live=off");
    try {
      expect(await tab.getByRole("link", { name: "Newest entries" }).isVisible()).toBe(true);
      // Group heads change how many rows fit. Compare the entire page across its windows.
      const allRounds = async () => {
        const grid = tab.locator('[data-k2-part="Table"]');
        const rounds = new Set<string>();
        const dimensions = await grid.evaluate((node) => ({ height: node.clientHeight, total: node.scrollHeight }));
        expect(dimensions.height).toBeGreaterThan(0);
        for (let top = 0; top < dimensions.total; top += dimensions.height) {
          await grid.evaluate((node, offset) => {
            node.scrollTop = offset;
          }, top);
          await settled(tab);
          for (const row of await rowTexts(tab)) if (row.includes("Abgleich")) rounds.add(row);
        }
        await grid.evaluate((node) => {
          node.scrollTop = 0;
        });
        await settled(tab);
        return [...rounds];
      };
      const before = await allRounds();
      expect(before.length).toBeGreaterThan(0);
      await tab.getByRole("button", { name: "No groups" }).click();
      await tab.getByRole("menuitemradio", { name: "minute" }).click();
      await tab.waitForURL(/group=minute/);
      await settled(tab);
      expect(new URL(tab.url()).searchParams.get("page")).toBe("2");
      expect(await tab.getByRole("link", { name: "Newest entries" }).isVisible()).toBe(true);
      expect(await allRounds()).toEqual(before);
      expect(calls).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter change starts at page 1, and Back restores page 2 with its rows", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?page=2&live=off");
    try {
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Level" }).click();
      await tab.getByRole("option", { name: "Error" }).click();
      await tab.waitForURL(/level=error/);
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => window.document.body.innerText.includes("6 of 6 entries"));
      expect(new URL(tab.url()).searchParams.has("page")).toBe(false);
      expect(new URLSearchParams(calls.at(-1)).has("page")).toBe(false);

      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("level="));
      await tab.waitForFunction(() => window.document.body.innerText.includes("26 of 126 entries"));
      expect(new URL(tab.url()).searchParams.get("page")).toBe("2");
      expect(new URLSearchParams(calls.at(-1)).get("page")).toBe("2");
      expect(await tab.getByRole("link", { name: "Newest entries" }).isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a slow live refresh lands before the next one starts", async () => {
    // every live refresh takes 7 s, longer than the 5 s between refreshes
    const { context, tab, errors, times } = await open(desktop, "/admin/observability/logs?time=last-15m", {
      answer: () => ({ delay: 7_000 }),
    });
    try {
      await tab.waitForResponse((response) => response.url().includes("/api/logging") && response.status() === 200, { timeout: 20_000 });
      await tab.waitForRequest(listRequest, { timeout: 20_000 });
      // the second refresh starts 5 s after the first answered (7 s), not 5 s after the first started
      expect(performance.now() - times[0]!).toBeGreaterThanOrEqual(11_000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failing live refresh says so and waits longer before the next try", async () => {
    const { context, tab, errors, times } = await open(desktop, "/admin/observability/logs?time=last-15m", {
      answer: () => ({ status: 503 }),
    });
    try {
      await tab.waitForFunction(() => window.document.body.innerText.includes("the log store does not answer"), undefined, {
        timeout: 12_000,
      });
      await tab.waitForRequest(listRequest, { timeout: 20_000 });
      // after one failure the next try waits 10 s instead of 5 s; the rows stay
      expect(performance.now() - times[0]!).toBeGreaterThanOrEqual(9_500);
      expect(await tab.getByRole("row", { name: /Upstream mail: Zeitüberschreitung nach 30 s/ }).isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a group change is no other result: a live refresh that fails after it keeps the rows and the next one catches up", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?time=last-15m", {
      answer: (call) => (call === 1 ? { status: 503 } : {}),
    });
    try {
      const row = tab.getByRole("row", { name: /Upstream mail: Zeitüberschreitung nach 30 s/ });
      await tab.getByRole("button", { name: "No groups" }).click();
      await tab.getByRole("menuitemradio", { name: "minute" }).click();
      await tab.waitForURL(/group=minute/);
      expect(calls).toEqual([]);
      await tab.waitForFunction(() => window.document.body.innerText.includes("the log store does not answer"), undefined, {
        timeout: 12_000,
      });
      expect(await visibleCount(row)).toBe(1);
      expect(await tab.locator('[data-k2-part="Failed"]').count()).toBe(0);
      const next = await tab.waitForRequest(listRequest, { timeout: 20_000 });
      expect(new URL(next.url()).searchParams.has("group")).toBe(false);
      await tab.waitForFunction(() => !window.document.body.innerText.includes("the log store does not answer"));
      expect(await visibleCount(row)).toBe(1);
      expect(calls).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter writes the address, loads the list, and a reload shows the same entries", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/admin/observability/logs?time=last-15m");
    try {
      expect(await tab.getByRole("group", { name: "Filters" }).innerText()).toContain("Time range last 15 minutes");
      // A prior visit to this list is already in history. Editing this visit must leave it untouched.
      const visits = await tab.evaluate(() => {
        history.pushState(history.state, "", location.href);
        return history.length;
      });
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Level" }).click();
      await tab.getByRole("option", { name: "Error" }).click();
      await tab.waitForURL(/level=error/);
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => window.document.body.innerText.includes("6 of 6 entries"));
      expect(calls.at(-1)).toContain("level=error");
      const filtered = await rowTexts(tab);
      expect(new URL(tab.url()).searchParams.get("level")).toBe("error");

      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await settled(tab);
      expect(await tab.getByRole("group", { name: "Filters" }).innerText()).toContain("Level is Error");
      expect(await rowTexts(tab)).toEqual(filtered);
      expect(await tab.getByText("6 of 6 entries").isVisible()).toBe(true);

      // back returns to the list before the filter
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("level="));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("grouping by minute stays in the address; no match offers to reset", async () => {
    const { context, tab, errors } = await open(desktop, "/admin/observability/logs?time=last-15m&group=minute");
    try {
      expect(await tab.getByText("10:43", { exact: true }).first().isVisible()).toBe(true);
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      expect(new URL(tab.url()).searchParams.get("group")).toBe("minute");
      const empty = await open(desktop, "/admin/observability/logs?time=last-15m&q=nothing-here");
      try {
        expect(await empty.tab.getByText("No entries match these filters.").isVisible()).toBe(true);
        const length = await empty.tab.evaluate(() => history.length);
        const documents: string[] = [];
        empty.tab.on("request", (request) => {
          if (request.isNavigationRequest()) documents.push(request.url());
        });
        expect(await empty.tab.locator('.k2-state .k2-ill[data-name="filter"]').count()).toBe(1);
        await empty.tab.getByRole("link", { name: "Reset filters" }).press("Enter");
        await empty.tab.waitForURL((url) => !url.searchParams.has("q"));
        expect(await empty.tab.evaluate(() => history.length)).toBe(length);
        expect(documents).toEqual([]);
      } finally {
        await empty.context.close();
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the search stays in the head, rows end in their level, and an open entry keeps its copy button", async () => {
    const { context, tab, errors, calls } = await open({ width: 390, height: 844, touch: true }, "/admin/observability/logs?time=last-15m");
    try {
      // the level stands as a chip at the end of each phone row
      const first = tab
        .locator('[data-k2-part="Row"]', { hasText: "Upstream mail: Zeitüberschreitung nach 30 s" })
        .filter({ visible: true });
      expect(await first.locator('[data-k2-part="Chip"]').innerText()).toBe("Error");
      const search = tab.getByRole("searchbox", { name: "Search messages" });
      await search.tap();
      await search.fill("Greylisting");
      await tab.keyboard.press("Enter");
      await tab.waitForURL(/q=Greylisting/);
      await tab.waitForFunction(() => window.document.body.innerText.includes("3 of 3 entries"));
      expect(calls.at(-1)).toContain("q=Greylisting");
      const entry = await open({ width: 390, height: 844, touch: true }, "/admin/observability/logs?time=last-15m&entry=9001");
      try {
        expect(await entry.tab.getByRole("button", { name: "Copy", exact: true }).isVisible()).toBe(true);
        expect(entry.errors).toEqual([]);
      } finally {
        await entry.context.close();
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the screen keeps the v2 rules at 1440, 1024 and 390 px", async () => {
    const cases: [string, string, View][] = [
      ["logs-live-1440", "time=last-15m&level=error,warn&source=mail,gateway&group=minute", desktop],
      ["logs-live-1024", "time=last-15m&level=error,warn&source=mail,gateway&group=minute", { width: 1024, height: 800, touch: false }],
      ["logs-live-390", "time=last-15m&level=error,warn&source=mail,gateway&group=minute", { width: 390, height: 844, touch: true }],
      ["logs-zeitraum-vergangen-1440", "time=2026-11-24T09:30Z..2026-11-24T09:41Z&level=error,warn", desktop],
      ["logs-keine-treffer-1440", "time=last-15m&q=Zertifikat", desktop],
      ["logs-keine-treffer-390", "time=last-15m&q=Zertifikat", { width: 390, height: 844, touch: true }],
      ["logs-eintrag-1440", "time=last-15m&level=error&entry=9001", desktop],
      ["logs-eintrag-390", "time=last-15m&level=error&entry=9001", { width: 390, height: 844, touch: true }],
      ["logs-speicher-fehlt-1440", "time=last-15m", desktop],
    ];
    for (const [name, search, view] of cases) {
      const { context, tab, errors } = await open(view, `/admin/observability/logs?${search}`, {
        locale: "de",
        state: name.includes("speicher-fehlt") ? "loadfail" : "normal",
      });
      try {
        const outline = await describeV2Page(tab, "#root");
        expect(outline).not.toContain("Problems (");
        const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
        expect({ name, problems: layout.problems }).toEqual({ name, problems: [] });
        await shoot(tab, name);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    // the editors of the time range and the level, open over the list
    for (const [name, statement] of [
      ["logs-zeitraum-editor-1440", 0],
      ["logs-stufe-editor-1440", 1],
    ] as const) {
      const { context, tab, errors } = await open(desktop, "/admin/observability/logs?time=last-15m&level=error,warn", { locale: "de" });
      try {
        await tab.locator('[data-k2-part="Statement"] button.k2-stmt-b').nth(statement).click();
        await tab.locator('[data-k2-part="FilterEditor"]').waitFor();
        await settled(tab);
        await shoot(tab, name);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 180_000);
});
