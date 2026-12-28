import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { paintedContrast } from "../../../../../../../../packages/ui/test/painted-contrast";
import "../../ssr-test-plugin";
import { app } from "../../../config";
import type { PublicStatus } from "../../../contracts";
import { formatPhone } from "../../../phone-format";
import { cafe, type GuestState, guestStates, saturdayAt, statusAt } from "./guest-page.browser-fixture";

// The two guest pages of a venue on v2, as the server renders them inside the Empfang frame (`MinimalLayout ui="v2"
// reception`) beside a Core that serves v2.css: the guest page in every state of the approved mockup (it reads without a
// script, so the browser gets the server's page alone), and the feedback page, whose form comes alive as its island.
// Layout rules at 390, 1024, 1440 and 1920 px, the column, the venue's plate and colour, the worst case, and the
// feedback flow with a failed send, a rate limit, a send that arrives and feedback that closed meanwhile.
const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { GuestPage, GuestUnavailable, guestReception, feedbackReception } = await import("./guest-page");
const { GuestFeedbackPage } = await import("./feedback/guest-feedback-page");
const { venueMessages } = await import("../../../messages");
const de = venueMessages.resolve(["de"]).t;
type Reception = NonNullable<Parameters<typeof MinimalLayout>[0]["reception"]>;

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type BrowserContext = Awaited<ReturnType<Browser["newContext"]>>;
type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;
type Route = Parameters<Extract<Parameters<Page["route"]>[1], (...args: never[]) => unknown>>[0];

const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shotsDir = process.env.CLOUD_VENUE_GUEST_SHOTS;
const shots = shotsDir ? resolve(import.meta.dir, "../../../..", shotsDir) : undefined;

type View = { name: string; width: number; height: number; touch: boolean };
const phone: View = { name: "390", width: 390, height: 844, touch: true };
const tablet: View = { name: "1024", width: 1024, height: 768, touch: true };
const desktop: View = { name: "1440", width: 1440, height: 900, touch: false };
const wide: View = { name: "1920", width: 1920, height: 1080, touch: false };

/**
 * The page's HTML as the server sends it beside a current Core, which serves v2.css (`withCoreStylesheet`): the Empfang
 * frame with its plate, column and footer (the operator named as the mockup names it), the venue app's colours on the
 * body. Await each one: the Core it stands beside is process-wide while it renders.
 */
const serverPage = async (content: () => JSX.Element, address: string, reception: Reception) => {
  const page: { appUi?: "v2"; appAccent?: string; stylesheets?: "v2" } = {};
  const context = {
    get: (key: string) =>
      key === "page"
        ? page
        : key === "settings"
          ? { app: { name: "Kulturhaus Cloud" } }
          : key === "runtime"
            ? {
                apps: [
                  {
                    id: "legal",
                    routes: [],
                    legalLinks: [
                      { label: "Impressum", href: "/impressum" },
                      { label: "Datenschutz", href: "/datenschutz" },
                    ],
                  },
                ],
              }
            : undefined,
    req: { raw: { headers: new Headers({ "Accept-Language": "de" }), url: `${origin}${address}` } },
  } as unknown as Parameters<typeof MinimalLayout>[0]["c"];
  const html = await withCoreStylesheet(() =>
    renderToString(() =>
      createComponent(MinimalLayout, {
        c: context,
        ui: "v2",
        reception,
        get children() {
          return content();
        },
      }),
    ),
  );
  // beside a Core with v2.css the page links that sheet alone
  expect(page.stylesheets).toBe("v2");
  // the venue app's colour, as the document template puts it on the body of a v2 page
  const accent = app.meta.appearance?.accent;
  const style = [appAccentStyle(accent), appV2InkStyle(accent)].filter(Boolean).join(";");
  return { html, style };
};

// the frames the two routes give the layout (page.tsx)
const guestHtml = (status: PublicStatus | null) =>
  serverPage(
    () => (status ? createComponent(GuestPage, { status, phone: formatPhone }) : createComponent(GuestUnavailable, {})),
    "/app/venue/public/Cafe01",
    guestReception(status, `/app/venue/public/${status?.venue.id ?? "Gone01"}/feedback`, de),
  );
const feedbackHtml = (status: PublicStatus | null) =>
  serverPage(
    () => createComponent(GuestFeedbackPage, { status, backUrl: `/app/venue/public/${status?.venue.id ?? "Gone01"}` }),
    "/app/venue/public/Cafe01/feedback",
    feedbackReception(status, de, "de"),
  );

let browser: Browser;
let css: string;
let island: string;

/** The feedback form's island as the browser runs it: rendered into the server's island in place of hydration. */
const buildIsland = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "feedback/guest-feedback.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-venue-guest-feedback-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Venue guest feedback harness build failed");
  return build.outputs[0]!.text();
};

beforeAll(async () => {
  island = await buildIsland();
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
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

type Feedback = { status: number } | "abort" | "hold";
type Opened = { context: BrowserContext; tab: Page; errors: string[]; sends: unknown[]; release: (status: number) => void };

const open = async (
  view: View,
  rendered: Promise<{ html: string; style: string }>,
  options: { island?: object; answers?: Feedback[]; theme?: "light" | "dark"; textFont?: "plex" | "fallback" } = {},
) => {
  const page = await rendered;
  const theme = options.theme ?? "light";
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: theme,
    timezoneId: "Europe/Berlin",
    locale: "de-DE",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const sends: unknown[] = [];
  const answers = [...(options.answers ?? [])];
  let held: Route | undefined;
  const release = (status: number) => void held?.fulfill({ status, json: {} });
  const script = options.island
    ? `<script id="island-props" type="application/json">${JSON.stringify(options.island)}</script><script src="/island.js"></script>`
    : "";
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/island.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: island });
    // the fonts and the Tabler preset with every one of its font faces, as @k2b/ui builds them
    // Core serves Plex with `font-display: optional` and preloads it, so a page never swaps its text font; this
    // harness serves @k2b/ui's `swap` preset, so a test that measures layout shifts keeps the fallback instead
    if (url.pathname === "/ui/onest.css" && options.textFont === "fallback") return route.fulfill({ contentType: "text/css", body: "" });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    // the installation's logo, which the footer shows beside the operator's name
    if (url.pathname === "/branding/logo")
      return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg"), contentType: "image/svg+xml" });
    if (url.pathname.startsWith("/api/venue/public/") && url.pathname.endsWith("/feedback")) {
      sends.push(JSON.parse(route.request().postData() ?? "null"));
      const answer = answers.shift() ?? { status: 201 };
      if (answer === "abort") return route.abort("failed");
      if (answer === "hold") {
        held = route;
        return;
      }
      return route.fulfill({ status: answer.status, json: answer.status === 201 ? { rating: 4 } : { message: "No" } });
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 404, json: { message: "Not found" } });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        // the document's title, as the route sets it (`c.get("page").title`)
        `<!doctype html><html lang="de" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Venue</title>` +
        `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/ui/tabler.css"><style>${css}</style></head>` +
        `<body class="k2b-ui k2-ui" style="${page.style}">${page.html}${script}</body></html>`,
    });
  });
  await tab.goto(`${origin}/app/venue/public/Cafe01`);
  await tab.evaluate(() => window.document.fonts.ready);
  if (options.island) await tab.waitForSelector("body[data-island-ready]");
  await settled(tab);
  return { context, tab, errors, sends, release } satisfies Opened;
};

