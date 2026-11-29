import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appAccentStyle, appV2InkStyle } from "@k2b/cloud/ssr/app-appearance";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../ui/test/browser";
import "../../ssr-test-plugin";
import { app } from "../../../config";
import type { PublicStatus } from "../../../contracts";
import { formatPhone } from "../../../phone-format";
import { cafe, type GuestState, guestStates, saturdayAt, statusAt } from "./guest-page.browser-fixture";

// The two guest pages of a venue on v2, as the server renders them inside `MinimalLayout ui="v2"` beside a Core that
// serves v2.css: the guest page in every state of the approved mockup (it reads without a script, so the browser gets
// the server's page alone), and the feedback page, whose form comes alive as its island. Layout rules at 390, 1024,
// 1440 and 1920 px, the measure, the venue's colour and mark, the worst case, and the feedback flow with a failed send,
// a rate limit, a send that arrives and feedback that closed meanwhile.
const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { GuestPage, GuestUnavailable, guestMeasure } = await import("./guest-page");
const { GuestFeedbackPage } = await import("./feedback/guest-feedback-page");

type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type BrowserContext = Awaited<ReturnType<Browser["newContext"]>>;
type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;
type Route = Parameters<Extract<Parameters<Page["route"]>[1], (...args: never[]) => unknown>>[0];

const ui = resolve(import.meta.dir, "../../../../../ui");
const origin = "https://cloud.example.test";
const shotsDir = process.env.CLOUD_VENUE_GUEST_SHOTS;
const shots = shotsDir ? resolve(import.meta.dir, "../../../..", shotsDir) : undefined;

type View = { name: string; width: number; height: number; touch: boolean };
const phone: View = { name: "390", width: 390, height: 844, touch: true };
const tablet: View = { name: "1024", width: 1024, height: 768, touch: true };
const desktop: View = { name: "1440", width: 1440, height: 900, touch: false };
const wide: View = { name: "1920", width: 1920, height: 1080, touch: false };

/**
 * The page's HTML as the server sends it beside a current Core, which serves v2.css (`withCoreStylesheet`): the layout's
 * frame, measure and footer, the venue app's colours on the body. Await each one: the Core it stands beside is
 * process-wide while it renders.
 */
const serverPage = async (content: () => JSX.Element, address: string, measure: "page" | "task") => {
  const page: { appUi?: "v2"; appAccent?: string; stylesheets?: "v2" } = {};
  const context = {
    get: (key: string) =>
      key === "page"
        ? page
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
        measure,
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

// the measures the two routes give the layout (page.tsx)
const guestHtml = (status: PublicStatus | null) =>
  serverPage(
    () =>
      status
        ? createComponent(GuestPage, { status, feedbackUrl: `/app/venue/public/${status.venue.id}/feedback`, phone: formatPhone })
        : createComponent(GuestUnavailable, {}),
    "/app/venue/public/Cafe01",
    guestMeasure(status),
  );
const feedbackHtml = (status: PublicStatus | null) =>
  serverPage(
    () => createComponent(GuestFeedbackPage, { status, backUrl: `/app/venue/public/${status?.venue.id ?? "Gone01"}` }),
    "/app/venue/public/Cafe01/feedback",
    "task",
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
    if (url.pathname === "/ui/plex.css" && options.textFont === "fallback") return route.fulfill({ contentType: "text/css", body: "" });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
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
        `<link rel="stylesheet" href="${origin}/ui/plex.css"><link rel="stylesheet" href="${origin}/ui/tabler.css"><style>${css}</style></head>` +
        `<body class="k2b-ui k2-ui" style="${page.style}">${page.html}${script}</body></html>`,
    });
  });
  await tab.goto(`${origin}/app/venue/public/Cafe01`);
  await tab.evaluate(() => window.document.fonts.ready);
  if (options.island) await tab.waitForSelector("body[data-island-ready]");
  await settled(tab);
  return { context, tab, errors, sends, release } satisfies Opened;
};

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
};

