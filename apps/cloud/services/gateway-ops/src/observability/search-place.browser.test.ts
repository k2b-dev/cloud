import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import { Hono } from "hono";
import { launchHookMs, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { filtersStay } from "../../../../../../scripts/fixtures/filters-stay";
import {
  columnMounted,
  installSsrTransform,
  type Page,
  type PageSwapApp,
  type PageSwapEnvironment,
  startPageSwapApp,
} from "../../../../../../scripts/fixtures/page-swap-app";
import type { NatsInventorySummary } from "./nats/service";

// These pages send the search to the server: the answer replaces the whole pane. The field that the person is in stays
// where it is, also on a phone, where the page around the pane scrolls and not the pane itself.

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: nats } = await import("./nats/page");
const { default: sync } = await import("./sync/page");
const { default: valkey } = await import("./redis/page");
const { default: metrics } = await import("./metrics/page");
const cloud = await import("@k2b/cloud");
const area = await import("./_components/ObservabilityArea");
const data = await import("./data/service");
const diagnostics = await import("./nats/diagnostics");
const metricsService = await import("./metrics/service");
const { syncOpsService } = await import("./sync/runtime");
const { default: telemetry } = await import("./telemetry/page");
const { default: workflows } = await import("./workflows/page");
const { default: capabilities } = await import("./capabilities/page");
const telemetryService = await import("./telemetry/service");
const health = await import("../grids-operational-health");
const store = await import("@k2b/cloud/workflows/store");
const calls = await import("@k2b/cloud/capabilities/store");
const { logging } = await import("@k2b/cloud/services");

const NOW = "2026-09-08T00:00:00.000Z";
// every eighth name holds the word that is searched
const names = Array.from({ length: 64 }, (_, index) => `${index % 8 ? "item" : "order"}-${String(index).padStart(2, "0")}`);

