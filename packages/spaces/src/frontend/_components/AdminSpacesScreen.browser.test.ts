import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import { Hono } from "hono";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { launchBrowser, pageErrors, settled } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import type { AdminSpaceDetail, AdminSpaceRow, AdminSpacesScreenProps } from "./AdminSpacesScreen";

// `/admin/spaces` on v2 as the server sends it: the real `AdminLayout ui="v2"` with the Spaces screen, the admin bar
// beside it on a desk and in the shell's menu on the phone. Usual, an open Space, worst case (break-ui) and empty keep the v2
// layout rules at 1440 and 390 px. With CLOUD_SPACES_ADMIN_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_SPACES_ADMIN_SHOTS;
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../../.."), componentRoots: [] });

const { defineApp } = await import("@k2b/cloud");
const { AdminLayout, adminNavigation } = await import("@k2b/cloud/ssr");
const { default: AdminSpacesScreen } = await import("./AdminSpacesScreen.island");
const settings = await import("@k2b/cloud/server/middleware/settings");
const help = await import("@k2b/cloud/ssr/help");
const spies = [
  stubRailSnapshot(),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(help, "preloadLayoutHelp").mockResolvedValue(null),
];

const app = defineApp({
  id: "spaces",
  name: "Spaces",
  icon: "ti ti-layout-kanban",
  description: "Spaces admin fixture",
  baseUrl: "http://spaces:3000",
  routes: ["/app/spaces", "/admin/spaces"],
});
const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["admin", "user"],
  provider: "local",
  profile: "user",
  givenname: "Robin",
  sn: "Example",
  displayName: "Robin Example",
  mail: "robin@example.org",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};
