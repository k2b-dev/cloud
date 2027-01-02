import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
import { resolve } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import { Hono } from "hono";
import { launchHookMs } from "../../../../../../packages/ui/test/browser";
import { filtersStay } from "../../../../../../scripts/fixtures/filters-stay";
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
const { default: page } = await import("./page");
const services = await import("@k2b/cloud/services");
const { proxyAuthService } = await import("../service");
const { fixtureClients, fixtureList, fixtureFigures } = await import("./_components/proxy-auth-fixture-data");
const items = fixtureClients("normal");
const spies = [
  spyOn(services, "get").mockResolvedValue("cloud.example.test"),
  spyOn(proxyAuthService.client, "list").mockResolvedValue(fixtureList(items)),
  spyOn(proxyAuthService.client, "summary").mockResolvedValue(fixtureFigures(items)),
];
const first = "/admin/proxy-auth";
const second = first + "?tab=setup";
const failurePath = first + "/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "proxy-auth",
      name: "ProxyAuthScreen",
      icon: "ti ti-server",
      description: "Administration",
      routes: [first],
      adminHref: first,
    },
    routes: new Hono<PageSwapEnvironment>()
      .use("*", async (c, next) => {
        const person = c.get("user");
        if (!person) throw new Error("Missing test user");
        const user: User = { ...person, roles: ["user", "admin"] };
        c.set("user", user);
        c.set("actor", { kind: "user", user });
        c.set("credentialKind", "session");
        await next();
      })
      .get(first, ...page),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});
const toSecond = `[data-nav-root] a[href="${second}"]`;
pageSwapContract(
  "proxy-auth",
  () => app,
  {
    first,
    second,
    toSecond,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      await page.locator(`[data-nav-root] [aria-current="page"][href="${path}"]`).first().waitFor({ state: "attached" });
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]'],
  },
  failurePath,
);

filtersStay(() => app, { "Proxy clients": { address: `${first}?page=2`, field: "a", goes: "text=Show from the start" } });
