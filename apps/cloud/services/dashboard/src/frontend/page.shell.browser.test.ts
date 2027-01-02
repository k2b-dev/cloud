import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as cloud from "@k2b/cloud";
import { validateBlocks } from "@k2b/cloud/blocks";
import type { CloudRuntime, User, WidgetResponse } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as widgetsWithin from "@k2b/cloud/server/widgets-within";
import { loadShellAssets, openShellPage, type ShellAssets } from "@k2b/cloud/ssr/shell-page.test-fixture";
import { measureV2Layout, settled } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs } from "../../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { cloudShellSheets } from "../../../../../../scripts/fixtures/cloud-shell-sheets";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { dashboardSettingsService } from "../service";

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
    headline: "4 Termine heute",
    blocks: [
      {
        kind: "timeline",
        label: "Heute, 07 bis 20 Uhr: 5 Termine",
        from: 7,
        to: 20,
        now: 10.6,
        spans: [
          { start: 8.5, end: 9.5, label: "Teamrunde Werkstatt", color: "#2563eb" },
          { start: 10, end: 11.5, label: "Kundentermin Bäckerei Roth", color: "#c2410c" },
          { start: 14, end: 15, label: "Lieferung Ersatzteile", color: "#16a34a" },
          { start: 16.5, end: 17.25, label: "Rückblick Q4", color: "#7c3aed" },
          { start: 18.5, end: 20, label: "Elternabend", color: "#db2777" },
        ],
      },
      {
        kind: "list",
        items: [
          {
            label: "Teamrunde Werkstatt",
            sub: "Besprechungsraum 2",
            time: "08:30",
            color: "#2563eb",
            state: "past",
            people: [{ name: "Jonas Keller" }, { name: "Mira Sander" }, { name: "Tom Rieger" }, { name: "Ute Lang" }],
          },
          {
            label: "Kundentermin Bäckerei Roth",
            sub: "läuft · bis 11:30 · Hauptstraße 14",
            time: "10:00",
            color: "#c2410c",
            state: "current",
            people: [{ name: "Tilo Roth" }],
          },
          { label: "Lieferung Ersatzteile", sub: "Lager · 3 Paletten", time: "14:00", color: "#16a34a", people: [{ name: "Fabian Vogt" }] },
          {
            label: "Rückblick Q4",
            sub: "Video · 45 min",
            time: "16:30",
            color: "#7c3aed",
            people: [{ name: "Mira Sander" }, { name: "Jonas Keller" }, { name: "Ada Lenz" }],
          },
          { label: "Elternabend", sub: "privat · Grundschule am Park", time: "18:30", color: "#db2777" },
        ],
      },
    ],
  },
  "venue/today": {
    title: "Schichten heute",
    headline: "im Spätdienst fehlt eine Person",
    blocks: [
      {
        kind: "list",
        items: [
          { label: "Frühdienst", meta: "07–15", units: { filled: 4, total: 4 } },
          { label: "Spätdienst", meta: "15–23", units: { filled: 3, total: 4 } },
          { label: "Nacht", meta: "23–07", units: { filled: 2, total: 2 } },
        ],
      },
    ],
  },
  "weather/current": {
    title: "Wetter",
    blocks: [
      {
        kind: "figure",
        value: "8,4°",
        icon: "ti ti-cloud",
        text: "bewölkt · Regen ab 17:00",
        range: {
          min: -5,
          max: 25,
          low: 2.9,
          high: 9.1,
          label: "heute 2,9° bis 9,1°",
          stops: [
            { at: -5, color: "#0369a1" },
            { at: 8, color: "#0f766e" },
            { at: 25, color: "#15803d" },
          ],
        },
        foot: "Ulm · 2,9° bis 9,1°",
      },
    ],
  },
  "gateway-ops/health": {
    title: "Plattform-Zustand",
    blocks: [
      { kind: "status", tone: "ok", title: "14 Dienste antworten" },
      { kind: "status", tone: "warn", title: "Mail langsam · 1,8 s" },
      {
        kind: "slots",
        label: "letzte 24 Stunden: 22 Stunden in Ordnung, 2 langsam",
        slots: Array.from({ length: 24 }, (_, hour) => (hour === 19 || hour === 20 ? "warn" : "ok")),
        foot: "letzte 24 Stunden",
      },
    ],
  },
  "notebooks/recent": {
    title: "Zuletzt bearbeitet",
    blocks: [
      {
        kind: "list",
        items: [
          {
            label: "Angebot Bäckerei Roth",
            meta: "vor 12 min",
            icon: "ti ti-notebook",
            people: [{ name: "Ada Lenz" }, { name: "Tilo Roth" }],
          },
          {
            label: "Wochenplan KW 48",
            meta: "heute 08:41",
            icon: "ti ti-notebook",
            people: [{ name: "Jonas Keller" }, { name: "Mira Sander" }, { name: "Ute Lang" }],
          },
          { label: "Protokoll Teamrunde", meta: "gestern", icon: "ti ti-notebook", people: [{ name: "Mira Sander" }] },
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
          {
            label: "Lena Brandt",
            meta: "möchte ein Konto · vor 1 h",
            person: { name: "Lena Brandt" },
            action: { label: "Prüfen", href: "/app/accounts/requests/1" },
          },
          {
            label: "Paul Ostermann",
            meta: "möchte ein Konto · gestern",
            person: { name: "Paul Ostermann" },
            action: { label: "Prüfen", href: "/app/accounts/requests/2" },
          },
          {
            label: "Werkstatt",
            meta: "Gruppe wartet auf Freigabe",
            icon: "ti ti-users-group",
            action: { label: "Prüfen", href: "/app/accounts/requests/3" },
          },
        ],
      },
    ],
  },
};