const now = "2026-11-30T10:40:00.000Z";
const person = (name: string) => ({ kind: "user" as const, id: crypto.randomUUID(), name, avatarHash: null });
const usual: AdminSpaceRow[] = [
  ["Werkstatt", "#0f766e", "Aufträge und Reparaturen der Werkstatt", 7, 23, 214, "2026-11-30T08:12:00.000Z"],
  ["Altes Lager", "#b45309", null, 0, 4, 0, "2026-04-28T09:00:00.000Z"],
  ["Einkauf 2027", "#1d4ed8", "Bestellungen, Lieferanten und Rahmenverträge", 3, 12, 57, "2026-11-29T16:20:00.000Z"],
  ["Messe Stuttgart", "#8e1b6f", null, 5, 41, 122, "2026-11-27T11:00:00.000Z"],
  ["Personal", "#475569", "Urlaube, Einarbeitung, Schulungen", 2, 6, 9, "2026-11-30T07:02:00.000Z"],
  ["Fuhrpark", "#15803d", null, 4, 0, 0, null],
  ["Kundendienst", "#c2410c", "Anfragen und Rückrufe", 9, 18, 64, "2026-11-30T10:05:00.000Z"],
  ["IT-Betrieb", "#0369a1", "Störungen, Wartung, Anschaffungen", 3, 9, 31, "2026-11-25T14:30:00.000Z"],
  ["Archiv 2025", "#a16207", null, 2, 0, 0, "2026-09-14T09:00:00.000Z"],
  ["Qualitätssicherung", "#7c3aed", "Prüfpläne und Reklamationen", 6, 15, 40, "2026-11-30T09:12:00.000Z"],
].map(([name, color, description, permissionCount, openItems, changes, lastChangeAt], index) => ({
  id: `sp${String(index).padStart(4, "0")}`,
  name: name as string,
  color: color as string,
  description: description as string | null,
  permissionCount: permissionCount as number,
  openItems: openItems as number,
  changes: changes as number,
  lastChangeAt: lastChangeAt as string | null,
  access:
    (permissionCount as number) === 0
      ? []
      : [person("Ada Renz"), person("Jonas Brandt"), person("Tom Oswald")].slice(0, Math.min(3, permissionCount as number)),
}));
/** break-ui: long and unbreakable names, non-Latin text, huge counts, a Space everyone signed in reaches. */
const worst: AdminSpaceRow[] = [
  {
    ...usual[0]!,
    name: "Projektsteuerung Hallenumbau Nord mit allen Gewerken, Abnahmen und Mängelbeseitigung",
    description: "https://intranet.example.org/projekte/hallenumbau-nord/gewerke/abnahmen/maengel/liste?sortierung=datum",
    permissionCount: 1284,
    openItems: 123456,
  },
  { ...usual[1]!, name: "倉庫管理システム · 東京営業所", description: "在庫と出荷" },
  {
    ...usual[2]!,
    name: "X",
    description: null,
    access: [{ kind: "authenticated", id: null, name: "", avatarHash: null }],
    permissionCount: 1,
  },
  ...usual.slice(3),
];
/** The open Werkstatt beside the list: facts, who has access, who writes. */
const detail: AdminSpaceDetail = {
  id: usual[0]!.id,
  name: "Werkstatt",
  description: "Aufträge und Reparaturen der Werkstatt",
  color: "#0f766e",
  createdAt: "2025-10-02T08:00:00.000Z",
  openItems: 23,
  changes: 214,
  lastChangeAt: "2026-11-30T10:36:00.000Z",
  access: [
    { principal: person("Ada Renz"), permission: "admin" },
    { principal: person("Jonas Brandt"), permission: "write" },
    { principal: { kind: "group", id: crypto.randomUUID(), name: "Werkstatt-Team", avatarHash: null }, permission: "write" },
    { principal: person("Mira Lind"), permission: "read" },
  ],
  accessTotal: 4,
  writers: [
    { ...person("Ada Renz"), changes: 142, lastAt: "2026-11-30T10:36:00.000Z" },
    { ...person("Jonas Brandt"), changes: 51, lastAt: "2026-11-30T06:10:00.000Z" },
    { ...person("Mira Lind"), changes: 21, lastAt: "2026-11-25T12:00:00.000Z" },
  ],
};
const states: Record<string, (nav: AdminSpacesScreenProps["nav"]) => AdminSpacesScreenProps> = {
  usual: (nav) => base(nav, usual),
  open: (nav) => ({ ...base(nav, usual), detail }),
  nobody: (nav) => ({
    ...base(nav, usual),
    detail: {
      ...detail,
      id: usual[1]!.id,
      name: "Altes Lager",
      description: null,
      color: "#b45309",
      access: [],
      accessTotal: 0,
      writers: [],
      changes: 0,
      lastChangeAt: "2026-04-28T09:00:00.000Z",
    },
  }),
  worst: (nav) => ({ ...base(nav, worst), page: 3, pages: 14, summary: { total: 1384, orphaned: 213, active: 1001 } }),
  empty: (nav) => ({ ...base(nav, []), search: "Lagerhalle", summary: { total: 0, orphaned: 0, active: 0 } }),
};
function base(nav: AdminSpacesScreenProps["nav"], rows: AdminSpaceRow[]): AdminSpacesScreenProps {
  return {
    nav,
    rows,
    page: 1,
    pages: 1,
    search: "",
    summary: {
      total: rows.length,
      orphaned: rows.filter((row) => row.permissionCount === 0).length,
      active: rows.filter((row) => row.changes > 0).length,
    },
    dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
    now,
  };
}
type Env = { Variables: { runtime: { apps: unknown[] }; user: typeof admin } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, adminHref: "/admin/spaces", nav: { href: "/app/spaces", section: "primary" } }] });
    c.set("user", admin);
    await next();
  })
  .get(
    "/admin/spaces",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(AdminLayout, {
          c,
          ui: "v2",
          title: "Spaces",
          get children() {
            return createComponent(AdminSpacesScreen, states[c.req.query("state") ?? "usual"]!(adminNavigation(c)));
          },
        }),
    ),
  );

