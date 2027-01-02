import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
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

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: place } = await import("./[id]/page");
const { weatherService } = await import("@k2b/cloud/services");
const items = [
  { id: "Ulm001", name: "Ulm", state: null, lat: 48.4, lon: 9.99 },
  { id: "Bonn02", name: "Bonn", state: null, lat: 50.74, lon: 7.1 },
];
const places = spyOn(weatherService.location.saved, "list").mockResolvedValue({ items, total: 2, page: 1, perPage: 100, hasNext: false });
const forecast = spyOn(weatherService.forecast, "get").mockResolvedValue(null);
const first = "/app/weather/Ulm001";
const second = "/app/weather/Bonn02";
const failurePath = "/app/weather/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "weather",
      name: "Weather",
      icon: "ti ti-temperature-celsius",
      description: "Weather",
      routes: ["/app/weather", "/public/weather"],
      nav: { href: "/app/weather", section: "primary" },
    },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        const user = c.get("user");
        if (!user) throw new Error("Missing test user");
        c.set("actor", { kind: "user", user });
        c.set("accessSubject", { type: "user", userId: user.id });
        c.set("credentialKind", "session");
        await next();
      })
      .get("/app/weather/:id", ...place),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  places.mockRestore();
  forecast.mockRestore();
  await app?.close();
});
pageSwapContract(
  "Weather",
  () => app,
  {
    phoneMenu: true,
    first,
    second,
    toSecond: `[data-nav-root] a[href="${second}"]`,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      await page
        .locator("[data-nav-root] h1.wxp-name")
        .filter({ hasText: path === second ? "Bonn" : "Ulm" })
        .waitFor();
    },
    regions: ['[data-k2-part="Nav"]', ".wxp-hero"],
  },
  failurePath,
);