// The same tiles as capability views, drawn by the shared block renderer in the `widget` place, as a capability Query
// answers them. They keep the same layout rules as the tiles of the older handlers, so both read alike.
const views: Record<string, { title: string; headline?: string; blocks: unknown[] }> = {
  "spaces/today": {
    title: "Heute",
    headline: "4 Termine heute",
    blocks: [
      {
        kind: "Timeline",
        label: "Heute, 07 bis 20 Uhr: 5 Termine",
        from: 7,
        to: 20,
        now: 10.6,
        spans: [
          { start: 8.5, end: 9.5, label: "Teamrunde Werkstatt", color: "#2563eb" },
          { start: 10, end: 11.5, label: "Kundentermin Bäckerei Roth", color: "#c2410c" },
          { start: 14, end: 15, label: "Lieferung Ersatzteile", color: "#16a34a" },
          { start: 16.5, end: 17.25, label: "Rückblick Q4", color: "#7c3aed" },
          { start: 18.5, end: 20, label: "Elternabend", color: "#db2777" },
        ],
      },
      {
        kind: "List",
        row: { id: ["id"], title: ["title"], subtitle: ["place"], time: ["start"], color: ["color"], state: ["state"], people: ["people"] },
        items: [
          {
            id: "e1",
            title: "Teamrunde Werkstatt",
            place: "Besprechungsraum 2",
            start: "08:30",
            color: "#2563eb",
            state: "past",
            people: ["Jonas Keller", "Mira Sander", "Tom Rieger", "Ute Lang"],
          },
          {
            id: "e2",
            title: "Kundentermin Bäckerei Roth",
            place: "läuft · bis 11:30 · Hauptstraße 14",
            start: "10:00",
            color: "#c2410c",
            state: "current",
            people: ["Tilo Roth"],
          },
          {
            id: "e3",
            title: "Lieferung Ersatzteile",
            place: "Lager · 3 Paletten",
            start: "14:00",
            color: "#16a34a",
            people: ["Fabian Vogt"],
          },
          {
            id: "e4",
            title: "Rückblick Q4",
            place: "Video · 45 min",
            start: "16:30",
            color: "#7c3aed",
            people: ["Mira Sander", "Jonas Keller", "Ada Lenz"],
          },
          { id: "e5", title: "Elternabend", place: "privat · Grundschule am Park", start: "18:30", color: "#db2777" },
        ],
      },
    ],
  },
  "venue/today": {
    title: "Schichten heute",
    headline: "im Spätdienst fehlt eine Person",
    blocks: [
      {
        kind: "List",
        row: { id: ["id"], title: ["name"], meta: ["hours"], units: ["staff"] },
        items: [
          { id: "early", name: "Frühdienst", hours: "07–15", staff: { filled: 4, total: 4 } },
          { id: "late", name: "Spätdienst", hours: "15–23", staff: { filled: 3, total: 4 } },
          { id: "night", name: "Nacht", hours: "23–07", staff: { filled: 2, total: 2 } },
        ],
      },
    ],
  },
  "weather/current": {
    title: "Wetter",
    blocks: [
      {
        kind: "Figure",
        value: "8,4°",
        icon: "ti ti-cloud",
        text: "bewölkt · Regen ab 17:00",
        range: {
          min: -5,
          max: 25,
          low: 2.9,
          high: 9.1,
          label: "heute 2,9° bis 9,1°",
          stops: [
            { at: -5, color: "#0369a1" },
            { at: 8, color: "#0f766e" },
            { at: 25, color: "#15803d" },
          ],
        },
        foot: "Ulm · 2,9° bis 9,1°",
      },
    ],
  },
  "gateway-ops/health": {
    title: "Plattform-Zustand",
    blocks: [
      {
        kind: "Status",
        items: [
          { tone: "ok", text: "14 Dienste antworten" },
          { tone: "warning", text: "Mail langsam · 1,8 s" },
        ],
      },
      {
        kind: "Ticks",
        label: "letzte 24 Stunden: 22 Stunden in Ordnung, 2 langsam",
        slots: Array.from({ length: 24 }, (_, hour) => (hour === 19 || hour === 20 ? "warn" : "ok")),
        foot: "letzte 24 Stunden",
      },
    ],
  },
  "notebooks/recent": {
    title: "Zuletzt bearbeitet",
    blocks: [
      {
        kind: "List",
        row: { id: ["id"], title: ["title"], meta: ["edited"], icon: ["icon"], people: ["editors"] },
        items: [
          {
            id: "n1",
            title: "Angebot Bäckerei Roth",
            edited: "vor 12 min",
            icon: "ti ti-notebook",
            editors: ["Ada Lenz", "Tilo Roth"],
          },
          {
            id: "n2",
            title: "Wochenplan KW 48",
            edited: "heute 08:41",
            icon: "ti ti-notebook",
            editors: ["Jonas Keller", "Mira Sander", "Ute Lang"],
          },
          { id: "n3", title: "Protokoll Teamrunde", edited: "gestern", icon: "ti ti-notebook", editors: ["Mira Sander"] },
        ],
      },
    ],
  },
  "accounts/admin-queue": {
    title: "Anfragen",
    blocks: [
      {
        kind: "List",
        row: {
          id: ["id"],
          title: ["name"],
          meta: ["what"],
          person: ["person"],
          icon: ["icon"],
          action: { label: "Prüfen", href: ["review"] },
        },
        items: [
          { id: "r1", name: "Lena Brandt", what: "möchte ein Konto · vor 1 h", person: "Lena Brandt", review: "/app/accounts/requests/1" },
          {
            id: "r2",
            name: "Paul Ostermann",
            what: "möchte ein Konto · gestern",
            person: "Paul Ostermann",
            review: "/app/accounts/requests/2",
          },
          {
            id: "r3",
            name: "Werkstatt",
            what: "Gruppe wartet auf Freigabe",
            icon: "ti ti-users-group",
            review: "/app/accounts/requests/3",
          },
        ],
      },
    ],
  },
};
const view = (key: string, size: DashboardBoardEntry["size"]) => {
  const { blocks, ...answer } = views[key]!;
  const appId = key.slice(0, key.indexOf("/"));
  const context = { appId, appPrefixes: [`/app/${appId}`], widgetSize: size };
  return { ...answer, view: { version: 1 as const, blocks: validateBlocks(blocks, "widget", context) }, blocks: [] };
};

