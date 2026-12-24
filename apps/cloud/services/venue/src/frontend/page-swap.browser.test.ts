import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import { launchHookMs } from "../../../../../../packages/ui/test/browser";
import {
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../../../scripts/fixtures/page-swap-app";
import { parseCalendarView } from "./schedule-url";
import { venueProps } from "./screens/fixtures";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: page } = await import("./[id]/page");
const data = await import("./page-data");
const workspace = spyOn(data, "loadVenueWorkspace").mockImplementation(async (c) => {
  const chosen = parseCalendarView(c.req.query("cv"));
  const props = venueProps({
    initialView: c.req.param("view") === "my-shifts" ? "my-shifts" : "shifts",
    initialCalendarView: chosen ?? "week",
    initialCalendarViewSource: c.req.query("first") ? "default" : "url",
  });
  return { kind: "ok", props: { ...props, venueName: props.dashboard.venue.name } };
});
const first = "/app/venue/Cafe01/shifts";
const second = "/app/venue/Cafe01/my-shifts";
const failurePath = "/app/venue/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "venue",
      name: "Venue",
      icon: "ti ti-coffee",
      description: "Venue",
      routes: ["/app/venue", "/public/venue"],
      nav: { href: "/app/venue", section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>().get("/app/venue/:id/:view", ...page),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  workspace.mockRestore();
  await app?.close();
});
pageSwapContract(
  "Venue",
  () => app,
  {
    first,
    second,
    phoneMenu: true,
    toSecond: `[data-nav-root] a[href="${second}"]`,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      await page.locator(`[data-nav-root] a[aria-current="page"][href="${path}"]`).first().waitFor({ state: "attached" });
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]'],
  },
  failurePath,
);

test("a first phone visit loads the 42-day range and keeps the document", async () => {
  const context = await app.browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "UTC", reducedMotion: "reduce" });
  try {
    await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: app.origin }]);
    const tab = await context.newPage();
    const documents: string[] = [];
    tab.on("request", (r) => {
      if (r.isNavigationRequest() && r.frame() === tab.mainFrame()) documents.push(r.url());
    });
    const start = app.origin + first + "?first=1";
    await tab.goto(start);
    await tab.locator(".k2b-calendar-mobile-month__agenda").first().waitFor({ timeout: 8000 });
    expect(new URL(tab.url()).searchParams.get("cv")).toBe("mobile-month");
    expect(documents).toEqual([start]);
  } finally {
    await context.close();
  }
});