/** The page's picture: the whole page, or with `fullPage: false` the window alone, as the mockup's pictures are cut. */
const shoot = async (tab: Page, name: string, fullPage = true) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`), fullPage });
};

/**
 * The layout rules every guest page keeps: no findings in the measurement of the Empfang column, nothing wider than the
 * window, nothing loading. (The page is a port of its mockup's markup, not a composition of v2 parts, so v2's outline
 * rules for Band, Section and Group do not apply to it.)
 */
const expectClean = async (tab: Page, width: number) => {
  // the lines of the port end on the edges of its own columns: the frame's column, and the main and side columns in it;
  // the plate's name is the frame's (the mockup's 26/30 on the phone, outside v2's type roles), so it is not measured here
  const layout = await measureV2Layout(tab, {
    root: "main",
    columns: ".minimal-reception-col, .vg-main, .vg-side",
    untyped: "[data-k2-avatar], [data-k2-glyph], .minimal-reception-house",
  });
  expect(layout.problems).toEqual([]);
  expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  // the first view comes with its data: nothing loads
  expect(await tab.locator('[data-k2-part="Loading"], [aria-busy="true"]').count()).toBe(0);
};

const box = (tab: Page, selector: string) =>
  tab
    .locator(selector)
    .first()
    .evaluate(
      (element) => element.getBoundingClientRect().toJSON() as { left: number; right: number; top: number; bottom: number; width: number },
    );

type Locator = ReturnType<Page["locator"]>;

/** The box of the first element a locator finds. */
const rect = (locator: Locator) =>
  locator
    .first()
    .evaluate(
      (element) => element.getBoundingClientRect().toJSON() as { left: number; right: number; top: number; bottom: number; width: number },
    );

describe("Venue guest page on v2", () => {
  const states: GuestState[] = [
    "mockup",
    "open",
    "later",
    "closed",
    "exception",
    "nosections",
    "nobrand",
    "nofeedback",
    "bar",
    "worst",
    "breaks",
  ];
  for (const state of states)
    for (const view of [phone, tablet, desktop, wide])
      test(`${state} at ${view.name} px keeps the layout rules`, async () => {
        const { context, tab, errors } = await open(view, guestHtml(guestStates[state]()));
        try {
          await expectClean(tab, view.width);
          // the one task stays at the end of the plate on the phone too, and leads to the feedback page
          const rate = tab.getByRole("link", { name: "Bewerten" });
          if (state === "nofeedback") expect(await rate.count()).toBe(0);
          else {
            await rate.waitFor({ state: "visible" });
            expect(await rate.getAttribute("href")).toMatch(/\/app\/venue\/public\/\w+\/feedback$/);
          }
          // the guest page reads without a script: the server's page is all there is
          expect(await tab.locator("main solid-island, main script").count()).toBe(0);
          await shoot(tab, `guest-${state}-${view.name}`);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("the status says now first, then the sections in the admin's order; the week, the changes and the links beside them", async () => {
    const status = guestStates.open();
    const { context, tab } = await open(desktop, guestHtml(status));
    try {
      const main = tab.locator(".vg-main");
      const text = (await main.innerText()).replace(/\s+/g, " ");
      expect(text.indexOf("Geöffnet")).toBeLessThan(text.indexOf("Ab 1. Dezember nur noch Pfandbecher"));
      expect(text).toContain("bis 15:00");
      expect(text).toContain("Morgen geschlossen · Montag ab 08:00");
      const titles = status.sections.filter((section) => section.kind !== "links").map((section) => section.title);
      const places = titles.map((title) => text.indexOf(title));
      expect(places.every((place) => place >= 0)).toBe(true);
      expect(places).toEqual(places.toSorted((a, b) => a - b));
      // the side stands beside the sections, at its fixed width (mockup 300 px)
      const side = await box(tab, ".vg-side");
      const first = await box(tab, ".vg-main");
      expect(side.left).toBeGreaterThan(first.right);
      expect(Math.round(side.width)).toBe(300);
      const sideText = (await tab.locator(".vg-side").innerText()).replace(/\s+/g, " ");
      // the week, then the changes, then the links, as the mockup orders them
      const order = ["Öffnungszeiten", "Geänderte Zeiten", "Kontakt und Wege"].map((title) => sideText.indexOf(title));
      expect(order.every((place) => place >= 0)).toBe(true);
      expect(order).toEqual(order.toSorted((a, b) => a - b));
      expect(text).not.toContain("Kontakt und Wege");
      // today's row stands out; the changes start tomorrow and name their reason
      expect(await tab.locator('.vg-side [aria-current="date"]').count()).toBe(1);
      expect(sideText).toContain("Personalversammlung");
      // each change's reason wraps whole in the narrow column: nothing is cut
      const cut = await tab
        .locator(".vg-side .vg-cr .vg-what")
        .evaluateAll((values) => values.filter((value) => value.scrollWidth > value.clientWidth + 1).length);
      expect(await tab.locator(".vg-side .vg-cr .vg-what").count()).toBeGreaterThan(0);
      expect(cut).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the prices end on the main column's edge, on a wide screen and on the phone", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const column = await box(tab, ".vg-main");
        const prices = await tab
          .getByText(/^\d+,\d{2} €$/)
          .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().right));
        expect(prices.length).toBeGreaterThan(5);
        // one edge for all prices: the column's
        for (const right of prices) expect(Math.abs(column.right - right)).toBeLessThanOrEqual(1);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the venue's plate: its sign and name on top, “Bewerten” in the venue's colour at the row's end, on the phone across the plate under the name; no banner, no head bar", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const plate = tab.locator("main header").first();
        await plate.getByText("Campus-Café Nord").waitFor({ state: "visible" });
        expect(await plate.locator(".minimal-reception-mark").count()).toBe(1);
        const [rate, name, status, whole] = await Promise.all([
          rect(plate.getByRole("link", { name: "Bewerten" })),
          rect(plate.getByText("Campus-Café Nord")),
          box(tab, ".vg-status"),
          rect(plate),
        ]);
        // the one primary at the end of the plate's row; on the phone it takes the plate's width under the name
        if (view.width >= 1024) expect(rate.left).toBeGreaterThan(name.right);
        else {
          expect(rate.top).toBeGreaterThanOrEqual(name.bottom);
          expect(Math.round(rate.width)).toBe(Math.round(whole.width));
        }
        expect(rate.bottom).toBeLessThan(status.top);
        // the frame draws the plate: the page has no bar, banner or workspace of its own
        expect(await tab.locator('[data-k2-part="Bar"], [data-k2-part="Cover"], [data-k2-workspace]').count()).toBe(0);
        // the operator stands quietly in the footer
        await tab.locator("footer").getByText("Kulturhaus Cloud").waitFor({ state: "visible" });
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("phone numbers read as the server wrote them, and a profile keeps its name beside its site", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const links = (await tab.getByRole("region", { name: "Kontakt und Wege" }).innerText()).replace(/\s+/g, " ");
      expect(links).toContain("instagram.example/campuscafenord");
      expect(links).toContain("cafe-nord@example.org");
      expect(links).toContain("+49 30 12345678");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the week follows the sections, under the hero and the content", async () => {
    const { context, tab } = await open(phone, guestHtml(guestStates.open()));
    try {
      const side = await box(tab, ".vg-side");
      const first = await box(tab, ".vg-main");
      expect(side.top).toBeGreaterThanOrEqual(first.bottom - 1);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a closure today says so in the hero and in today's row, in warn", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.exception()));
    try {
      const main = (await tab.locator(".vg-main").innerText()).replace(/\s+/g, " ");
      expect(main).toContain("Heute geschlossen");
      expect(main).toContain("Statt 10:00–15:00 · Inventur");
      expect(main).toContain("Öffnet Montag, 30. Nov. um 08:00");
      expect(await tab.locator('.vg-side [aria-current="date"] .vg-t.vg-warn').innerText()).toBe("Geschlossen");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the worst case keeps its long name, its special opening and eight sections inside the phone's width", async () => {
    const { context, tab } = await open(phone, guestHtml(guestStates.worst()));
    try {
      const text = (await tab.locator("main").innerText()).replace(/\s+/g, " ");
      expect(text).toContain("Sonderöffnung 18:00–23:00 · Lange Nacht der Wissenschaften");
      expect(text).toContain("Geöffnet");
      expect(text).toContain("bis 23:00");
      expect(text).toContain("Morgen 10:00–13:00");
      expect(await tab.getByRole("heading", { level: 1 }).textContent()).toContain("Erdgeschoss");
      expect(await tab.locator(".vg-sec, .vg-note").count()).toBeGreaterThanOrEqual(10);
      // the plate's long name wraps without being cut, and "Bewerten" stays
      const name = await tab
        .locator("main header")
        .first()
        .getByText(/^Studentisches Kultur/)
        .evaluate((element) => ({
          lines: Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight)),
          cut: element.scrollWidth > element.clientWidth + 1,
        }));
      expect(name.lines).toBeGreaterThanOrEqual(2);
      expect(name.cut).toBe(false);
      await tab.getByRole("link", { name: "Bewerten" }).waitFor({ state: "visible" });
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an unknown or switched-off venue shows one page that reveals nothing, with the way to Venues", async () => {
    for (const view of [phone, desktop]) {
      const { context, tab, errors } = await open(view, guestHtml(null));
      try {
        await expectClean(tab, view.width);
        expect(await tab.getByRole("link", { name: "Standorte öffnen" }).getAttribute("href")).toBe("/app/venue");
        await shoot(tab, `guest-unavailable-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});

