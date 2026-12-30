import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { launchBrowser, launchHookMs, pageErrors, pressAcrossRebuild, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { cloudShellSheets } from "../../../../../../../scripts/fixtures/cloud-shell-sheets";
import { NAV_BASES, NAV_DELETING_BASES, type PulseSource, SOURCE_HOURS_MAX_SOURCES } from "../../contracts";
import type { AdminBaseRow } from "../../store/admin-contracts";
import { fixtureAdminBases, fixtureTargets } from "../admin/admin-fixtures";
import { SOURCES_PAGE } from "../workspace/source-page";
import { sqlTestLimits, sqlTestResult } from "../workspace/sql-test-fixtures";
import {
  FIXTURE_NOW,
  figuresOf,
  fixtureAlertsFor,
  fixtureApiKeys,
  fixtureBase,
  fixtureBases,
  fixtureDeletingBases,
  fixtureHistoryFor,
  fixtureMinutesFor,
  fixtureScrapesFor,
  fixtureSources,
  sourcesForVariant,
} from "./fixtures";
import { type Crumb, renderPulseShell } from "./pulse-shell.browser-fixture";

// The main paths of Pulse on v2 in Chromium (WebKit through the shared launcher): start with a first base, follow and
// resume a deletion, open, add, edit and remove a source, run SQL, revisit a recent run, save settings, plus the layout rules at 1440 and
// 390 px and the worst-case and 1,000-row states. The harness renders each page from its address; this test
// answers the APIs with invented data.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type BrowserContext = Awaited<ReturnType<Browser["newContext"]>>;
type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;
type Route = Parameters<Extract<Parameters<Page["route"]>[1], (...args: never[]) => unknown>>[0];

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
let origin: string;
let assets: ReturnType<typeof Bun.serve> | undefined;
const shots = process.env.CLOUD_PULSE_V2_SHOTS;
const baseId = fixtureBases[0]!.id;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "PulseScreens.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    // Match the browser build served by Cloud, including for the cold-start budget.
    conditions: ["browser", "production"],
    minify: true,
    plugins: [
      {
        name: "solid-pulse-screens-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Pulse screens harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
// Pictures show the screen inside the real Cloud shell; the tests without pictures keep the bare page.
let shell: Awaited<ReturnType<typeof renderPulseShell>> | undefined;
beforeAll(async () => {
  if (shots) shell = await renderPulseShell();
  const harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  const icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
  // The actual shell already includes v2 in global.css. Use the same two sheets in the bare page.
  const sheets = await cloudShellSheets({ id: "pulse", css: resolve(import.meta.dir, "../../styles/app.css") }, ui);
  // Send the real CSS, scripts and fonts over HTTP. Serializing megabytes through Playwright's
  // control channel on each navigation would count the test driver's overhead against the start budget.
  assets = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      const sheet = sheets[pathname];
      if (sheet !== undefined) return new Response(sheet, { headers: { "Content-Type": "text/css" } });
      if (pathname === "/harness.js") return new Response(harness, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      if (pathname === "/tabler-icons.css") return new Response(icons.css, { headers: { "Content-Type": "text/css" } });
      if (pathname === "/tabler-icons.woff2") return new Response(Bun.file(icons.font));
      if (pathname === "/branding/logo") return new Response(Bun.file(resolve(ui, "../cloud/public/logo.svg")));
      if (pathname === "/ui/onest.css" || /^\/ui\/fonts\/onest-[\w-]+\.woff2$/.test(pathname))
        return new Response(Bun.file(resolve(ui, "dist", pathname.slice(4))));
      return new Response(null, { status: 404 });
    },
  });
  origin = `http://127.0.0.1:${assets.port}`;
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  assets?.stop(true);
  shell?.restore();
  await browser?.close();
});

const head = () => `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/tabler-icons.css">`;
/** The title each Pulse page gives its layout: Start, Pulse, then the open base and "Einstellungen" where they apply. */
const pageTitle = (address: string): Crumb[] => {
  const [, app, , id, view] = new URL(address, origin).pathname.split("/");
  const crumbs: Crumb[] = [
    { title: "Start", href: "/" },
    { title: "Pulse", href: "/app/pulse" },
  ];
  if (app === "admin") return [{ title: "Verwaltung", href: "/admin" }, { title: "Pulse" }];
  const base = [...fixtureBases, ...fixtureDeletingBases].find((entry) => entry.id === id);
  // the start before the first base names only Pulse, as its page does
  if (!base) return id ? crumbs : [crumbs[0]!, { title: "Pulse" }];
  crumbs.push({ title: base.name, href: `/app/pulse/${base.id}` });
  return view === "settings" ? [...crumbs, { title: "Einstellungen" }] : crumbs;
};
const page = async (variant: string, address: string, lang: Lang) => {
  if (shell)
    return (await shell.page(address, pageTitle(address)))
      .replace("<html", `<html data-variant="${variant}"`)
      .replace('lang="de"', `lang="${lang}"`)
      .replace("</head>", `${head()}</head>`)
      .replace("</body>", '<script src="/harness.js"></script></body>');
  return (
    `<!doctype html><html lang="${lang}" class="light" data-variant="${variant}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">${head()}` +
    `<style>@layer properties, theme, base, components, utilities;</style>` +
    `<link rel="stylesheet" href="/public/pulse/app.css"><link rel="stylesheet" href="/public/global.css">` +
    `<style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
    `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`
  );
};

/** Pins only Date in the page, flowing from the fixture instant; timers and frames stay real. */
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

type Lang = "de" | "en";
type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 768, touch: true };
const phone: View = { width: 390, height: 844, touch: true };
// large screens are a target of their own: the brief plans their room, the layout rules hold there too
const wide: View = { width: 1920, height: 1080, touch: false };

type Call = { method: string; path: string; body: unknown; query?: URLSearchParams };
/** The Pulse API as the server answers it for the invented base; `override` answers one call differently. */
const answer = async (
  route: Route,
  calls: Call[],
  override?: (call: Call) => { status: number; json?: unknown } | "no answer" | undefined,
) => {
  const request = route.request();
  const url = new URL(request.url());
  const call: Call = {
    method: request.method(),
    path: url.pathname,
    body: request.postData() ? JSON.parse(request.postData()!) : null,
    // only a request with a query string carries it, so writes compare as before
    ...(url.search ? { query: url.searchParams } : {}),
  };
  calls.push(call);
  const special = override?.(call);
  if (special === "no answer") return route.abort("connectionreset");
  if (special) return route.fulfill({ status: special.status, json: special.json ?? {} });
  const base = `/api/pulse/bases/${baseId}`;
  if (call.method === "POST" && call.path === "/api/pulse/bases")
    return route.fulfill({
      status: 201,
      json: fixtureBase({ id: "z9Yx8Wv7", name: String((call.body as { name?: string })?.name ?? "") }),
    });
  if (call.path === "/api/pulse/bases") return route.fulfill({ json: fixtureBases });
  // a failed deletion runs again
  if (call.method === "POST" && call.path === "/api/pulse/bases/g6Ts3vL8/retry")
    return route.fulfill({ json: { ...fixtureDeletingBases[1]!, store: { ...fixtureDeletingBases[1]!.store, state: "deleting" } } });
  if (call.path === base && call.method === "GET")
    return route.fulfill({ json: { ...fixtureBases[0], outage: { unavailable: false, since: null } } });
  if (call.path === base && call.method === "PATCH") return route.fulfill({ json: { ...fixtureBases[0], ...(call.body as object) } });
  if (call.path === `${base}/sources/figures`) return route.fulfill({ json: figuresOf(allSources(), serverNow) });
  // the list endpoint as the server answers it: searched by name, one page from the offset
  if (call.path === `${base}/sources` && call.method === "GET") {
    const words = url.searchParams.get("q")?.toLowerCase() ?? "";
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? 500);
    const matching = allSources().filter((source) => source.name.toLowerCase().includes(words));
    return route.fulfill({ json: matching.slice(offset, offset + limit) });
  }
  if (call.path === `${base}/sources` && call.method === "POST")
    return route.fulfill({
      status: 201,
      json: { ...fixtureSources[0], id: "s9Zz8Yy7", name: String((call.body as { name?: string })?.name ?? "") },
    });
  if (call.path.endsWith("/scrape")) return route.fulfill({ json: { metrics: 12, events: 0, states: 0 } });
  if (call.path.endsWith("/scrapes")) return route.fulfill({ json: fixtureScrapesFor(call.path.split("/").at(-2) ?? "") });
  if (call.path.endsWith("/minutes")) return route.fulfill({ json: fixtureMinutesFor(call.path.split("/").at(-2) ?? "") });
  if (call.path.endsWith("/alerts")) return route.fulfill({ json: fixtureAlertsFor(call.path.split("/").at(-2) ?? "") });
  if (call.path.endsWith("/history")) return route.fulfill({ json: fixtureHistoryFor(call.path.split("/").at(-2) ?? "") });
  if (call.path.endsWith("/api-keys")) return route.fulfill({ json: call.path.includes("s4Cc5Dd6") ? fixtureApiKeys : [] });
  if (call.path.startsWith(`${base}/sources/`) && call.method === "PATCH")
    return route.fulfill({
      json: { ...fixtureSources.find((source) => call.path.endsWith(source.id)), ...(call.body as object), revision: 2 },
    });
  if (call.path.startsWith(`${base}/sources/`) && call.method === "DELETE") return route.fulfill({ status: 204, body: "" });
  if (call.path === "/api/pulse/admin/orphans")
    return route.fulfill({ json: { items: [{ database: "pulse_base_k3m8q2" }], nextCursor: null } });
  if (call.path === `${base}/sql/limits`) return route.fulfill({ json: sqlTestLimits });
  // a query on CPU answers with a day of hourly values, as a real run would
  if (call.path === `${base}/sql` && call.method === "POST" && String((call.body as { sql?: string })?.sql).includes("cpu"))
    return route.fulfill({
      json: {
        ...sqlTestResult,
        columns: [
          { name: "time", type: "DateTime('UTC')" },
          { name: "cpu", type: "Float64" },
        ],
        rows: Array.from({ length: 24 }, (_, hour) => [
          `2026-11-24 ${String(hour).padStart(2, "0")}:00:00`,
          Math.round((38 + 22 * Math.sin(hour / 3.8) + (hour % 5) * 3) * 10) / 10,
        ]),
        rowCount: 24,
      },
    });
  if (call.path === `${base}/sql` && call.method === "POST")
    return route.fulfill({
      json: {
        ...sqlTestResult,
        columns: [
          { name: "time", type: "DateTime('UTC')" },
          { name: "events", type: "UInt64" },
        ],
        rows: [
          ["2026-11-25 07:00:00", 12],
          ["2026-11-25 08:00:00", 30],
          ["2026-11-25 09:00:00", 21],
        ],
        rowCount: 3,
      },
    });
  return route.fulfill({ status: 404, json: { message: "Not found" } });
};

/** The sources the API answers with: the page's variant decides, as the harness does for the first picture. */
let variant = "normal";
/** The server's time the figures answer with; a test moves it on to see what a later refresh shows. */
let serverNow = FIXTURE_NOW;
const allSources = () => sourcesForVariant(variant);
const open = async (
  view: View,
  address: string,
  options: { variant?: string; lang?: Lang; override?: Parameters<typeof answer>[2]; clock?: boolean } = {},
) => {
  variant = options.variant ?? "normal";
  serverNow = FIXTURE_NOW;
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
  const calls: Call[] = [];
  // a test that moves the clock itself installs one; it flows like the pinned one and `runFor` jumps ahead
  if (options.clock) await context.clock.install({ time: Date.parse(FIXTURE_NOW) });
  else await context.addInitScript(pinPageClock, Date.parse(FIXTURE_NOW));
  await tab.route(`${origin}/{app,admin,api}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) return answer(route, calls, options.override);
    // The shell's own scripts are not part of these pictures.
    if (/\.[a-z0-9]+$/.test(url.pathname)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: await page(options.variant ?? "normal", `${url.pathname}${url.search}`, options.lang ?? "de"),
    });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  const ready = Number(await tab.locator("body").getAttribute("data-ready-at"));
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, calls, ready };
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};
const writes = (calls: Call[]) => calls.filter((call) => call.method !== "GET");
/** Opens "New source" from the open base. */
const newSource = async (tab: Page, lang: Lang = "de") => {
  const name = { de: "Neue Quelle", en: "New source" }[lang];
  await tab.getByRole("button", { name }).filter({ visible: true }).first().click();
  const dialog = tab.getByRole("dialog", { name: new RegExp(`^${name} in `) });
  await dialog.waitFor({ state: "visible" });
  await settled(tab);
  return dialog;
};
/** Chooses a value in the select with this label. */
const choose = async (dialog: ReturnType<Page["getByRole"]>, label: string, option: string) => {
  await dialog.getByRole("combobox", { name: label }).click();
  await dialog.page().getByRole("option", { name: option, exact: true }).click();
};