/** The layout rules every guest page keeps: no findings in the outline or the measurement, nothing wider than the window. */
const expectClean = async (tab: Page, width: number) => {
  const outline = await describeV2Page(tab, "main");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
  const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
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
  const states: GuestState[] = ["open", "later", "closed", "exception", "nosections", "nobrand", "nofeedback", "bar", "worst", "breaks"];
  for (const state of states)
    for (const view of [phone, tablet, desktop, wide])
      test(`${state} at ${view.name} px keeps the layout rules`, async () => {
        const { context, tab, errors } = await open(view, guestHtml(guestStates[state]()));
        try {
          await expectClean(tab, view.width);
          // the one task stays in the head on the phone too, and leads to the feedback page
          const rate = tab.getByRole("link", { name: "Bewerten" });
          if (state === "nofeedback") expect(await rate.count()).toBe(0);
          else {
            expect(await rate.isVisible()).toBe(true);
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

  test("the hero says now first, then the sections in the admin's order, with the week beside them on a wide screen", async () => {
    const status = guestStates.open();
    const { context, tab } = await open(desktop, guestHtml(status));
    try {
      const main = tab.locator(".vg-main");
      const text = (await main.innerText()).replace(/\s+/g, " ");
      expect(text.indexOf("Geöffnet")).toBeLessThan(text.indexOf("Ab 1. Dezember nur noch Pfandbecher"));
      expect(text).toContain("bis 15:00");
      expect(text).toContain("Morgen geschlossen · Montag ab 08:00");
      const titles = status.sections.map((section) => section.title);
      const places = titles.map((title) => text.indexOf(title));
      expect(places.every((place) => place >= 0)).toBe(true);
      expect(places).toEqual(places.toSorted((a, b) => a - b));
      // the week stands beside the sections, at its fixed width
      const side = await box(tab, ".vg-side");
      const first = await box(tab, ".vg-main");
      expect(side.left).toBeGreaterThan(first.left);
      expect(Math.round(side.width)).toBe(360);
      expect(await tab.locator(".vg-side").innerText()).toContain("Öffnungszeiten");
      // today's row stands out; the changes start tomorrow and name their reason
      expect(await tab.locator('.vg-side [aria-current="date"]').count()).toBe(1);
      const side_text = await tab.locator(".vg-side").innerText();
      expect(side_text).toContain("Geänderte Zeiten");
      expect(side_text).toContain("Personalversammlung");
      // each change's reason wraps whole in the narrow column: nothing is cut
      const cut = await tab
        .locator(".vg-side .vg-cr .vg-v")
        .evaluateAll((values) => values.filter((value) => value.scrollWidth > value.clientWidth + 1).length);
      expect(cut).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the prices end with the reading measure on a wide screen, and at the column's edge on the phone", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const column = await box(tab, ".vg-main");
        const prices = await tab
          .getByText(/^\d+,\d{2} €$/)
          .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().right));
        expect(prices.length).toBeGreaterThan(5);
        // one edge for all prices
        expect(Math.max(...prices) - Math.min(...prices)).toBeLessThanOrEqual(1);
        // on a wide screen 720 px of text from the text edge (20 px), as the mockup's menu; on the phone the column's edge
        if (view.width >= 768) for (const right of prices) expect(Math.round(right - column.left)).toBe(740);
        else for (const right of prices) expect(column.right - right).toBeLessThanOrEqual(24);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("the venue's banner runs across both columns under the head; without one nothing stands there", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const cover = await box(tab, '[data-k2-part="Cover"]');
        const outer = await box(tab, '[data-k2-part="Pane"]');
        expect(Math.round(cover.width)).toBe(Math.round(outer.width));
        expect(cover.bottom - cover.top).toBeGreaterThanOrEqual(120);
        expect(cover.bottom - cover.top).toBeLessThanOrEqual(180);
        const hero = await box(tab, ".vg-hero");
        expect(hero.top).toBeGreaterThanOrEqual(cover.bottom - 1);
      } finally {
        await context.close();
      }
    }
    const plain = await open(desktop, guestHtml(guestStates.nobrand()));
    try {
      expect(await plain.tab.locator('[data-k2-part="Cover"]').count()).toBe(0);
    } finally {
      await plain.context.close();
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
      expect(await tab.locator('.vg-side [aria-current="date"] .vg-v.vg-warn').innerText()).toBe("Geschlossen");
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
      expect(await tab.getByRole("heading", { level: 1 }).innerText()).toContain("Erdgeschoss");
      expect(await tab.locator(".vg-sec, .vg-ntc").count()).toBeGreaterThanOrEqual(10);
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
        const dish = await lines(tab.locator(".vg-t1").filter({ hasText: /^Vegane Rote-Bete-Lasagne/ }));
        expect(dish.lines).toBeGreaterThanOrEqual(2);
        expect(dish.cut).toBe(false);
        const notice = await lines(tab.locator(".vg-ntc b").filter({ hasText: /^Aufzug außer Betrieb/ }));
        expect(notice.lines).toBeGreaterThanOrEqual(2);
        expect(notice.cut).toBe(false);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a section's rows have a quiet line between them, none above the first and none after the last", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const lists = await tab.locator(".vg-rows, .vg-chg").evaluateAll((elements) =>
        elements.map((list) =>
          [...list.children].map((row) => {
            const style = getComputedStyle(row);
            return [Number.parseFloat(style.borderTopWidth), Number.parseFloat(style.borderBottomWidth)];
          }),
        ),
      );
      expect(lists.length).toBe(4);
      for (const rows of lists) {
        expect(rows.length).toBeGreaterThan(1);
        expect(rows[0]).toEqual([0, 0]);
        for (const row of rows.slice(1)) expect(row).toEqual([1, 0]);
      }
      // the line is the quiet one, a step lighter than the line between sections
      const [row, section] = await Promise.all([
        tab
          .locator(".vg-rows > li + li")
          .first()
          .evaluate((element) => getComputedStyle(element).borderTopColor),
        tab
          .locator(".vg-main > .vg-sec + .vg-sec")
          .first()
          .evaluate((element) => getComputedStyle(element).borderTopColor),
      ]);
      expect(row).not.toBe(section);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("“nächste 30 Tage” sits at the end of the changed hours' head, on the title's line", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const head = tab.locator(".vg-shead", { hasText: "Geänderte Zeiten" });
        const [title, note, row] = await Promise.all([rect(head.locator("h2")), rect(head.locator(".vg-note")), rect(head)]);
        expect(await head.locator(".vg-note").innerText()).toBe("nächste 30 Tage");
        expect(Math.abs((title.top + title.bottom) / 2 - (note.top + note.bottom) / 2)).toBeLessThanOrEqual(3);
        expect(Math.abs(note.right - row.right)).toBeLessThanOrEqual(1);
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
      expect((await week.locator(".vg-hr").first().innerText()).replace(/\s+/g, " ")).toBe("Montag 08:00–18:00");
      expect(await week.locator(".vg-axis .vg-sc > span").allInnerTexts()).toEqual(["6", "12", "18", "24"]);
      const [last, axis, track] = await Promise.all([
        rect(week.locator(".vg-hr").last()),
        rect(week.locator(".vg-axis .vg-sc")),
        rect(week.locator(".vg-range").first()),
      ]);
      expect(axis.top).toBeGreaterThanOrEqual(last.bottom - 1);
      // the axis spans exactly the bars' track
      expect(Math.abs(axis.left - track.left)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(axis.right - track.right)).toBeLessThanOrEqual(0.5);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a change's reason follows its state on the same line, and a special opening carries a grey dot", async () => {
    const { context, tab } = await open(desktop, guestHtml(guestStates.open()));
    try {
      const rows = tab.locator(".vg-cr");
      expect((await rows.nth(0).innerText()).replace(/\s+/g, " ")).toBe("Do., 3. Dez. Geschlossen · Personalversammlung");
      const state = await rect(rows.nth(0).locator("b"));
      const words = await rect(rows.nth(0).locator(".vg-why-text"));
      // the reason starts on the state's line, after it
      expect(Math.abs(words.top - state.top)).toBeLessThanOrEqual(2);
      const dots = await rows
        .locator(".vg-dot")
        .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).backgroundColor));
      const grey = await tab.evaluate(() => {
        const probe = document.createElement("i");
        probe.style.backgroundColor = "var(--k2-n400)";
        document.querySelector(".venue-guest")!.append(probe);
        const painted = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return painted;
      });
      // closed, special opening, closed
      expect(dots[1]).toBe(grey);
      expect(dots[0]).not.toBe(grey);
      expect(dots[2]).toBe(dots[0]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the hero's statement is large (30/34) with its time beside it (18/24)", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, guestHtml(guestStates.open()));
      try {
        const type = (selector: string) =>
          tab.locator(selector).evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.fontSize, style.lineHeight, style.fontWeight];
          });
        expect(await type(".vg-figure")).toEqual(["30px", "34px", "600"]);
        expect(await type(".vg-until")).toEqual(["18px", "24px", "500"]);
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
    const workspace = document.querySelector("[data-k2-workspace]")!;
    const primary = document.querySelector('[data-k2-part="Button"][data-variant="primary"]');
    const state = document.querySelector(".vg-figure:not(.vg-neutral)");
    const today = document.querySelector('.vg-hr[aria-current="date"] .vg-range > i');
    // what the app's own colour paints on this page, outside the Workspace and its accent
    const probe = (property: "color" | "backgroundColor", value: string) => {
      const element = document.createElement("i");
      element.style[property] = value;
      workspace.parentElement!.append(element);
      const painted = getComputedStyle(element)[property];
      element.remove();
      return painted;
    };
    return {
      accent: workspace.hasAttribute("data-k2-accent"),
      fill: primary ? getComputedStyle(primary).backgroundColor : "",
      words: primary ? getComputedStyle(primary).color : "",
      fillChannels: primary ? channels(getComputedStyle(primary).backgroundColor) : [],
      wordsChannels: primary ? channels(getComputedStyle(primary).color) : [],
      state: state ? channels(getComputedStyle(state).color) : [],
      stateColor: state ? getComputedStyle(state).color : "",
      stateGround: ground(state),
      today: today ? getComputedStyle(today).backgroundColor : "",
      appPrimary: probe("backgroundColor", "var(--k2-primary)"),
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

describe("Venue guest pages: the venue's measure, colour and mark", () => {
  // the card's width: the whole window on the phone, else the measure (1200 for a page, 560 for one task)
  const cases = [
    { name: "the guest page", html: () => guestHtml(guestStates.open()), measure: 1200 },
    { name: "the guest page without sections", html: () => guestHtml(guestStates.nosections()), measure: 560 },
    { name: "the page that reveals nothing", html: () => guestHtml(null), measure: 560 },
    { name: "the feedback page", html: () => feedbackHtml(guestStates.open()), measure: 560 },
  ];
  for (const each of cases)
    test(`${each.name} stands as a centred card of ${each.measure} px at 1440 and spans the phone at 390`, async () => {
      for (const view of [desktop, phone]) {
        const { context, tab } = await open(view, each.html());
        try {
          const card = await box(tab, "[data-k2-workspace]");
          expect(Math.round(card.width)).toBe(view.width < 768 ? view.width : each.measure);
          // centred: the same room on both sides
          expect(Math.abs(card.left - (view.width - card.right))).toBeLessThanOrEqual(0.5);
          if (view.width >= 768) expect(card.top).toBe(48);
          else expect(card.top).toBe(0);
        } finally {
          await context.close();
        }
      }
    }, 60_000);

  for (const theme of ["light", "dark"] as const)
    test(`${theme}: "Bewerten", the open state and today's bar take the venue's colour, readable, on a dark and on a yellow colour`, async () => {
      // the café's warm orange, with and without its banner, and the worst case's pale yellow (#eab308)
      for (const state of ["open", "nobrand", "worst"] as const) {
        const { context, tab } = await open(desktop, guestHtml(guestStates[state]()), { theme });
        try {
          const look = await colours(tab);
          expect(look.accent).toBe(true);
          // the primary's words keep 4.5:1 on its fill; the orange keeps it with white, so it is the fill itself
          expect(contrast(look.fillChannels, look.wordsChannels)).toBeGreaterThanOrEqual(4.5);
          if (state !== "worst") expect(look.fillChannels.map(Math.round)).toEqual([194, 65, 12]);
          expect(look.fill).not.toBe(look.appPrimary);
          // the state "Geöffnet" in the venue's ink, 4.5:1 on its ground (the surface, or the tint without a banner)
          expect(contrast(look.state, look.stateGround)).toBeGreaterThanOrEqual(4.5);
          expect(look.stateColor).not.toBe(look.appText);
          // today's bar in the same ink, the strongest of the week
          expect(look.today).toBe(look.stateColor);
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
          if (look.fill) expect(look.fill).toBe(look.appPrimary);
          if (look.stateColor) expect(look.stateColor).toBe(look.appText);
          await expectClean(tab, desktop.width);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 60_000);

  test("390 px: the head leads with the venue's square mark, and a long name takes two lines", async () => {
    for (const [state, lines] of [
      ["worst", 2],
      ["open", 1],
      ["bar", 1],
    ] as const) {
      const { context, tab } = await open(phone, guestHtml(guestStates[state]()));
      try {
        const head = await tab.evaluate(() => {
          const name = document.querySelector('[data-k2-part="RecordHead"]')!;
          const lead = name.previousElementSibling!;
          const box = lead.getBoundingClientRect();
          return {
            lines: Math.round(name.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(name).lineHeight)),
            bar: Math.round(name.closest('[data-k2-part="Bar"]')!.getBoundingClientRect().height),
            part: lead.getAttribute("data-k2-part"),
            width: box.width,
            height: box.height,
            radius: Number.parseFloat(getComputedStyle(lead).borderTopLeftRadius),
            picture: lead.querySelector("img") !== null,
          };
        });
        expect(head.part).toBe("Mark");
        expect([head.width, head.height]).toEqual([32, 32]);
        // square with rounded corners, never the round avatar
        expect(head.radius).toBeLessThan(16);
        expect(head.lines).toBe(lines);
        // the head grows from 57 to 73 px for the second line
        expect(head.bar).toBeGreaterThanOrEqual(lines === 2 ? 72 : 56);
        expect(head.bar).toBeLessThanOrEqual(lines === 2 ? 73 : 57);
        // the café's logo stands in its mark; the bar without a logo shows its icon on its colour
        expect(head.picture).toBe(state === "open");
        expect(await tab.getByRole("link", { name: "Bewerten" }).isVisible()).toBe(true);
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
        expect(await tab.getByText("Wie war dein Besuch?").isVisible()).toBe(true);
        expect(await tab.getByText("Wähle 1 bis 5 Sterne.").isVisible()).toBe(true);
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
        expect(await tab.getByText("4 von 5 · Gut").isVisible()).toBe(true);
        await tab.getByRole("textbox", { name: "Kommentar" }).fill(comment);
        await send(tab);
        await tab.getByText("Nicht gesendet").waitFor();
        expect(await tab.getByText("Die Verbindung ist abgebrochen. Deine Sterne und dein Kommentar sind noch da.").isVisible()).toBe(true);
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
        await tab.getByText("Danke für dein Feedback!").waitFor();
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
      expect(await tab.getByText("Campus-Café Nord nimmt im Moment keine Bewertungen an.").isVisible()).toBe(true);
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
        expect(await tab.getByText("Feedback ist gerade geschlossen").isVisible()).toBe(true);
        expect(await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).getAttribute("href")).toBe("/app/venue/public/Cafe01");
        expect(await tab.locator("main solid-island").count()).toBe(0);
        await shoot(tab, `feedback-closed-${view.name}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("the port of the mockup: no lines between the question, the fields and the bar; the way back and send share one line", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab } = await open(view, feedbackHtml(cafe()), { island: islandProps() });
      try {
        // the question in the lead role (18/24), what is stored under it
        expect(
          await tab.locator(".vf-fb h2").evaluate((element) => {
            const style = getComputedStyle(element);
            return [style.fontSize, style.lineHeight, style.fontWeight];
          }),
        ).toEqual(["18px", "24px", "600"]);
        // nothing draws a line inside the form: no band or bar of v2 between its parts
        expect(await tab.locator('.venue-feedback [data-k2-part="Band"], .venue-feedback [data-k2-part="Bar"]').count()).toBe(0);
        const lines = await tab
          .locator(".vf-fb, .vf-fields, .vf-bar")
          .evaluateAll((elements) =>
            elements.map((element) =>
              ["Top", "Bottom"].map((side) => getComputedStyle(element).getPropertyValue(`border-${side.toLowerCase()}-width`)),
            ),
          );
        for (const line of lines) expect(line).toEqual(["0px", "0px"]);
        const [back, send, card] = await Promise.all([
          rect(tab.getByRole("link", { name: "Campus-Café Nord ansehen" })),
          rect(tab.getByRole("button", { name: "Feedback senden" })),
          rect(tab.locator(`[data-k2-part="Canvas"]`)),
        ]);
        expect(Math.abs((back.top + back.bottom) / 2 - (send.top + send.bottom) / 2)).toBeLessThanOrEqual(1);
        expect(back.left).toBeLessThan(send.left);
        // the send button ends on the text edge (20 px, 16 px on the phone)
        expect(Math.round(card.right - send.right)).toBe(view.width >= 768 ? 20 : 16);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a failed send says so in a boxed notice under the fields, and the thanks echo the stars and the comment between quiet lines", async () => {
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
      ).toEqual(["1px", "10px"]);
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
        await echo.evaluate((element) => [getComputedStyle(element).borderTopWidth, getComputedStyle(element).borderBottomWidth]),
      ).toEqual(["1px", "1px"]);
      // the one way on stands centred under what arrived
      const [way, card] = await Promise.all([
        rect(tab.getByRole("link", { name: "Campus-Café Nord ansehen" })),
        rect(tab.locator("[data-k2-workspace]")),
      ]);
      expect(Math.abs(way.left - card.left - (card.right - way.right))).toBeLessThanOrEqual(1);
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

  test("the keyboard goes from the stars to the comment, the way back and, once rated, send", async () => {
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
      // the form's controls in their order (the head of this page has no link of its own)
      const order: string[] = [];
      for (let step = 0; step < 4; step += 1) order.push(await focused());
      const at = order.indexOf("stars");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(order.slice(at + 1, at + 3)).toEqual(["comment", "Campus-Café Nord ansehen"]);
      // the arrows choose a star; then send takes the focus after the way back
      await tab.getByRole("radio", { name: "1 von 5 Sternen" }).focus();
      await tab.keyboard.press("ArrowRight");
      await tab.getByRole("button", { name: "Feedback senden" }).waitFor();
      expect(await tab.getByRole("button", { name: "Feedback senden" }).isEnabled()).toBe(true);
      await tab.getByRole("link", { name: "Campus-Café Nord ansehen" }).focus();
      expect(await focused()).toBe("Feedback senden");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a slim banner above the form says where the guest is", async () => {
    const { context, tab } = await open(desktop, feedbackHtml(cafe()), { island: islandProps() });
    try {
      const cover = await box(tab, '[data-k2-part="Cover"]');
      expect(cover.bottom - cover.top).toBeGreaterThanOrEqual(72);
      expect(cover.bottom - cover.top).toBeLessThanOrEqual(88);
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
      expect(await tab.getByRole("link", { name: "Zur Seite des Orts" }).isVisible()).toBe(true);
      await shoot(tab, "feedback-worst-390");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