const page = async (entries: DashboardBoardEntry[], asViews: boolean) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", runtime);
    await next();
  });
  app.get("/app/dashboard", ...handler);
  const spies = [
    stubRailSnapshot(),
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
          {
            type: "widget" as const,
            id: request.id,
            key: request.key,
            status: "ok" as const,
            ms: 4,
            widget: asViews ? view(request.key, entries.find((entry) => entry.id === request.id)!.size) : answers[request.key]!,
          },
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
      resolve(import.meta.dir, "../../../../../../packages/cloud"),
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
    // the widgets answer as the older handlers do and, in the same tiles, as capability views
    for (const [name, entries, asViews] of [
      ["start-board", board, false],
      ["start-views", board, true],
      ["start-empty", [], false],
    ] as const) {
      const html = await page([...entries], asViews);
      for (const width of [1920, 1440, 1024, 390]) {
        const { context, tab, errors } = await openShellPage(browser, assets, { path: "/app/dashboard", html, width });
        try {
          const layout = await measureV2Layout(tab, { root: "[data-k2-workspace]" });
          expect({ name, width, problems: layout.problems }).toEqual({ name, width, problems: [] });
          // every tile holds its first picture without scrolling: an overflow hides in Chromium's overlay scrollbar but
          // takes 8 px off every row line in WebKit (CI webkit, 29.11.)
          const overflowing = await tab.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>(".k2-board-body")]
              .filter((body) => body.scrollHeight > body.clientHeight)
              .map((body) => body.closest<HTMLElement>("[data-k2-board-tile]")?.dataset.k2BoardTile),
          );
          expect({ name, width, overflowing }).toEqual({ name, width, overflowing: [] });
          // no card around the start page (maintainer, 29.11.): the workspace, its pane, the board and the shell's content
          // area draw no ground of their own; the tiles are the cards on the page background
          const grounds = await tab.evaluate(() =>
            [".k2-ws", ".k2-pane", ".k2-board", ".layout-content-main"].map((selector) => {
              const style = getComputedStyle(document.querySelector(selector)!);
              return `${selector} ${style.backgroundColor} ${style.borderTopLeftRadius}`;
            }),
          );
          expect(grounds).toEqual([
            ".k2-ws rgba(0, 0, 0, 0) 0px",
            ".k2-pane rgba(0, 0, 0, 0) 0px",
            ".k2-board rgba(0, 0, 0, 0) 0px",
            ".layout-content-main rgba(0, 0, 0, 0) 0px",
          ]);
          // the widgets the server render read stand in their tiles: no placeholder on the first picture
          if (entries.length > 0) {
            expect(await tab.locator("[data-k2-board-tile]").count()).toBe(entries.length);
            expect(await tab.locator("[data-k2-board-tile] [data-k2-part='Loading']").count()).toBe(0);
          }
          if (shots) await tab.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: width < 600 });
          if (width === 1440) {
            // the foot line reads "Impressum · Datenschutz · Dashboard anpassen"; its dots stay out of every name
            const foot = tab.locator(".k2-board-foot");
            expect((await foot.innerText()).replace(/\s+/g, " ").trim()).toBe("Impressum · Datenschutz · Dashboard anpassen");
            expect(await foot.locator('[aria-hidden="true"]').allTextContents()).toEqual(["·", "·"]);
            expect(await tab.getByRole("button", { name: "Dashboard anpassen", exact: true }).count()).toBe(1);
            // under the pointer an item turns link blue and underlined, and keeps its box
            const item = foot.getByRole("link", { name: "Datenschutz" });
            await settled(tab);
            expect(await item.evaluate((element) => getComputedStyle(element).textDecorationLine)).toBe("none");
            const before = await item.boundingBox();
            await hoverInPlace(item);
            await settled(tab);
            const hovered = await item.evaluate((element) => {
              const style = getComputedStyle(element);
              const probe = document.createElement("span");
              probe.style.color = "var(--k2-blue-ink)";
              element.append(probe);
              const ink = getComputedStyle(probe).color;
              probe.remove();
              return { underline: style.textDecorationLine, blue: style.color === ink };
            });
            expect(hovered).toEqual({ underline: "underline", blue: true });
            expect(await item.boundingBox()).toEqual(before);
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    }
  }, 180_000);
});