describe("Pulse on v2", () => {
  const scrollToEnd = (tab: Page) =>
    tab
      .locator("[data-virtual-index]:visible")
      .first()
      .evaluate((el) => {
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          if (parent.scrollHeight > parent.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
            parent.scrollTop = parent.scrollHeight;
            return;
          }
        }
        throw new Error("Missing scroll container");
      });

  test("source continuation links to the server page near the end of a large batch", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}?q=Quelle&offset=30`, { variant: "huge" });
    try {
      await scrollToEnd(tab);
      await tab.getByText("Quelle 62", { exact: true }).filter({ visible: true }).first().waitFor();
      await scrollToEnd(tab);
      const link = tab.getByRole("link", { name: /Quelle 160/ }).first();
      await link.waitFor();
      const url = new URL((await link.getAttribute("href"))!, origin);
      expect(url.searchParams.get("q")).toBe("Quelle");
      expect(url.searchParams.get("offset")).toBe("150");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("source continuation removes the old base as soon as access ends", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}`, {
      variant: "huge",
      override: (call) => (call.path.endsWith("/sources") && call.query?.get("offset") === "30" ? { status: 403 } : undefined),
    });
    try {
      await tab.route(`${origin}/app/pulse`, (route) => route.fulfill({ status: 204 }));
      const leaving = tab.waitForRequest(`${origin}/app/pulse`);
      await scrollToEnd(tab);
      await leaving;
      await tab.getByText("Kein Zugriff", { exact: true }).waitFor();
      expect(await tab.getByRole("link", { name: "Pulse" }).getAttribute("href")).toBe("/app/pulse");
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, phone]) {
    test(`source continuation at ${view.width} px keeps search, retry, deep links and the first page`, async () => {
      const address = `/app/pulse/${baseId}?q=Quelle&offset=${SOURCES_PAGE}`;
      const offset = String(SOURCES_PAGE * 2);
      let tries = 0;
      const { context, tab, errors, calls } = await open(view, address, {
        variant: "huge",
        override: (call) => {
          if (call.path.endsWith("/sources") && call.query?.get("offset") === offset && ++tries === 1) return { status: 503 };
        },
      });
      try {
        const table = tab.locator("[data-virtual-index]:visible");
        expect(await tab.getByRole("link", { name: "Nächste Seite" }).count()).toBe(0);
        const first = `Quelle ${SOURCES_PAGE + 1}`;
        await table.getByText(first, { exact: true }).first().waitFor();
        await scrollToEnd(tab);
        await tab.getByRole("button", { name: "Erneut versuchen" }).click();
        const name = `Quelle ${2 * SOURCES_PAGE + 2}`;
        const next = table.getByText(name, { exact: true }).first();
        await next.waitFor();
        expect(await table.count()).toBeLessThan(2 * SOURCES_PAGE);
        expect(tries).toBe(2);
        expect(calls.find((call) => call.query?.get("offset") === offset)?.query?.get("limit")).toBe(String(SOURCE_HOURS_MAX_SOURCES));
        expect(calls.filter((call) => call.path.endsWith("/sources")).every((call) => call.query?.get("q") === "Quelle")).toBe(true);
        expect(tab.url()).toBe(origin + address);
        await tab
          .getByRole("link", { name: new RegExp(name) })
          .first()
          .click();
        await tab.waitForURL(
          (url) =>
            url.pathname.includes("/sources/") && url.searchParams.get("offset") === offset && url.searchParams.get("q") === "Quelle",
        );
        await tab.waitForSelector('body[data-ready="true"]');
        await tab.goBack();
        await tab.waitForURL(origin + address);
        await next.waitFor();
        await tab.getByRole("link", { name: "Vom Anfang anzeigen" }).click();
        await tab.waitForURL(`${origin}/app/pulse/${baseId}?q=Quelle`);
        await table.getByText("Quelle 1", { exact: true }).first().waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`SQL result window at ${view.width} px reaches the last row without another run`, async () => {
      const rows = Array.from({ length: 250 }, (_, index) => [41000 + index]);
      const { context, tab, errors, calls } = await open(view, `/app/pulse/${baseId}/sql?sql=SELECT%201`, {
        override: (call) =>
          call.path.endsWith("/sql") && call.method === "POST"
            ? { status: 200, json: { ...sqlTestResult, rows, rowCount: rows.length, truncated: true } }
            : undefined,
      });
      try {
        await tab.getByRole("button", { name: "Ausführen" }).click();
        await tab.getByText("41000", { exact: true }).filter({ visible: true }).first().waitFor();
        expect(await tab.getByRole("button", { name: "100 weitere Zeilen zeigen" }).count()).toBe(0);
        await scrollToEnd(tab);
        await tab.getByText("41249", { exact: true }).filter({ visible: true }).first().waitFor();
        await tab.getByText(/Die Ergebnisgrenze wurde erreicht/).waitFor();
        expect(await tab.locator("[data-virtual-index]").count()).toBeLessThan(100);
        expect(writes(calls).filter((call) => call.path.endsWith("/sql"))).toHaveLength(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("the sources search asks the server, keeps the words in the address and the figures cover all sources", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      await tab.getByRole("searchbox", { name: "Quellen durchsuchen…" }).fill("drucker");
      await tab.waitForFunction(() => location.search === "?q=drucker");
      await tab.locator('[data-k2-part="Table"]').getByText("Switch Halle 1").waitFor({ state: "detached" });
      await settled(tab);
      expect(calls.some((call) => call.path.endsWith("/sources") && call.query?.get("q") === "drucker")).toBe(true);
      await tab.locator('[data-k2-part="Table"]').getByText("Drucker Halle 2").waitFor({ state: "visible" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("before the first base Pulse shows only the way to begin and creates a base", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/pulse");
    try {
      await tab.getByText("Leg deine erste Basis an").waitFor({ state: "visible" });
      // no sidebar before the first base: the start is the whole page
      expect(await tab.locator('[data-k2-part="Nav"]').count()).toBe(0);
      await tab.getByRole("button", { name: "Neue Basis" }).first().click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await dialog.getByText("Pflichtfeld.").waitFor({ state: "visible" });
      expect(writes(calls)).toEqual([]);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Kühlhaus");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await tab.waitForURL(`${origin}/app/pulse/z9Yx8Wv7`);
      expect(writes(calls)).toEqual([{ method: "POST", path: "/api/pulse/bases", body: { name: "Kühlhaus", description: null } }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a base in deletion stands under Wird gelöscht; its page resumes a failed deletion and says when it is done", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/pulse/g6Ts3vL8");
    try {
      const sidebar = tab.locator('[data-k2-part="Nav"]');
      await sidebar.getByText("Wird gelöscht").waitFor({ state: "visible" });
      expect(await sidebar.getByRole("link", { name: /Testbasis Herbst/ }).getAttribute("href")).toBe("/app/pulse/f2Qr7uK4");
      expect(await sidebar.getByRole("link", { name: /Altes Lager/ }).getAttribute("aria-current")).toBe("page");
      await shoot(tab, "deleting-failed-1440");
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.getByText("Pulse macht dort weiter, wo es aufgehört hat.").first().waitFor();
      expect(writes(calls)).toEqual([{ method: "POST", path: "/api/pulse/bases/g6Ts3vL8/retry", body: null }]);
      // the deletion runs again and is followed; once the base is gone the row says so and leads back to Pulse
      const back = tab.getByRole("link", { name: "Zurück zu Pulse" });
      await back.waitFor({ timeout: 15_000 });
      expect(await back.getAttribute("href")).toBe("/app/pulse");
      await shoot(tab, "deleting-done-1440");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Letzter Eingang measures against the server time of each refresh: on time first, overdue after the clock moved", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      const row = tab.locator('[data-k2-part="Table"] tbody tr', { hasText: "Switch Halle 1" });
      // the first render reads the same time the server rendered with: on time, no relative time, nothing red
      await row.getByText("10:41", { exact: true }).waitFor({ state: "visible" });
      expect(await row.getByText(/10:41 · vor/).count()).toBe(0);
      // the server's clock moves past two intervals of the source (60 s each); the next refresh brings it along
      serverNow = "2026-11-25T09:45:00.000Z";
      await row.getByText("10:41 · vor 4 Minuten").waitFor({ timeout: 15_000 });
      expect(await row.locator('[data-k2-part="Text"][data-tone="bad"]').count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  /**
   * Answers every read of the source list and of the open source with other values, as a base that collects does:
   * each read of the list counts `reads` up, and the open source then has `10 + reads` series.
   */
  const liveBase = (options: { removed?: () => string | undefined } = {}) => {
    let reads = 0;
    const moment = () => new Date(Date.parse(FIXTURE_NOW) - 60_000 + reads * 1000).toISOString();
    return {
      reads: () => reads,
      override: (call: Call): { status: number; json?: unknown } | undefined => {
        const [, , , , , sourceId, part] = call.path.split("/").slice(1);
        const gone = options.removed?.();
        if (call.method === "POST" && part === "api-keys")
          return {
            status: 201,
            json: { credential: { ...fixtureApiKeys[0]!, id: "key-new", name: "Lagerscanner" }, token: "puls_demo_token" },
          };
        if (call.method !== "GET") return undefined;
        if (gone && sourceId === gone) return { status: 404, json: { message: "Quelle nicht gefunden" } };
        if (call.path.endsWith("/sources")) {
          reads += 1;
          const json = fixtureSources
            .filter((source) => source.id !== gone)
            .map((source) => ({
              ...source,
              seriesCount: 10 + reads,
              status: source.status.newestDataAt ? { ...source.status, newestDataAt: moment() } : source.status,
            }));
          return { status: 200, json };
        }
        if (part === "api-keys") return { status: 200, json: [{ ...fixtureApiKeys[0]!, lastUsedAt: moment() }] };
      },
    };
  };
  /** Moves the page's clock to its next refresh and waits until the open source shows what that one read. */
  const refresh = async (tab: Page, live: ReturnType<typeof liveBase>, detail: ReturnType<Page["locator"]>) => {
    const next = 10 + live.reads() + 1;
    await tab.clock.runFor(5_000);
    await detail.getByText(new RegExp(`(?<![\\d.])(${[next, next + 1, next + 2].join("|")}) Serien`)).waitFor();
    await settled(tab);
  };
  /** Marks the element, to tell later whether it is still the same one. */
  const mark = (target: ReturnType<Page["locator"]>) => target.evaluate((element) => Reflect.set(element, "keptByTest", true));
  const marked = (target: ReturnType<Page["locator"]>) => target.evaluate((element) => Reflect.get(element, "keptByTest") === true);

  test("the open source stays the same elements while refreshes bring new values: Connect with its new key, menus, focus, selection and scroll", async () => {
    const live = liveBase();
    // a low window, so the detail has a place to scroll to
    const { context, tab, errors } = await open({ width: 1440, height: 420, touch: false }, `/app/pulse/${baseId}/sources/s4Cc5Dd6`, {
      clock: true,
      override: live.override,
    });
    try {
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Webshop-Ereignisse"]');
      const connect = detail.getByRole("button", { name: "Verbinden" });
      await connect.click();
      const dialog = tab.getByRole("dialog", { name: "Webshop-Ereignisse verbinden" });
      await dialog.getByRole("button", { name: "Hinzufügen" }).click();
      await dialog.getByRole("textbox", { name: "Name" }).fill("Lagerscanner");
      await dialog.getByRole("button", { name: "Schlüssel erstellen" }).click();
      const token = dialog.getByText("puls_demo_token");
      await token.waitFor();
      await mark(dialog);
      await mark(token);
      await refresh(tab, live, detail);
      await refresh(tab, live, detail);
      expect(await marked(dialog)).toBe(true);
      expect(await marked(token)).toBe(true);
      // the key row and its open menu stay, although its "last used" is another with every read
      await dialog.getByRole("button", { name: "Fertig" }).first().click();
      const keyMenu = dialog.getByRole("button", { name: "Aktionen für Webshop-Backend" });
      await keyMenu.click();
      const revoke = tab.getByRole("menuitem", { name: "Widerrufen" });
      await revoke.waitFor();
      await mark(revoke);
      await refresh(tab, live, detail);
      expect(await marked(revoke)).toBe(true);
      await tab.keyboard.press("Escape");
      await dialog.getByRole("button", { name: "Fertig" }).last().click();
      await dialog.waitFor({ state: "hidden" });

      const address = detail.getByText("/api/pulse/ingest").first();
      const kept = [
        detail,
        connect,
        detail.getByRole("link", { name: "Quelldetails schließen" }),
        detail.getByRole("button", { name: "Weitere Aktionen zur Quelle" }),
        address,
        detail.getByText("Jana Petersen", { exact: false }).last(),
      ];
      for (const target of kept) await mark(target);
      await address.evaluate((element) => window.getSelection()!.selectAllChildren(element));
      const selected = await tab.evaluate(() => window.getSelection()!.toString());
      expect(selected).toContain("/api/pulse/ingest");
      // the part of the detail that scrolls
      const scroll = (by: number) =>
        detail.evaluate((pane, by) => {
          const scroller = [pane, ...pane.querySelectorAll("*")].find(
            (each) => each.scrollHeight > each.clientHeight + by && /auto|scroll/.test(getComputedStyle(each).overflowY),
          );
          if (!scroller) return 0;
          if (by) scroller.scrollTop = by;
          return scroller.scrollTop;
        }, by);
      const top = await scroll(30);
      expect(top).toBeGreaterThan(0);
      await refresh(tab, live, detail);
      await refresh(tab, live, detail);
      for (const target of kept) expect(await marked(target)).toBe(true);
      expect(await tab.evaluate(() => window.getSelection()!.toString())).toBe(selected);
      expect(await scroll(0)).toBe(top);

      const more = detail.getByRole("button", { name: "Weitere Aktionen zur Quelle" });
      await more.click();
      const edit = tab.getByRole("menuitem", { name: "Bearbeiten" });
      await edit.waitFor();
      await tab.keyboard.press("ArrowDown");
      await mark(edit);
      const focused = await tab.evaluate(() => document.activeElement?.textContent);
      await refresh(tab, live, detail);
      expect(await marked(edit)).toBe(true);
      expect(await tab.evaluate(() => document.activeElement?.textContent)).toBe(focused);

      // what a person typed into the settings stays when a refresh brings other values
      await edit.click();
      const settings = tab.getByRole("dialog", { name: "Quelle bearbeiten" });
      const name = settings.getByRole("textbox", { name: "Name" });
      await name.fill("Webshop neu");
      await refresh(tab, live, detail);
      expect(await name.inputValue()).toBe("Webshop neu");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a press counts when a refresh arrives between button down and button up", async () => {
    const live = liveBase();
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}/sources/s7Ee8Ff9`, {
      clock: true,
      override: live.override,
    });
    try {
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Drucker Halle 2"]');
      const across = (target: ReturnType<Page["locator"]>) => pressAcrossRebuild(tab, target, () => refresh(tab, live, detail));

      await across(detail.getByRole("button", { name: "Weitere Aktionen zur Quelle" }));
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).waitFor();
      await tab.keyboard.press("Escape");

      await across(detail.getByRole("button", { name: "Jetzt abrufen" }));
      await tab.getByText("Metriken abgerufen", { exact: false }).first().waitFor();
      expect(writes(calls).map((call) => call.path)).toEqual([`/api/pulse/bases/${baseId}/sources/s7Ee8Ff9/scrape`]);

      // a row of the list and of what needs attention, each leading to another source
      const list = tab.locator('[data-k2-part="Table"]');
      await across(list.getByText("Server Werkstatt", { exact: true }));
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s1Aa2Bb3`);
      const other = tab.locator('[data-k2-part="Pane"][aria-label="Server Werkstatt"]');
      await other.getByRole("button", { name: "Jetzt abrufen" }).waitFor();
      // nothing of the source before
      expect(await other.getByText("10.0.0.12", { exact: false }).count()).toBe(0);
      const failing = tab.getByRole("list", { name: "Braucht Aufmerksamkeit" }).getByRole("link", { name: /Drucker Halle 2/ });
      await pressAcrossRebuild(tab, failing, () => refresh(tab, live, other));
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s7Ee8Ff9`);
      await detail.getByRole("button", { name: "Jetzt abrufen" }).waitFor();

      await across(detail.getByRole("link", { name: "Quelldetails schließen" }));
      await tab.waitForURL(`${origin}/app/pulse/${baseId}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  /** Moves the page's clock on, refresh by refresh, until what `holder` shows has changed. */
  const untilItChanges = async (tab: Page, holder: ReturnType<Page["locator"]>) => {
    // watching before the clock moves, so a change cannot come unseen
    await holder.evaluate((element) => {
      Reflect.set(element, "changedForTest", false);
      new MutationObserver((_, observer) => {
        observer.disconnect();
        Reflect.set(element, "changedForTest", true);
      }).observe(element, { subtree: true, childList: true, characterData: true, attributes: true });
    });
    // the next refresh is timed only once the one before has ended, so one step of the clock may not reach it
    while (!(await holder.evaluate((element) => Reflect.get(element, "changedForTest") === true))) {
      await tab.clock.runFor(5_000);
      await settled(tab);
    }
  };
  /** Holds the button down on `target` until the refresh has changed what its `holder` shows, and lets go. */
  const pressWhileItChanges = (tab: Page, holder: ReturnType<Page["locator"]>, target: ReturnType<Page["locator"]>) =>
    pressAcrossRebuild(tab, target, () => untilItChanges(tab, holder));

  // Each cell of the source list, pressed where its value is another after the refresh: the columns after the name.
  const changing: {
    what: string;
    id: string;
    column: number;
    inner: string;
    change: (source: PulseSource, tick: number) => PulseSource;
  }[] = [
    {
      what: "name",
      id: "s1Aa2Bb3",
      column: 0,
      inner: ".k2-text >> nth=0",
      change: (source, tick) => ({ ...source, name: `Server ${tick}` }),
    },
    {
      what: "state",
      id: "s1Aa2Bb3",
      column: 1,
      inner: ".k2-text >> nth=-1",
      change: (source, tick) => ({ ...source, enabled: tick % 2 === 0 }),
    },
    {
      what: "last values",
      id: "s1Aa2Bb3",
      column: 2,
      inner: ".k2-text",
      change: (source, tick) => ({
        ...source,
        status: { ...source.status, newestDataAt: new Date(Date.parse(FIXTURE_NOW) + tick * 60_000 - 30_000).toISOString() },
      }),
    },
    {
      what: "how long an overdue source is silent",
      id: "s6Ll7Mm8",
      column: 2,
      inner: ".k2-text",
      change: (source) => {
        // silent since half an hour before the first read, so each read says another "vor N Minuten"
        const since = new Date(Date.parse(FIXTURE_NOW) - 30 * 60_000).toISOString();
        return { ...source, staleSince: since, status: { ...source.status, newestDataAt: since } };
      },
    },
    {
      what: "today's entries",
      id: "s1Aa2Bb3",
      column: 3,
      inner: ".k2-text",
      change: (source, tick) => ({ ...source, todayCount: 712_480 + tick * 7 }),
    },
    {
      what: "the hours",
      id: "s1Aa2Bb3",
      column: 4,
      inner: "svg path",
      change: (source, tick) => ({ ...source, hourly: source.hourly!.map((value, hour) => (hour === tick ? value * 3 + 500 : value)) }),
    },
  ];
  for (const cell of changing) {
    test(`a press counts on ${cell.what} in the source list when the refresh changes it`, async () => {
      let tick = 0;
      const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}`, {
        clock: true,
        override: (call) => {
          if (call.method !== "GET" || !call.path.endsWith("/sources")) return undefined;
          tick += 1;
          // each read is a minute later than the one before, as the figures say it
          serverNow = new Date(Date.parse(FIXTURE_NOW) + tick * 60_000).toISOString();
          return { status: 200, json: fixtureSources.map((source) => (source.id === cell.id ? cell.change(source, tick) : source)) };
        },
      });
      try {
        const row = tab.locator('[data-k2-part="Table"] tbody tr').filter({ has: tab.locator(`a[href*="${cell.id}"]`) });
        const holder = row.locator("td").nth(cell.column);
        // a first refresh, so the press is across a change from one read to the next
        await untilItChanges(tab, holder);
        await pressWhileItChanges(tab, holder, holder.locator(cell.inner));
        await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/${cell.id}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  // A running base is read again and again: its state and, with its usage, the whole row are new each time.
  const running = fixtureAdminBases.items[1]!;
  for (const cell of [
    { what: "the state chip", column: 1, inner: ".k2-chip" },
    { what: "the admins", column: 3, inner: ".k2-avs" },
  ]) {
    test(`a press counts on ${cell.what} of a running base when the refresh changes the row`, async () => {
      // the test moves the operation on, so a second refresh never skips a state
      let stage = 0;
      const row = (): AdminBaseRow => ({
        ...running,
        id: "p0000001",
        name: "Neue Halle",
        store: {
          ...running.store,
          state: stage === 0 ? "provisioning" : "clearing",
          usage: { ...running.store.usage!, bytes: (stage + 1) * 1024 ** 2 },
        },
      });
      const { context, tab, errors } = await open(desktop, "/admin/pulse?view=bases", {
        variant: "paged",
        clock: true,
        override: (call) => {
          if (call.path !== "/api/pulse/admin/bases") return undefined;
          return { status: 200, json: { ...fixtureAdminBases, items: [row()], total: 5, nextOffset: null } };
        },
      });
      try {
        const line = tab.locator("tbody tr").filter({ hasText: "Neue Halle" });
        await tab.getByText("Archiv 2025", { exact: true }).first().scrollIntoViewIfNeeded();
        await tab.evaluate(() => [...document.querySelectorAll("tbody tr")].at(-1)?.scrollIntoView({ block: "center" }));
        await line.waitFor();
        await line.scrollIntoViewIfNeeded();
        // the figure above the list that says the same after the read stays in the page, with what is selected in it
        const busy = tab.locator(".pulse-hero-exr").last();
        await mark(busy);
        stage = 1;
        await pressWhileItChanges(tab, line, line.locator("td").nth(cell.column).locator(cell.inner));
        await tab.getByRole("dialog").getByText("Neue Halle", { exact: false }).first().waitFor();
        expect(await marked(busy)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("a refresh keeps the alerts, the fetches, the facts and the history of the open source in place", async () => {
    const live = liveBase();
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}/sources/s7Ee8Ff9`, {
      clock: true,
      override: live.override,
    });
    try {
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Drucker Halle 2"]');
      const alert = detail.getByRole("link", { name: /Toner unter 10/ });
      const held = [
        alert,
        detail.locator(".pulse-log td").first(),
        detail.getByText("http://10.0.0.12:9100/metrics", { exact: false }).first(),
        detail.getByText("Felix Thal", { exact: false }).first(),
      ];
      // a first refresh, so the next one is from one read to another
      await refresh(tab, live, detail);
      for (const part of held) await mark(part);
      await alert.focus();
      await refresh(tab, live, detail);
      for (const [at, part] of held.entries()) expect({ at, kept: await marked(part) }).toEqual({ at, kept: true });
      expect(await alert.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a read without news leaves the settings of a base in place while its store is set up", async () => {
    let reads = 0;
    const base = { ...fixtureBases[0]!, store: { ...fixtureBases[0]!.store, state: "provisioning" } };
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}/settings`, {
      variant: "running",
      clock: true,
      override: (call) => {
        if (call.method !== "GET" || call.path !== `/api/pulse/bases/${baseId}`) return undefined;
        reads += 1;
        return { status: 200, json: base };
      },
    });
    const readOn = async () => {
      const before = reads;
      // the next read is timed only once the one before has ended, so one step of the clock may not reach it
      while (reads === before) {
        await tab.clock.runFor(5_000);
        await settled(tab);
      }
    };
    try {
      await readOn();
      const created = tab.locator('[data-k2-part="Facts"] dd').last();
      await mark(created);
      await readOn();
      await readOn();
      expect(await marked(created)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a source that somebody else removed closes, and the page says why", async () => {
    let removed: string | undefined;
    const live = liveBase({ removed: () => removed });
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}/sources/s7Ee8Ff9`, {
      clock: true,
      override: live.override,
    });
    try {
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Drucker Halle 2"]');
      await detail.getByRole("button", { name: "Jetzt abrufen" }).waitFor();
      removed = "s7Ee8Ff9";
      await tab.clock.runFor(5_000);
      await detail.waitFor({ state: "detached" });
      await tab.getByText("Die Pulse-Daten konnten nicht aktualisiert werden").waitFor();
      await tab.getByText("Quelle nicht gefunden").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a source opens beside the list from its row and closes back to the list", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      await shoot(tab, "sources-1440");
      await tab
        .getByRole("link", { name: /Drucker Halle 2/ })
        .first()
        .click();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s7Ee8Ff9`);
      await settled(tab);
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Drucker Halle 2"]');
      await detail.getByText("http://10.0.0.12:9100/metrics").waitFor({ state: "visible" });
      await shoot(tab, "source-open-1440");
      expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
      await detail.getByRole("link", { name: "Quelldetails schließen" }).click();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a push source names its active keys and connects in three numbered steps from its head", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}/sources/s4Cc5Dd6`);
    try {
      const detail = tab.locator('[data-k2-part="Pane"][aria-label="Webshop-Ereignisse"]');
      await detail.getByText("1 aktiv").waitFor({ state: "visible" });
      // the keys and the command live in the connect flow, not in the detail
      expect(await detail.getByText("curl").count()).toBe(0);
      await detail.getByRole("button", { name: "Verbinden" }).click();
      const dialog = tab.getByRole("dialog", { name: "Webshop-Ereignisse verbinden" });
      await dialog.waitFor();
      for (const step of ["1 · API-Schlüssel anlegen", "2 · Werte senden", "3 · Prüfen"]) {
        await dialog.getByText(step).waitFor({ state: "visible" });
      }
      await dialog.getByText("Webshop-Backend").waitFor({ state: "visible" });
      await shoot(tab, "source-connect-1440");
      await dialog.getByRole("button", { name: "Fertig" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone a tap on a source opens it as the page, with its name, the way back and its fetch button", async () => {
    const { context, tab, errors } = await open(phone, `/app/pulse/${baseId}`);
    try {
      // a tap on the row, as a finger opens it: the phone shows the rows as a list, the row on screen takes the tap
      await tab.locator('a.k2-row-open[href$="/sources/s7Ee8Ff9"]:visible').first().tap();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s7Ee8Ff9`);
      await settled(tab);
      await shoot(tab, "source-open-390");
      expect(await tab.locator(':text-is("Drucker Halle 2"):visible').count()).toBeGreaterThan(0);
      const back = tab.getByRole("link", { name: "Quellen" }).first();
      await back.waitFor({ state: "visible" });
      await tab.getByRole("button", { name: "Jetzt abrufen" }).waitFor({ state: "visible" });
      expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
      // the way back is a tap too, and leads to the list
      await back.tap();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a new metrics source is checked, created, read once and opened", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      const dialog = await newSource(tab);
      await dialog.getByRole("radio", { name: "Pulse holt" }).click();
      await dialog.getByRole("textbox", { name: "Name" }).fill("Kühlung");
      await dialog.getByRole("button", { name: "Hinzufügen" }).click();
      await dialog.getByText("Adresse fehlt noch.").waitFor({ state: "visible" });
      await dialog.getByRole("textbox", { name: "Adresse" }).fill("https://kuehlung.example/metrics");
      await choose(dialog, "Wie oft?", "Alle 5 Minuten");
      // Enter in a field sends the form
      await dialog.getByRole("textbox", { name: "Adresse" }).press("Enter");
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s9Zz8Yy7`);
      expect(writes(calls).map((call) => `${call.method} ${call.path}`)).toEqual([
        `POST /api/pulse/bases/${baseId}/sources`,
        `POST /api/pulse/bases/${baseId}/sources/s9Zz8Yy7/scrape`,
      ]);
      expect(writes(calls)[0]!.body).toEqual({
        kind: "metrics",
        name: "Kühlung",
        endpointUrl: "https://kuehlung.example/metrics",
        bearerToken: null,
        scrapeIntervalSeconds: 300,
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a source of your system says when data is expected", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      const dialog = await newSource(tab);
      await choose(dialog, "Wann kommt etwas?", "Jeden Tag");
      await dialog.getByRole("button", { name: "Hinzufügen" }).click();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}/sources/s9Zz8Yy7`);
      expect(writes(calls).map((call) => call.body)).toEqual([{ kind: "http_ingest", name: "Telemetry push", expectEverySeconds: 86_400 }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  type Refusal = {
    status: number;
    json?: { code?: string; message?: string };
    /** The words at the address. */
    field?: string;
    /** The words beside the buttons. */
    words?: string;
  };
  // Every answer the server can refuse a new source with, and the words the dialog shows for it. "Try again" stands only
  // where the same entries can work later.
  const refusals: Refusal[] = [
    {
      status: 400,
      json: { code: "PULSE_SCRAPE_TARGET_BLOCKED", message: "10.0.0.5 ist ein interner Server und nicht freigegeben." },
      field: "Nicht freigegeben.",
      words: "Ein Cloud-Admin kann diese interne Adresse freigeben.",
    },
    { status: 400, json: { code: "BAD_INPUT", message: "A valid metrics endpoint URL is required" }, field: "Keine gültige Adresse." },
    { status: 400, json: { message: "endpointUrl: Too big: expected string to have <=2000 characters" }, field: "Keine gültige Adresse." },
    { status: 400, json: { message: "name: Invalid input" }, words: "Pulse nimmt diese Angaben nicht an. Prüfe sie." },
    { status: 401, json: { message: "Authentication required" }, words: "Du bist abgemeldet. Erneut anmelden" },
    { status: 403, json: { code: "FORBIDDEN" }, words: "Du darfst dieser Basis keine Quelle hinzufügen." },
    { status: 404, json: { code: "NOT_FOUND" }, words: "Diese Basis gibt es nicht mehr." },
    { status: 409, json: { code: "CONFLICT" }, words: "Diese Basis ist gerade gesperrt. Versuche es später." },
    { status: 413, words: "Die Adresse oder der Schlüssel ist zu lang." },
    { status: 422, json: { message: "Unprocessable" }, words: "Pulse nimmt diese Angaben nicht an. Prüfe sie." },
    { status: 429, json: { message: "Rate limit exceeded" }, words: "Zu viele Anfragen. Versuche es gleich noch einmal." },
    { status: 503, json: { code: "maintenance" }, words: "Pulse ist gerade nicht erreichbar. Versuche es später." },
    { status: 503, json: { code: "PULSE_STORE_NOT_CONFIGURED" }, words: "Pulse ist gerade nicht erreichbar. Versuche es später." },
  ];
  // After these the source may exist, so nothing is sent twice. An answer that never comes ends like the lost one
  // (source-answers.test.ts).
  const lost: (Refusal | "no answer")[] = [
    { status: 408 },
    { status: 500, json: { message: "Internal server error" } },
    { status: 503, json: { code: "app_unavailable" } },
    { status: 504, json: { code: "upstream_timeout" } },
    "no answer",
  ];
  const filled = ["Kühlung", "10.0.0.5:9100/metrics", "geheim-7", "Jede Stunde"];
  /** Opens "New source" and fills in every field. */
  const filledSource = async (tab: Page) => {
    const dialog = await newSource(tab);
    const name = dialog.getByRole("textbox", { name: "Name" });
    const address = dialog.getByRole("textbox", { name: "Adresse" });
    const key = dialog.getByLabel("Schlüssel");
    await dialog.getByRole("radio", { name: "Pulse holt" }).check();
    await name.fill(filled[0]!);
    await address.fill(filled[1]!);
    await key.fill(filled[2]!);
    await choose(dialog, "Wie oft?", filled[3]!);
    return {
      dialog,
      address,
      add: dialog.getByRole("button", { name: "Hinzufügen" }),
      status: dialog.getByRole("status"),
      entries: async () => [
        await name.inputValue(),
        await address.inputValue(),
        await key.inputValue(),
        await dialog.getByRole("combobox", { name: "Wie oft?" }).innerText(),
      ],
    };
  };
  for (const view of [desktop, phone]) {
    test(`at ${view.width} px nothing in "New source" moves while a person chooses and types`, async () => {
      const { context, tab, errors } = await open(view, `/app/pulse/${baseId}`);
      try {
        const dialog = await newSource(tab);
        const add = dialog.getByRole("button", { name: "Hinzufügen" });
        const send = dialog.getByRole("radio", { name: "Dein System schickt" });
        const fetches = dialog.getByRole("radio", { name: "Pulse holt" });
        const before = await dialogPlaces(dialog);
        await shoot(tab, `new-source-send-${view.width}`);
        // arrow keys choose
        await send.focus();
        await tab.keyboard.press("ArrowRight");
        expect(await fetches.isChecked()).toBe(true);
        expect(await dialogPlaces(dialog)).toEqual(before);
        await shoot(tab, `new-source-fetch-${view.width}`);
        await add.click();
        await dialog.getByText("Adresse fehlt noch.").waitFor({ state: "visible" });
        const address = dialog.getByRole("textbox", { name: "Adresse" });
        expect(await address.evaluate((input) => input === document.activeElement)).toBe(true);
        expect(await dialogPlaces(dialog)).toEqual(before);
        await shoot(tab, `new-source-missing-${view.width}`);
        await address.fill("https://");
        await dialog.getByText("Keine gültige Adresse.").waitFor({ state: "visible" });
        expect(await dialogPlaces(dialog)).toEqual(before);
        await send.check();
        expect(await dialogPlaces(dialog)).toEqual(before);
        // what belongs to the other way is out of reach, but kept
        expect(await address.count()).toBe(0);
        await fetches.check();
        expect(await address.inputValue()).toBe("https://");
        expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    // The words beside the buttons come with an answer and go with the next typed letter, over the field in use.
    for (const lang of ["de", "en"] as const)
      test(`at ${view.width} px, ${lang}: the words of a refused "New source" come and go, and no field moves`, async () => {
        const words = {
          de: { add: "Hinzufügen", fetches: "Pulse holt", address: "Adresse" },
          en: { add: "Add", fetches: "Pulse fetches", address: "Address" },
        }[lang];
        const answers = [refusals[0]!, { status: 403 }, { status: 503, json: { code: "maintenance" } }];
        let refusal: Refusal = answers[0]!;
        const { context, tab, errors } = await open(view, `/app/pulse/${baseId}`, {
          lang,
          override: (call) => (call.method === "POST" && call.path.endsWith("/sources") ? refusal : undefined),
        });
        try {
          const dialog = await newSource(tab, lang);
          await dialog.getByRole("radio", { name: words.fetches }).check();
          const address = dialog.getByRole("textbox", { name: words.address });
          const status = dialog.getByRole("status");
          await address.fill("10.0.0.5:9100/metrics");
          // in the low window the content scrolls, and the address stands at its end
          for (const height of [view.height, 420]) {
            await tab.setViewportSize({ width: view.width, height });
            await address.focus();
            // WebKit scrolls a focused field only partly into view
            await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, body.scrollHeight));
            const before = await dialogPlaces(dialog);
            if (height === 420) expect(before.scrolled).toBeGreaterThan(0);
            for (const next of answers) {
              refusal = next;
              const at = `${height} ${next.status}`;
              // the key itself: `press` would focus the field again, and WebKit scroll it
              await tab.keyboard.press("Enter");
              await status.locator(".k2-text").waitFor({ state: "visible" });
              expect({ at, ...(await dialogPlaces(dialog)) }).toEqual({ at, ...before });
              const said = await status.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                const box = range.getBoundingClientRect();
                return { lines: Math.round(box.height / 20), top: box.top };
              });
              // the place that dialog-status.browser.test.ts keeps still holds them
              expect(said.lines).toBeLessThanOrEqual(2);
              const field = (await dialog
                .locator(".k2-field")
                .filter({ has: tab.getByRole("textbox", { name: words.address }) })
                .boundingBox())!;
              expect(field.y + field.height).toBeLessThanOrEqual(said.top);
              await shoot(tab, `new-source-words-${lang}-${view.width}-${height}-${next.status}`);
              await tab.keyboard.press("End");
              await tab.keyboard.type("x");
              await status.locator(".k2-text").waitFor({ state: "detached" });
              expect({ at, ...(await dialogPlaces(dialog)) }).toEqual({ at, ...before });
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

    test(`at ${view.width} px a refused "New source" keeps its input, and says why`, async () => {
      let refusal = refusals[0]!;
      const { context, tab, errors } = await open(view, `/app/pulse/${baseId}`, {
        override: (call) => (call.method === "POST" && call.path.endsWith("/sources") ? refusal : undefined),
      });
      try {
        const { dialog, add, address, status, entries } = await filledSource(tab);
        const before = await dialogPlaces(dialog);
        for (const [at, next] of refusals.entries()) {
          refusal = next;
          await add.click();
          if (next.words) await status.filter({ hasText: next.words }).waitFor({ state: "visible" });
          if (next.field) await dialog.getByRole("alert").filter({ hasText: next.field }).waitFor({ state: "visible" });
          expect({
            answer: next.status,
            words: (await status.innerText()).replace(/\s+/g, " "),
            invalid: (await address.getAttribute("aria-invalid")) === "true",
            entries: await entries(),
            places: await dialogPlaces(dialog),
          }).toEqual({ answer: next.status, words: next.words ?? "", invalid: !!next.field, entries: filled, places: before });
          // the rules of the layout once for each kind of answer: at the field and in the foot, or in one of them
          const kind = (one: Refusal) => `${!!one.field} ${!!one.words}`;
          if (refusals.findIndex((one) => kind(one) === kind(next)) === at)
            expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
          await shoot(tab, `new-source-refused-${next.status}-${at}-${view.width}`);
          // the sign-in opens beside the dialog, which stays as it is
          const signIn = status.getByRole("link", { name: "Erneut anmelden" });
          expect(await signIn.count()).toBe(next.status === 401 ? 1 : 0);
          if (next.status === 401)
            expect(await signIn.evaluate((link) => [link.getAttribute("href"), link.getAttribute("target")])).toEqual([
              `/auth/login?${new URLSearchParams({ redirectTo: `/app/pulse/${baseId}` })}`,
              "_blank",
            ]);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`at ${view.width} px a "New source" whose answer is lost is not sent twice`, async () => {
      let answer = lost[0]!;
      const { context, tab, errors } = await open(view, `/app/pulse/${baseId}`, {
        override: (call) => (call.method === "POST" && call.path.endsWith("/sources") ? answer : undefined),
      });
      try {
        for (const [at, next] of lost.entries()) {
          answer = next;
          const { dialog, add, status, entries } = await filledSource(tab);
          const before = await dialogPlaces(dialog);
          await add.click();
          await status.getByText("Vielleicht ist die Quelle schon angelegt.").waitFor({ state: "visible" });
          expect({ at, off: await add.isDisabled(), entries: await entries(), places: await dialogPlaces(dialog) }).toEqual({
            at,
            off: true,
            entries: filled,
            places: before,
          });
          if (!at) {
            expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
            await shoot(tab, `new-source-lost-${view.width}`);
          }
          await dialog.getByRole("button", { name: "Quellen prüfen" }).click();
          await dialog.waitFor({ state: "detached" });
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`in a window ${view.width} px wide and 420 px high the fields of "New source" scroll and its buttons stay in view`, async () => {
      const { context, tab, errors } = await open({ ...view, height: 420 }, `/app/pulse/${baseId}`);
      try {
        const dialog = await newSource(tab);
        await dialog.getByRole("radio", { name: "Pulse holt" }).check();
        const key = dialog.getByLabel("Schlüssel");
        await key.focus();
        await settled(tab);
        for (const part of [key, dialog.getByRole("button", { name: "Hinzufügen" }), dialog.getByRole("button", { name: "Abbrechen" })]) {
          const box = (await part.boundingBox())!;
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(420);
        }
        const foot = (await dialog.getByRole("button", { name: "Hinzufügen" }).boundingBox())!;
        const field = (await key.boundingBox())!;
        expect(field.y + field.height).toBeLessThanOrEqual(foot.y);
        await shoot(tab, `new-source-low-${view.width}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test('Escape and a click beside the dialog close "New source", and it opens empty again', async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      for (const leave of [() => tab.keyboard.press("Escape"), () => tab.mouse.click(20, 880)]) {
        const dialog = await newSource(tab);
        const name = dialog.getByRole("textbox", { name: "Name" });
        expect(await name.inputValue()).toBe("");
        await name.fill("Kühlung");
        await leave();
        await dialog.waitFor({ state: "detached" });
      }
      expect(writes(calls)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("editing and removing the open source send one write each", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}/sources/s7Ee8Ff9`);
    try {
      // editing stands in the menu of the open source; its head keeps the name first
      await tab.getByRole("button", { name: "Weitere Aktionen zur Quelle" }).click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Drucker Halle 3");
      await dialog.getByRole("combobox", { name: "Abrufintervall" }).getByText("Jede Minute").waitFor({ state: "visible" });
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      const patch = writes(calls).find((call) => call.method === "PATCH");
      expect(patch?.body).toMatchObject({ name: "Drucker Halle 3", expectedRevision: 1, scrapeIntervalSeconds: 60 });
      await tab.getByRole("button", { name: "Weitere Aktionen zur Quelle" }).click();
      await tab.getByRole("menuitem", { name: "Quelle entfernen" }).click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Quelle entfernen" }).click();
      await tab.waitForURL(`${origin}/app/pulse/${baseId}`);
      expect(writes(calls).map((call) => call.method)).toEqual(["PATCH", "DELETE"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the settings of a source show its filter and an interval of its own, and saving keeps both", async () => {
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}/sources/s9Nn0Pp1`);
    try {
      await tab.getByRole("button", { name: "Weitere Aktionen zur Quelle" }).click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      const filter = dialog.getByRole("textbox", { name: /Nur diese Metriken/ });
      expect(await filter.inputValue()).toBe("node_hwmon_temp_celsius, node_cooling_*");
      await dialog.getByRole("combobox", { name: "Abrufintervall" }).getByText("Anderer Abstand").waitFor({ state: "visible" });
      expect(await dialog.getByRole("spinbutton", { name: /Anderer Abstand/ }).inputValue()).toBe("120");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Kühlraum");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(writes(calls).map((call) => [call.method, call.body])).toEqual([
        [
          "PATCH",
          {
            name: "Kühlraum",
            expectedRevision: 1,
            endpointUrl: "http://10.0.0.31:9100/metrics",
            scrapeIntervalSeconds: 120,
            metricFilters: ["node_hwmon_temp_celsius", "node_cooling_*"],
          },
        ],
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a signed-out person reads it in the settings of a source and signs in beside them", async () => {
    const { context, tab, errors } = await open(phone, `/app/pulse/${baseId}/sources/s9Nn0Pp1`, {
      override: (call) => (call.method === "PATCH" ? { status: 401, json: { message: "Authentication required" } } : undefined),
    });
    try {
      await tab.getByRole("button", { name: "Weitere Aktionen zur Quelle" }).click();
      await tab.getByRole("menuitem", { name: "Bearbeiten" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name" }).fill("Kühlraum");
      await dialog.getByRole("button", { name: "Speichern" }).click();
      await dialog.getByText("Du bist abgemeldet.").waitFor({ state: "visible" });
      expect(await dialog.getByRole("link", { name: "Erneut anmelden" }).getAttribute("target")).toBe("_blank");
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Kühlraum");
      expect(await dialog.getByRole("button", { name: "Speichern" }).isEnabled()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("SQL runs with its parameter and shows the rows and the chart", async () => {
    const address = `/app/pulse/${baseId}/sql?sql=${encodeURIComponent("SELECT ts AS time, count() AS events FROM events WHERE kind = :kind")}&params=${encodeURIComponent('{"kind":"order"}')}`;
    const { context, tab, errors, calls } = await open(desktop, address);
    try {
      await tab.evaluate(() => {
        const indexOf = Array.prototype.indexOf;
        let scans = 0;
        Object.defineProperty(window, "__sqlRowScans", { get: () => scans });
        Array.prototype.indexOf = function (this: unknown[], row: unknown, fromIndex?: number) {
          if (Array.isArray(row) && typeof row[0] === "string" && row[0].startsWith("2026-11-25")) scans++;
          return indexOf.call(this, row, fromIndex);
        };
      });
      await tab.getByRole("button", { name: "Ausführen" }).click();
      await tab.getByText("3 Zeilen", { exact: false }).first().waitFor();
      await settled(tab);
      const run = writes(calls).find((call) => call.path.endsWith("/sql"));
      expect(run?.body).toMatchObject({ params: { kind: "order" } });
      await tab.locator('[data-k2-part="Table"]').getByText("30").waitFor({ state: "visible" });
      expect(await tab.evaluate(() => Reflect.get(window, "__sqlRowScans"))).toBe(0);
      expect(await tab.locator('[data-k2-part="Canvas"][aria-label="Diagramm"]').count()).toBe(0);
      await tab.getByRole("button", { name: "Diagramm", exact: true }).click();
      await tab.locator('[data-k2-part="Canvas"][aria-label="Diagramm"]').waitFor();
      await shoot(tab, "sql-result-1440");
      // Replacing a populated result with an empty one clears the old rows while the key map changes.
      const empty = Promise.withResolvers<void>();
      await tab.route("**/sql", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        await empty.promise;
        return route.fulfill({ json: { ...sqlTestResult, rows: [], rowCount: 0 } });
      });
      await tab.getByRole("button", { name: "Ausführen" }).click();
      try {
        await tab.getByRole("button", { name: "Abbrechen", exact: true }).waitFor();
        // "0 Zeilen" also matches the "10.000 Zeilen" limit while the request is still pending.
        expect(await tab.getByText(/^0 Zeilen · /).count()).toBe(0);
        expect(await tab.locator('[data-k2-part="Table"] tbody tr[data-loading]').count()).toBeGreaterThan(0);
      } finally {
        empty.resolve();
      }
      await tab.getByRole("button", { name: "Ausführen" }).waitFor();
      await tab
        .getByText(/^0 Zeilen · /)
        .first()
        .waitFor();
      expect(await tab.locator('[data-k2-part="Table"] tbody tr').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("SQL preserves column width and unexecuted drafts after a failed run and a retry", async () => {
    let fail = true;
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}/sql`, {
      override: (call) => {
        if (fail && call.path.endsWith("/sql")) {
          fail = false;
          return { status: 503, json: { code: "STORE_UNAVAILABLE" } };
        }
      },
    });
    try {
      const grip = tab.getByRole("separator", { name: /Tabellen und Verlauf/ });
      const width = async () => Number(await grip.getAttribute("aria-valuenow"));
      const previous = await width();
      await grip.press("ArrowLeft");
      await settled(tab);
      const adjusted = await width();
      expect(adjusted).toBeGreaterThan(previous);
      const input = tab.locator('textarea[aria-label="SQL"]');
      const statement = "SELECT 1 /* " + "a".repeat(4200) + " */";
      await input.fill(statement);
      expect(new URL(tab.url()).searchParams.has("sql")).toBe(false);
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await settled(tab);
      expect(await width()).toBe(adjusted);
      expect(await input.inputValue()).toBe(statement);
      await input.fill("SELECT 2");
      await input.press("Control+Enter");
      await tab.getByText("Pulse erreicht den Datenspeicher nicht").first().waitFor();
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab
        .getByText(/^3 Zeilen ·/)
        .first()
        .waitFor();
      await input.fill("SELECT 3");
      await tab.getByText("Verlauf", { exact: true }).last().click();
      const last = tab.getByText("SELECT 2", { exact: true }).first();
      await last.click();
      const dialog = tab.getByRole("alertdialog", { name: "Noch nicht ausgeführte Abfrage ersetzen?" });
      await dialog.getByRole("button", { name: "Abbrechen" }).click();
      expect(await input.inputValue()).toBe("SELECT 3");
      await last.click();
      await dialog.getByRole("button", { name: "Abfrage ersetzen" }).click();
      await tab.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="SQL"]')?.value === "SELECT 2");
      expect(writes(calls).filter((call) => call.path.endsWith("/sql"))).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  test("a search without a connection says so in the page's language and is asked again", async () => {
    const { context, tab, errors } = await open(desktop, `/app/pulse/${baseId}`);
    try {
      let down = true;
      await tab.route("**/sources?*", (route) => (down ? route.abort() : route.fallback()));
      await tab.getByRole("searchbox", { name: "Quellen durchsuchen…" }).fill("drucker");
      await tab.getByText("Keine Verbindung zum Server. Prüfe deine Verbindung und versuche es erneut.", { exact: true }).waitFor();
      expect(await tab.getByText("Failed to fetch").count()).toBe(0);
      down = false;
      await tab.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
      await tab.getByText("Die Pulse-Daten konnten nicht aktualisiert werden").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  test("SQL at 320 px can stop a request and keeps the editor ready for the next run", async () => {
    const { context, tab, errors, calls } = await open({ ...phone, width: 320 }, `/app/pulse/${baseId}/sql`, {
      override: (call) => (call.path.endsWith("/sql/cancel") ? { status: 200, json: { cancelled: true } } : undefined),
    });
    const slow = Promise.withResolvers<void>();
    try {
      await tab.route(
        "**/sql",
        async (route) => {
          await slow.promise;
          await route.fulfill({ json: sqlTestResult });
        },
        { times: 1 },
      );
      const input = tab.locator('textarea[aria-label="SQL"]');
      await input.fill("SELECT 1");
      const run = tab.getByRole("button", { name: "Ausführen", exact: true });
      const sent = tab.waitForRequest((request) => request.url().endsWith("/sql") && request.method() === "POST");
      await run.click();
      const runId = (await sent).postDataJSON().runId;
      const cancellation = tab.waitForResponse((response) => response.url().endsWith("/sql/cancel"));
      await tab.getByRole("button", { name: "Abbrechen", exact: true }).click();
      await cancellation;
      slow.resolve();
      expect(writes(calls).find((call) => call.path.endsWith("/sql/cancel"))?.body).toEqual({ runId });
      await tab.getByText("Abgebrochen", { exact: true }).first().waitFor();
      expect(await input.inputValue()).toBe("SELECT 1");
      expect(await input.isEditable()).toBe(true);
      await run.click();
      await tab
        .getByText(/^3 Zeilen ·/)
        .first()
        .waitFor();
      await tab.getByRole("button", { name: "SQL-Grenzen" }).click();
      await tab.getByRole("dialog").waitFor();
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      expect(errors).toEqual([]);
    } finally {
      slow.resolve();
      await context.close();
    }
  }, 60000);

  for (const view of [desktop, phone]) {
    test(`SQL tables, field insertion and in-memory history at ${view.width}`, async () => {
      const { context, tab, errors, calls } = await open(view, `/app/pulse/${baseId}/sql`);
      try {
        const input = tab.locator('textarea[aria-label="SQL"]');
        const side = tab.getByRole("button", { name: "Tabellen und Verlauf", exact: true });
        const run = tab.getByRole("button", { name: "Ausführen", exact: true });
        await shoot(tab, "sql-blank-" + view.width);
        const footer = tab
          .locator('[data-slot="foot"]:visible')
          .filter({ has: tab.locator('[data-k2-part="Bar"]') })
          .last();
        const placement = await footer.evaluate((foot) => {
          const pane = foot.closest('[data-k2-part="Pane"]')!.getBoundingClientRect();
          const box = foot.querySelector('[data-k2-part="Bar"]')!.getBoundingClientRect();
          const workspace = foot.closest('[data-k2-part="Workspace"] > [data-k2-column]')!.getBoundingClientRect();
          return { inset: pane.width - box.width, bottom: pane.bottom - box.bottom, empty: workspace.bottom - box.bottom };
        });
        expect(Math.abs(placement.inset)).toBeLessThanOrEqual(2);
        expect(Math.abs(placement.bottom)).toBeLessThanOrEqual(2);
        expect(Math.abs(placement.empty)).toBeLessThanOrEqual(2);
        expect(await tab.getByText("Gespeicherte Abfragen").count()).toBe(0);
        expect(await tab.getByText("ein Beispiel einsetzen").count()).toBe(0);
        expect(await tab.getByRole("button", { name: "Leeren" }).count()).toBe(0);
        expect(await run.isDisabled()).toBe(true);
        const statement = "SELECT ts, kind FROM events";
        await input.fill("SELECT ts, foo FROM events");
        await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(11, 14));
        if (view.touch) await side.click();
        const search = tab.getByPlaceholder("Tabelle oder Feld");
        await search.fill("nichts");
        await tab.getByText("Keine passenden Tabellen oder Felder").waitFor();
        await search.fill("kind");
        await shoot(tab, "sql-fields-" + view.width);
        const field = tab.getByRole("treeitem", { name: /^kind/ }).first();
        await field.click();
        if (view.touch) await tab.getByRole("dialog", { name: "Tabellen und Verlauf" }).waitFor({ state: "hidden" });
        await tab.waitForFunction(() => document.activeElement?.matches('textarea[aria-label="SQL"]'));
        expect(await input.inputValue()).toBe(statement);
        await input.press("Control+Enter");
        await tab
          .getByText(/^3 Zeilen ·/)
          .first()
          .waitFor();
        await shoot(tab, "sql-table-" + view.width);
        const download = tab.waitForEvent("download");
        await tab.getByRole("button", { name: "CSV herunterladen" }).click();
        const file = await download;
        expect(file.suggestedFilename()).toBe("pulse.csv");
        const bytes: Buffer[] = [];
        for await (const chunk of await file.createReadStream()) bytes.push(Buffer.from(chunk));
        expect(Buffer.concat(bytes).toString("utf8")).toContain("time,events\r\n2026-11-25 07:00:00,12");
        await input.fill("SELECT 1");
        await run.click();
        await tab
          .getByText(/^3 Zeilen ·/)
          .first()
          .waitFor();
        if (view.touch) await side.click();
        await tab.getByText("Verlauf", { exact: true }).last().click();
        await tab.getByText(statement, { exact: true }).waitFor();
        await shoot(tab, "sql-history-" + view.width);
        await tab.getByText(statement, { exact: true }).click();
        if (view.touch) await tab.getByRole("dialog", { name: "Tabellen und Verlauf" }).waitFor({ state: "hidden" });
        await tab.waitForFunction(() => document.activeElement?.matches('textarea[aria-label="SQL"]'));
        expect(await input.inputValue()).toBe(statement);
        expect(writes(calls).filter((call) => call.path.endsWith("/sql"))).toHaveLength(2);
        expect(calls.some((call) => call.path.includes("/queries"))).toBe(false);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        await tab.reload();
        await tab.waitForSelector('body[data-ready="true"]');
        expect(await input.inputValue()).toBe(statement);
        if (view.touch) await side.click();
        await tab.getByText("Verlauf", { exact: true }).last().click();
        await tab.getByText("Noch keine Abfrage ausgeführt").waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  }

  test("settings save a new name, and a shorter retention asks with date and amount first", async () => {
    let refused = false;
    const { context, tab, errors, calls } = await open(desktop, `/app/pulse/${baseId}/settings/retention`, {
      override: (call) => {
        if (call.method !== "PATCH" || refused || (call.body as { rawRetentionDays?: number }).rawRetentionDays !== 7) return undefined;
        refused = true;
        return {
          status: 409,
          json: {
            code: "PULSE_RETENTION_CONFIRMATION_REQUIRED",
            message: "Confirm",
            preview: [{ kind: "raw", retention: 7, cutoff: "2026-11-18T09:42:00.000Z", rows: 1200, bytes: 48_000 }],
            previewedFrom: { rawRetentionDays: 30, rollupRetentionDays: 400, sensitiveRetentionHours: 72 },
          },
        };
      },
    });
    try {
      await tab.getByRole("combobox", { name: "Aufbewahrung von Rohdaten" }).click();
      await tab.getByRole("option", { name: "7 Tage" }).click();
      await tab.getByRole("button", { name: "Speichern" }).click();
      const question = tab.getByRole("alertdialog");
      await question.waitFor();
      expect(await question.innerText()).toContain("Rohdaten");
      await question.getByRole("button", { name: /speichern/i }).click();
      await tab.getByText("Gespeichert", { exact: false }).first().waitFor();
      const patches = writes(calls).filter((call) => call.method === "PATCH");
      expect(patches.map((call) => (call.body as { confirmShorterRetention?: boolean }).confirmShorterRetention ?? false)).toEqual([
        false,
        true,
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The admin lists grow without end: each draws only the rows in view and loads its next page as its end comes near,
  // with no "Show more" button (#5064). The orphan scan goes on the same way, also from a part that found none.
  const more = 40;
  const nextPage = (call: Call) => {
    if (call.path === "/api/pulse/admin/bases" && call.query?.get("offset"))
      return {
        status: 200,
        json: {
          ...fixtureAdminBases,
          items: Array.from({ length: more }, (_, index) => ({
            ...fixtureAdminBases.items[1]!,
            id: `p${String(index + 1).padStart(7, "0")}`,
            name: `Weitere Basis ${index + 1}`,
          })),
          total: fixtureAdminBases.items.length + more,
          nextOffset: null,
        },
      };
    if (call.path === "/api/pulse/admin/orphans")
      return {
        status: 200,
        json: call.query?.get("after")
          ? { items: Array.from({ length: more }, (_, index) => ({ database: `pulse_base_weiter_${index + 1}` })), nextCursor: null }
          : { items: [], nextCursor: "scan-2" },
      };
    if (call.path === "/api/pulse/admin/targets" && call.query?.get("offset"))
      return {
        status: 200,
        json: {
          items: Array.from({ length: more }, (_, index) => ({
            ...fixtureTargets.items[0]!,
            id: `tp${index + 1}`,
            entry: `weiter-${index + 1}:9100`,
          })),
          total: fixtureTargets.items.length + more,
          nextOffset: null,
        },
      };
    return undefined;
  };
  // the rows are drawn as they come into view: scroll on to the last drawn row or end of `rows` until `text` stands
  const reach = async (tab: Page, text: string, rows = "[data-virtual-index], .k2-virtual-end, tr[data-more]") => {
    const last = tab.getByText(text, { exact: true });
    for (let step = 0; step < 30 && (await last.count()) === 0; step++) {
      await tab.evaluate((selector) => [...document.querySelectorAll(selector)].at(-1)?.scrollIntoView({ block: "end" }), rows);
      await tab.waitForTimeout(100);
    }
    await last.first().waitFor({ state: "attached" });
  };
  for (const view of [desktop, phone]) {
    test(`at ${view.width} px the bases and the orphan databases load their next page at their end`, async () => {
      const { context, tab, errors, calls } = await open(view, "/admin/pulse?view=bases", { variant: "paged", override: nextPage });
      try {
        // the bases table stands among the page's sections: the pane scrolls it, it never shrinks into a box of its own
        if (view.width >= 1024)
          expect(
            await tab
              .locator(".k2-table-scroll")
              .first()
              .evaluate((element) => element.scrollHeight - element.clientHeight),
          ).toBeLessThanOrEqual(1);
        // the bases table first: the orphan list stands below it
        await reach(tab, `Weitere Basis ${more}`, "table [data-virtual-index], table tr[data-more], .k2-table-phone [data-virtual-index]");
        await reach(tab, `pulse_base_weiter_${more}`);
        expect(calls.filter((call) => call.path === "/api/pulse/admin/orphans" && call.query?.get("after") === "scan-2")).toHaveLength(1);
        expect(await tab.getByRole("button", { name: "Mehr anzeigen" }).count()).toBe(0);
        // only the rows in view and a few around them stand in the page, not all of the bases
        expect(await tab.getByText(/^Weitere Basis \d+$/).count()).toBeLessThan(more);
      } finally {
        await context.close();
      }
      expect(errors).toEqual([]);
    }, 60_000);

    test(`at ${view.width} px the targets load their next page at their end`, async () => {
      const { context, tab, errors } = await open(view, "/admin/pulse?view=targets", { variant: "paged", override: nextPage });
      try {
        await reach(tab, `weiter-${more}:9100`);
        expect(await tab.getByRole("button", { name: "Mehr anzeigen" }).count()).toBe(0);
        expect(await tab.getByText(/^weiter-\d+:9100$/).count()).toBeLessThan(more);
      } finally {
        await context.close();
      }
      expect(errors).toEqual([]);
    }, 60_000);
  }

  test("every page keeps the layout rules at 1920, 1440, 1024 and 390 px", async () => {
    const addresses = [
      // the start before the first base, and the page of a base whose deletion stopped
      "/app/pulse",
      "/app/pulse/g6Ts3vL8",
      `/app/pulse/${baseId}`,
      `/app/pulse/${baseId}/sources/s4Cc5Dd6`,
      // the failing source open: its cause, hour and fetches at every width
      `/app/pulse/${baseId}/sources/s7Ee8Ff9`,
      `/app/pulse/${baseId}/sql?sql=SELECT+ts%2C+cpu+FROM+samples`,
      `/app/pulse/${baseId}/settings`,
      `/app/pulse/${baseId}/settings/members`,
      `/app/pulse/${baseId}/settings/retention`,
      `/app/pulse/${baseId}/settings/usage`,
      `/app/pulse/${baseId}/settings/danger`,
      "/admin/pulse?view=bases",
      "/admin/pulse?view=targets",
    ];
    const found: string[] = [];
    for (const view of [wide, desktop, tablet, phone])
      for (const address of addresses) {
        const { context, tab, errors } = await open(view, address);
        try {
          const name = `${address.replace(/^\/(app|admin)\/pulse\/?/, "").replace(/[^a-z0-9]+/gi, "-") || "start"}-${view.width}`;
          // the console is measured as it is used: with a query that ran, its rows and its chart
          if (address.includes("/sql?")) {
            await tab.getByRole("button", { name: "Ausführen" }).click();
            await tab.getByText("24 Zeilen", { exact: false }).first().waitFor();
            await settled(tab);
          }
          await shoot(tab, name);
          for (const problem of (await measureV2Layout(tab, { root: "#root" })).problems) found.push(`${name}: ${problem}`);
          found.push(...errors.map((error) => `${name}: ${error}`));
        } finally {
          await context.close();
        }
      }
    expect(found).toEqual([]);
  }, 300_000);

  test("every state word stands whole at 1440, 1024 and 390, and the sources table spans its pane", async () => {
    const found: string[] = [];
    for (const view of [desktop, tablet, phone])
      for (const address of [`/app/pulse/${baseId}`, `/app/pulse/${baseId}/sources/s7Ee8Ff9`]) {
        const { context, tab, errors } = await open(view, address);
        try {
          const cut = await tab.evaluate(
            (words) => {
              const out: string[] = [];
              for (const element of document.querySelectorAll<HTMLElement>('[data-k2-part="Text"]')) {
                const text = element.textContent?.trim() ?? "";
                if (!words.some((word) => text === word || text.startsWith(`● ${word}`))) continue;
                if (element.scrollWidth > element.clientWidth + 1) out.push(`${text}: cut in its own box`);
                // the nearest box that clips it must hold its whole width
                for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
                  const style = getComputedStyle(box);
                  if (style.overflowX === "visible" && style.textOverflow !== "ellipsis") continue;
                  if (element.getBoundingClientRect().right > box.getBoundingClientRect().right + 1)
                    out.push(`${text}: cut by ${box.tagName}`);
                  break;
                }
              }
              return out;
            },
            ["Noch keine Daten", "Fehler", "Pausiert", "Liefert", "Veraltet"],
          );
          found.push(...cut.map((entry) => `${view.width} ${address}: ${entry}`));
          if (view === desktop && !address.includes("/sources/")) {
            // the table reaches the end of its pane: no room is left after its last column (concept v3, image 01)
            const gap = await tab.evaluate(() => {
              const table = document.querySelector('[data-k2-part="Table"] table');
              const pane = document.querySelector('[data-k2-part="Table"]')?.closest('[data-k2-part="Pane"]');
              return table && pane ? pane.getBoundingClientRect().right - table.getBoundingClientRect().right : -1;
            });
            if (gap > 2 || gap < 0) found.push(`${view.width}: the table ends ${gap} px before its pane`);
            // the hourly bars stand at the end of their cell, under the end-aligned title, not left in the wide rest
            const loose = await tab.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>('[data-k2-part="Table"] td:last-child svg')]
                .map((drawing) => {
                  const cell = drawing.closest("td");
                  if (!cell) return -1;
                  const end = cell.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(cell).paddingRight);
                  return Math.round(end - drawing.getBoundingClientRect().right);
                })
                .filter((room) => room < 0 || room > 1),
            );
            if (loose.length) found.push(`${view.width}: hourly bars stand ${loose.join(", ")} px before their cell's end`);
          }
          found.push(...errors.map((error) => `${view.width} ${address}: ${error}`));
        } finally {
          await context.close();
        }
      }
    expect(found).toEqual([]);
  }, 120_000);

  test("worst-case names, endpoints and counts keep their rows and break nothing (break-ui)", async () => {
    const found: string[] = [];
    // the worst names and counts, and a base without any source
    for (const view of [desktop, phone])
      for (const [variant, address] of [
        // the start with the worst bases in deletion, and the page of the longest of them
        ["worst", "/app/pulse"],
        ["deleting", "/app/pulse"],
        ["worst", "/app/pulse/n3Pa8bR6"],
        ["worst", `/app/pulse/${baseId}`],
        ["worst", `/app/pulse/${baseId}/sources/w1Aa2Bb3`],
        ["empty", `/app/pulse/${baseId}`],
      ] as const) {
        const { context, tab, errors } = await open(view, address, { variant });
        try {
          const name = `${variant}-${address.replace(/[^a-z0-9]+/gi, "-")}-${view.width}`;
          await shoot(tab, name);
          for (const problem of (await measureV2Layout(tab, { root: "#root" })).problems) found.push(`${name}: ${problem}`);
          const wide = await tab.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          if (wide) found.push(`${name}: the page scrolls sideways`);
          found.push(...errors.map((error) => `${name}: ${error}`));
        } finally {
          await context.close();
        }
      }
    expect(found).toEqual([]);
  }, 180_000);

  test("1,000 bases and 1,000 sources keep the page small and scroll", async () => {
    for (const address of [`/app/pulse/${baseId}`]) {
      const { context, tab, errors, ready } = await open(desktop, address, { variant: "huge" });
      try {
        const nodes = await tab.evaluate(() => document.querySelectorAll("*").length);
        const rows = await tab.locator('[data-k2-part="Table"] [data-virtual-index]').count();
        // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
        console.log(`[scale] ${address}: ready ${ready} ms, ${nodes} elements, ${rows} rows`);
        expect(rows).toBeGreaterThan(0);
        expect(rows).toBeLessThanOrEqual(SOURCES_PAGE);
        expect(nodes).toBeLessThan(1500);
        // the sidebar stays bounded however many bases there are: the first ones and the deletions their admin follows
        const entries = await tab.locator('[data-k2-part="Nav"] [data-k2-part="Nav.Item"]').count();
        expect(entries).toBeLessThanOrEqual(NAV_BASES + NAV_DELETING_BASES);
        await tab.mouse.move(700, 500);
        await tab.mouse.wheel(0, 20_000);
        await settled(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 120_000);
});