const node = (index: number) => ({
  id: `node-${index}`,
  name: `node-${index}`,
  version: "2.12.0",
  clusterName: "main",
  jetstreamEnabled: true,
  memory: 1_000_000,
  processMemory: 1_000_000,
  storage: 5_000_000,
  maxMemory: 10_000_000,
  maxStorage: 50_000_000,
  streams: 64,
  consumers: 0,
  meta: null,
  expectedNodes: 3,
  metadataStatus: "unknown" as const,
});
const inventory: NatsInventorySummary = {
  status: "available",
  sampledAt: NOW,
  total: names.length,
  streams: names.map((name) => ({
    name,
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
  })),
};
/** Valkey and the services of the telemetry, the workflows and the capabilities answer with an error while this is set. */
let down = false;
const answer = async <T>(value: T) => {
  if (down) throw new Error("the database is away");
  return value;
};
const HOUR = 3_600_000;
// real clock: the pages show what happened in the hours before now
const today = Date.now();
/** Runs of eight workflows, one after the other over the day. */
const run = (index: number) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  appId: "shop",
  scopeId: "shop",
  workflowId: `00000000-0000-4000-9000-${String(index % 8).padStart(12, "0")}`,
  workflowName: names[index % 8]!,
  revision: 1,
  mode: "execute" as const,
  state: "succeeded" as const,
  attempt: 1,
  eventType: null,
  parentRunId: null,
  occurredAt: new Date(today - ((index % 20) + 1) * HOUR),
  createdAt: new Date(today - ((index % 20) + 1) * HOUR),
  startedAt: new Date(today - ((index % 20) + 1) * HOUR),
  finishedAt: new Date(today - ((index % 20) + 0.5) * HOUR),
  startLagMs: 10,
  durationMs: HOUR / 2,
  error: null,
  resultMessage: null,
});
const summary = { executions: 64, failed: 0, denied: 0, destructive: 0, avgDurationMs: 20, p95DurationMs: 40, apps: [], capabilities: [] };
const spies = [
  // the services' goals stand above the routes only for one application that has any
  spyOn(telemetryService, "getTelemetryOverview").mockImplementation(() =>
    answer({
      requests: 640,
      serverErrors: 0,
      clientErrors: 0,
      rateLimited: 0,
      slowRequests: 0,
      avgDurationMs: 20,
      maxDurationMs: 40,
    }),
  ),
  spyOn(telemetryService, "getTelemetryTimeseries").mockImplementation(() =>
    answer(
      Array.from({ length: 24 }, (_, index) => ({
        at: new Date(today - (24 - index) * HOUR).toISOString(),
        requests: 20 + (index % 5) * 8,
        errors: index % 7 ? 0 : 1,
        serverErrors: 0,
        avgDurationMs: 20 + (index % 4) * 3,
        maxDurationMs: 40 + (index % 6) * 9,
      })),
    ),
  ),
  spyOn(telemetryService, "listTelemetryApps").mockImplementation(() => answer(["mail", "shop"])),
  spyOn(telemetryService, "listTelemetryRoutes").mockImplementation(() =>
    answer(
      names.map((name) => ({
        appId: "shop",
        route: `/${name}`,
        requests: 10,
        errors: 0,
        slowRequests: 0,
        avgDurationMs: 20,
        maxDurationMs: 40,
      })),
    ),
  ),
  spyOn(health, "listAppSloWindows").mockImplementation((app) =>
    answer(
      app === "shop"
        ? (["1h", "6h", "30d"] as const).map((window) => ({
            window,
            requestCount: 100,
            errorCount: 0,
            slowCount: 0,
            availabilityRatio: 1,
            fastRequestRatio: 1,
            observedSeconds: 2_592_000,
          }))
        : [],
    ),
  ),
  // the last day has measurements, the last hour has none
  spyOn(logging, "webVitals").mockImplementation(({ range }) =>
    answer(
      range === "1h"
        ? { summary: [], series: [], routes: [], totalRoutes: 0, page: 1, perPage: 50 }
        : {
            summary: [{ name: "CLS" as const, count: 9, p75: 0.1 }],
            series: [{ name: "CLS" as const, count: 9, p75: 0.1, bucket: today - HOUR }],
            routes: names.slice(0, 20).map((name) => ({ name: "CLS" as const, count: 9, p75: 0.1, appId: "shop", route: `/${name}` })),
            totalRoutes: 20,
            page: 1,
            perPage: 50,
          },
    ),
  ),
  spyOn(cloud, "listAppsDetailed").mockResolvedValue([]),
  spyOn(store, "workflowHealth").mockImplementation(() => answer([])),
  spyOn(store, "listWorkflowRunTimeline").mockImplementation(({ state } = {}) => {
    const runs = state ? [] : names.map((_, index) => run(index));
    return answer({ runs, total: runs.length });
  }),
  spyOn(store, "listWorkflowFamilies").mockImplementation(() =>
    answer(
      names.slice(0, 20).map((name, index) => ({
        ...run(index),
        workflowId: run(index).id,
        workflowName: name,
        eventTypes: [],
        latestRunId: run(index).id,
        latestRevision: 1,
        latestState: "failed" as const,
        latestRunAt: new Date(today - HOUR),
        runs: 8,
        failed: 1,
        active: 0,
        needsAttention: 0,
        avgDurationMs: 20,
        p99DurationMs: 40,
        oldestQueuedAt: null,
      })),
    ),
  ),
  spyOn(calls, "summarizeCapabilityExecutions").mockImplementation(() => answer(summary)),
  spyOn(calls, "listCapabilityExecutions").mockImplementation(() =>
    answer({
      items: names.slice(0, 20).map((name, index) => ({
        id: run(index).id,
        requestId: run(index).id,
        origin: "http" as const,
        appId: "shop",
        capability: name,
        kind: "query" as const,
        destructive: false,
        actorKind: null,
        actorId: null,
        userId: null,
        accessSubjectType: null,
        accessSubjectId: null,
        status: "failed" as const,
        errorCode: null,
        inputMeta: null,
        outputMeta: null,
        idempotencyKey: null,
        replayed: false,
        startedAt: NOW,
        completedAt: NOW,
        durationMs: 20,
      })),
    }),
  ),
  spyOn(cloud, "listApps").mockResolvedValue([]),
  spyOn(area, "readAttention").mockResolvedValue({}),
  spyOn(diagnostics, "readNatsDiagnostics").mockImplementation(async (query) => ({
    sampledAt: NOW,
    cluster: { status: "available", nodes: [1, 2, 3].map(node) },
    inventory: {
      ...diagnostics.selectNatsStreams(inventory, query),
      status: "available",
      consumers: [],
      consumerTotal: 0,
      consumerOffset: 0,
      consumerNextOffset: null,
      consumerStream: query.stream ?? null,
    },
  })),
  // a search in Sync names one resource, so its answer is short
  spyOn(syncOpsService, "overview").mockImplementation(async (_, filters) => ({
    sampledAt: NOW,
    apps: [
      {
        appId: "shop",
        appName: "Shop",
        appIcon: "ti ti-box",
        status: "ok",
        error: null,
        health: {
          state: "ready",
          connection: "connected",
          pendingResources: 0,
          driftedResources: 0,
          activeWorkers: 2,
          activeHandlers: 0,
          droppedEvents: 0,
        },
      },
    ],
    deadLetters: [],
    truncatedStores: [],
    resources: names
      .filter((id) => !filters?.resource || id === filters.resource)
      .map((id) => ({
        appId: "shop",
        appName: "Shop",
        deadLetters: 0,
        namespace: "shop",
        kind: "queue",
        id,
        owner: "shop",
        state: "ready",
        natsNames: [],
      })),
    schedules: [],
    invalidSchedules: [],
  })),
  spyOn(data, "getRedisDiagnostics").mockImplementation(async () => ({
    available: !down,
    error: down ? "the database is away" : null,
    dbSize: 6400,
    sampledKeys: 6400,
    scanComplete: true,
    keyspace: [],
    // the depth that the page opens with, so its chart stands above the search
    prefixes: names.map((prefix) => ({ depth: 3, prefix, count: 100, share: 1 / names.length })),
    runtime: data.emptyRedisRuntime(),
    warnings: [],
  })),
  spyOn(metricsService, "listMetricsTokens").mockResolvedValue([]),
  spyOn(metricsService, "getMetricsSnapshot").mockResolvedValue({
    generatedAt: NOW,
    expiresAt: 0,
    text: names.map((name) => `# HELP ${name} Number of ${name}\n# TYPE ${name} gauge\n${name} 1`).join("\n"),
    series: names.length,
    collectors: [
      {
        id: "shop",
        name: "Shop",
        description: "Shop",
        metricNames: names,
        status: "ok",
        durationMs: 3,
        series: names.length,
        lastRunAt: NOW,
        error: null,
      },
    ],
  }),
];

