import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as cloud from "@k2b/cloud";
import type { CloudRuntime, User, WidgetResponse } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as widgetsWithin from "@k2b/cloud/server/widgets-within";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { cloudShellSheets } from "../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, launchHookMs } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { dashboardSettingsService } from "../service";

const [layoutSettings, help] = await Promise.all([
  import("../../../cloud/src/server/middleware/settings"),
  import("../../../cloud/src/ssr/help"),
]);

import type { DashboardBoardEntry, DashboardShortcut } from "../shared";

// The real start page in the Cloud shell, from invented apps and widgets: its first HTML (the widgets the server render
// read within its budget already in their tiles) keeps the v2 layout rules at 1920, 1440, 1024 and 390 px, with the
// board and with an empty board. `CLOUD_DASHBOARD_SHELL_SHOTS=<dir>` also saves light pictures (the side-by-side with
// the approved mockup cloud-dev/w8-rest).
const root = mkdtempSync(join(tmpdir(), "dashboard-shell-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");
const shots = process.env.CLOUD_DASHBOARD_SHELL_SHOTS;

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ada",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Renz",
  displayName: "Ada",
  mail: "ada@example.org",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const app = (id: string, name: string, icon: string, accent: string) => ({
  id,
  name,
  icon: `ti ti-${icon}`,
  description: name,
  routes: [`/app/${id}`],
  nav: { href: `/app/${id}`, section: "primary" },
  appearance: { accent },
});
const runtime = {
  apps: [
    app("dashboard", "Start", "home", "#4f46e5"),
    app("spaces", "Spaces", "calendar", "#2563eb"),
    app("venue", "Venue", "users", "#b45309"),
    app("weather", "Weather", "cloud", "#0369a1"),
    app("gateway-ops", "Gateway", "heart-rate-monitor", "#15803d"),
    app("notebooks", "Notebooks", "notebook", "#7c3aed"),
    app("accounts", "Konten", "user-check", "#4f46e5"),
    app("grids", "Grids", "table", "#0d9488"),
  ],
} as unknown as CloudRuntime;

const widget = (appId: string, widgetId: string, title: string, sizes: DashboardBoardEntry["size"][], description: string) => ({
  appId,
  appName: runtime.apps.find((entry) => entry.id === appId)!.name,
  appIcon: runtime.apps.find((entry) => entry.id === appId)!.icon,
  widgetId,
  url: `http://${appId}:3000/widgets/${widgetId}`,
  title,
  description,
  sizes,
  defaultSize: sizes.at(-1)!,
  suggest: true,
  requiresRoles: [],
});
const widgets = [
  widget("spaces", "today", "Heute", ["medium", "large"], "deine Termine heute"),
  widget("venue", "today", "Schichten heute", ["small", "medium", "large"], "Besetzung der Schichten"),
  widget("weather", "current", "Wetter", ["small", "medium"], "Temperatur und Regen deines ersten Orts"),
  widget("gateway-ops", "health", "Plattform-Zustand", ["small", "medium"], "Dienste, die gerade nicht antworten"),
  widget("notebooks", "recent", "Zuletzt bearbeitet", ["medium", "large"], "deine letzten Notizen"),
  widget("accounts", "admin-queue", "Anfragen", ["medium", "large"], "was auf deine Freigabe wartet"),
];
const board: DashboardBoardEntry[] = [
  { id: "spaces/today", key: "spaces/today", size: "large" },
  { id: "venue/today", key: "venue/today", size: "medium" },
  { id: "weather/current", key: "weather/current", size: "small" },
  { id: "gateway-ops/health", key: "gateway-ops/health", size: "small" },
  { id: "notebooks/recent", key: "notebooks/recent", size: "medium" },
  { id: "accounts/admin-queue", key: "accounts/admin-queue", size: "medium" },
];
const shortcuts: DashboardShortcut[] = [
  { id: "s1", kind: "app", appId: "grids", title: "Rechnungen 2026" },
  { id: "s2", kind: "app", appId: "notebooks", title: "Wochenplan" },
  { id: "s3", kind: "link", title: "Lieferanten", href: "https://example.org/lieferanten", icon: "ti ti-truck" },
  { id: "s4", kind: "link", title: "Status Website", href: "https://status.example.org", icon: "ti ti-world" },
];
const answers: Record<string, WidgetResponse> = {
  "spaces/today": {
    title: "Heute",
    blocks: [
      {
        kind: "list",
        items: [
          { label: "Teamrunde Werkstatt", sub: "Besprechungsraum 2", meta: "08:30", icon: "ti ti-calendar-event" },
          { label: "Kundentermin Bäckerei Roth", sub: "läuft · bis 11:30 · Hauptstraße 14", meta: "10:00", icon: "ti ti-calendar-event" },
          { label: "Lieferung Ersatzteile", sub: "Lager · 3 Paletten", meta: "14:00", icon: "ti ti-truck" },
          { label: "Rückblick Q4", sub: "Video · 45 min", meta: "16:30", icon: "ti ti-video" },
          { label: "Elternabend", sub: "privat · Grundschule am Park", meta: "18:30", icon: "ti ti-calendar-event" },
        ],
      },
    ],
  },
  "venue/today": {
    title: "Schichten heute",
    blocks: [
      {
        kind: "list",
        items: [
          { label: "Frühdienst 07–15", meta: "4/4", icon: "ti ti-sun" },
          { label: "Spätdienst 15–23", meta: "3/4", icon: "ti ti-alert-triangle", iconTone: "amber" },
          { label: "Nacht 23–07", meta: "2/2", icon: "ti ti-moon" },
        ],
      },
    ],
  },
  "weather/current": { title: "Wetter", blocks: [{ kind: "hero", title: "8,4°", subtitle: "bewölkt · Regen ab 17:00 · Ulm" }] },
  "gateway-ops/health": {
    title: "Plattform-Zustand",
    blocks: [{ kind: "status", tone: "warn", title: "Mail langsam · 1,8 s", message: "14 Dienste antworten" }],
  },
  "notebooks/recent": {
    title: "Zuletzt bearbeitet",
    blocks: [
      {
        kind: "list",
        items: [
          { label: "Angebot Bäckerei Roth", meta: "vor 12 min", icon: "ti ti-file-text" },
          { label: "Wochenplan KW 48", meta: "heute 08:41", icon: "ti ti-file-text" },
          { label: "Protokoll Teamrunde", meta: "gestern", icon: "ti ti-file-text" },
        ],
      },
    ],
  },
  "accounts/admin-queue": {
    title: "Anfragen",
    blocks: [
      {
        kind: "list",
        items: [
          { label: "Lena Brandt möchte ein Konto", meta: "vor 1 h", icon: "ti ti-user-plus", href: "/app/accounts" },
          { label: "Paul Ostermann möchte ein Konto", meta: "gestern", icon: "ti ti-user-plus", href: "/app/accounts" },
          { label: "Gruppe Werkstatt wartet auf Freigabe", meta: "heute", icon: "ti ti-users-group", href: "/app/accounts" },
        ],
      },
    ],
  },
};

const page = async (entries: DashboardBoardEntry[]) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("user", user);
    c.set("runtime", runtime);
    await next();
  });
  app.get("/app/dashboard", ...handler);
  const spies = [
    stubRailSnapshot(),
    spyOn(layoutSettings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    spyOn(help, "preloadLayoutHelp").mockResolvedValue(null),
    spyOn(dashboardSettingsService, "get").mockResolvedValue({ exists: true, settings: { shortcuts, board: entries }, legacy: null }),
    spyOn(cloud, "listWidgets").mockResolvedValue(widgets as never),
    spyOn(cloud, "listLegalLinks").mockResolvedValue([
      { label: "Impressum", href: "/legal/imprint" },
      { label: "Datenschutz", href: "/legal/privacy" },
    ]),
    spyOn(widgetsWithin, "loadWidgetsWithin").mockImplementation(async (_caller, requests) => ({
      answered: Object.fromEntries(
        requests.map((request) => [
          request.id,
          { type: "widget" as const, id: request.id, key: request.key, status: "ok" as const, ms: 4, widget: answers[request.key]! },
        ]),
      ),
      pending: [],
    })),
  ];
  try {
    const response = await app.request("/app/dashboard", { headers: { "Accept-Language": "de", cookie: "session=example" } });
    expect(response.status).toBe(200);
    return await response.text();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

let browser: Browser;
let assets: ShellAssets;
beforeAll(async () => {
  assets = await loadShellAssets(
    // Tailwind resolves from Cloud, as the dashboard's other browser test does: the dashboard does not depend on it
    await cloudShellSheets(
      { id: "dashboard", css: resolve(import.meta.dir, "../styles/app.css") },
      resolve(import.meta.dir, "../../../cloud"),
    ),
  );
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("the start page in the Cloud shell", () => {
  test("the first picture keeps the v2 rules with a board and with an empty board, at every width", async () => {
    for (const [name, entries] of [
      ["start-board", board],
      ["start-empty", []],
    ] as const) {
      const html = await page([...entries]);
      for (const width of [1920, 1440, 1024, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: "/app/dashboard", html, width });
        try {
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          // the widgets the server render read stand in their tiles: no placeholder on the first picture
          if (entries.length > 0) {
            expect(await tab.locator("[data-k2-board-tile]").count()).toBe(entries.length);
            expect(await tab.locator("[data-k2-board-tile] [data-k2-part='Loading']").count()).toBe(0);
          }
          if (shots) await tab.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: width < 600 });
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);
});
