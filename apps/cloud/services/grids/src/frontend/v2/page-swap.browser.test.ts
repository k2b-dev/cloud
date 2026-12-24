import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import { launchHookMs } from "../../../../../../../packages/ui/test/browser";
import {
  type PageSwapApp,
  type PageSwapEnvironment,
  pageSwapContract,
  startPageSwapApp,
} from "../../../../../../../scripts/fixtures/page-swap-app";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../../..");
await import("./_harness/ssr-test-plugin");
const { deliveryBase } = await import("./code/base-page.test-fixture");
const { homePage } = await import("./bases/page");
const { basePage } = await import("./code/page");
const access = await import("../../v2/access");
const { gridsLive } = await import("../../v2/live");
const { WERKSTATT_BASE } = await import("./_fixtures/bases");
const { v2Paths } = await import("./paths");
const delivery = deliveryBase();
const members = spyOn(access, "requireBase").mockResolvedValue(null);
const cursor = spyOn(gridsLive, "cursor").mockResolvedValue("0");
const first = v2Paths.base(WERKSTATT_BASE.id);
const second = delivery.address;
const failurePath = "/app/grids/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    livePath: "/api/grids/live",
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "grids",
      name: "Grids",
      icon: "ti ti-table",
      description: "Grids",
      routes: ["/app/grids"],
      nav: { href: "/app/grids", section: "primary" },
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
      .get("/app/grids/:baseId", ...homePage)
      .get("/app/grids/:baseId/-/seiten", ...basePage)
      .get("/code/c_kultur/lieferung", (c) => c.html("<!doctype html><h1>Lieferung erfassen</h1>")),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  members.mockRestore();
  cursor.mockRestore();
  delivery.mockRestore();
  await app?.close();
});
pageSwapContract(
  "Grids",
  () => app,
  {
    phoneMenu: true,
    first,
    second,
    toSecond: `[data-nav-root] a[href="${second}"]`,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      if (path === second)
        await page.frameLocator('iframe[title="Lieferung erfassen"]').getByRole("heading", { name: "Lieferung erfassen" }).waitFor();
      else await page.locator("[data-nav-root] h1").filter({ hasText: WERKSTATT_BASE.name }).first().waitFor();
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]', 'iframe[title="Lieferung erfassen"]'],
  },
  failurePath,
);