const scope = "/admin/observability";
const pages = {
  NATS: { path: `${scope}/infrastructure/nats`, word: "order" },
  Sync: { path: `${scope}/nats/sync`, word: "order-08" },
  Valkey: { path: `${scope}/infrastructure/valkey`, word: "order" },
  Metrics: { path: `${scope}/metrics`, word: "order" },
};
let app: PageSwapApp;
beforeAll(async () => {
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: { id: "gateway-ops", name: "Gateway", icon: "ti ti-route-scan", description: "Observability", routes: [scope], adminHref: scope },
    routes: new Hono<PageSwapEnvironment>()
      .get(pages.NATS.path, ...nats)
      .get(pages.Sync.path, ...sync)
      .get(pages.Valkey.path, ...valkey)
      .get(pages.Metrics.path, ...metrics)
      .get(`${scope}/telemetry`, ...telemetry)
      .get(`${scope}/workflows`, ...workflows)
      .get(`${scope}/capabilities`, ...capabilities),
    failurePath: `${scope}/offline`,
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});

const field = (page: Page) => page.locator('[data-nav-root] input[type="search"][name="q"]');
/** Stands still for ten frames: the pane, its lists and whatever scrolls. */
const still = async (page: Page) => {
  await settled(page);
  await field(page).evaluate(
    (input) =>
      new Promise<void>((done) => {
        let last = Number.NaN;
        let count = 0;
        const frame = () => {
          const { top } = input.getBoundingClientRect();
          count = top === last ? count + 1 : 0;
          last = top;
          if (count >= 10) done();
          else requestAnimationFrame(frame);
        };
        frame();
      }),
  );
};
const top = async (page: Page) => {
  await still(page);
  return field(page).evaluate((input) => Math.round(input.getBoundingClientRect().top));
};
/** The answer of the server is there: another field stands in the place of this one. */
const answered = async (page: Page, press: "Enter" | "Escape") => {
  const old = await field(page).elementHandle();
  await page.keyboard.press(press);
  await page.waitForFunction((input) => !input?.isConnected, old);
  await still(page);
};

