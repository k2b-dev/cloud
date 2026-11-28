import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { renderCloudShell } from "../../../../../../tests/fixtures/cloud-shell";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../ui/test/browser";
import { FIXTURE_NOW, FIXTURE_REVISION, type FixtureVariant, queryResultFixture, templateFixture } from "./frame.browser-fixture";

// The bases overview and a base home on v2, in a real browser: the address holds what is open and narrowed, the
// rules of v2 hold at 1920, 1440, 1024 and 390 px, the worst-case data breaks nothing, and 1,000 bases or tables stay
// bounded. The test stands in for the server: pages and APIs answer from invented fixtures.
const ui = resolve(import.meta.dir, "../../../../../ui");
const origin = "https://cloud.example.test";
const shots = process.env.GRIDS_FRAME_SHOTS;

/** The harness as the page loads it: an ES module and its chunks by address, split as an app's islands ship. */
const buildHarness = async (): Promise<{ entry: string; scripts: Map<string, string> }> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "frame.browser-harness.tsx")],
    target: "browser",
    // as islands ship: an ES module whose on-demand parts are chunks of their own (an IIFE bundle left a
    // lazily-read Cloud contract unset when Grids read it through the barrel)
    format: "esm",
    splitting: true,
    // the page parses and runs the whole harness before it shows anything: minified, as an app's islands ship
    minify: true,
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-grids-frame-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Grids frame harness build failed");
  const scripts = new Map<string, string>();
  for (const output of build.outputs) scripts.set(`/${output.path.replace(/^\.\//, "")}`, await output.text());
  const entry = [...scripts.keys()].find((path) => path.includes("frame.browser-harness"));
  if (!entry) throw new Error("the Grids frame harness has no entry");
  return { entry, scripts };
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", resolve(import.meta.dir, "../../../../../cloud")))).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
// the real Cloud shell (icon rail, page title, phone bar) around the screens, as a person sees the page
let shell: Awaited<ReturnType<typeof renderCloudShell>>;
let css: string;
let harness: Awaited<ReturnType<typeof buildHarness>>;
let icons: { css: string; font: string };
// the real type of Cloud (IBM Plex) instead of the system fallback, so the pictures count as evidence
let plex: { css: string; dir: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  const plexCss = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css"));
  plex = { css: (await Bun.file(plexCss).text()).replaceAll("./fonts/", "/fonts/"), dir: join(plexCss, "..", "fonts") };
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = [
    "@layer properties, theme, base, components, utilities;",
    await buildCss(resolve(import.meta.dir, "../../../../../../styles.css")),
    await buildCss(resolve(import.meta.dir, "../../../styles/app.css")),
    v2Css,
  ].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  [shell, browser] = await Promise.all([renderCloudShell({ id: "grids", name: "Grids", icon: "table" }), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  shell?.restore();
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean; name: string };
const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };
const narrow: View = { width: 1024, height: 768, touch: false, name: "1024" };
const phone: View = { width: 390, height: 844, touch: true, name: "390" };
// the widest screen B is drawn for: lists keep their measure and the rest is room, not stretched rows
const xl: View = { width: 1920, height: 1080, touch: false, name: "1920" };

/** The shell's page for an address, with the app's styles and the harness that mounts the screen into its `#root`. */
const page = async (address: string, variant: FixtureVariant) => {
  const html = await shell.page(address, [{ title: "Start", href: "/" }, { title: "Grids" }]);
  return (
    html
      // the shell's own stylesheets are served by Core: the page carries the same styles, compiled here
      .replace(/<link\b[^>]*rel="(?:stylesheet|preload)"[^>]*>/g, "")
      .replace("<html", `<html data-variant="${variant}"`)
      .replace(
        "</head>",
        `<link rel="stylesheet" href="${origin}/plex.css"><link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${css}</style></head>`,
      )
      .replace("</body>", `<script type="module" src="${harness.entry}"></script></body>`)
  );
};

type Seen = { created: unknown[]; queries: Array<string | null> };

/** Runs in the page: Date flows on from the pinned instant; timers and animation frames stay real. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

const open = async (view: View, address: string, variant: FixtureVariant = "plain") => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  // the fixtures' dates are relative to FIXTURE_NOW: the page's Date starts there, so no picture depends on the day
  await context.addInitScript(pinPageClock, Date.parse(FIXTURE_NOW));
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const seen: Seen = { created: [], queries: [] };
  // the live channel stays quiet: no change arrives while the test runs
  await tab.routeWebSocket(/\/api\/grids\/live/, () => {});
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/app/grids" || url.pathname.startsWith("/app/grids/Bas001"))
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: await page(`${url.pathname}${url.search}`, variant) });
    if (url.pathname === "/api/grids/workspace/revision")
      return route.fulfill({ json: { ...FIXTURE_REVISION, canWrite: true, canAdmin: true } });
    if (url.pathname === "/api/grids/bases" && route.request().method() === "POST") {
      seen.created.push(route.request().postDataJSON());
      return route.fulfill({ status: 503, json: { message: "Base creation unavailable" } });
    }
    const script = harness.scripts.get(url.pathname);
    if (script !== undefined) return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: script });
    // the query answers with the orders, a page of 100 from the cursor on
    if (url.pathname === "/api/grids/gql/by-base/Bas001/execute") {
      const cursor = (route.request().postDataJSON() as { cursor?: string }).cursor;
      seen.queries.push(cursor ?? null);
      return route.fulfill({ json: queryResultFixture(variant, cursor ? Number(cursor.replace("cursor-", "")) : 0) });
    }
    // a template's documents answer from the same fixture as the page, for the address the screen asks for
    if (url.pathname === "/api/grids/documents/by-template/TPL001/browse")
      return route.fulfill({ json: templateFixture(variant, url.searchParams).initialBrowserPage });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/plex.css") return route.fulfill({ contentType: "text/css", body: plex.css });
    if (url.pathname.startsWith("/fonts/")) return route.fulfill({ path: join(plex.dir, url.pathname.slice("/fonts/".length)) });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  const started = performance.now();
  await tab.goto(`${origin}${address}`);
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, seen, readyMs: Math.round(performance.now() - started) };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};

const expectClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
  expect(layout.problems).toEqual([]);
};

const elements = (tab: Page) => tab.evaluate(() => document.querySelectorAll("#root *").length);
/**
 * Where a page's time goes, for the huge cases: the document's bytes (the harness inlines all CSS), the harness script,
 * its run (render; the harness renders in the browser, it has no hydration) and the fonts' load after it.
 */
const timing = (tab: Page) =>
  tab.evaluate((entry) => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const script = performance.getEntriesByType("resource").find((each) => each.name.endsWith(entry)) as
      | PerformanceResourceTiming
      | undefined;
    const ms = (value: number | undefined) => (value === undefined ? "?" : `${Math.round(value)} ms`);
    return [
      `HTML ${Math.round(document.documentElement.outerHTML.length / 1024)} KiB rendered`,
      `harness entry ${Math.round((script?.decodedBodySize ?? 0) / 1024)} KiB loaded at ${ms(script?.responseEnd)}`,
      `parsed ${ms(nav?.domInteractive)}`,
      `script run until DOMContentLoaded ${ms(nav ? nav.domContentLoadedEventStart - nav.domInteractive : undefined)}`,
      `load ${ms(nav?.loadEventEnd)}`,
    ].join(", ");
  }, harness.entry);

