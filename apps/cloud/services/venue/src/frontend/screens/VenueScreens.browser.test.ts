import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../packages/ui/test/dialog-small-window";
import { iconFontFile, iconSheet } from "../../../../../../../packages/ui/test/icon-font";
import { ALREADY_SIGNED_UP, FREE_SIGNUP_DISABLED, SHIFT_ENDED, SHIFT_FULL } from "../../contracts";
import {
  emptyDashboard,
  FIXTURE_NOW,
  fixtureDashboard,
  fixturePreview,
  fixtureServiceAccounts,
  fixtureSettings,
  fixtureVenues,
  lunch,
  SHIFT_DAY,
  worstDashboard,
} from "./fixtures";
import { type Crumb, renderVenueShell } from "./venue-shell.browser-fixture";

// The main paths of Venue on v2: find and create a venue, open a shift from the calendar, join it with the following
// weeks, remove someone as an admin, Back and Forward over the selection, sign up from the dialog, leave one of my
// shifts, renew the calendar link, plus the layout rules at 1920, 1440, 1024 and 390 px, the worst case and 1,000 venues.
// The harness renders each page from its address; this test answers the APIs with invented data.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type BrowserContext = Awaited<ReturnType<Browser["newContext"]>>;
type Page = Awaited<ReturnType<BrowserContext["newPage"]>>;
type Route = Parameters<Extract<Parameters<Page["route"]>[1], (...args: never[]) => unknown>>[0];

const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_VENUE_V2_SHOTS;
const schedule = `/app/venue/Cafe01/shifts?cv=week&cd=${SHIFT_DAY}`;
const lunchId = `Temp01:${SHIFT_DAY}`;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "VenueScreens.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-venue-screens-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Venue screens harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
// Pictures show the screen inside the real Cloud shell; the tests without pictures keep the bare page.
let shell: Awaited<ReturnType<typeof renderVenueShell>> | undefined;
beforeAll(async () => {
  if (shots) shell = await renderVenueShell();
  harness = await buildHarness();
  // A Cloud page loads the v1 sheet and then v2.css; the calendar (a rich v1 component) needs the first.
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", ui))).default;
  const styles = [
    resolve(import.meta.dir, "../../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/styles/global.css"),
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
  shell?.restore();
  await browser?.close();
});

const head = () =>
  `<link rel="stylesheet" href="${origin}/ui/onest.css"><link rel="stylesheet" href="${origin}/tabler-icons.css"><style>${css}</style>`;
/** The title each Venue page gives its layout: Start, Standorte, then the open venue and its settings where they apply. */
const pageTitle = (address: string): Crumb[] => {
  const [, , , id, view] = new URL(address, origin).pathname.split("/");
  const crumbs: Crumb[] = [
    { title: "Start", href: "/" },
    { title: "Standorte", href: "/app/venue" },
  ];
  const venue = fixtureVenues.find((entry) => entry.id === id);
  if (!venue) return crumbs;
  crumbs.push({ title: venue.name, href: `/app/venue/${venue.id}` });
  return view === "settings" ? [...crumbs, { title: "Standorteinstellungen" }] : crumbs;
};
const page = async (variant: string, permission: string, address: string, locale: string) => {
  const facts = `data-variant="${variant}" data-permission="${permission}" data-locale="${locale}"`;
  if (shell)
    return (await shell.page(address, pageTitle(address)))
      .replace("<html", `<html ${facts}`)
      .replace("</head>", `${head()}</head>`)
      .replace("</body>", '<script src="/harness.js"></script></body>');
  return (
    `<!doctype html><html lang="${locale}" class="light" ${facts}><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">${head()}` +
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

type View = { width: number; height: number; touch: boolean };
const desktop: View = { width: 1440, height: 900, touch: false };
const tablet: View = { width: 1024, height: 768, touch: true };
const phone: View = { width: 390, height: 844, touch: true };
// large screens are a target of their own: the brief plans their room, the layout rules hold there too
const wide: View = { width: 1920, height: 1080, touch: false };

// the picture of an agent, as the avatar route serves it
const robot = renderAvatarSvg(robotAvatarFromSeed("venue-agent"));
type Call = { method: string; path: string; body: unknown };
const answer = async (route: Route, calls: Call[]) => {
  const request = route.request();
  const url = new URL(request.url());
  const call: Call = { method: request.method(), path: url.pathname, body: request.postData() ? JSON.parse(request.postData()!) : null };
  calls.push(call);
  if (/^\/api\/accounts\/users\/[^/]+\/avatar$/.test(call.path)) return route.fulfill({ contentType: "image/svg+xml", body: robot });
  if (call.method === "POST" && call.path === "/api/venue/venues") return route.fulfill({ status: 201, json: { id: "New001" } });
  if (call.method === "POST" && call.path.startsWith("/api/venue/templates/"))
    return route.fulfill({ status: 201, json: { id: "New002" } });
  if (call.path.endsWith("/dashboard"))
    return route.fulfill({ json: variant === "worst" ? worstDashboard() : variant === "empty" ? emptyDashboard() : fixtureDashboard() });
  if (call.method === "POST" && call.path.includes("/signup-weeks")) return route.fulfill({ status: 201, json: [{}, {}, {}] });
  if (call.method === "POST" && /\/(free-)?signup$/.test(call.path)) return route.fulfill({ status: 201, json: {} });
  if (call.method === "DELETE") return route.fulfill({ json: { message: "Shift cancelled" } });
  if (call.path.endsWith("/settings-context")) return route.fulfill({ json: fixtureSettings() });
  // The section asks Cloud where Venue answers for its accounts, and then Venue.
  if (call.path === "/api/resources/types/venue.venue/service-accounts")
    return route.fulfill({ json: { path: "/api/venue/_cloud/service-accounts/venue", levels: ["read", "write", "admin"] } });
  if (call.method === "GET" && call.path === "/api/venue/_cloud/service-accounts/venue/Cafe01")
    return route.fulfill({ json: fixtureServiceAccounts() });
  if (call.path.endsWith("/public-preview")) return route.fulfill({ json: fixturePreview() });
  if (call.method === "PATCH" && call.path === "/api/venue/venues/Cafe01") return route.fulfill({ json: {} });
  if (call.method === "PATCH" && call.path.includes("/templates/")) return route.fulfill({ json: {} });
  if (call.method === "POST" && call.path.endsWith("/opening-rules")) return route.fulfill({ status: 201, json: {} });
  if (call.method === "PUT" && call.path.endsWith("/sections/order")) return route.fulfill({ json: {} });
  if (call.method === "PATCH" && call.path.includes("/sections/")) return route.fulfill({ json: {} });
  if (call.path.endsWith("/calendar/my/renew"))
    return route.fulfill({ json: { href: "https://cloud.example.test/api/venue/calendar/new-token.ics" } });
  return route.fulfill({ status: 404, json: { message: "Not found" } });
};

/** The data the API answers with: the page's variant decides, as the harness does for the first picture. */
let variant = "normal";
const open = async (view: View, address: string, options: { variant?: string; permission?: string; locale?: string } = {}) => {
  variant = options.variant ?? "normal";
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
    // the person works where the venue is, so times need no note about another zone
    timezoneId: "Europe/Berlin",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const calls: Call[] = [];
  await context.addInitScript(pinPageClock, Date.parse(FIXTURE_NOW));
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    if (url.pathname === "/branding/logo") return route.fulfill({ path: resolve(ui, "../cloud/public/logo.svg") });
    if (url.pathname.startsWith("/ui/")) return route.fulfill({ path: resolve(ui, "dist", url.pathname.slice(4)) });
    if (url.pathname.startsWith("/api/")) return answer(route, calls);
    // the shell's own assets (its scripts and sheets) are not part of these pictures
    if (/\.[a-z0-9]+$/.test(url.pathname)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: await page(options.variant ?? "normal", options.permission ?? "admin", `${url.pathname}${url.search}`, options.locale ?? "de"),
    });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  const ready = Number(await tab.locator("body").getAttribute("data-ready-at"));
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, calls, ready };
};

const scrollFeedback = (tab: Page) =>
  tab
    .locator('[data-virtual-index="0"]:visible')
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

const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `${name}.png`) });
};
/** Staff who may not change the venue open the public page's link from the sidebar. */
const openPublicLink = async (tab: Page) => {
  const entry = tab.locator("button", { hasText: "Öffentliche Seite" }).first();
  // on the phone Cloud's shell shows the entry in its own menu, which these pages leave out, and presses it from there
  await entry.evaluate((button) => (button as HTMLButtonElement).click());
};
const writes = (calls: Call[]) => calls.filter((call) => call.method !== "GET");
const detail = (tab: Page) => tab.locator('[data-k2-part="Pane"][data-detail]');
const shiftInUrl = (tab: Page) => new URL(tab.url()).searchParams.get("shift");