const uiDist = dirname(fileURLToPath(import.meta.resolve("@k2b/ui/fonts/plex.css")));
let browser: Browser;
let css: string;
let fonts: string;
beforeAll(async () => {
  const tailwind = (await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../cloud/", import.meta.url).pathname))).default;
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../../styles.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css = (await build.outputs[0]!.text()) + (await Bun.file(resolve(import.meta.dir, "../../styles/admin.port.css")).text());
  fonts =
    (await Bun.file(resolve(uiDist, "plex.css")).text()).replaceAll("./fonts/", "https://spaces.test/fonts/") +
    (await Bun.file(resolve(uiDist, "tabler.css")).text()).replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "https://spaces.test/$1");
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

for (const state of ["usual", "open", "nobody", "worst", "empty"] as const)
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(`the Spaces administration keeps the v2 rules at ${width} px (${state})`, async () => {
      const response = await server.request(`/admin/spaces?state=${state}`, { headers: { "accept-language": "de" } });
      expect(response.status).toBe(200);
      const phone = width < 600;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
      try {
        const page = await context.newPage();
        const errors = pageErrors(page);
        await page.route("https://spaces.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          // The server's picture only: its islands' code is not built here.
          if (path === "/admin/spaces")
            return route.fulfill({
              contentType: "text/html",
              body: await new HTMLRewriter()
                .on("script", { element: (element) => void element.remove() })
                .transform(response)
                .text(),
            });
          if (path === "/branding/logo")
            return route.fulfill({
              contentType: "image/svg+xml",
              body: Buffer.from(await Bun.file(resolve(import.meta.dir, "../../../../cloud/public/logo.svg")).arrayBuffer()),
            });
          if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
            return route.fulfill({ body: Buffer.from(await Bun.file(resolve(uiDist, `.${path}`)).arrayBuffer()) });
          return route.fulfill({ status: 404, body: "" });
        });
        await page.goto("https://spaces.test/admin/spaces");
        await page.addStyleTag({ content: css });
        await page.addStyleTag({ content: await Bun.file(resolve(import.meta.dir, "../../../../ui/src/v2/v2.css")).text() });
        await page.addStyleTag({ content: fonts });
        await settled(page);
        const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
        // the views stand in the head with their counts; the table never scrolls sideways
        // (on the phone an open Space is a page of its own, without the list's head)
        if (!phone || !state.match(/open|nobody/))
          await page
            .getByRole("link", { name: /Ohne Zugriff/ })
            .first()
            .waitFor({ state: "visible" });
        const sideways = await page
          .locator(".sp-admin")
          .first()
          .evaluate((element) => element.scrollWidth - element.clientWidth);
        expect(sideways).toBeLessThanOrEqual(0);
        if (state === "usual") {
          // nobody can reach "Altes Lager": the row says so in red words, not only a colour
          await page
            .getByRole("row", { name: /Altes Lager/ })
            .getByText("niemand")
            .filter({ visible: true })
            .first()
            .waitFor();
          // each row's deeds sit behind its menu, named for the Space, shown on hover and focus only
          const menu = page.getByRole("button", { name: "Aktionen für Werkstatt" });
          // (on the phone the deeds live in the open Space, a tap away)
          expect(await menu.filter({ visible: !phone }).count()).toBe(phone ? 0 : 1);
          if (!phone) {
            expect(await menu.evaluate((element) => getComputedStyle(element.closest(".sp-ad-act")!).opacity)).toBe("0");
            await page.getByRole("row", { name: /Werkstatt/ }).hover();
            await page.waitForFunction(() => getComputedStyle(document.querySelector(".sp-ad-row .sp-ad-act")!).opacity === "1");
          }
          // the three views with their counts; the row opens the Space beside the list
          await page
            .getByRole("link", { name: /Unverändert seit 30 Tagen/ })
            .first()
            .waitFor({ state: "visible" });
          expect(await page.getByRole("link", { name: "Werkstatt", exact: true }).getAttribute("href")).toBe("/admin/spaces?open=sp0000");
        }
        if (state === "empty") await page.getByText("Kein Space heißt wie „Lagerhalle“.").waitFor();
        if (state === "open") {
          // the open Space: its facts, who has access with the way to the permissions, who writes; × closes it
          await page.getByText("214 in 30 Tagen").waitFor();
          await page.getByRole("heading", { name: /Zugriff/ }).waitFor({ state: "visible" });
          await page.getByRole("heading", { name: /Wer schreibt/ }).waitFor({ state: "visible" });
          expect(await page.getByRole("link", { name: "Schließen" }).getAttribute("href")).toBe("/admin/spaces");
        }
        if (state === "nobody") await page.getByRole("alert").getByText("Niemand hat Zugriff").waitFor();
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `spaces-admin-${state}-light-${width}.png`) });
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