for (const [name, { path, word }] of Object.entries(pages))
  for (const width of [390, 1440])
    for (const place of ["from the top", "further down"] as const)
      test(`${width}: ${name}, ${place}: the search stays where it is when Enter sends a word and when Escape takes it away`, async () => {
        const page = await app.browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
        page.setDefaultTimeout(10_000);
        const errors = pageErrors(page);
        const down = async () => {
          if (place === "from the top") return;
          await page.mouse.move(width / 2, 700);
          await page.mouse.wheel(0, 900);
          // the wheel starts to roll in a later frame
          await page.waitForTimeout(200);
          await still(page);
        };
        try {
          await page.goto(app.origin + path);
          await columnMounted(page);
          await settled(page);
          await down();
          await page.keyboard.press("/");
          await page.keyboard.type(word);
          const typed = await top(page);
          await answered(page, "Enter");
          expect(new URL(page.url()).searchParams.get("q")).toBe(word);
          const sent = await top(page);
          await down();
          await field(page).click();
          const before = await top(page);
          await answered(page, "Escape");
          expect(new URL(page.url()).searchParams.has("q")).toBe(false);
          const cleared = await top(page);
          if (process.env.SEARCH_PLACE_LOG) console.log("PLACE", width, name, place, typed, sent, before, cleared);
          expect({ sent, cleared }).toEqual({ sent: typed, cleared: before });
          expect(await field(page).evaluate((input) => input === document.activeElement)).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });

// The chart of the prefixes is drawn from the result. Without a match it goes: its room stays, and only the list says why.
for (const width of [390, 1440])
  test(`${width}: Valkey: a word without a match moves the search neither while it is used nor after`, async () => {
    const page = await app.browser.newPage({ viewport: { width, height: 1100 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const errors = pageErrors(page);
    /** A press beside everything: nobody uses the search any more. */
    const elsewhere = async () => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await still(page);
    };
    try {
      await page.goto(app.origin + pages.Valkey.path);
      await columnMounted(page);
      await settled(page);
      const chart = page.locator("[data-chart-kind]");
      expect(await chart.count()).toBe(1);
      await field(page).click();
      await page.keyboard.type("nothing-like-this");
      const typed = await top(page);
      await answered(page, "Enter");
      expect(await top(page)).toBe(typed);
      expect(await chart.count()).toBe(0);
      expect(await page.getByText("No matching Redis prefixes").count()).toBe(1);
      await elsewhere();
      expect(await top(page)).toBe(typed);
      await field(page).click();
      await answered(page, "Escape");
      expect(await top(page)).toBe(typed);
      await elsewhere();
      expect(await top(page)).toBe(typed);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

filtersStay(
  () => app,
  {
    // the goals of an application's services, which only some applications have
    Telemetry: { address: `${scope}/telemetry?app=shop`, field: "App", option: "mail", goes: "text=Request availability" },
    "Browser telemetry": {
      address: `${scope}/telemetry?view=browser&app=shop`,
      field: "Time range",
      option: "Last hour",
      goes: "[data-chart-kind]",
      empty: true,
      failure: "Could not load browser measurements",
    },
    Workflows: { address: `${scope}/workflows`, field: "State", option: "Failed", goes: "[data-chart-kind]" },
    Capabilities: {
      address: `${scope}/capabilities?status=unknown`,
      field: "Status",
      option: "Failed",
      goes: "text=status=unknown",
      failure: "the database is away",
    },
    Valkey: {
      address: pages.Valkey.path,
      field: "nothing-like-this",
      goes: "[data-chart-kind]",
      empty: true,
      failure: "the database is away",
    },
    Metrics: { address: `${scope}/metrics?type=unknown`, field: "Type", option: "Gauge", goes: "text=type=unknown" },
  },
  (away) => {
    down = away;
  },
);