describe("Venue on v2", () => {
  test("creating a venue blocks duplicate writes until success and closes the form before leaving", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue");
    const creation = Promise.withResolvers<void>();
    try {
      await tab.route("**/api/venue/venues", async (route) => {
        await creation.promise;
        await route.fallback();
      });
      // A no-content destination keeps this document present after navigation started.
      await tab.route("**/app/venue/New001", (route) => route.fulfill({ status: 204 }));
      await tab.getByRole("button", { name: "Neuer Standort" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Neues Café");
      const button = dialog.getByRole("button", { name: "Erstellen", exact: true });
      const submitted = tab.waitForRequest("**/api/venue/venues");
      await button.click();
      await submitted;
      expect(await button.getAttribute("aria-busy")).toBe("true");
      expect(await dialog.getByRole("button", { name: "Abbrechen" }).isDisabled()).toBe(true);
      await button.dispatchEvent("click");
      const navigation = tab.waitForResponse("**/app/venue/New001");
      creation.resolve();
      await navigation;
      await dialog.waitFor({ state: "hidden" });
      await tab.getByText("Standort erstellt", { exact: true }).first().waitFor();
      expect(writes(calls)).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      creation.resolve();
      await context.close();
    }
  }, 60_000);

  test("server snapshots, including a failed preview, never fetch again on mount", async () => {
    for (const address of ["/app/venue", "/app/venue/Cafe01/settings", "/app/venue/Cafe01/public"]) {
      const { context, tab, calls, errors } = await open(desktop, address);
      try {
        expect(calls.filter((call) => call.method === "GET")).toEqual([]);
        expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    const { context, tab, calls, errors } = await open(desktop, "/app/venue/Cafe01/public", { variant: "preview-failed" });
    try {
      const failed = tab.locator('[data-k2-part="Failed"]');
      await failed.waitFor();
      expect(calls).toEqual([]);
      await failed.getByRole("button", { name: "Erneut versuchen" }).click();
      await failed.waitFor({ state: "detached" });
      expect(calls.filter((call) => call.path.endsWith("/public-preview"))).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("later weeks come below the shifts; a page that fails says so in its line, moves nothing and can be tried again", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab, errors } = await open(view, schedule, { permission: "write" });
      let release: (() => void) | undefined;
      try {
        await tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = tab.getByRole("dialog");
        const rows = dialog.locator('[data-k2-part="Row"]');
        await rows.first().waitFor();
        const count = await rows.count();
        const first = await rows.first().elementHandle();
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await tab.route("**/api/venue/venues/Cafe01/dashboard?*", async (route) => {
          await held;
          await route.fulfill({ status: 503, json: { message: "Unavailable" } });
        });
        const more = dialog.getByRole("button", { name: "Mehr laden" });
        await more.scrollIntoViewIfNeeded();
        const before = await dialogPlaces(dialog);
        await more.click();
        expect(await dialogPlaces(dialog)).toEqual(before);
        release!();
        await dialog.getByText("Laden fehlgeschlagen").waitFor();
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await rows.count()).toBe(count);
        expect(await first!.evaluate((element) => element.isConnected)).toBe(true);
        await shoot(tab, `signup-more-failed-${view.width}`);
        await tab.unroute("**/api/venue/venues/Cafe01/dashboard?*");
        const later = (id: string, date: string, full: boolean) => ({
          ...lunch,
          template: { ...lunch.template, id, title: full ? "Volle Schicht" : "Spätere Schicht" },
          date,
          startsAt: `${date}T10:00:00.000Z`,
          endsAt: `${date}T13:00:00.000Z`,
          full,
          assignedCount: full ? 4 : 2,
        });
        await tab.route("**/api/venue/venues/Cafe01/dashboard?*", (route) =>
          route.fulfill({ json: fixtureDashboard({ slots: [later("Temp08", "2026-12-10", false), later("Temp09", "2026-12-11", true)] }) }),
        );
        await dialog.getByRole("button", { name: "Erneut versuchen" }).click();
        await dialog.getByText("Spätere Schicht").waitFor();
        // only the free one of the later weeks
        expect(await rows.count()).toBe(count + 1);
        expect(await dialog.getByText("Volle Schicht").count()).toBe(0);
        expect(await first!.evaluate((element) => element.isConnected)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        release?.();
        await context.close();
      }
    }
  }, 60_000);

  test("a quiet settings read keeps the form and focus; its failure leaves a retry without repeating the save", async () => {
    const { context, tab, calls, errors } = await open(desktop, "/app/venue/Cafe01/settings");
    let release: (() => void) | undefined;
    try {
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/api/venue/venues/Cafe01/settings-context", async (route) => {
        await held;
        await route.fulfill({ status: 503, json: { message: "Unavailable" } });
      });
      const input = tab.getByRole("textbox", { name: "Name", exact: true });
      const original = await input.elementHandle();
      await input.fill("Campus-Café Süd");
      const save = tab.getByRole("button", { name: "Speichern" });
      await save.click();
      await tab.waitForFunction(() => document.querySelector('[aria-busy="true"]') !== null);
      await input.focus();
      expect(await original!.evaluate((element) => element.isConnected && element === document.activeElement)).toBe(true);
      expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
      await shoot(tab, "data-pattern-busy-1440");
      release!();
      const failed = tab
        .locator('[data-k2-part="Notice"]')
        .filter({ hasText: "Die Standorteinstellungen konnten nicht aktualisiert werden" });
      await failed.waitFor();
      expect(await tab.locator('[data-k2-part="Failed"]').count()).toBe(0);
      expect(await input.inputValue()).toBe("Campus-Café Süd");
      expect(writes(calls)).toHaveLength(1);
      await tab.unroute("**/api/venue/venues/Cafe01/settings-context");
      const retryHeld = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab.route("**/api/venue/venues/Cafe01/settings-context", async (route) => {
        await retryHeld;
        await route.fulfill({ json: fixtureSettings() });
      });
      await settled(tab);
      const height = (await failed.boundingBox())?.height;
      await failed.getByRole("button", { name: "Erneut versuchen" }).click();
      // the strip keeps its height through the retry and no loading row is added: the fields do not move
      expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
      await settled(tab);
      expect((await failed.boundingBox())?.height).toBe(height);
      expect(await original!.evaluate((element) => element.isConnected)).toBe(true);
      expect(await input.inputValue()).toBe("Campus-Café Süd");
      release!();
      await failed.waitFor({ state: "detached" });
      expect(writes(calls)).toHaveLength(1);
      expect(await input.inputValue()).toBe("Campus-Café Süd");
      expect(errors).toEqual([]);
    } finally {
      release?.();
      await context.close();
    }
  }, 60_000);

  test("failed settings menu actions report the error without offering a stale retry", async () => {
    const { context, tab, errors } = await open(desktop, "/app/venue/Cafe01/settings/schedule");
    try {
      await tab.route("**/api/venue/venues/Cafe01/templates/Temp01", (route) =>
        route.fulfill({ status: 503, json: { message: "Shift update unavailable" } }),
      );
      await tab
        .getByRole("button", { name: /Mittagstheke/ })
        .first()
        .click();
      await tab.getByRole("menuitem", { name: /pausieren/i }).click();
      await tab.getByText("Shift update unavailable", { exact: true }).waitFor();
      expect(await tab.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("failed public previews keep placeholders during retry even without enabled sections", async () => {
    for (const variant of ["preview-failed", "preview-failed-empty"]) {
      const { context, tab, errors } = await open(desktop, "/app/venue/Cafe01/public", { variant });
      let release: (() => void) | undefined;
      try {
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await tab.route("**/api/venue/venues/Cafe01/public-preview", async (route) => {
          await held;
          await route.fulfill({ json: fixturePreview() });
        });
        const failed = tab.locator('[data-k2-part="Failed"]');
        await failed.getByRole("button", { name: "Erneut versuchen" }).click();
        const loading = tab.locator('[data-k2-part="Loading"]');
        await loading.waitFor();
        expect(await visibleCount(loading.locator(".k2-row"))).toBeGreaterThan(0);
        expect(await failed.count()).toBe(0);
        release!();
        await loading.waitFor({ state: "detached" });
        expect(await failed.count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        release?.();
        await context.close();
      }
    }
  }, 60_000);

  test("the overview lists the next shifts by day and the venues with how they stand; a shift opens in its schedule", async () => {
    const { context, tab, errors } = await open(desktop, "/app/venue");
    try {
      await tab.getByText("5 Schichten in den nächsten 14 Tagen").waitFor({ state: "visible" });
      // the sentence under the title, as in the mockup: how much there is, and where
      await tab.getByText("5 Schichten in den nächsten 14 Tagen, an 4 Standorten", { exact: true }).waitFor({ state: "visible" });
      // Wednesday 25 Nov is today: tonight's bar, tomorrow's lunch, then the days by name with their date
      const day = (name: string) => tab.getByRole("region", { name, exact: true });
      expect(await day("Heute").innerText()).toContain("Mi., 25. Nov.");
      await day("Heute").getByRole("link", { name: "Theke" }).waitFor({ state: "visible" });
      // one line per shift: its time, its sign, its name, its venue quiet after it, the faces at the end
      expect((await day("Heute").getByRole("link", { name: "Theke" }).innerText()).replace(/\s+/g, " ")).toContain(
        "20:00–00:00 Theke Kellerbar",
      );
      expect(await day("Morgen").innerText()).toContain("Mittagstheke");
      expect(await day("Mittwoch").innerText()).toContain("2. Dez.");
      expect(await day("Samstag").innerText()).toContain("Freier Zeitraum");
      // four of six faces have names; the stack counts all of them
      expect(
        await day("Samstag").getByRole("img", { name: "Mit Anna Roth, Ben Ito, Clara Weber, Deniz Aydın und 2 weiteren" }).count(),
      ).toBe(1);
      const venues = tab.getByRole("region", { name: "Standorte", exact: true });
      for (const words of ["Geöffnet bis 16:00", "Öffnet heute um 20:00", "Öffnet Sa. um 10:00", "Heute geschlossen"])
        expect(await venues.getByText(words).count()).toBe(1);
      expect(await venues.getByRole("link", { name: "Kellerbar" }).getAttribute("href")).toBe("/app/venue/Bar002");
      await day("Heute").getByRole("link", { name: "Theke" }).click();
      await tab.waitForURL(`${origin}/app/venue/Bar002/shifts?cd=2026-11-25&shift=a:Mine10`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("“Neuer Standort” in the venues' head creates a blank venue or one from a template", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue");
    try {
      const venues = tab.getByRole("region", { name: "Standorte", exact: true });
      await venues.getByRole("button", { name: "Neuer Standort" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Mensa Süd");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await tab.waitForURL(`${origin}/app/venue/New001`);
      expect(writes(calls)[0]).toMatchObject({ method: "POST", path: "/api/venue/venues", body: { name: "Mensa Süd", slug: "mensa-sud" } });
      await tab.goto(`${origin}/app/venue`);
      await tab.waitForSelector('body[data-ready="true"]');
      await tab.getByRole("region", { name: "Standorte", exact: true }).getByRole("button", { name: "Neuer Standort" }).click();
      await tab.getByRole("dialog").getByRole("combobox", { name: "Vorlage" }).click();
      await tab.getByRole("option", { name: "Café" }).click();
      await tab.getByRole("dialog").getByRole("button", { name: "Erstellen" }).click();
      await tab.waitForURL(`${origin}/app/venue/New002`);
      expect(writes(calls)[1]).toMatchObject({ method: "POST", path: "/api/venue/templates/cafe", body: { slug: "cafe" } });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the search symbol opens Cloud's search for venues; `?q=` still searches all venues on the server; no match and no shifts each say so with a way on", async () => {
    const { context, tab, errors } = await open(desktop, "/app/venue");
    try {
      // the shell's search host answers the request: here the test takes it and keeps what it asked for
      await tab.evaluate(() => {
        window.addEventListener("cloud.search.open", (event) => {
          const detail = (event as CustomEvent<{ options: unknown; accepted: boolean }>).detail;
          detail.accepted = true;
          (window as unknown as { searched?: unknown }).searched = detail.options;
        });
      });
      // head rule: the search is a symbol at the top of the sidebar beside the app's name, not a field
      expect(await tab.getByRole("searchbox").count()).toBe(0);
      await tab.getByRole("button", { name: "Standorte durchsuchen" }).click();
      await tab.waitForFunction(() => (window as unknown as { searched?: unknown }).searched !== undefined);
      expect(await tab.evaluate(() => (window as unknown as { searched?: unknown }).searched)).toEqual({
        query: "",
        scope: { appId: "venue", tag: "venue", label: "Standorte", icon: "ti ti-coffee" },
      });
      // a link with `?q=` keeps its search: the server looks through all venues, a page of 50 at a time
      await tab.goto(`${origin}/app/venue?q=nichts`);
      await tab.waitForSelector('body[data-ready="true"]');
      await tab.getByText("Kein Standort passt zu dieser Suche.").waitFor({ state: "visible" });
      const reset = tab.locator('.k2-state:has(> .k2-ill[data-name="search"])').getByRole("link", { name: "die Suche leeren" });
      expect(await reset.getAttribute("href")).toBe("/app/venue");
      const visits = await tab.evaluate(() => history.length);
      await reset.press("Enter");
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      expect(await tab.evaluate(() => history.length)).toBe(visits);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const quiet = await open(desktop, "/app/venue", { variant: "noshifts" });
    try {
      await quiet.tab.getByText("Du hast in den nächsten 14 Tagen keine Schicht.").waitFor({ state: "visible" });
      const calendar = quiet.tab.locator('.k2-state:has(> .k2-ill[data-name="calendar"])');
      expect(await calendar.getByRole("link", { name: "im Schichtplan" }).getAttribute("href")).toBe("/app/venue/Cafe01/shifts");
      expect(quiet.errors).toEqual([]);
    } finally {
      await quiet.context.close();
    }
    const first = await open(desktop, "/app/venue", { variant: "empty" });
    try {
      await first.tab.getByText("Für dein Café, deinen Serviceschalter oder deine Sprechstunde kannst du").waitFor({ state: "visible" });
      await first.tab
        .locator('.k2-state:has(> .k2-ill[data-name="welcome"])')
        .getByRole("button", { name: "einen Standort erstellen" })
        .click();
      await first.tab.getByRole("dialog").waitFor({ state: "visible" });
      expect(first.errors).toEqual([]);
    } finally {
      await first.context.close();
    }
  }, 90_000);

  test("a shift opens beside the calendar from one click, Back closes it and Forward opens it again", async () => {
    const { context, tab, errors } = await open(desktop, schedule);
    try {
      expect(await detail(tab).count()).toBe(0);
      await tab.locator("[data-calendar-event]", { hasText: "Mittagstheke" }).first().click();
      await detail(tab).waitFor();
      expect(shiftInUrl(tab)).toBe(lunchId);
      expect(await detail(tab).innerText()).toContain("Sam Beispiel");
      await shoot(tab, "shift-open-1440");
      expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("shift="));
      await detail(tab).waitFor({ state: "detached" });
      await tab.goForward();
      await detail(tab).waitFor();
      expect(shiftInUrl(tab)).toBe(lunchId);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("staff join a shift with the following weeks; admins remove someone after a question", async () => {
    const staff = await open(desktop, `${schedule}&shift=${lunchId}`, { permission: "write" });
    try {
      // staff remove nobody; the reload after the join answers as an admin, so this is read before it
      expect(
        await detail(staff.tab)
          .getByRole("button", { name: /Kim Muster entfernen/ })
          .count(),
      ).toBe(0);
      await detail(staff.tab)
        .getByRole("checkbox", { name: /nächsten 4 Wochen|next 4 weeks/ })
        .click();
      await detail(staff.tab).getByRole("button", { name: "Schicht übernehmen" }).click();
      await staff.tab.waitForFunction(() => document.body.innerText.length > 0);
      await settled(staff.tab);
      expect(writes(staff.calls)).toEqual([
        { method: "POST", path: "/api/venue/venues/Cafe01/templates/Temp01/signup-weeks", body: { date: SHIFT_DAY, weeks: 5 } },
      ]);
      expect(staff.errors).toEqual([]);
    } finally {
      await staff.context.close();
    }
    const admin = await open(desktop, `${schedule}&shift=${lunchId}`);
    try {
      await detail(admin.tab).getByRole("button", { name: "Sam Beispiel entfernen" }).click();
      await admin.tab.getByRole("menuitem", { name: "Entfernen" }).click();
      const question = admin.tab.getByRole("alertdialog");
      expect(await question.innerText()).toContain("Mittagstheke");
      await question.getByRole("button", { name: "Entfernen" }).click();
      await admin.tab.waitForFunction(() => document.querySelector('[role="alertdialog"]') === null);
      await settled(admin.tab);
      expect(writes(admin.calls)).toEqual([{ method: "DELETE", path: "/api/venue/venues/Cafe01/assignments/Asg002", body: null }]);
      expect(admin.errors).toEqual([]);
    } finally {
      await admin.context.close();
    }
  }, 60_000);

  test("on the phone a tap on a shift opens it as the page, with its name and the way back to the schedule", async () => {
    const { context, tab, errors } = await open(phone, `/app/venue/Cafe01/shifts?cv=mobile-month&cd=${SHIFT_DAY}`);
    try {
      // a tap on the day's shift, as a finger opens it
      await tab.locator(".k2b-calendar-mobile-month__agenda").getByText("Mittagstheke").first().tap();
      await tab.waitForFunction(() => new URLSearchParams(location.search).has("shift"));
      await settled(tab);
      expect(await tab.locator(':text-is("Mittagstheke"):visible').count()).toBeGreaterThan(0);
      const back = tab.getByRole("link", { name: "Schichtplan" }).first();
      await back.waitFor({ state: "visible" });
      expect((await measureV2Layout(tab, { root: "#root" })).problems).toEqual([]);
      // the way back is a tap too, and closes the shift
      await back.tap();
      await tab.waitForFunction(() => !new URLSearchParams(location.search).has("shift"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("free time and a new menu section ask in v2 fields: a day and a time each, and a section per menu item", async () => {
    for (const [view, width] of [
      [desktop, 1440],
      [phone, 390],
    ] as const) {
      const schedulePage = await open(view, schedule, { permission: "write" });
      try {
        await schedulePage.tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = schedulePage.tab.getByRole("dialog");
        await dialog.getByRole("radio", { name: "Eigene Zeit" }).check();
        const from = dialog.getByRole("group", { name: "Von" });
        const until = dialog.getByRole("group", { name: "Bis" });
        await from.getByRole("textbox", { name: "Uhrzeit" }).waitFor({ state: "visible" });
        await settled(schedulePage.tab);
        await shoot(schedulePage.tab, `signup-free-${width}`);
        const start = await from.getByRole("textbox", { name: "Uhrzeit" }).inputValue();
        // a usual length stands under the end, sets it and shows as chosen
        await dialog.getByRole("button", { name: "4 Std." }).click();
        expect(await dialog.getByRole("button", { name: "4 Std." }).getAttribute("aria-pressed")).toBe("true");
        const hours = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
        expect((hours(await until.getByRole("textbox", { name: "Uhrzeit" }).inputValue()) - hours(start) + 1440) % 1440).toBe(240);
        expect(await dialog.locator('[data-k2-part="TimeInput"]').count()).toBe(2);
        expect(schedulePage.errors).toEqual([]);
      } finally {
        await schedulePage.context.close();
      }
      const publicPage = await open(view, "/app/venue/Cafe01/public");
      try {
        await publicPage.tab.getByRole("button", { name: "Abschnitt hinzufügen" }).first().click();
        const dialog = publicPage.tab.getByRole("dialog");
        await dialog.getByRole("combobox", { name: "Art" }).click();
        await publicPage.tab.getByRole("option", { name: "Speisekarte" }).click();
        await dialog.getByRole("textbox", { name: "Preis" }).waitFor({ state: "visible" });
        await settled(publicPage.tab);
        await shoot(publicPage.tab, `section-menu-${width}`);
        expect(await dialog.getAttribute("data-k2-part")).toBe("Dialog");
        await publicPage.tab.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        expect(publicPage.errors).toEqual([]);
      } finally {
        await publicPage.context.close();
      }
    }
  }, 90_000);

  for (const [view, width] of [
    [desktop, 1440],
    [phone, 390],
  ] as const)
    test(`${width} px: a free shift whose day or time is none signs nobody up`, async () => {
      const { context, tab, errors, calls } = await open(view, schedule, { permission: "write" });
      try {
        await tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = tab.getByRole("dialog");
        await dialog.getByRole("radio", { name: "Eigene Zeit" }).check();
        // both fields come filled in, so a refused text would leave the moment that stood there before
        const from = dialog.getByRole("group", { name: "Von" });
        const until = dialog.getByRole("group", { name: "Bis" });
        const fromDay = from.getByRole("textbox").first();
        const untilTime = until.getByRole("textbox", { name: "Uhrzeit" });
        const take = dialog.getByRole("button", { name: "Eintragen" });
        await fromDay.fill("30.11.2026");
        await from.getByRole("textbox", { name: "Uhrzeit" }).fill("09:00");
        await until.getByRole("textbox").first().fill("30.11.2026");
        await untilTime.fill("25:00");
        await take.click();
        await settled(tab);
        expect(writes(calls)).toEqual([]);
        await dialog.getByText(/^Keine gültige Uhrzeit/).waitFor();
        expect(await untilTime.evaluate((input) => input === document.activeElement)).toBe(true);
        await fromDay.fill("31.11.2026");
        await take.click();
        await dialog.getByText(/^Kein gültiges Datum/).waitFor();
        expect(await fromDay.evaluate((input) => input === document.activeElement)).toBe(true);
        expect(writes(calls)).toEqual([]);
        await settled(tab);
        await shoot(tab, `signup-refused-${width}`);
        await fromDay.fill("30.11.2026");
        await untilTime.fill("13:00");
        await take.click();
        await dialog.waitFor({ state: "detached" });
        expect(writes(calls)).toEqual([
          {
            method: "POST",
            path: "/api/venue/venues/Cafe01/free-signup",
            body: { startsAt: "2026-11-30T08:00:00.000Z", endsAt: "2026-11-30T12:00:00.000Z", note: null },
          },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a free shift with half a start signs nobody up, and only one message says what is missing", async () => {
    const { context, tab, errors, calls } = await open(desktop, schedule, { permission: "write" });
    try {
      await tab.getByRole("button", { name: "Eintragen" }).first().click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Eigene Zeit" }).check();
      const from = dialog.getByRole("group", { name: "Von" });
      const [day, time] = [from.getByRole("textbox").first(), from.getByRole("textbox", { name: "Uhrzeit" })];
      const take = dialog.getByRole("button", { name: "Eintragen" });
      const both = dialog.getByText("Wähle Beginn und Ende.");
      const half = dialog.getByText("Bitte auch eine Uhrzeit eingeben.");
      await day.fill("");
      await time.fill("");
      await take.click();
      await both.waitFor();
      expect(await half.count()).toBe(0);
      await day.fill("30.11.2026");
      await take.click();
      await half.waitFor();
      expect(await both.count()).toBe(0);
      expect(await time.evaluate((input) => input === document.activeElement)).toBe(true);
      await settled(tab);
      expect(writes(calls)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  /** The dashboard as the server has it after sign-ups: `mine` holds the shifts the viewer has, `full` those without a place. */
  const answerShifts = async (tab: Page, state: { mine: Set<string>; full: Set<string> }) =>
    tab.route("**/api/venue/venues/Cafe01/dashboard?*", (route) => {
      const fixture = fixtureDashboard();
      const slots = fixture.slots.map((slot) => {
        const key = `${slot.template.id}:${slot.date}`;
        if (state.full.has(key)) return { ...slot, full: true, assignedCount: slot.maxPeople ?? 0 };
        if (!state.mine.has(key)) return slot;
        const own = { ...lunch.assignments[0]!, id: "Mine01", userId: "user-1", userDisplayName: "Robin Example" };
        return { ...slot, assignedCount: slot.assignedCount + 1, assignments: [...slot.assignments, own] };
      });
      return route.fulfill({ json: { ...fixture, slots } });
    });

  for (const view of [desktop, phone])
    test(`at ${view.width} px the plan shows only free shifts, takes one, leaves it again and says when someone was faster`, async () => {
      const { context, tab, errors, calls } = await open(view, schedule, { permission: "write" });
      const state = { mine: new Set<string>(), full: new Set<string>() };
      try {
        await answerShifts(tab, state);
        await tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Schicht übernehmen" });
        const rows = dialog.locator('[data-k2-part="Row"]');
        await rows.first().waitFor();
        const texts = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, " "));
        // the full evening shift and those the viewer has already are not offered
        expect(texts.join("|")).toContain("Mittagstheke");
        expect(texts.join("|")).toContain("11:00–14:00 · noch 2 Plätze");
        expect(texts.join("|")).not.toContain("Abendschicht");
        expect(texts.join("|")).not.toContain("1. Dez.");
        expect(await dialog.getByRole("switch").count()).toBe(0);
        expect(await dialog.getByRole("checkbox").count()).toBe(0);
        const plan = dialog.getByRole("radio", { name: "Schicht aus dem Plan" });
        expect(await plan.isChecked()).toBe(true);
        expect(await plan.evaluate((input) => input === document.activeElement)).toBe(true);
        const before = await dialogPlaces(dialog);
        await shoot(tab, `signup-plan-${view.width}`);
        const lunchRow = rows.filter({ hasText: "Mittagstheke" }).first();
        state.mine.add(`Temp01:${SHIFT_DAY}`);
        await lunchRow.getByRole("button", { name: "Übernehmen" }).click();
        await lunchRow.getByText("Du bist dabei").waitFor();
        const leave = lunchRow.getByRole("button", { name: "Austreten" });
        await leave.waitFor();
        expect(await dialogPlaces(dialog)).toEqual(before);
        // the button that was pressed keeps the focus with its new words
        expect(await leave.evaluate((button) => button === document.activeElement)).toBe(true);
        await dialog.locator('[data-k2-part="Row"] [aria-busy="true"]').waitFor({ state: "detached" });
        await shoot(tab, `signup-taken-${view.width}`);
        state.mine.clear();
        await leave.click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Austreten" }).click();
        await lunchRow.getByRole("button", { name: "Übernehmen" }).waitFor();
        await dialog.locator('[data-k2-part="Row"] [aria-busy="true"]').waitFor({ state: "detached" });
        expect(await dialogPlaces(dialog)).toEqual(before);
        // someone else takes the last place of the breakfast meanwhile
        await tab.route("**/templates/Temp04/signup", (route) => {
          state.full.add("Temp04:2026-11-27");
          return route.fulfill({ status: 400, json: { code: SHIFT_FULL, message: "This shift is already full" } });
        });
        const breakfast = rows.filter({ hasText: "Frühstück" }).first();
        await breakfast.getByRole("button", { name: "Übernehmen" }).click();
        await dialog.getByRole("status").getByText("„Frühstück“ wurde nicht übernommen, weil die Schicht inzwischen voll ist.").waitFor();
        await breakfast.getByText("inzwischen voll").waitFor();
        expect(await breakfast.getByRole("button").count()).toBe(0);
        expect(await dialogPlaces(dialog)).toEqual(before);
        // the picture shows the message without the toasts of the two deeds before
        if (shots) await tab.locator(".k2-toast").first().waitFor({ state: "detached" });
        await shoot(tab, `signup-full-${view.width}`);
        expect(writes(calls)).toEqual([
          { method: "POST", path: "/api/venue/venues/Cafe01/templates/Temp01/signup", body: { date: lunch.date } },
          { method: "DELETE", path: "/api/venue/venues/Cafe01/assignments/Mine01", body: null },
        ]);
        expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
        await tab.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  /** What the gateway answers for the app: it got no answer, so the change may be saved, or it never asked. */
  const unanswered = (failed: string) =>
    [
      [504, "upstream_timeout", undefined, UNCLEAR],
      [503, "maintenance", undefined, failed],
      [503, "upstream_connection_closed", undefined, UNCLEAR],
      [503, "gateway_resource_exhausted", undefined, failed],
      [503, "app_unavailable", undefined, UNCLEAR],
    ] as const;
  const UNCLEAR = "Es ist nicht sicher, ob die Änderung gespeichert wurde.";

  test("a shift that cannot be taken says the server's reason, and its own words only for a full one", async () => {
    const { context, tab, errors } = await open(desktop, schedule, { permission: "write" });
    try {
      const state = { mine: new Set<string>(), full: new Set<string>() };
      await answerShifts(tab, state);
      let answer: { status: number; json: { code: string; message?: string } };
      await tab.route("**/templates/Temp04/signup", (route) => route.fulfill(answer));
      await tab.getByRole("button", { name: "Eintragen" }).first().click();
      const dialog = tab.getByRole("dialog", { name: "Schicht übernehmen" });
      const breakfast = dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Frühstück" }).first();
      for (const [status, code, message, says] of [
        [400, SHIFT_FULL, "This shift is already full", "„Frühstück“ wurde nicht übernommen, weil die Schicht inzwischen voll ist."],
        [400, SHIFT_ENDED, "This shift has already ended", "This shift has already ended"],
        [400, ALREADY_SIGNED_UP, "You are already signed up for this shift", "You are already signed up for this shift"],
        [400, "BAD_INPUT", "Shift signup is disabled for this venue", "Shift signup is disabled for this venue"],
        [403, "FORBIDDEN", "Kein Schreibrecht", "Kein Schreibrecht"],
        [404, "NOT_FOUND", "Shift not found", "Shift not found"],
        [500, "INTERNAL", "Interner Fehler", "Interner Fehler"],
        ...unanswered("Die Schicht konnte nicht übernommen werden."),
      ] as const) {
        answer = { status, json: { code, message } };
        await breakfast.getByRole("button", { name: "Übernehmen" }).click();
        await dialog.getByRole("status").getByText(says).waitFor();
      }
      // leaving says the same
      const noon = dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Mittagstheke" }).first();
      state.mine.add(`Temp01:${SHIFT_DAY}`);
      await noon.getByRole("button", { name: "Übernehmen" }).click();
      await tab.route("**/assignments/*", (route) => (route.request().method() === "DELETE" ? route.fulfill(answer) : route.fallback()));
      for (const [status, code, message, says] of [
        [404, "NOT_FOUND", "Assignment not found", "Assignment not found"],
        ...unanswered("Das Austreten aus der Schicht ist fehlgeschlagen."),
      ] as const) {
        answer = { status, json: { code, message } };
        await noon.locator('[aria-busy="true"]').waitFor({ state: "detached" });
        await noon.getByRole("button", { name: "Austreten" }).click();
        await tab.getByRole("alertdialog").getByRole("button", { name: "Austreten" }).click();
        await dialog.getByRole("status").getByText(says).waitFor();
        await tab.waitForTimeout(700); // fixed wait: a row takes no press right after the question closed
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The change was made, and only its answer is missing: the first read that shows it settles it.
  for (const deed of ["take", "leave"] as const)
    for (const way of [
      "the read after it shows it",
      "that read is lost too",
      "it is made after that read, and the next try is refused",
    ] as const)
      test(`a shift to ${deed} whose change got no answer is not called uncertain any more once it is there: ${way}`, async () => {
        const { context, tab, errors } = await open(desktop, schedule, { permission: "write" });
        try {
          const state = { mine: new Set<string>(), full: new Set<string>() };
          await answerShifts(tab, state);
          let lostReads = 0;
          await tab.route("**/api/venue/venues/Cafe01/dashboard?*", (route) => (lostReads-- > 0 ? route.abort() : route.fallback()));
          const make = (kind: "take" | "leave") =>
            kind === "take" ? state.mine.add(`Temp01:${SHIFT_DAY}`) : state.mine.delete(`Temp01:${SHIFT_DAY}`);
          let tries = 0;
          const change = (kind: "take" | "leave") => (route: Route) => {
            if (route.request().method() === "GET") return route.fallback();
            if (kind !== deed) {
              make(kind);
              return route.fallback();
            }
            tries += 1;
            if (tries === 2)
              return deed === "take"
                ? route.fulfill({ status: 400, json: { code: ALREADY_SIGNED_UP, message: "You are already signed up for this shift" } })
                : route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Assignment not found" } });
            if (!way.startsWith("it is made after")) make(kind);
            if (way === "that read is lost too") lostReads = 1;
            return route.fulfill({ status: 504, json: { code: "upstream_timeout" } });
          };
          await tab.route("**/templates/Temp01/signup", change("take"));
          await tab.route("**/assignments/*", change("leave"));
          await tab.getByRole("button", { name: "Eintragen" }).first().click();
          const dialog = tab.getByRole("dialog", { name: "Schicht übernehmen" });
          const unsure = dialog.getByRole("status").getByText(UNCLEAR);
          const row = dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Mittagstheke" }).first();
          const [take, leave] = [row.getByRole("button", { name: "Übernehmen" }), row.getByRole("button", { name: "Austreten" })];
          const ready = () => row.locator('[aria-busy="true"]').waitFor({ state: "detached" });
          const press = async () => {
            await ready();
            if (deed === "take") return take.click();
            await leave.click();
            await tab.getByRole("alertdialog").getByRole("button", { name: "Austreten" }).click();
          };
          if (deed === "leave") {
            await take.click();
            await leave.waitFor();
          }
          await press();
          if (way === "that read is lost too") {
            await unsure.waitFor();
            await dialog.getByText("Laden fehlgeschlagen").waitFor();
            await dialog.getByRole("button", { name: "Erneut versuchen" }).click();
          } else if (way.startsWith("it is made after")) {
            await unsure.waitFor();
            await tab.waitForTimeout(700); // fixed wait: a row takes no press right after the question closed
            make(deed);
            await press();
          }
          await (deed === "take" ? leave : take).waitFor();
          await ready();
          expect(await dialog.getByRole("status").filter({ hasText: /\S/ }).count()).toBe(0);
          expect(tries).toBe(way.startsWith("it is made after") ? 2 : 1);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  // The same button takes a shift and then leaves it, and the question before leaving closes over the rows.
  for (const view of [desktop, phone])
    test(`at ${view.width} px one press too many on a shift neither leaves it again nor takes another`, async () => {
      const { context, tab, errors, calls } = await open(view, schedule, { permission: "write" });
      const state = { mine: new Set<string>(), full: new Set<string>() };
      try {
        await answerShifts(tab, state);
        await tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Schicht übernehmen" });
        const row = dialog.locator('[data-k2-part="Row"]').filter({ hasText: "Mittagstheke" }).first();
        const [take, leave] = [row.getByRole("button", { name: "Übernehmen" }), row.getByRole("button", { name: "Austreten" })];
        const question = tab.getByRole("alertdialog");
        const settledRow = () => row.locator('[aria-busy="true"]').waitFor({ state: "detached" });
        const middle = async (button: ReturnType<Page["locator"]>) => {
          const box = (await button.boundingBox())!;
          return [box.x + box.width / 2, box.y + box.height / 2] as const;
        };
        const pause = (ms: number) => tab.waitForTimeout(ms); // fixed wait: the pause between two presses of a person
        const presses: (() => Promise<void>)[] = [
          ...[120, 200, 300, 450].map((gap) => async () => {
            const at = await middle(take);
            await tab.mouse.click(...at);
            await pause(gap);
            // the browser counts the second click of a double click; the test driver has to be told
            await tab.mouse.click(...at, { clickCount: 2 });
          }),
          async () => {
            await take.press("Enter");
            await pause(150);
            await tab.keyboard.press("Enter");
          },
          async () => {
            await take.focus();
            await tab.keyboard.down("Enter");
            await pause(400);
            for (let waited = 400; waited < 2000; waited += 40) {
              await tab.keyboard.down("Enter");
              await pause(40);
            }
            await tab.keyboard.up("Enter");
          },
        ];
        for (const press of presses) {
          await take.waitFor();
          state.mine.add(`Temp01:${SHIFT_DAY}`);
          await press();
          await leave.waitFor();
          await settledRow();
          expect(await question.count()).toBe(0);
          // leaving it on purpose works, and a double click on the answer reaches no row below the question
          state.mine.clear();
          await leave.click();
          await settled(tab);
          const at = await middle(question.getByRole("button", { name: "Austreten" }));
          await tab.mouse.click(...at);
          await pause(120);
          await tab.mouse.click(...at, { clickCount: 2 });
          await take.waitFor();
          await settledRow();
        }
        expect(writes(calls).map((call) => call.method)).toEqual(presses.flatMap(() => ["POST", "DELETE"]));

        // a key held while the person goes to another window: nobody hears it come up, and both buttons still work
        const holdAndLeave = async () => {
          await dialog.getByRole("radio", { name: "Schicht aus dem Plan" }).focus();
          for (const _ of [1, 2, 3]) await tab.keyboard.down("Shift");
          await tab.evaluate(() => window.dispatchEvent(new Event("blur")));
        };
        await holdAndLeave();
        state.mine.add(`Temp01:${SHIFT_DAY}`);
        await take.click();
        await leave.waitFor();
        await settledRow();
        await holdAndLeave();
        state.mine.clear();
        await leave.click();
        await question.getByRole("button", { name: "Austreten" }).click();
        await take.waitFor();
        expect(
          writes(calls)
            .slice(-2)
            .map((call) => call.method),
        ).toEqual(["POST", "DELETE"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [desktop, phone])
    test(`at ${view.width} px nothing moves while a person enters a time of their own, and a refused time says so at its field`, async () => {
      const { context, tab, errors, calls } = await open(view, schedule, { permission: "write" });
      try {
        await tab.getByRole("button", { name: "Eintragen" }).first().click();
        const dialog = tab.getByRole("dialog", { name: "Schicht übernehmen" });
        await dialog.locator('[data-k2-part="Row"]').first().waitFor();
        const before = await dialogPlaces(dialog);
        await dialog.getByRole("radio", { name: "Eigene Zeit" }).check();
        expect(await dialogPlaces(dialog)).toEqual(before);
        await shoot(tab, `signup-own-${view.width}`);
        const until = dialog.getByRole("group", { name: "Bis" });
        const note = dialog.getByRole("textbox", { name: "Notiz" });
        const enter = dialog.getByRole("button", { name: "Eintragen" });
        await dialog.getByRole("group", { name: "Von" }).getByRole("textbox").first().fill("30.11.2026");
        await dialog.getByRole("group", { name: "Von" }).getByRole("textbox", { name: "Uhrzeit" }).fill("09:00");
        await until.getByRole("textbox").first().fill("30.11.2026");
        await until.getByRole("textbox", { name: "Uhrzeit" }).fill("08:00");
        await note.fill("Inventur");
        await enter.click();
        await dialog.getByRole("alert").getByText("Wähle Beginn und Ende.").waitFor();
        expect(writes(calls)).toEqual([]);
        expect(await dialogPlaces(dialog)).toEqual(before);
        await until.getByRole("textbox", { name: "Uhrzeit" }).fill("12:00");
        // every answer the server has for this: a reason about the time stands at its field, every other one in the foot;
        // only a code picks a sentence of the dialog, everything else says what the server says
        let answer: { status: number; json: { code: string; message?: string } };
        await tab.route("**/free-signup", (route) => route.fulfill(answer));
        for (const [status, code, message, at, says] of [
          [400, ALREADY_SIGNED_UP, "You are already signed up for this time range", "alert", "Diese Zeit hast du schon eingetragen."],
          [400, SHIFT_ENDED, "This shift has already ended", "alert", "Diese Zeit ist schon vorbei."],
          [
            400,
            FREE_SIGNUP_DISABLED,
            "Free signup is disabled for this venue",
            "status",
            "Nicht eingetragen, weil dieser Standort nur noch Schichten aus dem Plan annimmt.",
          ],
          [400, "BAD_INPUT", "Start must be before end", "status", "Start must be before end"],
          [403, "FORBIDDEN", "Kein Schreibrecht", "status", "Kein Schreibrecht"],
          [404, "NOT_FOUND", "Venue not found", "status", "Venue not found"],
          [500, "INTERNAL", "Interner Fehler", "status", "Interner Fehler"],
          ...unanswered("Die Schicht konnte nicht übernommen werden.").map(
            ([status, code, message, says]) => [status, code, message, "status", says] as const,
          ),
        ] as const) {
          answer = { status, json: { code, message } };
          await enter.click();
          await dialog.getByRole(at).getByText(says).waitFor();
          expect(
            await dialog
              .getByRole(at === "alert" ? "status" : "alert")
              .filter({ hasText: /\S/ })
              .count(),
          ).toBe(0);
          expect(await dialogPlaces(dialog)).toEqual(before);
          if (code === ALREADY_SIGNED_UP) await shoot(tab, `signup-own-error-${view.width}`);
        }
        expect(await note.inputValue()).toBe("Inventur");
        await tab.unroute("**/free-signup");
        // the other way and back keeps all of it
        await dialog.getByRole("radio", { name: "Schicht aus dem Plan" }).check();
        await dialog.getByRole("radio", { name: "Eigene Zeit" }).check();
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await note.inputValue()).toBe("Inventur");
        await enter.click();
        await dialog.waitFor({ state: "detached" });
        expect(writes(calls)).toEqual([
          {
            method: "POST",
            path: "/api/venue/venues/Cafe01/free-signup",
            body: { startsAt: "2026-11-30T08:00:00.000Z", endsAt: "2026-11-30T11:00:00.000Z", note: "Inventur" },
          },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [desktop, phone])
    test(`at ${view.width} px the public page's address follows guests or a monitor and the switch, and nothing moves`, async () => {
      const { context, tab, errors } = await open(view, schedule, { permission: "write" });
      try {
        await openPublicLink(tab);
        const dialog = tab.getByRole("dialog", { name: "Öffentliche Seite" });
        await dialog.waitFor();
        const guests = dialog.getByRole("radio", { name: "Für Gäste" });
        const monitor = dialog.getByRole("radio", { name: "Für einen Monitor" });
        const live = dialog.getByRole("switch", { name: "Hält sich selbst aktuell" });
        const address = dialog.locator('[data-k2-part="Code"]');
        const page = `${origin}/app/venue/public/Cafe01`;
        const shown = async () => ({ address: (await address.innerText()).trim(), live: await live.isChecked() });
        expect(await guests.isChecked()).toBe(true);
        expect(await shown()).toEqual({ address: page, live: false });
        const before = await dialogPlaces(dialog);
        await shoot(tab, `public-guests-${view.width}`);
        // the addresses are those of before: a monitor that shows one of them keeps working
        await guests.focus();
        await tab.keyboard.press("ArrowRight");
        expect(await monitor.isChecked()).toBe(true);
        expect(await shown()).toEqual({ address: `${page}?height=full&refresh=true`, live: true });
        expect(await dialogPlaces(dialog)).toEqual(before);
        await shoot(tab, `public-monitor-${view.width}`);
        await dialog.getByText("Hält sich selbst aktuell").click();
        expect(await shown()).toEqual({ address: `${page}?height=full`, live: false });
        await guests.check();
        await dialog.getByText("Hält sich selbst aktuell").click();
        expect(await shown()).toEqual({ address: `${page}?refresh=true`, live: true });
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
        await tab.evaluate(() => {
          window.open = (url) => {
            document.body.dataset.opened = String(url);
            return null;
          };
        });
        await dialog.getByRole("button", { name: "Seite öffnen" }).click();
        expect(await tab.locator("body").getAttribute("data-opened")).toBe(`${page}?refresh=true`);
        await dialog.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("leaving one of my shifts asks first; the calendar link renews after a question", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue/Cafe01/my-shifts", { permission: "write" });
    try {
      await shoot(tab, "my-shifts-1440");
      expect(await tab.locator('[data-virtual-index="0"]:visible').count()).toBe(1);
      // the row opens the shift in the schedule; leaving stands in its head
      await tab.locator('[data-k2-part="Table"]').getByRole("link", { name: "Inventur" }).first().click();
      await tab.waitForURL(/shift=/);
      await tab.getByRole("button", { name: "Austreten" }).first().click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Austreten" }).click();
      await tab.waitForFunction(() => document.querySelector('[role="alertdialog"]') === null);
      await settled(tab);
      expect(writes(calls)).toEqual([
        // the first of my shifts is today's stocktaking
        { method: "DELETE", path: "/api/venue/venues/Cafe01/assignments/Asg006", body: null },
      ]);
      // back to my shifts, where the calendar subscription stands
      await tab
        .getByRole("link", { name: /^Meine Schichten/ })
        .first()
        .click();
      await tab.waitForURL(/\/my-shifts/);
      await tab.getByRole("button", { name: "Kalender abonnieren" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("button", { name: "Link erneuern" }).click();
      let renewals = 0;
      await tab.route("**/api/venue/calendar/my/renew", (route) => {
        renewals++;
        return renewals === 1 ? route.fulfill({ status: 503, json: { message: "Nicht erneuert" } }) : route.fallback();
      });
      await tab.getByRole("alertdialog").getByRole("button", { name: "Link erneuern" }).click();
      // the agreed renewal failed: Retry repeats exactly it, without a second question
      await tab.locator(".k2-toast").getByRole("button", { name: "Erneut versuchen" }).click();
      await dialog.getByText("new-token.ics").waitFor();
      expect(await tab.getByRole("alertdialog").count()).toBe(0);
      expect(renewals).toBe(2);
      expect(writes(calls).at(-1)).toMatchObject({ method: "POST", path: "/api/venue/calendar/my/renew" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("access that nobody has yet says so once, and lists each principal once with what it is and its level", async () => {
    const alone = await open(desktop, "/app/venue/Cafe01/settings/access", { variant: "alone" });
    try {
      await alone.tab.getByText("Noch niemand hat Zugriff.").waitFor({ state: "visible" });
      expect(alone.errors).toEqual([]);
    } finally {
      await alone.context.close();
    }
    // an entry that denies access gives nobody any; the button above the list leads to it
    const denied = await open(desktop, "/app/venue/Cafe01/settings/access", { variant: "denied" });
    try {
      await denied.tab.getByText("Noch niemand hat Zugriff.").waitFor({ state: "visible" });
      await denied.tab.getByRole("button", { name: "Zugriff bearbeiten" }).click();
      const entry = denied.tab.getByRole("dialog").locator('[data-k2-part="Row"]', { hasText: "Kim Muster" });
      await entry.getByText("Kein Zugriff").waitFor({ state: "visible" });
      expect(denied.errors).toEqual([]);
    } finally {
      await denied.context.close();
    }
    const team = await open(desktop, "/app/venue/Cafe01/settings/access");
    try {
      expect(await team.tab.getByText("Noch niemand hat Zugriff.").count()).toBe(0);
      const list = team.tab.getByRole("list", { name: "Personen und Gruppen" });
      const rows = await list.locator('[data-k2-part="Row"]').evaluateAll((all) =>
        all.map((row) => ({
          face: row.querySelector('[data-k2-part="Avatar"]') ? "avatar" : row.querySelector('[data-k2-part="Mark"]') ? "mark" : null,
          // without the initials of a face
          words: [...row.querySelectorAll(".k2-row-title, .k2-row-l2, .k2-row-end")].map((part) => part.textContent?.trim()),
        })),
      );
      expect(rows).toEqual([
        { face: "avatar", words: ["Kim Muster", "Person", "Admin"] },
        { face: "avatar", words: ["Sam Beispiel", "Person", "Mitarbeit"] },
        { face: "avatar", words: ["Alex Probe", "Person", "Mitarbeit"] },
        { face: "mark", words: ["Café-Team", "Gruppe", "Lesen"] },
        { face: "avatar", words: ["Schichtplan-Agent", "Dienstkonto", "Mitarbeit"] },
        { face: "mark", words: ["Alle angemeldeten Personen", "Lesen"] },
        { face: "avatar", words: ["Wandanzeige", expect.stringMatching(/^Ruht: /)] },
      ]);
      // the rows start on the text edge, under the heading
      const left = (part: string) =>
        team.tab
          .locator(part)
          .first()
          .evaluate((node) => Math.round(node.getBoundingClientRect().left));
      expect(await left('[data-k2-part="Section"] .k2-row-lead')).toBe(await left('[data-k2-part="Section"] h2'));
      // the number above the list says as many, and opening the page asked for no data
      expect(await team.tab.getByRole("region", { name: "Personen und Gruppen" }).locator(".k2-sh-count").textContent()).toBe("7");
      // the section of the service accounts reads its own list
      expect(team.calls.filter((call) => !call.path.endsWith("/avatar") && !call.path.includes("/service-accounts"))).toEqual([]);
      expect(team.errors).toEqual([]);
    } finally {
      await team.context.close();
    }
  }, 60_000);

  test("the service accounts of a venue have their own section", async () => {
    for (const [name, view] of [
      ["1440", desktop],
      ["390", phone],
    ] as const) {
      const { context, tab, errors } = await open(view, "/app/venue/Cafe01/settings/access");
      try {
        await tab.getByRole("heading", { name: "Dienstkonten" }).waitFor();
        for (const account of ["Kasse", "Anzeige im Eingang", "Sicherung"]) await tab.getByText(account, { exact: true }).waitFor();
        expect(await tab.getByText("API-Schlüssel", { exact: true }).count()).toBe(0);
        // The account of a person who does not manage the venue any more stands among the people and has no effect.
        expect(await tab.getByText(/^Ruht: Dieser Eintrag gibt gerade keinen Zugriff/).count()).toBe(1);
        await settled(tab);
        await shoot(tab, `access-${name}`);
      } finally {
        await context.close();
      }
      expect(errors).toEqual([]);
    }
  }, 60_000);

  test("a new service account and the deletion of a venue say what a program can do here, and what stops", async () => {
    const words = {
      de: {
        add: /Dienstkonto/,
        levels: [
          ["Ansehen", "Liest Schichtplan, Öffnungsstatus und öffentliche Inhalte."],
          // Only "Manage" changes anything, so the sentence of the platform would promise too much.
          ["Bearbeiten", "Liest auch Feedback und Entwürfe."],
          ["Verwalten", "Ändert auch Schichtplan, öffentliche Inhalte, Einstellungen und Zugriff und kann den Standort löschen."],
        ],
        delete: "Standort löschen",
        ends: "Auch die Dienstkonten des Standorts enden, und jedes Programm mit einem ihrer API-Schlüssel funktioniert nicht mehr.",
      },
      en: {
        add: /service account/i,
        levels: [
          ["View", "Reads the schedule, the opening status and public content."],
          ["Edit", "Also reads feedback and drafts."],
          ["Manage", "Also changes schedules, public content, settings and access, and can delete the venue."],
        ],
        delete: "Delete venue",
        ends: "Its service accounts end too, and every program that uses one of their API keys stops working.",
      },
    } as const;
    for (const locale of ["de", "en"] as const)
      for (const [name, view] of [
        [`${locale}-1440`, desktop],
        [`${locale}-390`, phone],
      ] as const) {
        const said = words[locale];
        const access = await open(view, "/app/venue/Cafe01/settings/access", { locale });
        try {
          const { tab } = access;
          await tab.getByRole("button", { name: said.add }).first().click();
          const dialog = tab.getByRole("dialog");
          await dialog.getByText(said.levels[0][1]).waitFor();
          const levels = await dialog
            .getByRole("radio")
            .evaluateAll((radios) =>
              radios.map((radio) => [
                radio.getAttribute("aria-label"),
                document.getElementById(radio.getAttribute("aria-describedby")?.split(" ")[0] ?? "")?.textContent,
              ]),
            );
          expect(levels).toEqual(said.levels.map((level) => [...level]));
          await settled(tab);
          await shoot(tab, `new-account-${name}`);
        } finally {
          await access.context.close();
        }
        expect(access.errors).toEqual([]);
        const danger = await open(view, "/app/venue/Cafe01/settings/danger", { locale });
        try {
          await danger.tab.getByRole("button", { name: said.delete }).first().click();
          await danger.tab.getByRole("dialog").getByText(said.ends).waitFor();
          await settled(danger.tab);
          await shoot(danger.tab, `delete-${name}`);
        } finally {
          await danger.context.close();
        }
        expect(danger.errors).toEqual([]);
      }
  }, 60_000);

  test("settings save the general fields once and read the settings again", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue/Cafe01/settings");
    try {
      await tab.getByRole("textbox", { name: "Name", exact: true }).fill("Campus-Café Süd");
      await tab.getByRole("button", { name: "Speichern" }).click();
      await tab.waitForFunction(() => document.body.innerText.includes("gespeichert") || document.body.innerText.includes("Gespeichert"));
      expect(writes(calls)).toHaveLength(1);
      expect(writes(calls)[0]).toMatchObject({
        method: "PATCH",
        path: "/api/venue/venues/Cafe01",
        body: { name: "Campus-Café Süd", slug: "campus-cafe" },
      });
      expect(calls.some((call) => call.path.endsWith("/settings-context"))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a failed save of the general fields sends on Retry what they say by then", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue/Cafe01/settings");
    try {
      const bodies: { name: string }[] = [];
      await tab.route("**/api/venue/venues/Cafe01", async (route) => {
        if (route.request().method() !== "PATCH") return route.fallback();
        bodies.push(route.request().postDataJSON());
        if (bodies.length === 1) return route.fulfill({ status: 503, json: { message: "Nicht gespeichert" } });
        return route.fulfill({ json: {} });
      });
      const name = tab.getByRole("textbox", { name: "Name", exact: true });
      await name.fill("Campus-Café Süd");
      await tab.getByRole("button", { name: "Speichern" }).click();
      const retry = tab.locator(".k2-toast").getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      await name.fill("Campus-Café West");
      await retry.click();
      await tab.getByText("Standort gespeichert", { exact: true }).waitFor();
      await settled(tab);
      expect(bodies.map((body) => body.name)).toEqual(["Campus-Café Süd", "Campus-Café West"]);
      expect(await name.inputValue()).toBe("Campus-Café West");
      expect(calls.some((call) => call.path.endsWith("/settings-context"))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("opening hours are added in a v2 dialog: a typed time saves as HH:mm, the dialog closes and the settings are read again", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue/Cafe01/settings/schedule");
    try {
      await tab.getByRole("button", { name: "Zeiten", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "Öffnungszeiten hinzufügen" });
      await dialog.waitFor({ state: "visible" });
      expect(await dialog.getAttribute("data-k2-part")).toBe("Dialog");
      const reads = calls.filter((call) => call.path.endsWith("/settings-context")).length;
      await dialog.getByRole("textbox", { name: "Beginn" }).fill("930");
      await dialog.getByRole("textbox", { name: "Ende" }).fill("24");
      await dialog.getByRole("button", { name: "Hinzufügen" }).click();
      await dialog.waitFor({ state: "hidden" });
      await settled(tab);
      expect(writes(calls)).toEqual([
        {
          method: "POST",
          path: "/api/venue/venues/Cafe01/opening-rules",
          body: { weekday: 1, startTime: "09:30", endTime: "24:00", note: null },
        },
      ]);
      expect(calls.filter((call) => call.path.endsWith("/settings-context")).length).toBeGreaterThan(reads);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the dialogs of the schedule and of the public page save no time and no day that is none, and say which field it is", async () => {
    for (const [page, button, choice, field, text, words] of [
      ["settings/schedule", "Zeiten", undefined, "Ende", "25:00", /^Keine gültige Uhrzeit/],
      ["settings/schedule", "Abweichung", undefined, "Datum", "31.11.2026", /^Kein gültiges Datum/],
      ["settings/schedule", "Schicht", "Einmalig", "Datum", "31.11.2026", /^Kein gültiges Datum/],
      ["public", "Abschnitt hinzufügen", "Speisekarte", "Verfügbar ab", "31.11.2026", /^Kein gültiges Datum/],
    ] as const) {
      const { context, tab, errors, calls } = await open(desktop, `/app/venue/Cafe01/${page}`);
      try {
        await tab.getByRole("button", { name: button, exact: true }).first().click();
        const dialog = tab.getByRole("dialog");
        if (page === "public") {
          await dialog.getByRole("combobox", { name: "Art" }).click();
          await tab.getByRole("option", { name: choice }).click();
        } else if (choice) await dialog.getByText(choice, { exact: true }).click();
        const input = dialog.getByRole("textbox", { name: field }).first();
        await input.fill(text);
        await dialog.getByRole("button", { name: /^(Abschnitt h|H)inzufügen$/ }).click();
        await settled(tab);
        expect(writes(calls)).toEqual([]);
        await dialog.getByText(words).waitFor();
        expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("each schedule dialog is the v2 dialog on the desktop and its sheet on the phone, and Escape closes it", async () => {
    for (const [view, width] of [
      [desktop, 1440],
      [phone, 390],
    ] as const) {
      const { context, tab, errors } = await open(view, "/app/venue/Cafe01/settings/schedule");
      try {
        for (const [button, name] of [
          ["Zeiten", "opening"],
          ["Abweichung", "exception"],
          ["Schicht", "shift"],
        ] as const) {
          await tab.getByRole("button", { name: button, exact: true }).click();
          const dialog = tab.getByRole("dialog");
          await dialog.waitFor({ state: "visible" });
          await settled(tab);
          await shoot(tab, `dialog-${name}-${width}`);
          expect(await dialog.getAttribute("data-k2-part")).toBe("Dialog");
          await tab.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("a shift pauses from its menu; deleting the venue takes its typed name", async () => {
    const schedulePage = await open(desktop, "/app/venue/Cafe01/settings/schedule");
    try {
      await schedulePage.tab
        .getByRole("button", { name: /Mittagstheke/ })
        .first()
        .click();
      await schedulePage.tab.getByRole("menuitem", { name: /pausieren/i }).click();
      await schedulePage.tab.waitForFunction(() => document.body.innerText.length > 0);
      await settled(schedulePage.tab);
      const pause = writes(schedulePage.calls).find((call) => call.method === "PATCH");
      expect(pause).toMatchObject({ path: "/api/venue/venues/Cafe01/templates/Temp01", body: { active: false, title: "Mittagstheke" } });
      expect(schedulePage.errors).toEqual([]);
    } finally {
      await schedulePage.context.close();
    }
    const danger = await open(desktop, "/app/venue/Cafe01/settings/danger");
    try {
      await danger.tab.getByRole("button", { name: "Standort löschen" }).first().click();
      const dialog = danger.tab.getByRole("dialog");
      const confirm = dialog.getByRole("button", { name: "Standort löschen" });
      expect(await confirm.isDisabled()).toBe(true);
      await dialog.getByRole("textbox").fill("Campus-Café Nord");
      await confirm.click();
      await danger.tab.waitForURL(`${origin}/app/venue`);
      expect(writes(danger.calls)).toEqual([{ method: "DELETE", path: "/api/venue/venues/Cafe01", body: null }]);
      expect(danger.errors).toEqual([]);
    } finally {
      await danger.context.close();
    }
  }, 90_000);

  test("public page: a section moves with its button and keeps focus, its switch saves only the visibility", async () => {
    const { context, tab, errors, calls } = await open(desktop, "/app/venue/Cafe01/public");
    try {
      const down = tab.getByRole("button", { name: "Nach unten: Kuchen und Getränke" });
      await down.focus();
      await tab.keyboard.press("Enter");
      await tab.waitForFunction(() =>
        document.querySelector('[role="status"][aria-live="polite"]')?.textContent?.includes("Kuchen und Getränke"),
      );
      await settled(tab);
      expect(writes(calls)[0]).toEqual({
        method: "PUT",
        path: "/api/venue/venues/Cafe01/sections/order",
        body: { sectionIds: ["Sec002", "Sec001"] },
      });
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toContain("Kuchen und Getränke");
      await tab
        .getByRole("button", { name: /Heute Lesung/ })
        .last()
        .click();
      await tab.getByRole("menuitemcheckbox", { name: "Auf der öffentlichen Seite zeigen" }).click();
      await tab.waitForFunction(() => document.body.innerText.length > 0);
      await settled(tab);
      expect(writes(calls).find((call) => call.method === "PATCH")).toEqual({
        method: "PATCH",
        path: "/api/venue/venues/Cafe01/sections/Sec002",
        body: { enabled: true },
      });
      // The public page switch reads the venue fresh and saves it with only the switch changed.
      const before = calls.length;
      // the switch input itself is drawn by its label, so the label takes the click
      await tab.getByText("Öffentliche Seite an", { exact: true }).click();
      await tab.waitForFunction(() => document.body.innerText.length > 0);
      await settled(tab);
      const after = calls.slice(before).filter((call) => !call.path.endsWith("/dashboard") && !call.path.endsWith("/public-preview"));
      expect(after.map((call) => `${call.method} ${call.path}`)).toEqual([
        "GET /api/venue/venues/Cafe01/settings-context",
        "PATCH /api/venue/venues/Cafe01",
      ]);
      expect(after[1]?.body).toMatchObject({ publicEnabled: false, name: "Campus-Café Nord", slug: "campus-cafe" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, phone]) {
    test(`feedback at ${view.width} px continues from the saved page, retries and preserves the filters`, async () => {
      const address = "/app/venue/Cafe01/feedback?days=7&comments=1&q=Kaffee&page=2";
      const { context, tab, errors, calls } = await open(view, address, { variant: "many-ratings" });
      try {
        expect(calls).toEqual([]);
        expect(await tab.getByRole("link", { name: "Nächste Seite" }).count()).toBe(0);
        const requests: string[] = [];
        await tab.route("**/api/venue/venues/Cafe01/dashboard/feedback?**", (route) => {
          requests.push(new URL(route.request().url()).search);
          if (requests.length === 1) return route.fulfill({ status: 503 });
          return route.fulfill({
            json: {
              feedbackEntries: [{ ...fixtureDashboard().feedbackEntries[0]!, comment: "Kaffee zum Schluss" }],
              feedbackEntriesPage: { page: 3, pageSize: 50, total: 101 },
            },
          });
        });
        expect(await tab.locator("[data-virtual-index]:visible").count()).toBeLessThan(50);
        await scrollFeedback(tab);
        const retry = tab.getByRole("button", { name: "Erneut versuchen" });
        await retry.waitFor();
        expect(await tab.locator('[data-virtual-index="49"]:visible').textContent()).toContain("Kaffee 50");
        await retry.click();
        await tab.locator('[data-virtual-index="50"]:visible').filter({ hasText: "Kaffee zum Schluss" }).waitFor();
        const expected = { feedbackDays: "7", feedbackComments: "true", feedbackSearch: "Kaffee", feedbackPage: "3", initialTotal: "101" };
        expect(requests.map((search) => Object.fromEntries(new URLSearchParams(search)))).toEqual([expected, expected]);
        expect(tab.url()).toBe(origin + address);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("feedback disappears on loss of access and can be loaded again after a new grant", async () => {
    const { context, tab, errors } = await open(desktop, "/app/venue/Cafe01/feedback", { variant: "many-ratings" });
    try {
      const pages: string[] = [];
      await tab.route("**/api/venue/venues/Cafe01/dashboard/feedback?**", (route) => {
        pages.push(new URL(route.request().url()).searchParams.get("feedbackPage") ?? "");
        if (pages.length === 1) return route.fulfill({ status: 403 });
        return route.fulfill({
          json: {
            feedbackEntries: [{ ...fixtureDashboard().feedbackEntries[0]!, comment: "Wieder sichtbar" }],
            feedbackEntriesPage: { page: 1, pageSize: 50, total: 1 },
          },
        });
      });
      await scrollFeedback(tab);
      const retry = tab.getByRole("button", { name: "Erneut versuchen" });
      await retry.waitFor();
      expect(await tab.locator("[data-virtual-index]").count()).toBe(0);
      expect(await tab.getByText(/Kaffee [0-9]/).count()).toBe(0);
      await retry.click();
      await tab.locator('[data-virtual-index="0"]:visible').filter({ hasText: "Wieder sichtbar" }).waitFor();
      expect(pages).toEqual(["2", "1"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("feedback filters are statements in the filter bar and live in the address", async () => {
    const { context, tab, errors } = await open(desktop, "/app/venue/Cafe01/feedback");
    try {
      expect(await tab.locator('.k2-fbar-search input[type="search"]').count()).toBe(1);
      await tab
        .getByRole("button", { name: /Zeitraum/ })
        .first()
        .click();
      await tab.getByRole("option", { name: /7 Tage/ }).click();
      await tab.waitForURL(/days=7/);
      expect(new URL(tab.url()).pathname).toBe("/app/venue/Cafe01/feedback");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("every page keeps the layout rules at 1920, 1440, 1024 and 390 px", async () => {
    const addresses = [
      "/app/venue",
      schedule,
      `${schedule}&shift=${lunchId}`,
      "/app/venue/Cafe01/my-shifts",
      "/app/venue/Cafe01/feedback",
      "/app/venue/Cafe01/public",
      "/app/venue/Cafe01/settings",
      "/app/venue/Cafe01/settings/access",
      "/app/venue/Cafe01/settings/schedule",
      "/app/venue/Cafe01/settings/danger",
    ];
    const found: string[] = [];
    for (const view of [wide, desktop, tablet, phone])
      for (const address of addresses) {
        const { context, tab, errors } = await open(view, address);
        try {
          const name = `${address.replace(/^\/app\/venue\/?/, "").replace(/[^a-z0-9]+/gi, "-") || "venues"}-${view.width}`;
          await shoot(tab, name);
          for (const problem of (await measureV2Layout(tab, { root: "#root" })).problems) found.push(`${name}: ${problem}`);
          found.push(...errors.map((error) => `${name}: ${error}`));
        } finally {
          await context.close();
        }
      }
    expect(found).toEqual([]);
  }, 300_000);

  test("worst-case names keep their rows and break nothing (break-ui)", async () => {
    const found: string[] = [];
    // the worst names and counts, and a new venue (and none at all) without shifts, sign-ups or feedback
    for (const view of [desktop, phone])
      for (const [variant, address] of [
        ["worst", "/app/venue"],
        ["worst", `${schedule}&shift=${lunchId}`],
        ["empty", "/app/venue"],
        ["noshifts", "/app/venue"],
        ["empty", schedule],
        ["empty", "/app/venue/Cafe01/my-shifts"],
        ["empty", "/app/venue/Cafe01/feedback"],
      ] as const) {
        const { context, tab, errors } = await open(view, address, { variant });
        try {
          const name = `${variant}-${address.replace(/[^a-z0-9]+/gi, "-")}-${view.width}`;
          await shoot(tab, name);
          for (const problem of (await measureV2Layout(tab, { root: "#root" })).problems) found.push(`${name}: ${problem}`);
          if (await tab.evaluate(() => document.documentElement.scrollWidth > window.innerWidth))
            found.push(`${name}: the page scrolls sideways`);
          found.push(...errors.map((error) => `${name}: ${error}`));
        } finally {
          await context.close();
        }
      }
    expect(found).toEqual([]);
  }, 180_000);

  test("1,000 venues come 50 to a page, and the page stays small", async () => {
    const { context, tab, errors, ready } = await open(desktop, "/app/venue", { variant: "huge" });
    try {
      const nodes = await tab.evaluate(() => document.querySelectorAll("*").length);
      // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
      console.log(`[scale] /app/venue: ready ${ready} ms, ${nodes} elements`);
      expect(nodes).toBeLessThan(1500);
      // the server sends a page of 50 by name; the next page is one link away
      const venues = tab.getByRole("region", { name: "Standorte", exact: true });
      expect(await venues.getByRole("listitem").count()).toBe(50);
      expect(await venues.getByRole("link", { name: "Weitere Standorte" }).getAttribute("href")).toBe("/app/venue?page=2");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 120_000);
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
    // the bare test page has no layout around the screen (no main landmark, no title: Layout gives both); its parts are
    // named regions
    return result.violations
      .filter((found) => !["region", "landmark-one-main", "document-title"].includes(found.id))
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
          // a font that arrives re-sets every text (the test page routes its requests, which keeps the browser from caching
          // them): a shift in the frames right after a font arrived is the font swap, not the screen
          const fonts = performance
            .getEntriesByType("resource")
            .filter((font) => /\.woff2?\b|plex/.test(font.name))
            .map((font) => (font as PerformanceResourceTiming).responseEnd);
          const swap = (at: number) => fonts.some((end) => at >= end && at - end < 250);
          const inScreen = (node: Node | null | undefined) => !!node && !!document.getElementById("root")?.contains(node);
          done(
            list
              .getEntries()
              .filter((entry) => !swap(entry.startTime))
              // only the screen: the shell around it is drawn by the server around an empty root in this test, and its
              // row for the page title gives way (by CSS) once a workspace stands in the root, which a real page brings
              // with its first picture
              .flatMap((entry) =>
                ((entry as Shift).sources ?? []).filter((source) => inScreen(source.node)).map((source) => named(source.node)),
              ),
          );
        }).observe({ type: "layout-shift", buffered: true });
        // no entry at all is no shift: the observer stays silent, so the next frame answers
        requestAnimationFrame(() => requestAnimationFrame(() => done([])));
      }),
  );

describe("Venue overview: the port of the approved mockup", () => {
  test("days stand in a column beside their shifts, venues in two columns, and the phone stacks both", async () => {
    for (const [view, columns] of [
      [desktop, 2],
      [tablet, 2],
      [phone, 1],
    ] as const) {
      const { context, tab, errors } = await open(view, "/app/venue");
      try {
        const box = (selector: string) =>
          tab
            .locator(selector)
            .first()
            .evaluate((element) => element.getBoundingClientRect().toJSON());
        const name = await box(".vo-day .vo-d");
        const shift = await box(".vo-day .vo-shift");
        // the day's name beside its first shift on a wide pane, above it on the phone
        if (columns === 2) expect(Math.round(shift.left - name.left)).toBe(130);
        else expect(shift.top).toBeGreaterThan(name.top + name.height - 1);
        const lefts = await tab
          .locator(".vo-vrow")
          .evaluateAll((rows) => [...new Set(rows.map((row) => Math.round(row.getBoundingClientRect().left)))]);
        expect(lefts).toHaveLength(columns);
        // one line per shift, whatever its words
        expect(Math.round(shift.height)).toBeLessThanOrEqual(30);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("the first picture is final: no layout shift, axe finds nothing in light and dark, and the keys reach every shift", async () => {
    // the ported screens: the overview, and the settings' head with the schedule tab (the other tabs are built from v2
    // parts and not ported; see the PR)
    for (const address of ["/app/venue", "/app/venue/Cafe01/settings/schedule"])
      for (const view of [desktop, tablet, phone]) {
        const { context, tab, errors } = await open(view, address);
        try {
          expect({ address, width: view.width, moved: await layoutShifts(tab) }).toEqual({ address, width: view.width, moved: [] });
          for (const theme of ["light", "dark"] as const) {
            await tab.emulateMedia({ colorScheme: theme });
            await tab.evaluate((next) => {
              document.documentElement.classList.remove("light", "dark");
              document.documentElement.classList.add(next);
            }, theme);
            await settled(tab);
            expect({ address, width: view.width, theme, found: await violations(tab) }).toEqual({
              address,
              width: view.width,
              theme,
              found: [],
            });
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    const { context, tab, errors } = await open(desktop, "/app/venue");
    try {
      const theke = tab.getByRole("region", { name: "Heute", exact: true }).getByRole("link", { name: "Theke" });
      // Tab walks the page in its order until the first shift has the focus; Enter opens it in its schedule
      for (let step = 0; step < 40 && !(await theke.evaluate((link) => link === document.activeElement)); step += 1)
        await tab.keyboard.press("Tab");
      expect(await theke.evaluate((link) => link === document.activeElement)).toBe(true);
      await tab.keyboard.press("Enter");
      await tab.waitForURL(`${origin}/app/venue/Bar002/shifts?cd=2026-11-25&shift=a:Mine10`);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const settingsPage = await open(desktop, "/app/venue/Cafe01/settings/schedule");
    try {
      const access = settingsPage.tab.getByRole("navigation", { name: "Einstellungen" }).getByRole("link", { name: "Zugriff" });
      expect(await settingsPage.tab.getByRole("link", { name: "Zeiten und Schichten" }).getAttribute("aria-current")).toBe("page");
      // the settings' areas are links in the head: Tab reaches them, Enter opens one
      for (let step = 0; step < 40 && !(await access.evaluate((link) => link === document.activeElement)); step += 1)
        await settingsPage.tab.keyboard.press("Tab");
      expect(await access.evaluate((link) => link === document.activeElement)).toBe(true);
      await settingsPage.tab.keyboard.press("Enter");
      await settingsPage.tab.waitForURL(`${origin}/app/venue/Cafe01/settings/access`);
      expect(settingsPage.errors).toEqual([]);
    } finally {
      await settingsPage.context.close();
    }
  }, 120_000);
});
