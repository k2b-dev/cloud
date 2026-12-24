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
import type { NatsInventorySummary } from "./nats/service";

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: page } = await import("./nats/page");
const data = await import("./nats/diagnostics");
const area = await import("./_components/ObservabilityArea");
const inventory: NatsInventorySummary = {
  status: "available",
  sampledAt: "2026-09-08T00:00:00.000Z",
  total: 1,
  streams: [
    {
      name: "ORDERS",
      kind: "stream",
      storage: "file",
      maxBytes: -1,
      maxMessages: -1,
      maxAgeMs: null,
      messages: 2,
      bytes: 100,
      consumers: 0,
      replicas: 1,
      cluster: null,
      sync: null,
      deadLetter: false,
    },
  ],
};
const attention = spyOn(area, "readAttention").mockResolvedValue({});
const diagnostics = spyOn(data, "readNatsDiagnostics").mockImplementation(async (query) => ({
  sampledAt: inventory.sampledAt,
  cluster: { status: "not_configured", nodes: [] },
  inventory: {
    ...data.selectNatsStreams(inventory, query),
    status: "available",
    consumers: [],
    consumerTotal: 0,
    consumerOffset: 0,
    consumerNextOffset: null,
    consumerStream: query.stream ?? null,
  },
}));
const scope = "/admin/observability";
const first = scope + "/infrastructure/nats";
const second = first + "?stream=ORDERS";
const failurePath = scope + "/offline";
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: { id: "gateway-ops", name: "Gateway", icon: "ti ti-route-scan", description: "Observability", routes: [scope], adminHref: scope },
    routes: new Hono<PageSwapEnvironment>().get(first, ...page),
    failurePath,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  diagnostics.mockRestore();
  attention.mockRestore();
  await app?.close();
});
const toSecond = `[data-nav-root] a[href="${second}"]`;
pageSwapContract(
  "NATS",
  () => app,
  {
    first,
    second,
    toSecond,
    toFirst: `[data-nav-root] [data-detail] a[href="${first}"]`,
    ready: async (page, path) => {
      await page.locator(toSecond).first().waitFor({ state: "attached" });
      await page
        .locator('[data-nav-root] [data-k2-part="Pane"][data-detail]')
        .waitFor({ state: path === second ? "attached" : "detached" });
    },
    regions: ['[data-k2-part="Nav"]', '[data-k2-part="Pane"]'],
  },
  failurePath,
);