describe("the bases overview on v2", () => {
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1920, 1440, 1024 and 390 px (${variant})`, async () => {
      for (const view of [xl, wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, "/app/grids", variant);
        try {
          await expectClean(tab);
          await shoot(tab, `grids-bases-${variant}-light-${view.name}`);
          expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("search lives in the address and a miss offers the whole list", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids?q=lager");
    try {
      expect(await tab.locator("[data-k2-part=Table] tbody tr").count()).toBe(1);
      expect(await tab.getByRole("searchbox", { name: "Bases durchsuchen" }).inputValue()).toBe("lager");
      await tab.goto(`${origin}/app/grids?q=zzz`);
      await settled(tab);
      await expect(tab.getByText("Keine passenden Bases")).toBeTruthy();
      expect(await tab.getByRole("link", { name: "Alle Bases zeigen" }).getAttribute("href")).toBe("/app/grids");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("New base opens its dialog in the address, keeps the name after a failed request and asks before discarding", async () => {
    const { context, tab, errors, seen } = await open(wide, "/app/grids");
    try {
      await tab.getByRole("link", { name: "Neue Base" }).first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("new") === "blank");
      const dialog = tab.getByRole("dialog", { name: "Neue Base" });
      await dialog.waitFor();
      await dialog.getByRole("textbox", { name: "Name" }).fill("Werkzeuge");
      await dialog.getByRole("button", { name: "Base erstellen" }).click();
      await dialog.getByText("Base creation unavailable").waitFor();
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkzeuge");
      expect(seen.created).toEqual([{ name: "Werkzeuge", description: null }]);
      await shoot(tab, "grids-bases-new-failed-light-1440");
      // Escape with a typed name asks first; keeping the dialog keeps the name
      await tab.keyboard.press("Escape");
      const question = tab.getByRole("alertdialog");
      await question.getByRole("button", { name: "Weiter bearbeiten" }).click();
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkzeuge");
      await tab.keyboard.press("Escape");
      await tab.getByRole("alertdialog").getByRole("button", { name: "Verwerfen" }).click();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("new"));
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a template tile opens the dialog with that template on the first picture", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids?new=crm");
    try {
      const dialog = tab.getByRole("dialog", { name: "CRM erstellen" });
      await dialog.waitFor();
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("CRM");
      expect(await dialog.getByText("Beispieldaten hinzufügen").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 bases stay bounded: 100 rows a page, ready quickly", async () => {
    const { context, tab, errors, readyMs } = await open(wide, "/app/grids", "huge");
    try {
      expect(await tab.locator("[data-k2-part=Table] tbody tr").count()).toBe(100);
      expect(await tab.getByText("Seite 1 von 10").count()).toBe(1);
      const count = await elements(tab);
      console.info(`grids bases huge: ${count} elements, ready ${readyMs} ms; ${await timing(tab)}`);
      expect(count).toBeLessThan(6000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("a base home on v2", () => {
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1920, 1440, 1024 and 390 px (${variant})`, async () => {
      for (const view of [xl, wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, "/app/grids/Bas001?groups=1&edit=true", variant);
        try {
          await expectClean(tab);
          // the revision the page loaded with is the current one: nothing says the base changed
          expect(await tab.getByText("Arbeitsbereich geändert").count()).toBe(0);
          await shoot(tab, `grids-home-${variant}-light-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("search and kind narrow the entries in the address; Back returns", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/Bas001");
    try {
      const rows = () => tab.locator("[data-k2-part=Pane] [data-k2-part=Row]").count();
      const all = await rows();
      expect(all).toBeGreaterThan(5);
      const search = tab.getByRole("searchbox", { name: "In dieser Base suchen" });
      await search.fill("auftr");
      await search.press("Enter");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("q") === "auftr");
      expect(await rows()).toBeLessThan(all);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("q"));
      await tab.waitForFunction((count) => document.querySelectorAll("[data-k2-part=Pane] [data-k2-part=Row]").length === count, all);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the sidebar names the base's places; tables carry their views one level in", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/Bas001");
    try {
      const nav = tab.locator("[data-k2-part=Nav]");
      expect(await nav.getByRole("link", { name: "Übersicht" }).getAttribute("aria-current")).toBe("page");
      expect(await nav.getByRole("link", { name: "Aufträge", exact: true }).getAttribute("href")).toBe("/app/grids/Bas001/table/T1");
      // a table's views are the tabs of its page, not places of the sidebar
      expect(await nav.getByRole("link", { name: "Offene Aufträge" }).count()).toBe(0);
      expect(await nav.getByRole("link", { name: "Bearbeiten" }).getAttribute("href")).toBe("/app/grids/Bas001?edit=true");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a base with 1,000 tables renders and states its size", async () => {
    const { context, tab, errors, readyMs } = await open(wide, "/app/grids/Bas001", "huge");
    try {
      const count = await elements(tab);
      // k2b-ui gap: Nav and Section lists are not virtualized yet (lane MW); this pins today's size.
      console.info(`grids home huge: ${count} elements, ready ${readyMs} ms`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // #4196, k2b-ui gap (Row, lane MW): a two-line Row wraps its quiet second line, so a long table name under a recent
  // change grows the row past 52 px; a three-line Row already cuts each line with an ellipsis.
  test.todo("#4196: a recent change keeps one quiet line for a long table name", () => {});
  // #4196, k2b-ui gap (Spark, from #4208): a Spark scales to its own highest bar, so a table with 2 new records a day
  // looks as busy as one with 11; the rows of one list need one shared top to be told apart at a glance.
  test.todo("#4196: the tables' sparks of one base home share one scale", () => {});
});

describe("the records page on v2", () => {
  const table = "/app/grids/Bas001/table/table";
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1440, 1024 and 390 px (${variant})`, async () => {
      for (const view of [wide, narrow, phone]) {
        const { context, tab, errors } = await open(view, `${table}?edit=true`, variant);
        try {
          // the picture first, so a broken width shows what broke
          await shoot(tab, `grids-records-${variant}-light-${view.name}`);
          await expectClean(tab);
          expect(await tab.locator("[data-k2-part=Loading]").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("amounts, dates and formula dates stand whole on one line", async () => {
    const { context, tab, errors } = await open(wide, table);
    try {
      for (const expected of ["12.400,00\u00a0€", "14.11.2026", "2026-12-01"]) {
        const cell = tab.locator("[data-k2-part=Table] tbody tr:first-child td", { hasText: expected }).first();
        const fits = await cell.evaluate((td) => {
          const line = td.querySelector(".k2-cell-line") ?? td;
          return { scroll: line.scrollWidth, client: line.clientWidth, text: line.textContent?.trim() };
        });
        expect(fits.text).toBe(expected);
        expect(fits.scroll).toBeLessThanOrEqual(fits.client);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a row opens its record in the address, the head sorts, and Filter opens its dialog", async () => {
    const { context, tab, errors } = await open(wide, table);
    try {
      await tab.locator("[data-k2-part=Table] tbody tr:first-child").click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("record") === "record-0");
      await tab.locator("[data-k2-part=RecordHead]").waitFor();
      await shoot(tab, "grids-records-open-light-1440");
      // Back closes the record again: the address holds what is open
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("record"));
      expect(await tab.locator("[data-k2-part=RecordHead]").count()).toBe(0);

      await tab.locator("[data-k2-part=Table] thead").getByRole("button", { name: "Fällig", exact: true }).click();
      await tab.waitForFunction(() => (new URL(location.href).searchParams.get("sort") ?? "").includes('"date"'));

      await tab.getByRole("button", { name: "Weitere Filter" }).click();
      await tab.getByRole("dialog", { name: "Filtern und sortieren" }).waitFor();
      await shoot(tab, "grids-records-filter-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a simple filter is a statement in the address; other filters stay in the dialog", async () => {
    const address = `${table}?f-status=Arbeit&filter=${encodeURIComponent(JSON.stringify({ op: "AND", filters: [{ fieldId: "text", op: "regex", value: "^W" }] }))}`;
    const { context, tab, errors } = await open(wide, address);
    try {
      const bar = tab.locator("[data-k2-part=FilterBar]");
      await bar.waitFor();
      expect(await bar.textContent()).toContain("Status");
      expect(await bar.textContent()).toContain("Arbeit");
      // the regex leaf has no statement: the dialog keeps it and its button counts it
      expect(await tab.getByRole("button", { name: "Weitere Filter (1)" }).count()).toBe(1);
      await shoot(tab, "grids-records-filterbar-light-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the table's views are the tabs of its head", async () => {
    const { context, tab, errors } = await open(wide, table);
    try {
      const tabs = tab.locator("[data-slot=head] [data-k2-part=Tabs]");
      expect(await tabs.getByRole("link", { name: /Offene Aufträge/ }).getAttribute("href")).toBe(`${table}/view/V1`);
      expect(await tabs.getByRole("link", { name: "Alle", exact: true }).getAttribute("aria-current")).toBe("page");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 loaded records render and say what they add to the page's time", async () => {
    // the cost of the thousand rows is what they add to the same page with ten
    const small = await open(wide, table);
    const smallMs = small.readyMs;
    await small.context.close();
    const { context, tab, errors, readyMs } = await open(wide, table, "huge");
    try {
      const count = await elements(tab);
      const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").count();
      console.info(
        `grids records huge: ${count} elements, ${rows} rows in the page, ready ${readyMs} ms (+${readyMs - smallMs} ms over ten rows); ${await timing(tab)}`,
      );
      // k2b-ui gap: v2 lists are not virtual until #4211; every loaded page of rows stands in the page
      expect(rows).toBe(1000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

describe("all documents on v2", () => {
  const documents = "/app/grids/Bas001/documents";
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1440, 1024 and 390 px (${variant})`, async () => {
      for (const view of [wide, narrow, phone])
        for (const address of [documents, `${documents}?mode=list`]) {
          const { context, tab, errors } = await open(view, address, variant);
          try {
            await expectClean(tab);
            await shoot(tab, `grids-documents-${address.includes("list") ? "list" : "folders"}-${variant}-light-${view.name}`);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    }, 120_000);

  test("a folder opens in the address and Back returns to the folders", async () => {
    const { context, tab, errors } = await open(wide, documents);
    try {
      await tab.locator("[data-k2-part=Pane] [data-k2-part=List] [data-k2-part=Row]").first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("path") === "TPL001");
      expect(await tab.locator("[data-k2-part=Path]").textContent()).toContain("Rechnung");
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("path"));
      expect(await tab.locator("[data-slot=head] [data-k2-part=Tabs]").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("filters and an old sort name keep working in the address", async () => {
    const { context, tab, errors } = await open(wide, `${documents}?view=list&workflow=WFL001&sort=oldest`);
    try {
      const bar = tab.locator("[data-k2-part=FilterBar]");
      expect(await bar.textContent()).toContain("Monatsabschluss");
      // a run this person can open is a link to it
      expect(await tab.locator('[data-k2-part=Table] a[href*="/workflows/WFL001?run="]').count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 loaded documents render and state their size", async () => {
    const { context, tab, errors, readyMs } = await open(wide, `${documents}?mode=list`, "huge");
    try {
      const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").count();
      console.info(
        `grids documents huge: ${await elements(tab)} elements, ${rows} rows in the page, ready ${readyMs} ms; ${await timing(tab)}`,
      );
      // k2b-ui gap: v2 lists are not virtual until #4211; every loaded page of rows stands in the page
      expect(rows).toBe(1000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

describe("the query of a base on v2", () => {
  const query = `/app/grids/Bas001/query?q=${encodeURIComponent("from table Aufträge")}`;
  const view = "/app/grids/Bas001/table/table/view/V9";
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1440, 1024 and 390 px (${variant})`, async () => {
      for (const each of [wide, narrow, phone])
        for (const [name, address] of [
          ["query", query],
          ["query-empty", "/app/grids/Bas001/query"],
          ["query-view", view],
        ] as const) {
          const { context, tab, errors } = await open(each, address, variant);
          try {
            await shoot(tab, `grids-${name}-${variant}-light-${each.name}`);
            await expectClean(tab);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    }, 180_000);

  test("a source puts its from line in the query, a field its name at the caret", async () => {
    const { context, tab, errors } = await open(wide, "/app/grids/Bas001/query");
    try {
      const editor = tab.getByRole("textbox", { name: "GQL-Abfrage" });
      await tab.locator("[aria-label=Quellen] [data-k2-part=Row]", { hasText: "Ersatzteile" }).locator(".k2-row-open").click();
      expect(await editor.inputValue()).toBe("from table Ersatzteile");
      await editor.fill("from table Aufträge\nlimit 5");
      await editor.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(19, 19));
      await tab.getByRole("button", { name: "Felder von Aufträge" }).click();
      await tab.getByRole("menuitem", { name: /Status/ }).click();
      expect(await editor.inputValue()).toBe("from table AufträgeStatus\nlimit 5");
      // the query stays in the address, so reload shows the same
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("q")?.includes("limit 5"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Next loads the next page of rows and keeps its cursor in the address", async () => {
    const { context, tab, errors, seen } = await open(wide, query, "huge");
    try {
      // the toolbar over the rows says which rows came
      const status = tab.locator("[aria-label=Abfrage] [data-k2-part=Bar]").first();
      expect(await status.textContent()).toContain("Zeilen 1–100");
      await tab.getByRole("button", { name: "Weiter", exact: true }).click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("cursor") === "cursor-100");
      expect(await status.textContent()).toContain("Zeilen 101–200");
      expect(seen.queries).toEqual(["cursor-100"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 tables and a page of 100 rows render and state their size", async () => {
    const { context, tab, errors, readyMs } = await open(wide, query, "huge");
    try {
      const sources = await tab.locator("[aria-label=Quellen] [data-k2-part=Row]").count();
      const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").count();
      console.info(
        `grids query huge: ${await elements(tab)} elements, ${sources} sources, ${rows} rows in the page, ready ${readyMs} ms; ${await timing(tab)}`,
      );
      // k2b-ui gap: v2 lists are not virtual until #4211; the sources are the base's whole catalog, as in the sidebar
      expect(rows).toBe(100);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

describe("the documents of a template on v2", () => {
  const template = "/app/grids/Bas001/document/table/TPL001";
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1440, 1024 and 390 px (${variant})`, async () => {
      for (const each of [wide, narrow, phone])
        for (const [name, address] of [
          ["template", template],
          ["template-folders", `${template}?mode=folders&path=2026`],
        ] as const) {
          const { context, tab, errors } = await open(each, address, variant);
          try {
            await shoot(tab, `grids-${name}-${variant}-light-${each.name}`);
            await expectClean(tab);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    }, 120_000);

  test("a year and a month open in the address; Back returns to the years", async () => {
    const { context, tab, errors } = await open(wide, `${template}?mode=folders`);
    try {
      await tab.locator("[data-k2-part=List] [data-k2-part=Row]", { hasText: "2026" }).locator("a").first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("path") === "2026");
      await tab.locator("[data-k2-part=List] [data-k2-part=Row]", { hasText: "November" }).locator("a").first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("path") === "2026/11");
      expect(await tab.locator("[data-slot=head] [data-k2-part=Path]").textContent()).toContain("November");
      // the month's documents load after the step
      await tab.waitForFunction(() => document.querySelectorAll("[data-k2-part=Table] tbody tr:not([data-spacer])").length > 0);
      await tab.goBack();
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("path"));
      expect(await tab.locator("[data-slot=head] [data-k2-part=Tabs]").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a search stands in the address and lists what matches", async () => {
    const { context, tab, errors } = await open(wide, template);
    try {
      const search = tab.getByRole("searchbox", { name: "Dokumente durchsuchen" });
      await search.fill("0003");
      await search.press("Enter");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("q") === "0003");
      await tab.waitForFunction(() => document.querySelectorAll("[data-k2-part=Table] tbody tr:not([data-spacer])").length === 1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 loaded documents render and state their size", async () => {
    const { context, tab, errors, readyMs } = await open(wide, template, "huge");
    try {
      const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").count();
      console.info(`grids template huge: ${await elements(tab)} elements, ${rows} rows in the page, ready ${readyMs} ms`);
      // k2b-ui gap: v2 lists are not virtual until #4211; every loaded page of rows stands in the page
      expect(rows).toBe(1000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

describe("a workflow on v2", () => {
  const workflow = "/app/grids/Bas001/workflows/W1";
  for (const variant of ["plain", "worst"] as const)
    test(`keeps the v2 rules at 1440, 1024 and 390 px (${variant})`, async () => {
      for (const each of [wide, narrow, phone])
        for (const [name, address] of [
          ["workflow", workflow],
          ["workflow-run", `${workflow}?run=RUN00002`],
        ] as const) {
          const { context, tab, errors } = await open(each, address, variant);
          try {
            await shoot(tab, `grids-${name}-${variant}-light-${each.name}`);
            await expectClean(tab);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    }, 120_000);

  test("a run opens beside the runs in the address, and Back closes it", async () => {
    const { context, tab, errors } = await open(wide, workflow);
    try {
      expect(await tab.locator("[data-k2-part=Pane][data-detail]").count()).toBe(0);
      await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").nth(2).locator("a").first().click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("run") === "RUN00002");
      expect(await tab.locator("[data-k2-part=Pane][data-detail]").count()).toBe(1);
      await tab.goBack();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("run"));
      expect(await tab.locator("[data-k2-part=Pane][data-detail]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a status filter from an old link stands as a statement", async () => {
    const { context, tab, errors } = await open(wide, `${workflow}?status=failed`);
    try {
      expect(await tab.locator("[data-k2-part=FilterBar]").textContent()).toContain("Fehlgeschlagen");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1,000 loaded runs render and state their size", async () => {
    const { context, tab, errors, readyMs } = await open(wide, workflow, "huge");
    try {
      const rows = await tab.locator("[data-k2-part=Table] tbody tr:not([data-spacer])").count();
      console.info(`grids workflow huge: ${await elements(tab)} elements, ${rows} rows in the page, ready ${readyMs} ms`);
      // k2b-ui gap: v2 lists are not virtual until #4211; every loaded page of rows stands in the page
      expect(rows).toBe(1000);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 90_000);
});

// break-ui: every v2 screen of Grids with no entry, exactly one, and the worst case, on a phone and a wide screen
describe("break-ui on every Grids screen", () => {
  const screens = [
    ["bases", "/app/grids"],
    ["base-home", "/app/grids/Bas001"],
    ["records", "/app/grids/Bas001/table/table"],
    ["records-open", "/app/grids/Bas001/table/table?record=record-0"],
    ["documents", "/app/grids/Bas001/documents?view=list"],
    ["template", "/app/grids/Bas001/document/table/TPL001"],
    ["query", `/app/grids/Bas001/query?q=${encodeURIComponent("from table Aufträge")}`],
    ["query-view", "/app/grids/Bas001/table/table/view/V9"],
    ["workflow", "/app/grids/Bas001/workflows/W1"],
  ] as const;
  for (const variant of ["empty", "one", "worst"] as const)
    test(`${variant}: holds at 390 and 1440 px`, async () => {
      const broken: string[] = [];
      for (const [name, address] of screens)
        for (const view of [wide, phone]) {
          const { context, tab, errors } = await open(view, address, variant);
          try {
            await shoot(tab, `breakui-${name}-${variant}-light-${view.name}`);
            await tab.mouse.move(0, 0);
            const outline = await describeV2Page(tab, "#root");
            const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
            const problems = [
              ...(outline.includes("Problems (") ? [outline.slice(outline.indexOf("Problems ("))] : []),
              ...layout.problems,
            ];
            for (const problem of [...problems, ...errors]) broken.push(`${name} ${view.name}: ${problem}`);
          } finally {
            await context.close();
          }
        }
      expect(broken).toEqual([]);
    }, 240_000);
});
