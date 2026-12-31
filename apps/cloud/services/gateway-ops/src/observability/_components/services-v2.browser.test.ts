import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Page, Route } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { paneStartsAtTop } from "./head-rule.test-fixture";

// The service pages of Observability on v2, from invented fixtures: each keeps the v2 layout rules at desktop, tablet
// and phone width, and the deeds that change data (dead letters, manual runs, diagnostics access) ask, send once and
// report. `CLOUD_SERVICES_V2_SHOTS=<dir>` also saves a light screenshot per screen and width plus `evidence.json`.
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_SERVICES_V2_SHOTS;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "services-v2.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-services-v2-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Services harness build failed");
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
let icons: { css: string; font: string };
beforeAll(async () => {
  harness = await buildHarness();
  const iconCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const iconCss = await Bun.file(fileURLToPath(iconCssUrl)).text();
  const fontAsset = iconCss.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
  if (!fontAsset) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  icons = { css: iconCss.replace(fontAsset, "/tabler-icons.woff2"), font: fileURLToPath(new URL(fontAsset, iconCssUrl)) };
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
  await browser?.close();
});

const html = (screen: string, worst: boolean) =>
  `<!doctype html><html lang="de" class="light" data-screen="${screen}" data-worst="${worst}" data-locale="de"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui k2-ui" data-k2-host-navigation><div id="root"></div><script src="/harness.js"></script></body></html>`;

type View = { name: string; width: number; height: number; touch: boolean };
const desktop: View = { name: "1440", width: 1440, height: 900, touch: false };
const tablet: View = { name: "1024", width: 1024, height: 768, touch: false };
const phone: View = { name: "390", width: 390, height: 844, touch: true };

type Api = (route: Route, url: URL) => Promise<void> | void;

const open = async (view: View, screen: string, address: string, options: { worst?: boolean; api?: Api } = {}) => {
  const context: BrowserContext = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: 1,
    isMobile: view.touch,
    hasTouch: view.touch,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: icons.css });
    if (url.pathname === "/tabler-icons.woff2") return route.fulfill({ path: icons.font });
    if (url.pathname.startsWith("/api/"))
      return options.api ? options.api(route, url) : route.fulfill({ status: 404, json: { message: "Not found" } });
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: html(screen, options.worst ?? false) });
  });
  await tab.goto(`${origin}${address}`);
  await tab.waitForSelector('body[data-ready="true"]');
  await tab.evaluate(() => window.document.fonts.ready);
  await settled(tab);
  return { context, tab, errors };
};

