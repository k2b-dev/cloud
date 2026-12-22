import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../ui/test/browser";
import { fixtureList, fixtureMinutes } from "./runs-fixture-data";

// An operator narrows the runs list, the address keeps the state, and a reload shows the same runs. The test answers the
// runs API from invented runs; the screen renders the address as the page does.
const ui = resolve(import.meta.dir, "../../../../../ui");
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
let icons: { css: string; font: string };
let fonts: string;
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  // the page's fonts as Cloud serves them (Onest), the Latin faces inlined so the page needs no more files
  const plexUrl = import.meta.resolve("@k2b/ui/fonts/onest.css");
  fonts = (await Bun.file(fileURLToPath(plexUrl)).text()).replace(/@font-face\{[^}]*\}/g, (face) =>
    face.includes("url(") && !face.includes("-latin-") ? "" : face,
  );
  for (const match of new Set(fonts.match(/\.\/[^)"'?]+\.woff2(?:\?[^)"']*)?/g) ?? [])) {
    const file = fileURLToPath(new URL(match.replace(/\?.*$/, ""), plexUrl));
    fonts = fonts.replaceAll(match, `data:font/woff2;base64,${Buffer.from(await Bun.file(file).arrayBuffer()).toString("base64")}`);
  }
  const styles = [resolve(import.meta.dir, "../../../styles/app.css"), resolve(import.meta.dir, "../../../../../../styles.css")];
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
    const data = state === "worst" || state === "huge" ? state : "normal";
    const page = Number(url.searchParams.get("page") ?? 1);
    return url.pathname.replace(/\/$/, "").endsWith("/minutes")
      ? { minutes: fixtureMinutes(page, data) }
      : fixtureList(url.search.slice(1), page, data);
  })(),
});

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };

/** How the list API answers one call: `delay` holds the answer back, `status` fails it. */
type Answer = { delay?: number; status?: number; until?: Promise<void>; empty?: boolean };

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
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (/^\/api\/gateway\/runs(\/minutes)?\/?$/.test(url.pathname)) {
      calls.push(url.search);
      times.push(performance.now());
      const how = options.answer?.(calls.length) ?? {};
      if (how.until) await how.until;
      if (how.delay) await new Promise((done) => setTimeout(done, how.delay));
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
const rowTexts = (tab: Page) =>
  tab.locator('.gw-rn-tbl tbody tr:not(.gw-rn-grp), [data-k2-part="Table"] tbody tr, [data-k2-part="Table"] [role="row"]').allInnerTexts();
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("the runs list on v2", () => {
  test("failed server reads keep their failure until the operator retries", async () => {
    for (const address of ["/admin/observability/runs", "/admin/observability/runs?tab=minutes"]) {
      const { context, tab, errors, calls } = await open(desktop, address, { state: "storefailed", answer: () => ({ delay: 500 }) });
      try {
        expect(calls).toEqual([]);
        const minutes = address.includes("tab=minutes");
        const failure = tab.locator(minutes ? '[data-k2-part="Failed"]' : '[data-k2-part="Notice"][data-tone="bad"]');
        await failure.waitFor({ state: "visible" });
        const strip = await failure.elementHandle();
        const height = (await failure.boundingBox())!.height;
        const row = minutes ? null : await tab.locator(".gw-rn-tbl tbody tr:not(.gw-rn-grp)").first().elementHandle();
        const requested = tab.waitForRequest((request) => new URL(request.url()).pathname.startsWith("/api/gateway/runs"));
        await tab.getByRole("button", { name: "Retry" }).click();
        await requested;
        expect(await tab.locator('[data-k2-part="Empty"]').count()).toBe(0);
        expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
        // settled: the deliberately held retry must preserve the strip height before its response.
        expect((await failure.boundingBox())!.height).toBe(height);
        if (row) expect(await row.evaluate((element) => element.isConnected)).toBe(true);
        await failure.waitFor({ state: "detached" });
        expect(calls).toHaveLength(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("run and minute pagers stay mounted and disabled during a later read", async () => {
    for (const address of ["/admin/observability/runs?kind=job", "/admin/observability/runs?tab=minutes"]) {
      const held = Promise.withResolvers<void>();
      const { context, tab } = await open(desktop, address, { state: "huge", answer: () => ({ until: held.promise }) });
      try {
        const pager = tab.getByText(address.includes("tab=minutes") ? "Page 1 of 3" : "Page 1 of 10", { exact: true });
        const original = await pager.elementHandle();
        const search = tab.getByRole("searchbox", { name: "Search runs" });
        await search.fill("Postfach");
        const requested = tab.waitForRequest(listRequest);
        await search.press("Enter");
        await requested;
        expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
        await pager.waitFor({ state: "visible" });
        const next = tab.getByText("Next", { exact: true });
        const disabled = () => next.evaluate((element) => element.closest("a, button")?.getAttribute("aria-disabled"));
        expect(await disabled()).toBe("true");
        held.resolve();
        await tab.waitForFunction(() => !window.document.querySelector('[aria-busy="true"]'));
        expect(await disabled()).toBeNull();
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
          const row = minutes
            ? '[data-k2-part="Table"] tbody tr, .k2-table-phone [data-k2-part="Row"]'
            : ".gw-rn-tbl tbody tr, .gw-rn-rows > li";
          const count = await visibleCount(tab.locator(row));
          const geometry = () =>
            tab.evaluate(
              ({ minutes, phone }) => {
                const table = window.document.querySelector(minutes ? '[data-k2-part="Table"]' : ".gw-rn-tbl")!;
                const boxes = (elements: Element[]) =>
                  elements.map((element) => {
                    const { x, width, height } = element.getBoundingClientRect();
                    return { x, width, height };
                  });
                const phoneRows = [...window.document.querySelectorAll(minutes ? ".k2-table-phone .k2-row" : ".gw-rn-rows > li")];
                const first = phoneRows.find((row) => row.querySelector(minutes ? ".k2-row-l1" : ".gw-mark"));
                const lead = first?.querySelector(minutes ? ".k2-row-l1" : ".gw-mark");
                const leadBox = lead?.getBoundingClientRect();
                return phone
                  ? {
                      heights: phoneRows.map((element) => element.getBoundingClientRect().height),
                      // Minutes lead with text: its starting edge stays; time gives way to a blank line of variable length.
                      lead: minutes ? (leadBox ? [{ x: leadBox.x, height: leadBox.height }] : []) : lead ? boxes([lead]) : [],
                      statusRight: minutes ? undefined : first?.querySelector(".gw-state")?.getBoundingClientRect().right,
                    }
                  : {
                      heads: boxes([...table.querySelectorAll("thead th")]),
                      align: [...table.querySelectorAll("thead th")].map((element) => getComputedStyle(element).textAlign),
                      tint: getComputedStyle(table.querySelector("thead th")!).backgroundColor,
                      heights: [...table.querySelectorAll("tbody tr")].map((element) => element.getBoundingClientRect().height),
                    };
              },
              { minutes, phone: view !== desktop },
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
          const placeholder = minutes
            ? view === desktop
              ? '[data-k2-part="Table"] tr[data-loading]'
              : '.k2-table-phone [data-k2-part="Loading"] .k2-row'
            : ".gw-rn-tbl tr[data-loading], .gw-rn-rows > li[data-loading]";
          expect(await visibleCount(tab.locator(placeholder))).toBe(count);
          await settled(tab);
          expect(await summary()).toEqual(before);
          expect(await geometry()).toEqual(shape);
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
          expect(await visibleCount(tab.locator(placeholder))).toBe(count);
          expect(await geometry()).toEqual(shape);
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
        const { context, tab, errors, calls } = await open(view, address, {
          answer: (call) => ({ delay: 1_000, ...(call === 1 ? { status: 503 } : {}) }),
        });
        try {
          const row = tab
            .locator(
              address.includes("tab=minutes")
                ? '[data-k2-part="Table"] tbody tr, .k2-table-phone [data-k2-part="Row"]'
                : ".gw-rn-tbl tbody tr:not(.gw-rn-grp), .gw-rn-rows > li:not(.gw-rn-rgrp)",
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
          expect(await strip!.evaluate((element) => element.isConnected)).toBe(true);
          // settled: the deliberately held retry must preserve the strip height before its response.
          expect((await failure.boundingBox())!.height).toBe(height);
          expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
          expect(await tab.locator('tr[data-loading], [data-k2-part="Loading"]').count()).toBe(0);
          await failure.waitFor({ state: "detached" });
          expect(calls).toHaveLength(2);
          expect(calls[0]).toBe(calls[1]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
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
      const shown = await rowTexts(tab);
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
          .locator(".gw-rn-tbl")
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
      await tab.getByText("Seite 1 von 3").waitFor({ state: "visible" });
      await tab.getByRole("link", { name: "Weiter" }).click();
      await tab.waitForURL(/page=2/);
      await tab.waitForSelector('body[data-ready="true"]');
      await tab.getByText("Seite 2 von 3").waitFor({ state: "visible" });
      expect(new URL(tab.url()).searchParams.get("tab")).toBe("minutes");
      const searchbox = tab.getByRole("searchbox", { name: "Läufe durchsuchen" });
      await searchbox.fill("Postfach");
      await searchbox.press("Enter");
      await tab.waitForURL(/q=Postfach/);
      await tab.waitForFunction(
        () => window.document.body.innerText.includes("Seite 1 von 3") || !window.document.body.innerText.includes("Seite 2"),
      );
      const url = new URL(tab.url());
      expect([url.searchParams.get("tab"), url.searchParams.get("page")]).toEqual(["minutes", null]);
      expect(calls.some((call) => new URLSearchParams(call).get("q") === "Postfach")).toBe(true);

      // Back restores page 2 as it was: the address keeps it, the list loads it, and no history entry is rewritten
      const before = calls.length;
      await tab.goBack();
      await tab.waitForURL((address) => !address.search.includes("q="));
      await tab.waitForFunction(() => window.document.body.innerText.includes("Seite 2 von 3"));
      expect(new URL(tab.url()).searchParams.get("page")).toBe("2");
      for (let waited = 0; calls.length === before && waited < 5000; waited += 50) await new Promise((done) => setTimeout(done, 50));
      expect(calls.slice(before).map((call) => new URLSearchParams(call).get("page"))).toContain("2");
      await tab.goForward();
      await tab.waitForURL(/q=Postfach/);
      await tab.goBack();
      await tab.waitForURL(/page=2/);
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
          await shoot(other.tab, `runs-worst-${name}-${view.width}`);
          expect(other.errors).toEqual([]);
        } finally {
          await other.context.close();
        }
      }
    }
  }, 120_000);

  test("1,000 job runs: the page holds one page of 100 rows, pages through all, and is ready fast", async () => {
    const started = performance.now();
    const { context, tab, errors } = await open(desktop, "/admin/observability/runs?kind=job", { locale: "de", state: "huge" });
    try {
      const ready = performance.now() - started;
      await tab.getByText("100 von 1.000 Läufen").waitFor({ state: "visible" });
      await tab.getByText("Seite 1 von 10").waitFor({ state: "visible" });
      expect(await tab.locator('[data-k2-part="Table"] tbody tr').count()).toBeLessThanOrEqual(101);
      expect(await tab.locator("#root *").count()).toBeLessThan(6000);
      // from a fresh browser context to a settled page, including the harness's own setup
      expect(ready).toBeLessThan(4500);
      await shoot(tab, "runs-huge-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