/** axe-core as @k2b/ui's browser tests load it (resolved from there, so Venue takes on no dependency). */
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", ui), "utf8");

/** The rule violations axe finds on the page as it stands (WCAG 2.0/2.1 A and AA, and best practice). */
const violations = async (tab: Page) => {
  await tab.addScriptTag({ content: axeSource });
  return tab.evaluate(async () => {
    type Found = { id: string; nodes: { target: string[] }[] };
    const axe = (window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Found[] }> } }).axe;
    const result = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] } });
    // the page's one landmark is the layout's main; its parts are named regions, not landmarks of their own
    return result.violations
      .filter((found) => found.id !== "region")
      .map((found) => `${found.id}: ${found.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
};

/** The elements the page moved while it loaded, where the browser reports layout shifts (Chromium); none elsewhere. */
const layoutShifts = (tab: Page) =>
  tab.evaluate(
    () =>
      new Promise<string[]>((done) => {
        if (!PerformanceObserver.supportedEntryTypes.includes("layout-shift")) return done([]);
        type Shift = PerformanceEntry & { sources?: { node?: Node | null }[] };
        const named = (node: Node | null | undefined) =>
          node instanceof Element
            ? `${node.tagName.toLowerCase()}.${[...node.classList].join(".")} ${node.textContent?.slice(0, 24) ?? ""}`
            : "?";
        new PerformanceObserver((list, observer) => {
          observer.disconnect();
          done(list.getEntries().flatMap((entry) => ((entry as Shift).sources ?? []).map((source) => named(source.node))));
        }).observe({ type: "layout-shift", buffered: true });
        // no entry at all is no shift: the observer stays silent, so the next frame answers
        requestAnimationFrame(() => requestAnimationFrame(() => done([])));
      }),
  );

describe("Venue guest page: what the port of the approved mockup brings back", () => {
  test("long names wrap whole: a dish, a notice title and the reason of a change are never cut", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.worst()));
      try {
        const lines = (locator: Locator) =>
          locator.first().evaluate((element) => ({
            lines: Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight)),
            cut: element.scrollWidth > element.clientWidth + 1,
          }));
        const dish = await lines(tab.locator(".vg-mr .vg-n").filter({ hasText: /^Vegane Rote-Bete-Lasagne/ }));
        expect(dish.lines).toBeGreaterThanOrEqual(2);
        expect(dish.cut).toBe(false);
        const notice = await lines(tab.locator(".vg-note b").filter({ hasText: /^Aufzug außer Betrieb/ }));
        expect(notice.lines).toBeGreaterThanOrEqual(2);
        expect(notice.cut).toBe(false);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a section's rows have a quiet line between them, a stronger one under the head and none after the last", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      // the menus, the changed hours and the links: each row's own line under it
      const lists = await tab.locator(".vg-menu, .vg-chg, .vg-links").evaluateAll((elements) =>
        elements.map((list) =>
          [...list.children].map((item) => {
            const row = item.matches(".vg-mr, .vg-cr") ? item : item.firstElementChild!;
            const style = getComputedStyle(row);
            return [Number.parseFloat(style.borderTopWidth), Number.parseFloat(style.borderBottomWidth)];
          }),
        ),
      );
      expect(lists.length).toBe(4);
      for (const rows of lists) {
        expect(rows.length).toBeGreaterThan(1);
        for (const row of rows.slice(0, -1)) expect(row).toEqual([0, 1]);
        expect(rows.at(-1)).toEqual([0, 0]);
      }
      // the line between rows is the quiet one, a step lighter than the line under a section's head
      const [row, head] = await Promise.all([
        tab
          .locator(".vg-mr")
          .first()
          .evaluate((element) => getComputedStyle(element).borderBottomColor),
        tab
          .locator(".vg-head")
          .first()
          .evaluate((element) => getComputedStyle(element).borderBottomColor),
      ]);
      expect(row).not.toBe(head);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("“nächste 30 Tage” follows the changed hours' title on its baseline, quiet", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const head = tab.locator(".vg-head", { hasText: "Geänderte Zeiten" });
        const [title, note] = await Promise.all([rect(head.locator(".vg-title")), rect(head.locator(".vg-count"))]);
        expect(await head.locator(".vg-count").innerText()).toBe("nächste 30 Tage");
        expect(note.left).toBeGreaterThan(title.right);
        expect(Math.abs(title.bottom - note.bottom)).toBeLessThanOrEqual(3);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the week has no head row, starts with Monday and has the scale's axis under its bars", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const week = tab.getByRole("region", { name: "Öffnungszeiten" });
      expect(await week.locator('th, [role="columnheader"]').count()).toBe(0);
      expect((await week.locator(".vg-hr").first().innerText()).replace(/\s+/g, " ")).toBe("Mo 08:00–18:00");
      expect(await week.locator(".vg-hr abbr").first().getAttribute("title")).toBe("Montag");
      expect(await week.locator(".vg-scale .vg-ticks > span").allInnerTexts()).toEqual(["6", "12", "18", "24"]);
      const [last, axis, track] = await Promise.all([
        rect(week.locator(".vg-hr").last()),
        rect(week.locator(".vg-scale .vg-ticks")),
        rect(week.locator(".vg-bar").first()),
      ]);
      expect(axis.top).toBeGreaterThanOrEqual(last.bottom - 1);
      // the axis spans exactly the bars' track
      expect(Math.abs(axis.left - track.left)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(axis.right - track.right)).toBeLessThanOrEqual(0.5);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a change's reason follows its state on the same line; a closure says so in warn, a special opening its hours", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const rows = tab.locator(".vg-cr");
      expect((await rows.nth(0).innerText()).replace(/\s+/g, " ")).toBe("Do., 3. Dez. Geschlossen · Personalversammlung");
      expect((await rows.nth(1).innerText()).replace(/\s+/g, " ")).toBe("Fr., 11. Dez. 18:00–23:00 · Weihnachtsmarkt am Campus");
      const [date, state] = await Promise.all([rect(rows.nth(0).locator(".vg-date")), rect(rows.nth(0).locator("b"))]);
      // the state starts on the date's line, after it
      expect(Math.abs(date.top - state.top)).toBeLessThanOrEqual(2);
      const [closure, words, warn] = await Promise.all([
        rows
          .nth(0)
          .locator("b")
          .evaluate((element) => getComputedStyle(element).color),
        rows
          .nth(1)
          .locator(".vg-what")
          .evaluate((element) => getComputedStyle(element).color),
        tab.evaluate(() => {
          const probe = document.createElement("i");
          probe.style.color = "var(--k2-warn-ink)";
          document.querySelector(".venue-guest")!.append(probe);
          const painted = getComputedStyle(probe).color;
          probe.remove();
          return painted;
        }),
      ]);
      expect(closure).toBe(warn);
      expect(words).not.toBe(warn);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the status's statement is large (30/34) with its time beside it (18/24)", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const type = (selector: string) =>
          tab.locator(selector).evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.fontSize, style.lineHeight, style.fontWeight];
          });
        expect(await type(".vg-figure")).toEqual(["30px", "34px", "600"]);
        expect(await type(".vg-until")).toEqual(["18px", "24px", "600"]);
        const [figure, until] = await Promise.all([box(tab, ".vg-figure"), box(tab, ".vg-until")]);
        expect(until.left).toBeGreaterThan(figure.right);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  for (const view of [desktop, tablet, phone])
    test(`axe finds nothing at ${view.name} px, light and dark, and the page does not shift`, async () => {
      for (const [state, theme] of [
        ["mockup", "light"],
        ["mockup", "dark"],
        ["open", "light"],
        ["worst", "light"],
        ["exception", "light"],
        ["nosections", "light"],
        ["nobrand", "dark"],
      ] as const) {
        const { context, tab } = await open(view, guestHtml(guestStates[state]()), { theme, textFont: "fallback" });
        try {
          expect({ state, moved: await layoutShifts(tab) }).toEqual({ state, moved: [] });
          expect({ state, theme, found: await violations(tab) }).toEqual({ state, theme, found: [] });
        } finally {
          await context.close();
        }
      }
    }, 120_000);

  test("the keyboard reaches “Bewerten” and then every link in reading order, each with a visible focus", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const expected = await tab.locator("main a[href]").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
      const reached: (string | null)[] = [];
      for (let step = 0; step < expected.length; step += 1) {
        await tab.keyboard.press("Tab");
        await settled(tab);
        const focus = await tab.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          const style = getComputedStyle(element);
          // a ring of its own: an outline (the page's links) or v2's focus ring ("Bewerten")
          return { href: element.getAttribute("href"), ring: style.outlineStyle !== "none" || style.boxShadow !== "none" };
        });
        expect(focus.ring).toBe(true);
        reached.push(focus.href);
      }
      expect(reached).toEqual(expected);
      expect(reached[0]).toBe("/app/venue/public/Cafe01/feedback");
      expect(reached).toContain("tel:+493012345678");
    } finally {
      await context.close();
    }
  }, 60_000);
});

/** The painted colours of the venue's accent on the open page, as sRGB channels, and the grounds they stand on. */
const colours = (tab: Page) =>
  tab.evaluate(() => {
    // a computed colour (`rgb(…)`, or `color(srgb 0–1 …)` from a color-mix())
    const channels = (color: string): number[] => {
      const values = (color.match(/[\d.]+/g) ?? []).map(Number);
      return color.startsWith("color(srgb") ? values.slice(0, 3).map((value) => value * 255) : values.slice(0, 3);
    };
    /** The ground an element is painted on: its own background, else the nearest painted ancestor's. */
    const ground = (element: Element | null): number[] => {
      for (let at = element; at; at = at.parentElement) {
        const background = getComputedStyle(at).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") return channels(background);
      }
      return [255, 255, 255];
    };
    const column = document.querySelector("main")!;
    const primary = document.querySelector('[data-k2-part="Button"][data-variant="primary"]');
    const state = document.querySelector(".vg-figure:not(.vg-neutral)");
    const today = document.querySelector('.vg-hr[aria-current="date"]');
    // Read the app palette outside the column, and the venue tint inside it.
    const probe = (property: "color" | "backgroundColor", value: string, scope: Element = column.parentElement!) => {
      const element = document.createElement("i");
      element.style[property] = value;
      scope.append(element);
      const painted = getComputedStyle(element)[property];
      element.remove();
      return painted;
    };
    return {
      accent: column.hasAttribute("data-k2-accent"),
      fill: primary ? getComputedStyle(primary).backgroundColor : "",
      words: primary ? getComputedStyle(primary).color : "",
      fillChannels: primary ? channels(getComputedStyle(primary).backgroundColor) : [],
      wordsChannels: primary ? channels(getComputedStyle(primary).color) : [],
      state: state ? channels(getComputedStyle(state).color) : [],
      stateColor: state ? getComputedStyle(state).color : "",
      stateGround: ground(state),
      stateGroundColor: state ? getComputedStyle(state.closest(".vg-status")!).backgroundColor : "",
      today: today ? getComputedStyle(today).backgroundColor : "",
      accentTint: probe("backgroundColor", "var(--k2-app-tint)", column),
      appPrimary: probe("color", "var(--k2-button-primary)"),
      appText: probe("color", "var(--k2-app-text)"),
    };
  });

const luminance = ([r, g, b]: readonly number[]) => {
  const [lr, lg, lb] = [r!, g!, b!].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};

describe("Venue guest pages: the venue's column, colour and plate", () => {
  for (const [name, accentColor] of [
    ["blue", "#2563eb"],
    ["orange", "#ea580c"],
  ] as const)
    for (const [view, theme] of [
      [desktop, "light"],
      [desktop, "dark"],
      [phone, "light"],
      [tablet, "light"],
      [tablet, "dark"],
    ] as const)
      test(`reception follow-up: ${name} ${theme} at ${view.width}`, async () => {
        const state = guestStates.open();
        const status = { ...state, venue: { ...state.venue, accentColor } };
        const { context, tab, errors } = await open(view, guestHtml(status), { theme });
        try {
          await shoot(tab, `venue-${name}-${theme}-${view.width}`);
          if (view === desktop) {
            const ratios = await paintedContrast(tab, [
              { name: "statusEdge", selector: ".vg-status", property: "borderTopColor", ground: ".vg-status", outside: true },
              { name: "todayEdge", selector: ".vg-today", property: "borderTopColor", ground: ".vg-today", outside: true },
              { name: "statusFill", selector: ".vg-status", property: "backgroundColor", ground: ".vg-status", outside: true },
              { name: "todayFill", selector: ".vg-today", property: "backgroundColor", ground: ".vg-today", outside: true },
              { name: "menuSign", selector: ".vg-ph", property: "backgroundColor", ground: ".vg-ph", outside: true },
              { name: "statusText", selector: ".vg-figure", ground: ".vg-status" },
              { name: "statusSecondary", selector: ".vg-next", ground: ".vg-status" },
              { name: "todayText", selector: ".vg-today .vg-t", ground: ".vg-today" },
              { name: "hoursBar", selector: ".vg-today .vg-bar > i", property: "backgroundColor", ground: ".vg-today .vg-bar" },
              {
                name: "hoursBarOnWash",
                selector: ".vg-today .vg-bar > i",
                property: "backgroundColor",
                ground: ".vg-today",
                outside: true,
              },
            ]);
            console.info(`VENUE_WASH_CONTRAST ${name} ${theme} ${JSON.stringify(ratios)}`);
            for (const [part, ratio] of Object.entries(ratios))
              expect(ratio, `${name} ${theme} ${part}`).toBeGreaterThan(
                part.startsWith("hoursBar") ? 3 : part.endsWith("Text") || part === "statusSecondary" ? 4.5 : 1,
              );
            expect(
              await tab
                .locator(".vg-status, .vg-today")
                .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).borderTopStyle)),
            ).toEqual(["solid", "solid"]);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);

  // the Empfang frame's column: its width less 16 px on each side on the phone, else the width
  const bare = statusAt({ ...cafe, rules: [], changes: [], sections: [] }, saturdayAt("12:00"));
  const cases = [
    { name: "the guest page", html: () => guestHtml(guestStates.open()), column: 960 },
    { name: "the guest page with hours and no sections", html: () => guestHtml(guestStates.nosections()), column: 960 },
    { name: "the guest page with nothing beside the status", html: () => guestHtml(bare), column: 640 },
    { name: "the page that reveals nothing", html: () => guestHtml(null), column: 360 },
    { name: "the feedback page", html: () => feedbackHtml(guestStates.open()), column: 360 },
  ];
  for (const each of cases)
    test(`${each.name} stands in a centred column of ${each.column} px at 1440 and keeps 16 px on each side at 390`, async () => {
      for (const view of [desktop, phone]) {
        const { context, tab } = await open(view, each.html());
        try {
          const column = await box(tab, "main > div");
          expect(Math.round(column.width)).toBe(Math.min(each.column, view.width - 32));
          // centred: the same room on both sides
          expect(Math.abs(column.left - (view.width - column.right))).toBeLessThanOrEqual(0.5);
        } finally {
          await context.close();
        }
      }
    }, 60_000);

  for (const theme of ["light", "dark"] as const)
    test(`${theme}: "Bewerten", the open state and today's row take the venue's colour, readable, on a dark and on a yellow colour`, async () => {
      // the café's warm orange, with and without its banner, and the worst case's pale yellow (#eab308)
      for (const state of ["open", "nobrand", "worst"] as const) {
        const { context, tab } = await open(desktop, guestHtml(guestStates[state]()), { theme });
        try {
          const look = await colours(tab);
          expect(look.accent).toBe(true);
          // The venue's primary uses its accent ink and tint with the same contrast as the status.
          expect(contrast(look.fillChannels, look.wordsChannels)).toBeGreaterThanOrEqual(4.5);
          expect(look.fill).toBe(look.accentTint);
          expect(look.wordsChannels).toEqual(look.state);
          expect(look.words).not.toBe(look.appPrimary);
          // the state "Geöffnet" in the venue's ink, 4.5:1 on the venue's tint it stands on
          expect(contrast(look.state, look.stateGround)).toBeGreaterThanOrEqual(4.5);
          expect(look.stateColor).not.toBe(look.appText);
          // today's row on the same tint as the status
          expect(look.today).toBe(look.stateGroundColor);
          if (state === "open" && theme === "light") await shoot(tab, "guest-accent-light-1440");
          if (state === "open" && theme === "dark") await shoot(tab, "guest-open-dark-1440");
        } finally {
          await context.close();
        }
      }
    }, 90_000);

  test("a venue whose stored colour is no hex colour keeps the app's colour", async () => {
    for (const accentColor of ["orange", ""]) {
      const status = statusAt({ ...cafe, venue: { ...cafe.venue, accentColor } }, saturdayAt("12:00"));
      // one after the other: each renders beside the Core it stands in for
      for (const render of [() => guestHtml(status), () => feedbackHtml(status)]) {
        const { context, tab, errors } = await open(desktop, render());
        try {
          const look = await colours(tab);
          expect(look.accent).toBe(false);
          // "Bewerten" (on the feedback page the head has none) and the state in the app's colours, not the venue's
          if (look.fill) expect(look.words).toBe(look.appPrimary);
          if (look.stateColor) expect(look.stateColor).toBe(look.appText);
          await expectClean(tab, desktop.width);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 60_000);

  test("390 px: the plate leads with the venue's strong square sign, its logo or its icon on its colour, and keeps “Bewerten”", async () => {
    for (const state of ["open", "bar", "mockup"] as const) {
      const { context, tab } = await open(phone, guestHtml(guestStates[state]()));
      try {
        const plate = tab.locator("main header").first();
        await plate.getByRole("link", { name: "Bewerten" }).waitFor({ state: "visible" });
        const mark = await plate.locator(".minimal-reception-mark").evaluate((element) => {
          const box = element.getBoundingClientRect();
          return {
            size: [box.width, box.height],
            round: Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) >= box.width / 2,
            picture: element.querySelector("img") !== null,
          };
        });
        // the mockup's 44 px tile, square with rounded corners, never the round avatar
        expect(mark.size).toEqual([44, 44]);
        expect(mark.round).toBe(false);
        // the café's logo stands in its mark; a venue without a logo shows its icon on its colour
        expect(mark.picture).toBe(state === "open");
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
      } finally {
        await context.close();
      }
    }
  }, 60_000);
});

describe("Venue feedback page on v2", () => {
  const cafe = () => guestStates.open();
  const islandProps = () => ({ venueId: "Cafe01", venueName: "Campus-Café Nord", backUrl: "/app/venue/public/Cafe01" });
  const send = (tab: Page, name: "Feedback senden" | "Erneut senden" = "Feedback senden") => tab.getByRole("button", { name }).click();
  const comment = "Der Dal war super, nur die Schlange an der Kasse war mittags ziemlich lang.";

  for (const view of [phone, tablet, desktop, wide])
    test(`the empty form at ${view.name} px asks for stars first and keeps the layout rules`, async () => {
      const { context, tab, errors } = await open(view, feedbackHtml(cafe()), { island: islandProps() });
      try {
        await expectClean(tab, view.width);
        await tab.getByText("Wie war dein Besuch?").waitFor({ state: "visible" });
        await tab.getByText("Wähle 1 bis 5 Sterne.").waitFor({ state: "visible" });
        expect(await tab.getByRole("button", { name: "Feedback senden" }).isDisabled()).toBe(true);
        // nothing is chosen before the guest chooses
        expect(await tab.getByRole("radio", { checked: true }).count()).toBe(0);
        expect(await tab.getByRole("textbox", { name: "Kommentar" }).getAttribute("maxlength")).toBe("2000");
        expect(await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).getAttribute("href")).toBe("/app/venue/public/Cafe01");
        await shoot(tab, `feedback-empty-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a failed send keeps the stars and the comment and offers “Erneut senden”; the next send arrives and says what arrived", async () => {
    for (const view of [phone, desktop]) {
      const { context, tab, errors, sends, release } = await open(view, feedbackHtml(cafe()), {
        island: islandProps(),
        answers: ["abort", "hold"],
      });
      try {
        await tab.getByRole("radio", { name: "4 von 5 Sternen" }).click();
        await tab.getByText("4 von 5 · Gut").waitFor({ state: "visible" });
        await tab.getByRole("textbox", { name: "Kommentar" }).fill(comment);
        await send(tab);
        await tab.getByText("Nicht gesendet").waitFor();
        await tab.getByText("Die Verbindung ist abgebrochen. Deine Sterne und dein Kommentar sind noch da.").waitFor({ state: "visible" });
        expect(await tab.getByRole("radio", { name: "4 von 5 Sternen" }).isChecked()).toBe(true);
        expect(await tab.getByRole("textbox", { name: "Kommentar" }).inputValue()).toBe(comment);
        await expectClean(tab, view.width);
        await shoot(tab, `feedback-failed-${view.name}`);

        // while it sends, the comment is locked and a second press does nothing
        await send(tab, "Erneut senden");
        await tab.waitForFunction(() => document.querySelector("textarea")?.disabled === true);
        await tab.getByRole("button", { name: "Erneut senden" }).click({ force: true });
        expect(sends.length).toBe(2);
        release(201);
        await tab.locator("main").getByText("Danke für dein Feedback!").waitFor();
        const thanks = (await tab.locator("main").innerText()).replace(/\s+/g, " ");
        expect(thanks).toContain("Es ist anonym angekommen.");
        // the stars that were sent, as one picture with their words
        expect(await tab.getByRole("img", { name: "4 von 5 Sternen" }).count()).toBe(1);
        expect(thanks).toContain(comment);
        expect(await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).getAttribute("href")).toBe("/app/venue/public/Cafe01");
        expect(sends).toEqual([
          { rating: 4, comment },
          { rating: 4, comment },
        ]);
        await expectClean(tab, view.width);
        await shoot(tab, `feedback-thanks-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a chosen rating fills its stars and says its words under them", async () => {
    for (const view of [phone, desktop]) {
      const { context, tab, errors } = await open(view, feedbackHtml(cafe()), { island: islandProps() });
      try {
        await tab.getByRole("radio", { name: "4 von 5 Sternen" }).click();
        await tab.getByText("4 von 5 · Gut").waitFor();
        expect(await tab.getByRole("button", { name: "Feedback senden" }).isEnabled()).toBe(true);
        await expectClean(tab, view.width);
        await shoot(tab, `feedback-chosen-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("too many ratings from one network say so in the same place, and the form stays", async () => {
    const { context, tab, sends } = await open(desktop, feedbackHtml(cafe()), { island: islandProps(), answers: [{ status: 429 }] });
    try {
      await tab.getByRole("radio", { name: "5 von 5 Sternen" }).click();
      await send(tab);
      await tab.getByText("Zu viele Bewertungen aus diesem Netz in kurzer Zeit. Versuch es in einer Minute noch mal.").waitFor();
      expect(await tab.getByRole("button", { name: "Erneut senden" }).isEnabled()).toBe(true);
      // a rating without a comment sends the chosen stars and no comment
      expect(sends).toEqual([{ rating: 5, comment: null }]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("feedback that closed between loading and sending shows the closed page in place", async () => {
    const { context, tab } = await open(desktop, feedbackHtml(cafe()), { island: islandProps(), answers: [{ status: 400 }] });
    try {
      await tab.getByRole("radio", { name: "3 von 5 Sternen" }).click();
      await send(tab);
      await tab.getByRole("heading", { name: "Feedback ist gerade geschlossen" }).waitFor();
      await tab.getByText("Campus-Café Nord nimmt im Moment keine Bewertungen an.").waitFor({ state: "visible" });
      expect(await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).getAttribute("href")).toBe("/app/venue/public/Cafe01");
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, tablet, desktop, wide])
    test(`a venue without feedback says so at ${view.name} px, with the way back to its page`, async () => {
      const closed = { ...cafe(), venue: { ...cafe().venue, feedbackEnabled: false } };
      const { context, tab, errors } = await open(view, feedbackHtml(closed));
      try {
        await expectClean(tab, view.width);
        await tab.getByText("Feedback ist gerade geschlossen").waitFor({ state: "visible" });
        expect(await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).getAttribute("href")).toBe("/app/venue/public/Cafe01");
        expect(await tab.locator("main solid-island").count()).toBe(0);
        await shoot(tab, `feedback-closed-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("the port of the mockup: the question as the page's title, send across the column, the way back quiet and centred under it", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, feedbackHtml(cafe()), { island: islandProps() });
      try {
        // the question in the lead role (18/24), the page's one h1, what is stored under it
        const title = tab.getByRole("heading", { level: 1 });
        expect(await title.innerText()).toBe("Wie war dein Besuch?");
        expect(
          await title.evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.fontSize, style.lineHeight, style.fontWeight];
          }),
        ).toEqual(["18px", "24px", "600"]);
        // nothing draws a line inside the form: no band or bar of v2 between its parts
        expect(await tab.locator('.venue-feedback [data-k2-part="Band"], .venue-feedback [data-k2-part="Bar"]').count()).toBe(0);
        const [back, send, column] = await Promise.all([
          rect(tab.getByRole("link", { name: "Campus-Café Nord ansehen" })),
          rect(tab.getByRole("button", { name: "Feedback senden" })),
          rect(tab.locator(".venue-feedback")),
        ]);
        expect(Math.round(send.width)).toBe(Math.round(column.width));
        expect(back.top).toBeGreaterThanOrEqual(send.bottom);
        expect(Math.abs(back.left - column.left - (column.right - back.right))).toBeLessThanOrEqual(1);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the plate names the venue with its state of now; the operator stands in the footer", async () => {
    const { context, tab } = await open(desktop, feedbackHtml(cafe()), { island: islandProps() });
    try {
      const plate = tab.locator("main header").first();
      await plate.getByText("Campus-Café Nord").waitFor({ state: "visible" });
      await plate.getByText("Geöffnet bis 15:00").waitFor({ state: "visible" });
      // the feedback page has no action of its own in the plate
      expect(await plate.getByRole("link").count()).toBe(0);
      await tab.locator("footer").getByText("Kulturhaus Cloud").waitFor({ state: "visible" });
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed send says so in a tinted notice under the fields, and the thanks echo the stars and the comment on a quiet ground", async () => {
    const { context, tab, release } = await open(desktop, feedbackHtml(cafe()), { island: islandProps(), answers: ["abort", "hold"] });
    try {
      await tab.getByRole("radio", { name: "4 von 5 Sternen" }).click();
      await tab.getByRole("textbox", { name: "Kommentar" }).fill(comment);
      await send(tab);
      const notice = tab.getByRole("alert").filter({ hasText: "Nicht gesendet" });
      await notice.waitFor();
      const [box, field] = await Promise.all([rect(notice), rect(tab.getByRole("textbox", { name: "Kommentar" }))]);
      expect(box.top).toBeGreaterThan(field.bottom);
      expect(
        await notice.evaluate((element) => [getComputedStyle(element).borderTopWidth, getComputedStyle(element).borderTopLeftRadius]),
      ).toEqual(["0px", "10px"]);
      await send(tab, "Erneut senden");
      release(201);
      await tab.getByRole("heading", { name: "Danke für dein Feedback!" }).waitFor();
      await settled(tab);
      const echo = tab.locator(".vf-echo");
      // the stars first, then the comment in German quotes
      expect(await echo.locator('[data-k2-part="Rating"]').count()).toBe(1);
      expect(await echo.locator("q").innerText()).toBe(comment);
      expect(await echo.locator("q").evaluate((element) => getComputedStyle(element).quotes)).toBe('"„" "“"');
      expect(
        await echo.evaluate((element) => [getComputedStyle(element).borderTopWidth, getComputedStyle(element).borderTopLeftRadius]),
      ).toEqual(["0px", "10px"]);
      // the one way on spans the column under what arrived
      const [way, column, arrived] = await Promise.all([
        rect(tab.getByRole("link", { name: "Campus-Café Nord ansehen" })),
        rect(tab.locator(".venue-feedback")),
        rect(echo),
      ]);
      expect(Math.round(way.width)).toBe(Math.round(column.width));
      expect(way.top).toBeGreaterThan(arrived.bottom);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, tablet, phone])
    test(`axe finds nothing on the feedback page at ${view.name} px, in each state and in dark, and the page does not shift`, async () => {
      const closed = { ...cafe(), venue: { ...cafe().venue, feedbackEnabled: false } };
      for (const [state, theme] of [
        ["empty", "light"],
        ["failed", "light"],
        ["sent", "light"],
        ["closed", "light"],
        ["empty", "dark"],
      ] as const) {
        const { context, tab, release } = await open(view, feedbackHtml(state === "closed" ? closed : cafe()), {
          island: state === "closed" ? undefined : islandProps(),
          answers: state === "failed" ? ["abort"] : ["hold"],
          theme,
          textFont: "fallback",
        });
        try {
          expect({ state, moved: await layoutShifts(tab) }).toEqual({ state, moved: [] });
          if (state === "failed" || state === "sent") {
            await tab.getByRole("radio", { name: "4 von 5 Sternen" }).click();
            await send(tab);
            if (state === "sent") release(201);
            await tab.getByRole("heading", { name: state === "sent" ? "Danke für dein Feedback!" : "Wie war dein Besuch?" }).waitFor();
            if (state === "failed") await tab.getByText("Nicht gesendet").waitFor();
            await settled(tab);
          }
          expect({ state, theme, found: await violations(tab) }).toEqual({ state, theme, found: [] });
        } finally {
          await context.close();
        }
      }
    }, 120_000);

  test("the keyboard goes from the stars to the comment and the way back, and once rated through send to the way back", async () => {
    const { context, tab } = await open(desktop, feedbackHtml(cafe()), { island: islandProps() });
    try {
      const focused = async () => {
        await tab.keyboard.press("Tab");
        await settled(tab);
        return tab.evaluate(() => {
          const element = document.activeElement as HTMLElement;
          if (element.getAttribute("role") === "radio" || (element as HTMLInputElement).type === "radio") return "stars";
          if (element.tagName === "TEXTAREA") return "comment";
          return element.textContent?.trim() ?? "";
        });
      };
      // the form's controls in their order (the plate of this page has no link of its own); send waits for the stars
      const order: string[] = [];
      for (let step = 0; step < 4; step += 1) order.push(await focused());
      const at = order.indexOf("stars");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(order.slice(at + 1, at + 3)).toEqual(["comment", "Campus-Café Nord ansehen"]);
      // the arrows choose a star; then send takes the focus after the comment, before the way back
      await tab.getByRole("radio", { name: "1 von 5 Sternen" }).focus();
      await tab.keyboard.press("ArrowRight");
      await tab.waitForFunction(() =>
        [...document.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Feedback senden" && !button.disabled),
      );
      expect(await tab.getByRole("button", { name: "Feedback senden" }).isEnabled()).toBe(true);
      await tab.getByRole("textbox", { name: "Kommentar" }).focus();
      expect(await focused()).toBe("Feedback senden");
      expect(await focused()).toBe("Campus-Café Nord ansehen");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the worst case names the way back in general words and fits the phone", async () => {
    const worst = guestStates.worst();
    const { context, tab, errors } = await open(phone, feedbackHtml(worst), {
      island: { venueId: worst.venue.id, venueName: worst.venue.name, backUrl: `/app/venue/public/${worst.venue.id}` },
    });
    try {
      await expectClean(tab, phone.width);
      await tab.getByRole("link", { name: "Zur Seite des Orts" }).waitFor({ state: "visible" });
      await shoot(tab, "feedback-worst-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("Venue guest pages: the motifs of the approved mockup (cloud-dev/core-besucherseiten-v2 v3, 26 to 28)", () => {
  const comment = "Suppe super, nur die Schlange war lang.";
  const mockup = () => guestStates.mockup();
  const islandProps = () => ({ venueId: "Cafe02", venueName: "Campus-Café Nord", backUrl: "/app/venue/public/Cafe02" });

  for (const view of [desktop, phone])
    test(`26, 27 and 28 at ${view.name} px: the mockup's café, its form with four stars and a comment, and the thanks`, async () => {
      const guest = await open(view, guestHtml(mockup()));
      try {
        await expectClean(guest.tab, view.width);
        const words = (await guest.tab.locator(".vg-status").innerText()).replace(/\s+/g, " ");
        expect(words).toBe("Geöffnet bis 15:00 Morgen 08:00–15:00");
        expect((await guest.tab.locator(".vg-hr").nth(3).innerText()).replace(/\s+/g, " ")).toBe("Do 08–15, 17–20");
        await shoot(guest.tab, `26-standort-${view.name}`, false);
        expect(guest.errors).toEqual([]);
      } finally {
        await guest.context.close();
      }
      const form = await open(view, feedbackHtml(mockup()), { island: islandProps(), answers: ["hold"] });
      try {
        await form.tab.getByRole("radio", { name: "4 von 5 Sternen" }).click();
        await form.tab.getByText("4 von 5 · Gut").waitFor({ state: "visible" });
        await form.tab.getByRole("textbox", { name: "Kommentar" }).fill(comment);
        await form.tab.getByRole("textbox", { name: "Kommentar" }).blur();
        await settled(form.tab);
        await expectClean(form.tab, view.width);
        await shoot(form.tab, `27-standort-feedback-${view.name}`, false);
        await form.tab.getByRole("button", { name: "Feedback senden" }).click();
        form.release(201);
        await form.tab.getByRole("heading", { name: "Danke für dein Feedback!" }).waitFor();
        await settled(form.tab);
        await expectClean(form.tab, view.width);
        expect((await form.tab.locator(".vf-echo q").innerText()).trim()).toBe(comment);
        await shoot(form.tab, `28-standort-danke-${view.name}`, false);
        expect(form.errors).toEqual([]);
      } finally {
        await form.context.close();
      }
    }, 90_000);
});