for (const view of [desktop, phone]) {
  test(`NATS history loads streams with their filters and links at ${view.width}px`, async () => {
    const calls: URL[] = [];
    const { tab, context, errors } = await open(
      view,
      "nats",
      "/admin/observability/infrastructure/nats?many&app=mail&namespace=cloud&q=MAIL&state=problems",
      {
        api: (route, url) => {
          calls.push(url);
          return route.fulfill({
            json: {
              inventory: {
                status: "available",
                offset: 50,
                nextOffset: null,
                streams: [
                  {
                    name: "MAIL_50",
                    kind: "stream",
                    messages: 1,
                    bytes: 1024,
                    consumers: 1,
                    replicas: 1,
                    maxBytes: 4096,
                    deadLetter: true,
                    maxAgeMs: 0,
                    cluster: null,
                    sync: null,
                  },
                ],
              },
            },
          });
        },
      },
    );
    try {
      const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").last();
      await table.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      const row = table.locator('a[href*="stream=MAIL_50"]').first();
      await row.waitFor({ timeout: 5000 });
      expect(calls.map((url) => Object.fromEntries(url.searchParams))).toMatchObject([
        { offset: "50", app: "mail", namespace: "cloud", resource: "MAIL", problems: "true" },
      ]);
      const link = new URL((await row.getAttribute("href"))!, origin);
      expect(Object.fromEntries(link.searchParams)).toMatchObject({
        offset: "50",
        app: "mail",
        namespace: "cloud",
        q: "MAIL",
        state: "problems",
        stream: "MAIL_50",
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}
for (const view of [desktop, phone])
  test(`NATS history loads only the open stream's consumers and clears diagnostics on access loss at ${view.width}px`, async () => {
    for (const denied of [false, true]) {
      const calls: URL[] = [];
      const { tab, context, errors } = await open(view, "nats", "/admin/observability/infrastructure/nats?consumers&stream=MAIL_DLQ", {
        api: (route, url) => {
          calls.push(url);
          if (denied) return route.fulfill({ status: 403, json: { code: "admin_required" } });
          return route.fulfill({
            json: {
              inventory: {
                status: "available",
                consumerStream: "MAIL_DLQ",
                consumerOffset: 50,
                consumerNextOffset: null,
                consumers: [{ name: "mail-consumer-50", pending: 5, ackPending: 2, redelivered: 1, cluster: null }],
              },
            },
          });
        },
      });
      try {
        const list = tab.locator('[aria-label="Consumer"]').last();
        await list.evaluate((element) => {
          element.scrollIntoView({ block: "end" });
          element.scrollTop = element.scrollHeight;
        });
        if (denied) {
          await tab.getByText(/keine Berechtigung/).waitFor({ timeout: 5000 });
          expect(await tab.getByText("MAIL_DLQ", { exact: true }).count()).toBe(0);
        } else {
          await tab.getByText("mail-consumer-50", { exact: true }).first().waitFor({ timeout: 5000 });
        }
        expect(calls.map((url) => Object.fromEntries(url.searchParams))).toMatchObject([{ stream: "MAIL_DLQ", consumerOffset: "50" }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

test("the last heading of the NATS nodes is whole in a window of 1112 px", async () => {
  const { tab, context, errors } = await open({ ...desktop, width: 1112 }, "nats", "/admin/observability/infrastructure/nats?many");
  try {
    const heading = tab.locator("thead th", { hasText: "Streams und Buckets" });
    // the words end with "…" in a part of their own; the line to drag reaches out of every cell
    const words = await heading.evaluate((cell) =>
      [...cell.querySelectorAll("*")]
        .filter((part) => getComputedStyle(part).textOverflow === "ellipsis")
        .map((part) => ({ text: part.textContent, cut: part.scrollWidth > part.clientWidth })),
    );
    expect(words).toEqual([{ text: "Streams und Buckets", cut: false }]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("NATS history offers retry at the same offset when a partial snapshot has no rows", async () => {
  const offsets: string[] = [];
  const { tab, context, errors } = await open(desktop, "nats", "/admin/observability/infrastructure/nats?many", {
    api: (route, url) => {
      offsets.push(url.searchParams.get("offset") ?? "");
      return route.fulfill({
        json: { inventory: { status: offsets.length === 1 ? "partial" : "available", offset: 50, nextOffset: null, streams: [] } },
      });
    },
  });
  try {
    const table = tab.locator(".k2-table-scroll:visible").last();
    await table.evaluate((element) => {
      element.scrollIntoView({ block: "end" });
      element.scrollTop = element.scrollHeight;
    });
    const retry = tab.getByRole("button", { name: /Erneut versuchen|Wiederholen/ });
    await retry.click();
    await retry.waitFor({ state: "hidden" });
    await table.locator('a[href*="stream=MAIL_49"]').first().waitFor();
    expect(offsets).toEqual(["50", "50"]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const view of [desktop, phone])
  test(`sync history keeps the broker cursor and opens the retained entry in its batch at ${view.width}px`, async () => {
    const calls: URL[] = [];
    const { tab, context, errors } = await open(
      view,
      "sync",
      "/admin/observability/nats/sync?many&storeApp=mail&kind=queue&store=outbox&app=mail",
      {
        api: (route, url) => {
          calls.push(url);
          return route.fulfill({
            json: {
              store: {
                name: "outbox",
                kind: "queue",
                description: null,
                truncated: false,
                entries: [
                  {
                    messageId: "m-21",
                    attempts: 5,
                    failedAt: "2026-11-25T08:12:00Z",
                    tenantId: "t-1",
                    reason: "handler_failed",
                    error: "SMTP 451",
                    dataPreview: "{}",
                    streamSequence: 55,
                  },
                ],
              },
              nextCursor: null,
              sampledAt: "2026-11-25T08:13:00Z",
            },
          });
        },
      },
    );
    try {
      const table = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
      await table.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      const link = table.locator('a[href*="message=m-21"]').first();
      await link.waitFor({ timeout: 6000 });
      expect(calls.map((url) => url.pathname)).toEqual(["/api/gateway/sync/dead-letters/mail/queue/outbox"]);
      expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({ limit: "20", cursor: "47" });
      const href = new URL((await link.getAttribute("href"))!, origin);
      expect(Object.fromEntries(href.searchParams)).toMatchObject({
        app: "mail",
        storeApp: "mail",
        kind: "queue",
        store: "outbox",
        cursor: "47",
        message: "m-21",
        sequence: "55",
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("sync history clears the open entry on access loss", async () => {
  const held = Promise.withResolvers<void>();
  const { tab, context, errors } = await open(
    desktop,
    "sync",
    "/admin/observability/nats/sync?many&storeApp=mail&kind=queue&store=outbox&message=m-1",
    {
      api: async (route) => {
        await held.promise;
        return route.fulfill({ status: 403, json: { message: "Forbidden" } });
      },
    },
  );
  try {
    const detail = tab.getByText("t-1", { exact: true }).first();
    await detail.waitFor();
    const table = tab.locator(".k2-table-scroll:visible,.k2-table-phone:visible").first();
    await table.evaluate((element) => {
      element.scrollIntoView({ block: "end" });
      element.scrollTop = element.scrollHeight;
    });
    held.resolve();
    await tab.getByText(/keine Berechtigung/).waitFor({ timeout: 6000 });
    expect(await tab.locator('[data-k2-part="Table"]').count()).toBe(0);
    expect(await tab.locator('a[href*="message=m-"]').count()).toBe(0);
    expect(await detail.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    held.resolve();
    await context.close();
  }
}, 60_000);

test("the workflow queue loads earlier effects at a deep link and clears run details on access loss", async () => {
  for (const denied of [false, true]) {
    const calls: URL[] = [];
    const { context, tab, errors } = await open(desktop, "workflows", "/admin/observability/workflows?view=effects&app=mail&page=2&run=1", {
      api: (route, url) => {
        calls.push(url);
        if (denied) return route.fulfill({ status: 403, json: { message: "Forbidden" } });
        return route.fulfill({
          json: {
            view: "effects",
            page: 1,
            hasMore: true,
            items: [
              {
                key: "first",
                workflow: "Erste Rechnung",
                app: "mail",
                step: "send",
                action: "send_invoice",
                state: { label: "Unklar", status: "warn" },
                age: "2 h",
                href: "/admin/observability/workflows?view=effects&run=2",
              },
            ],
          },
        });
      },
    });
    try {
      if (denied) {
        await tab
          .getByText(/Du hast keine Berechtigung/)
          .first()
          .waitFor();
        expect(await tab.getByText(/Rechnung versenden/).count()).toBe(0);
        await tab.getByRole("button", { name: /Erneut versuchen/ }).waitFor();
      } else {
        await tab.getByText("Erste Rechnung", { exact: true }).first().waitFor();
        await tab
          .getByText(/Rechnung versenden · Revision 4/)
          .first()
          .waitFor();
      }
      expect(calls.map((url) => url.searchParams.get("page"))).toEqual(["1"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);

for (const view of [desktop, phone]) {
  test(`browser telemetry at ${view.width}px retries the same route page and combines metrics by route`, async () => {
    const calls: URL[] = [];
    const { context, tab, errors } = await open(view, "browser", "/admin/observability/telemetry?view=browser&app=mail&many", {
      api: (route, url) => {
        calls.push(url);
        if (calls.length === 1) return route.fulfill({ status: 503, json: { message: "unavailable" } });
        return route.fulfill({
          json: {
            summary: [],
            series: [],
            routes: [
              { appId: "mail", route: "/app/mail/50", name: "INP", p75: 18, count: 3 },
              { appId: "mail", route: "/app/mail/50", name: "LCP", p75: 0, count: 1 },
            ],
            page: 2,
            totalRoutes: 51,
            perPage: 50,
          },
        });
      },
    });
    try {
      const inventory = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").last();
      await inventory.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      await inventory.getByText("/app/mail/49", { exact: true }).first().waitFor();
      const retry = tab.getByRole("button", { name: /Erneut versuchen|Wiederholen/ });
      await retry.waitFor({ timeout: 4000 });
      expect(calls).toHaveLength(1);
      await retry.click();
      const last = inventory.getByText("/app/mail/50", { exact: true });
      await last.waitFor();
      expect(await last.count()).toBe(1);
      expect(calls.map((url) => [url.pathname, url.searchParams.get("page"), url.searchParams.get("app")])).toEqual(
        Array(2).fill(["/api/gateway/telemetry/browser", "2", "mail"]),
      );
      expect(await inventory.innerText()).toContain("18 ms / 3");
      expect(await inventory.innerText()).toContain("0 ms / 1");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test(`the workflow queue at ${view.width}px continues in place and keeps the selected app`, async () => {
    const calls: URL[] = [];
    const { context, tab, errors } = await open(view, "workflows", "/admin/observability/workflows?view=effects&app=mail&many", {
      api: (route, url) => {
        calls.push(url);
        return route.fulfill({
          json: {
            view: "effects",
            page: 2,
            hasMore: false,
            items: ["49", "50"].map((key) => ({
              key,
              workflow: `Rechnung ${key}`,
              app: "mail",
              step: "send",
              action: "send_invoice",
              state: { label: "Unklar", status: "warn" },
              age: "3 min",
              href: `/admin/observability/workflows?view=effects&app=mail&page=2&run=${key}`,
            })),
          },
        });
      },
    });
    try {
      const inventory = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
      await inventory.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      await inventory.getByText("Rechnung 49", { exact: true }).first().waitFor({ timeout: 4000 });
      await inventory.getByText("Rechnung 50", { exact: true }).first().waitFor();
      await settled(tab);
      expect(calls.map((url) => url.pathname)).toEqual(["/api/gateway/workflows/queue"]);
      expect(calls[0]?.searchParams.get("app")).toBe("mail");
      expect(calls[0]?.searchParams.get("view")).toBe("effects");
      expect(calls[0]?.searchParams.get("page")).toBe("2");
      expect(await inventory.getByText("Rechnung 49", { exact: true }).count()).toBe(1);
      expect(await inventory.locator('a[href*="page=2"][href*="run=50"]').count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test(`Postgres at ${view.width}px windows the inventory through the last table and back`, async () => {
    const { context, tab, errors } = await open(view, "postgres", "/admin/observability/postgres?many");
    try {
      const inventory = tab.locator(view.touch ? ".k2-table-phone:visible" : ".k2-table-scroll:visible").first();
      const rows = inventory.locator(view.touch ? '[data-k2-part="Row"]' : "tbody tr");
      await inventory.evaluate((element) => element.scrollIntoView({ block: "start" }));
      await inventory.getByText("messages", { exact: false }).first().waitFor();
      expect(await rows.count()).toBeLessThan(107);
      await inventory.evaluate((element) => {
        element.scrollIntoView({ block: "end" });
        element.scrollTop = element.scrollHeight;
      });
      await inventory.getByText("events_213", { exact: false }).first().waitFor();
      expect(await rows.count()).toBeLessThan(107);
      await inventory.evaluate((element) => {
        element.scrollIntoView({ block: "start" });
        element.scrollTop = 0;
      });
      await inventory.getByText("messages", { exact: false }).first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

const SCREENS = [
  ["alerts", "/admin/observability/settings?webhook=hw_bereitschaft"],
  ["alerts", "/admin/observability/settings?webhook=new"],
  ["general", "/admin/observability/settings/general"],
  ["general", "/admin/observability/settings/general?state=unreadable"],
  ["nats", "/admin/observability/nats?state=problems&stream=MAIL_DLQ"],
  ["access", "/admin/observability/nats/access"],
  ["sync", "/admin/observability/nats/sync?storeApp=mail&store=outbox&kind=queue&message=m-1"],
  ["valkey", "/admin/observability/valkey?depth=2"],
  ["postgres", "/admin/observability/postgres?schema=mail&sort=rows.desc"],
  ["metrics", "/admin/observability/metrics?type=gauge"],
  ["telemetry", "/admin/observability/telemetry?only=errors&route=/app/mail/api/send"],
  ["browser", "/admin/observability/telemetry?view=browser"],
  ["workflows", "/admin/observability/workflows?run=6f1c2d3e-0000-4000-8000-000000000001"],
] as const;

describe("the service pages of Observability on v2", () => {
  test("a rejected workflow cancellation explains the failure, and its retry cancels the same run without a second question", async () => {
    const calls: { path: string; body: string | null }[] = [];
    const { context, tab, errors } = await open(desktop, "workflows", "/admin/observability/workflows?run=1&cancelable=1", {
      api: (route, url) => {
        calls.push({ path: url.pathname, body: route.request().postData() });
        return route.abort("connectionreset");
      },
    });
    try {
      await tab.getByRole("button", { name: "Aktionen", exact: true }).click();
      await tab.getByRole("menuitem", { name: "Lauf abbrechen" }).click();
      const question = tab.getByRole("alertdialog");
      await question.waitFor();
      expect(calls).toEqual([]);
      await question.getByRole("button", { name: "Lauf abbrechen" }).click();
      await tab.locator('[data-k2-part="Toast"]').waitFor();
      expect(await tab.locator('[data-k2-part="Toast"]').innerText()).toContain("Workflow-Lauf konnte nicht abgebrochen werden.");
      expect(calls).toEqual([{ path: "/api/gateway/workflows/runs/6f1c2d3e-0000-4000-8000-000000000001/cancel", body: null }]);
      const again = tab.waitForRequest((request) => request.method() === "POST");
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await again;
      expect(await question.count()).toBe(0);
      expect(calls.map((call) => call.path)).toEqual(
        Array(2).fill("/api/gateway/workflows/runs/6f1c2d3e-0000-4000-8000-000000000001/cancel"),
      );
      expect(errors.filter((error) => !error.includes("Failed to fetch"))).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an accepted manual run retries a failed outcome read without starting another run", async () => {
    let posts = 0;
    let reads = 0;
    const { context, tab, errors } = await open(desktop, "sync", "/admin/observability/nats/sync", {
      api: (route) => {
        if (route.request().method() === "POST") {
          posts++;
          return route.fulfill({ json: { runId: "accepted-run" } });
        }
        reads++;
        return reads === 1
          ? route.fulfill({ status: 503, json: { message: "unavailable" } })
          : route.fulfill({ json: { completed: true, error: null } });
      },
    });
    try {
      const run = tab.getByRole("button", { name: "Jetzt ausführen" }).first();
      await run.click();
      expect(await run.getAttribute("aria-busy")).not.toBe("true");
      await tab.getByRole("alertdialog").getByRole("button", { name: "Jetzt ausführen" }).click();
      await tab.getByRole("button", { name: "Erneut versuchen" }).waitFor();
      expect(posts).toBe(1);
      await tab.getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.locator('[data-k2-part="Chip"][data-status="ok"]', { hasText: "Abgeschlossen" }).first().waitFor();
      expect([posts, reads]).toEqual([1, 2]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("every screen and its worst case keep the v2 rules at 1440, 1024 and 390 px", async () => {
    const evidence: Record<string, { elements: number; loaders: number }> = {};
    const findings: string[] = [];
    for (const view of [desktop, tablet, phone]) {
      for (const [screen, address] of SCREENS) {
        for (const worst of [false, true]) {
          const { context, tab, errors } = await open(view, screen, address, { worst });
          try {
            const outline = await describeV2Page(tab, "#root");
            const problems = outline.includes("Problems (") ? outline.slice(outline.indexOf("Problems (")) : "";
            const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
            const where = `${screen}${worst ? " worst" : ""} @${view.name}`;
            if (problems) findings.push(`${where}: ${problems}`);
            for (const problem of layout.problems) findings.push(`${where}: ${problem}`);
            if (["metrics", "postgres", "valkey", "nats", "sync"].includes(screen)) {
              expect(await tab.locator('.k2-fbar-search input[type="search"]').count(), where).toBe(1);
            }
            // Metrics has no extra head. Its search belongs to the filter bar and the token action to the status row.
            if (screen === "metrics") {
              const top = await paneStartsAtTop(tab);
              if (top !== true) findings.push(`${where}: ${top}`);
            }
            if (!worst && view === desktop) {
              evidence[screen] = await tab.evaluate(() => ({
                elements: document.querySelectorAll("#root *").length,
                loaders: document.querySelectorAll('[data-k2-part="Loading"]').length,
              }));
              expect(evidence[screen]?.loaders).toBe(0);
            }
            // two addresses of one screen (an open alert and a new one) each keep their picture
            const variant =
              SCREENS.filter(([other]) => other === screen).length > 1
                ? `-${new URL(address, origin).search.slice(1).replace(/\W+/g, "-")}`
                : "";
            if (shots) await tab.screenshot({ path: join(shots, `${screen}${variant}${worst ? "-worst" : ""}-${view.name}.png`) });
            for (const error of errors) findings.push(`${where}: ${error}`);
          } finally {
            await context.close();
          }
        }
      }
    }
    if (shots) writeFileSync(join(shots, "evidence.json"), JSON.stringify(evidence, null, 2));
    expect(findings).toEqual([]);
  }, 600_000);

  test("an open dead letter is deleted only after the question, once, and the page returns to the list", async () => {
    const deletes: string[] = [];
    const { context, tab, errors } = await open(
      desktop,
      "sync",
      "/admin/observability/nats/sync?storeApp=mail&store=outbox&kind=queue&message=m-1",
      {
        api: (route, url) => {
          if (route.request().method() === "DELETE") deletes.push(url.pathname);
          return route.fulfill({ json: { success: true } });
        },
      },
    );
    try {
      await tab.getByRole("button", { name: "Dead Letter löschen" }).click();
      const dialog = tab.getByRole("alertdialog");
      await dialog.waitFor();
      expect(deletes).toEqual([]);
      await dialog.getByRole("button", { name: "Dead Letter löschen" }).click();
      // the open letter is gone: the page returns to the list
      await tab.waitForURL((url) => !url.searchParams.has("message"));
      expect(deletes).toEqual(["/api/gateway/sync/dead-letters/mail/queue/outbox/m-1"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Run now retries an unclear acceptance with the same request and never claims success before the result", async () => {
    const requestIds: string[] = [];
    let reads = 0;
    const { context, tab, errors } = await open(desktop, "sync", "/admin/observability/nats/sync", {
      api: (route, url) => {
        if (route.request().method() === "POST" && url.pathname.endsWith("/run-now")) {
          requestIds.push(route.request().postDataJSON().requestId);
          if (requestIds.length === 1) return route.abort("connectionreset");
          return route.fulfill({ json: { runId: "retained-run" } });
        }
        reads++;
        return route.fulfill({ json: { completed: reads > 1, error: null } });
      },
    });
    try {
      const run = tab.getByRole("button", { name: "Jetzt ausführen" }).first();
      const agree = async () => {
        const dialog = tab.getByRole("alertdialog");
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Jetzt ausführen" }).click();
      };
      await run.click();
      await agree();
      await tab.getByText("Annahme unklar").waitFor();
      await run.click();
      await agree();
      await tab.waitForFunction(() => document.body.innerText.includes("Angenommen"));
      expect(requestIds).toHaveLength(2);
      expect(requestIds[1]).toBe(requestIds[0]!);
      expect(await tab.locator('[data-k2-part="Chip"][data-status="ok"]', { hasText: "Abgeschlossen" }).count()).toBe(0);
      // beside the outcome both buttons stay in reach, also where the column has no room for one line
      await tab.setViewportSize({ width: 1100, height: 900 });
      await settled(tab);
      await tab.getByRole("button", { name: "Ergebnis prüfen" }).first().click();
      await tab.locator('[data-k2-part="Chip"][data-status="ok"]', { hasText: "Abgeschlossen" }).first().waitFor();
      expect(requestIds).toHaveLength(2);
      expect(errors.filter((error) => !error.includes("Failed to fetch"))).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a run that is accepted after its row left the page starts no outcome read and says nothing", async () => {
    let reads = 0;
    const { context, tab, errors } = await open(desktop, "sync", "/admin/observability/nats/sync", {
      api: (route) => {
        if (route.request().method() !== "POST") {
          reads++;
          return route.fulfill({ json: { completed: true, error: null } });
        }
        return route.fulfill({ status: 404, json: { message: "answered by the page" } });
      },
    });
    try {
      // a transport that answers although its caller left: only then the follow-up itself has to stop
      await tab.evaluate(() => {
        const network = window.fetch;
        Object.assign(window, { answerRun: () => undefined });
        window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          const method = init?.method ?? (input instanceof Request ? input.method : "GET");
          if (method !== "POST") return network(input, init);
          return new Promise<Response>((resolve) =>
            Object.assign(window, { answerRun: () => resolve(Response.json({ runId: "late-run" })) }),
          );
        }) as typeof fetch;
      });
      await tab.getByRole("button", { name: "Jetzt ausführen" }).first().click();
      await tab.getByRole("alertdialog").getByRole("button", { name: "Jetzt ausführen" }).click();
      await tab.locator('[aria-busy="true"]').first().waitFor();
      await tab.evaluate(() => window.dispatchEvent(new Event("harness-leave")));
      await tab.evaluate(() => Reflect.get(window, "answerRun")());
      await settled(tab);
      expect(reads).toBe(0);
      expect(await tab.locator(".k2-toast").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("diagnostics access keeps pasted content, saves from the head and forgets the secret afterwards", async () => {
    const puts: { url: string; body: unknown }[] = [];
    for (const view of [desktop, phone]) {
      const { context, tab, errors } = await open(view, "access", "/admin/observability/nats/access", {
        api: (route, url) => {
          if (route.request().method() === "PUT") puts.push({ url: url.pathname, body: route.request().postDataJSON() });
          return route.fulfill({ json: { success: true } });
        },
      });
      try {
        const access = tab.getByRole("textbox", { name: /^Systemzugang/ });
        expect(await access.getAttribute("spellcheck")).toBe("false");
        const content = "-----BEGIN NATS USER JWT-----\nsynthetic fixture\n------END NATS USER JWT------";
        await access.fill(content);
        await tab.getByRole("button", { name: "Speichern" }).last().click();
        // the head says "Gespeichert"; on the phone the head keeps only the save button
        await tab.waitForFunction(() => (document.querySelectorAll("textarea")[1] as HTMLTextAreaElement | undefined)?.value === "");
        expect(puts.at(-1)).toEqual({
          url: "/api/gateway/settings/gateway.nats_admin_access",
          body: { value: content, replaceUnreadable: false },
        });
        expect(await access.inputValue()).toBe("");
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("an open alert's head scrolls away with its form; wide its line stays, and a new alert keeps its bar", async () => {
    for (const view of [desktop, phone]) {
      const { context, tab, errors } = await open(view, "alerts", "/admin/observability/settings?webhook=hw_bereitschaft");
      try {
        const pane = tab.locator(".k2-pane[data-detail][data-head-scrolls]");
        await tab.locator(".k2-pane[data-detail][data-head-watched]").waitFor({ state: "attached" });
        if (shots) await tab.screenshot({ path: join(shots, `alert-head-${view.name}.png`) });
        const back = view === phone ? await pane.locator(":scope > .k2-pane-back").boundingBox() : null;
        await pane.locator(":scope > .k2-scroll").evaluate((column) => column.scrollTo(0, column.scrollHeight));
        // wide the line comes; on the phone the head goes whole and no line comes (@k2b/ui Pane headScrolls)
        if (view === phone) {
          await tab.waitForFunction(() => {
            const record = document.querySelector(".k2-pane[data-detail]")!;
            const column = record.querySelector(":scope > .k2-scroll")!.getBoundingClientRect();
            return record.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.top + 1;
          });
          expect(await pane.getAttribute("data-head-rolled")).toBeNull();
        } else await tab.locator(".k2-pane[data-detail][data-head-rolled]").waitFor({ state: "attached" });
        await settled(tab);
        const where = await pane.evaluate((element) => {
          const column = element.querySelector(":scope > .k2-scroll")!;
          const name = element.querySelector(".k2-ohead-line-name")!.getBoundingClientRect();
          return {
            scrolled: column.scrollTop > 0,
            gone: element.querySelector(".k2-ohead")!.getBoundingClientRect().bottom <= column.getBoundingClientRect().top + 1,
            line: Boolean(document.elementFromPoint(name.left + name.width / 2, name.top + name.height / 2)?.closest(".k2-ohead-line")),
          };
        });
        // the phone keeps its way back where it stood, and no line comes there (no name to find on top)
        expect(view === phone ? { ...where, line: true } : where).toEqual({ scrolled: true, gone: true, line: true });
        if (view === phone) expect(await pane.locator(":scope > .k2-pane-back").boundingBox()).toEqual(back);
        if (view === desktop) {
          // the save stays in reach in the line
          await tab.locator(".k2-ohead-line").getByRole("button", { name: "Speichern" }).waitFor();
        }
        if (shots) await tab.screenshot({ path: join(shots, `alert-scrolled-${view.name}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
    const fresh = await open(desktop, "alerts", "/admin/observability/settings?webhook=new");
    try {
      expect(await fresh.tab.locator(".k2-pane[data-detail][data-head-scrolls]").count()).toBe(0);
      await fresh.tab.getByRole("button", { name: "Speichern" }).waitFor();
      expect(fresh.errors).toEqual([]);
    } finally {
      await fresh.context.close();
    }
  }, 60_000);

  test("on the phone an edited alert's head keeps its name in sight, while its draft waits and while it saves", async () => {
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { context, tab, errors } = await open(phone, "alerts", "/admin/observability/settings?webhook=hw_bereitschaft", {
      api: async (route, url) => {
        if (route.request().method() === "PUT" && url.pathname.includes("hw_bereitschaft")) {
          await held;
          return route.fulfill({
            json: {
              ...(route.request().postDataJSON() as object),
              id: "hw_bereitschaft",
              lastStatus: "ok",
              lastSentAt: null,
              lastError: null,
            },
          });
        }
        return route.fulfill({ status: 404, json: { message: "Not found" } });
      },
    });
    /** The head fits the phone: the name keeps its room, and no deed runs past the head's end. */
    const fits = () =>
      tab.locator(".k2-pane[data-detail] .k2-ohead").evaluate((head) => {
        const top = head.querySelector<HTMLElement>(".k2-ohead-top")!;
        const name = head.querySelector<HTMLElement>(".k2-record-title")!;
        const end = head.getBoundingClientRect().right;
        return {
          // the name stands whole, in a place of at least 160 px beside the deeds
          name:
            name.scrollWidth <= name.clientWidth + 1 &&
            // up to the deeds, or to the head's end where the phone carries them at the way back (#5418)
            ((deeds) => (deeds && deeds.width > 0 ? deeds.left : end) - name.getBoundingClientRect().left >= 160)(
              head.querySelector<HTMLElement>(".k2-ohead-end")?.getBoundingClientRect(),
            ),
          overflow: top.scrollWidth <= top.clientWidth + 1,
          deeds: [...top.querySelectorAll<HTMLElement>(".k2-ohead-end > *")].every(
            (deed) => deed.getBoundingClientRect().width === 0 || deed.getBoundingClientRect().right <= end + 0.5,
          ),
        };
      });
    try {
      const head = tab.locator(".k2-pane[data-detail] .k2-ohead");
      await tab.getByRole("textbox", { name: /^Name/ }).fill("Bereitschaft Nacht");
      await head.getByText("Noch nicht gespeichert").waitFor();
      await settled(tab);
      expect(await fits()).toEqual({ name: true, overflow: true, deeds: true });
      expect((await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      if (shots) await tab.screenshot({ path: join(shots, "alert-draft-390.png") });
      // the one Save within reach: in the head, or at the way back where the phone carries the head's deeds (#5418)
      await tab.getByRole("button", { name: "Speichern" }).click();
      await head.getByText("Wird gespeichert …").waitFor();
      await settled(tab);
      expect(await fits()).toEqual({ name: true, overflow: true, deeds: true });
      expect((await measureV2Layout(tab, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      if (shots) await tab.screenshot({ path: join(shots, "alert-saving-390.png") });
      release?.();
      await head.getByText(/^Gespeichert \d/).waitFor();
      expect(errors).toEqual([]);
    } finally {
      release?.();
      await context.close();
    }
  }, 60_000);

  test("an alert saves from its column, and a refused save keeps the draft until Discard", async () => {
    let refuse = false;
    const puts: unknown[] = [];
    const { context, tab, errors } = await open(desktop, "alerts", "/admin/observability/settings?webhook=hw_bereitschaft", {
      api: (route, url) => {
        if (route.request().method() === "PUT" && url.pathname.includes("hw_bereitschaft")) {
          puts.push(route.request().postDataJSON());
          if (refuse) return route.fulfill({ status: 400, json: { message: "Die Adresse ist nicht erlaubt." } });
          return route.fulfill({
            json: {
              ...(route.request().postDataJSON() as object),
              id: "hw_bereitschaft",
              lastStatus: "ok",
              lastSentAt: null,
              lastError: null,
            },
          });
        }
        return route.fulfill({ status: 404, json: { message: "Not found" } });
      },
    });
    try {
      const name = tab.getByRole("textbox", { name: /^Name/ });
      const save = tab.getByRole("button", { name: "Speichern" });
      expect(await save.isDisabled()).toBe(true);
      await name.fill("Bereitschaft Nacht");
      await save.click();
      // the head says it; its line repeats it while the head is away
      await tab
        .locator(".k2-ohead")
        .getByText(/^Gespeichert \d/)
        .waitFor();
      expect(puts.at(-1)).toEqual(expect.objectContaining({ name: "Bereitschaft Nacht" }));
      refuse = true;
      await name.fill("Anders");
      await save.click();
      await tab.getByText("Nicht gespeichert.").waitFor();
      expect(await name.inputValue()).toBe("Anders");
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      expect(await name.inputValue()).toBe("Bereitschaft Nacht");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a created alert opens as itself, and deleting an edited one leaves its form, both without a question", async () => {
    const questions: string[] = [];
    const watch = (tab: Page) =>
      tab.on("dialog", (dialog) => {
        questions.push(dialog.type());
        void dialog.accept();
      });
    const answer = { id: "hw_status", lastStatus: "ok", lastSentAt: null, lastError: null };
    const created = await open(desktop, "alerts", "/admin/observability/settings?webhook=new", {
      api: (route) => route.fulfill({ json: { ...(route.request().postDataJSON() as object), ...answer } }),
    });
    try {
      watch(created.tab);
      await created.tab.getByRole("textbox", { name: /^Name/ }).fill("Statusseite");
      await created.tab.getByRole("textbox", { name: /^URL/ }).fill("https://alerts.internal/hooks/status");
      await created.tab.getByRole("button", { name: "Speichern" }).click();
      await created.tab.waitForURL("**/admin/observability/settings?webhook=hw_status");
      expect(created.errors).toEqual([]);
    } finally {
      await created.context.close();
    }
    const edited = await open(desktop, "alerts", "/admin/observability/settings?webhook=hw_bereitschaft", {
      api: (route) => route.fulfill({ json: { success: true } }),
    });
    try {
      watch(edited.tab);
      await edited.tab.getByRole("textbox", { name: /^Name/ }).fill("Bereitschaft Nacht");
      await edited.tab.locator(".k2-ohead").getByRole("button", { name: "Aktionen", exact: true }).click();
      await edited.tab.getByRole("menuitem", { name: "Alarm löschen" }).click();
      await edited.tab.getByRole("alertdialog").getByRole("button", { name: "Alarm löschen" }).click();
      await edited.tab.waitForURL("**/admin/observability/settings");
      expect(edited.errors).toEqual([]);
    } finally {
      await edited.context.close();
    }
    expect(questions).toEqual([]);
  }, 60_000);

  test("an empty schedule blocks Save; an unreadable value is replaced only after the box", async () => {
    const empty = await open(desktop, "general", "/admin/observability/settings/general");
    try {
      await empty.tab.getByRole("textbox", { name: /^Prüfplan/ }).fill("");
      expect(await empty.tab.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
      expect(await empty.tab.getByText("Bitte einen Prüfplan angeben.").count()).toBeGreaterThan(0);
      expect(empty.errors).toEqual([]);
    } finally {
      await empty.context.close();
    }
    const stored = await open(desktop, "general", "/admin/observability/settings/general?state=unreadable");
    try {
      const { tab } = stored;
      expect(await tab.getByRole("textbox", { name: /^Prüfplan/ }).isDisabled()).toBe(true);
      expect(await tab.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
      await tab.getByRole("checkbox", { name: "Gespeicherten Wert ersetzen: Prüfplan" }).check();
      expect(await tab.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(false);
      await tab.getByRole("button", { name: "Verwerfen" }).click();
      expect(await tab.getByRole("checkbox", { name: "Gespeicherten Wert ersetzen: Prüfplan" }).isChecked()).toBe(false);
      expect(stored.errors).toEqual([]);
    } finally {
      await stored.context.close();
    }
  }, 60_000);

  test("a webhook target the server refuses stays marked at its field", async () => {
    const { context, tab, errors } = await open(desktop, "general", "/admin/observability/settings/general", {
      api: (route) => {
        const body = route.request().postDataJSON() as { value: string[] };
        if (body.value.includes("0.0.0.0/0")) return route.fulfill({ status: 400, json: { message: "0.0.0.0/0 is forbidden" } });
        return route.fulfill({ json: { success: true } });
      },
    });
    try {
      // the targets are chips: the new one is typed and taken with Enter
      const targets = tab.getByRole("combobox", { name: /^Erlaubte Health-Webhook-Ziele/ });
      await targets.fill("0.0.0.0/0");
      await targets.press("Enter");
      await tab.getByRole("button", { name: "Speichern" }).click();
      await tab
        .getByText(/0\.0\.0\.0\/0 is forbidden/)
        .first()
        .waitFor();
      // k2b-ui gap: a control outside Field cannot say aria-invalid; the reason stands as an alert in the field's row
      expect(await tab.locator(".gw-gs-set", { has: targets }).getByRole("alert").innerText()).toContain("0.0.0.0/0 is forbidden");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a save that stops after an earlier step says what is saved and what is open, and the retry writes only the rest", async () => {
    const puts: { path: string; body: unknown }[] = [];
    let refuseLogs = true;
    const { context, tab, errors } = await open(desktop, "general", "/admin/observability/settings/general", {
      api: (route, url) => {
        puts.push({ path: url.pathname, body: route.request().postDataJSON() });
        if (url.pathname === "/api/logging/settings/retention" && refuseLogs)
          return route.fulfill({ status: 400, json: { message: "Logs müssen mindestens 7 Tage bleiben." } });
        return route.fulfill({ json: { success: true } });
      },
    });
    try {
      await tab.getByRole("textbox", { name: /^Prüfplan/ }).fill("*/10 * * * *");
      const logs = tab.getByRole("spinbutton", { name: /^Logs/ });
      await logs.fill("3");
      await tab.getByRole("button", { name: "Speichern" }).click();
      const notice = tab.getByText("Teilweise gespeichert.");
      await notice.waitFor();
      const text = await tab.locator('[data-k2-part="Notice"]', { hasText: "Teilweise gespeichert." }).innerText();
      expect(text).toContain("Gespeichert: Prüfplan.");
      expect(text).toContain("Noch offen: Logs.");
      // k2b-ui gap: a control outside Field cannot say aria-invalid; the reason stands as an alert in the field's row
      expect(await tab.locator(".gw-gs-set", { has: logs }).getByRole("alert").count()).toBe(1);
      expect(await tab.getByText("Logs müssen mindestens 7 Tage bleiben.").count()).toBeGreaterThan(0);
      expect(puts.map((put) => put.path)).toEqual([
        "/api/gateway/settings/gateway.health_check_schedule",
        "/api/logging/settings/retention",
      ]);
      // the retry writes only what is still open; the schedule stays saved
      refuseLogs = false;
      await logs.fill("7");
      await tab.getByRole("button", { name: "Speichern" }).click();
      await tab
        .getByText(/^Gespeichert/)
        .first()
        .waitFor();
      expect(puts.slice(2)).toEqual([{ path: "/api/logging/settings/retention", body: { retentionDays: 7, replaceUnreadable: false } }]);
      expect(await notice.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a bare server error while a retention value is written leaves the outcome unclear and names what was saved before", async () => {
    const { context, tab, errors } = await open(desktop, "general", "/admin/observability/settings/general", {
      api: (route, url) =>
        url.pathname.endsWith("gateway.telemetry_event_retention_days")
          ? route.fulfill({ status: 503, body: "Service Unavailable" })
          : route.fulfill({ json: { success: true } }),
    });
    try {
      await tab.getByRole("spinbutton", { name: /^Logs/ }).fill("30");
      await tab.getByRole("spinbutton", { name: /^Anfragen(?! je)/ }).fill("21");
      await tab.getByRole("button", { name: "Speichern" }).click();
      await tab.getByText("Die Verbindung brach beim Speichern ab.").waitFor();
      expect(await tab.getByText(/Vor dem Abbruch gespeichert: Logs\./).count()).toBe(1);
      expect(await tab.getByText("Nicht gespeichert.").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a cleared days field stays empty and blocks Save until it holds a whole number", async () => {
    const { context, tab, errors } = await open(desktop, "general", "/admin/observability/settings/general");
    try {
      const logs = tab.getByRole("spinbutton", { name: /^Logs/ });
      await logs.fill("");
      expect(await logs.inputValue()).toBe("");
      expect(await tab.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(true);
      expect(await tab.getByText("Mindestens 1 Tag.").count()).toBeGreaterThan(0);
      await logs.fill("21");
      expect(await tab.getByRole("button", { name: "Speichern" }).isDisabled()).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("independent token revocations each send a DELETE while the other is pending", async () => {
    const deletes: string[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { context, tab, errors } = await open(desktop, "metrics", "/admin/observability/metrics?twoTokens=1", {
      api: async (route, url) => {
        deletes.push(url.pathname);
        await held;
        await route.fulfill({ json: { success: true } });
      },
    });
    try {
      const buttons = tab.getByRole("button", { name: /Token.*widerrufen/ });
      expect(await buttons.count()).toBe(2);
      for (const index of [0, 1]) {
        await buttons.nth(index).click();
        const question = tab.getByRole("alertdialog");
        await question.waitFor();
        const requested = tab.waitForRequest((request) => request.method() === "DELETE");
        await question.getByRole("button", { name: "Widerrufen", exact: true }).click();
        await requested;
        await question.waitFor({ state: "detached" });
      }
      expect(deletes).toEqual(["/api/gateway/metrics/tokens/t1", "/api/gateway/metrics/tokens/t2"]);
      release();
      await tab.getByText("Noch keine Bearer-Token für Metriken vorhanden.").waitFor();
      expect(errors).toEqual([]);
    } finally {
      release();
      await context.close();
    }
  }, 60_000);

  test("a new metrics token takes a quick expiry or its own day, ending that day in the person's zone", async () => {
    const posts: { expiresAt: string | null }[] = [];
    const { context, tab, errors } = await open(desktop, "metrics", "/admin/observability/metrics", {
      api: (route) => {
        posts.push(route.request().postDataJSON());
        return route.fulfill({ json: { token: "metrics_fixture_token", credential: { id: "t2" } } });
      },
    });
    try {
      await tab.getByRole("button", { name: "Neues Token" }).first().click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Eigenes Datum …" }).check();
      const day = dialog.getByRole("textbox", { name: /^Eigenes Datum/ });
      await day.fill("15.12.2099");
      await day.press("Enter");
      await dialog.getByRole("button", { name: "Erstellen" }).click();
      await tab.getByText("metrics_fixture_token").waitFor();
      expect(posts.at(-1)?.expiresAt).toBe("2099-12-15T22:59:00.000Z");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [desktop, phone])
    test(`a metrics token until a day that is no date is not created at ${view.width}px, whatever day stood there before`, async () => {
      const posts: { expiresAt: string | null }[] = [];
      const { context, tab, errors } = await open(view, "metrics", "/admin/observability/metrics", {
        api: (route) => {
          posts.push(route.request().postDataJSON());
          return route.fulfill({ json: { token: "metrics_fixture_token", credential: { id: "t2" } } });
        },
      });
      try {
        await tab.getByRole("button", { name: "Neues Token" }).first().click();
        const dialog = tab.getByRole("dialog");
        await dialog.getByRole("radio", { name: "Eigenes Datum …" }).check();
        const day = dialog.getByRole("textbox", { name: /^Eigenes Datum/ });
        const create = dialog.getByRole("button", { name: "Erstellen" });
        for (const before of ["15.12.2099", ""]) {
          await day.fill(before);
          await day.press("Tab");
          await day.fill("31.11.2099");
          await create.click();
          await settled(tab);
          expect(posts).toEqual([]);
          await dialog.getByText(/^Kein gültiges Datum/).waitFor();
          expect(await day.evaluate((input) => input === document.activeElement)).toBe(true);
        }
        if (shots) await tab.screenshot({ path: join(shots, `metrics-token-refused-${view.name}.png`) });
        await day.fill("16.12.2099");
        await create.click();
        await tab.getByText("metrics_fixture_token").waitFor();
        expect(posts.map((post) => post.expiresAt)).toEqual(["2099-12-16T22:59:00.000Z"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
});
