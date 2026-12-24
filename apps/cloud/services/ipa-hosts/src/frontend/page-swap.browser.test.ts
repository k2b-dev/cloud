import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
import { resolve } from "node:path";
import type { User } from "@k2b/cloud/contracts";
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
const { default: page } = await import("./page");
const { ipaHostsService } = await import("../service");
const { denseGroups } = await import("./_components/hosts-fixture-data");
const groups = denseGroups().slice(0, 2);
const total = groups.reduce((sum, g) => sum + g.hostDetails.length, 0);
const spies = [
  spyOn(ipaHostsService.hostgroup, "listWithHosts").mockResolvedValue({
    items: groups,
    total: groups.length,
    page: 1,
    perPage: 100,
    hasNext: false,
  }),
  spyOn(ipaHostsService.host, "listUngrouped").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100, hasNext: false }),
  spyOn(ipaHostsService.hostgroup, "getWithHosts").mockImplementation(async ({ cn }) => {
    const group = groups.find((g) => g.cn === cn);
    return group ? { ...group, hostTotal: group.hostDetails.length } : null;
  }),
  spyOn(ipaHostsService.sync, "getCron").mockResolvedValue("*/5 * * * *"),
  spyOn(ipaHostsService, "stats").mockResolvedValue({
    hostsInGroups: total,
    hostsTotal: total,
    hostsUngrouped: 0,
    hostgroupsTotal: groups.length,
    lastSyncedAt: null,
    hostsWithoutKeys: 0,
    firstWithoutKeys: null,
    firstUngrouped: null,
  }),
];
const first = "/admin/ipa-hosts";
const second = first + "?group=server";
const failurePath = first + "/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: { id: "ipa-hosts", name: "HostsScreen", icon: "ti ti-server", description: "Administration", routes: [first], adminHref: first },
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
  "ipa-hosts",
  () => app,
  {
    first,
    second,
    toSecond,
    toFirst: `[data-nav-root] a[href="${first}"]`,
    ready: async (page, path) => {
      const detail = page.locator('[data-nav-root] [data-k2-part="Pane"][data-detail]');
      await page.locator(toSecond).first().waitFor({ state: "attached" });
      await detail.waitFor({ state: path === second ? "attached" : "detached" });
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]'],
  },
  failurePath,
);
