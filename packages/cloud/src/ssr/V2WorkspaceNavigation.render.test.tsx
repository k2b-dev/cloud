import { afterAll, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import type { NavGroup } from "@k2b/ui/v2";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import type { RuntimeContext } from "./runtime";

// A v2 page that registers its sidebar with `V2WorkspaceNavigation`: the real `Layout` (ui "v2") marks its shell in
// the server's HTML, so the phone bar's title is the menu "Name ⌄" in the first render, and the menu's entries come
// with the page.
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const { default: Layout } = await import("./Layout");
const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
const rail = await import("../services/rail-snapshot");
const settings = await import("../server/middleware/settings");
const consent = await import("./panel-consent");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const { Nav, Pane, Text, Workspace } = await import("@k2b/ui/v2");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

const groups = [{ label: "Ordner", items: [{ label: "Eingang", icon: "inbox", href: "/app/folders?folder=in", current: true }] }];
/** Two entries named "Apps": the admin bar's own and a section of Outgoing mail, which names its area and its count. */
const sameNames: NavGroup[] = [
  {
    label: "Betrieb",
    items: [
      { label: "Apps", icon: "apps", href: "/admin/apps" },
      { label: "Ausgehende Mail", icon: "mail", href: "/admin/outgoing-mail" },
      {
        label: "Apps",
        spokenLabel: "Apps, Ausgehende Mail 2",
        icon: "apps",
        href: "/admin/outgoing-mail?sec=apps",
        nested: true,
        count: 2,
        current: true,
      },
    ],
  },
];
/** A base with `count` tables, as W4 measured Grids: one group, the table at `open` (from 0) open. */
const tables = (count: number, open = 0) => [
  {
    label: "Tabellen",
    items: Array.from({ length: count }, (_, index) => ({
      label: `Tabelle ${index + 1}`,
      icon: "table",
      href: `/app/folders/tables/t${String(index + 1).padStart(5, "0")}`,
      count: index % 7,
      ...(index === open ? { current: true } : {}),
    })),
  },
];
/** 60 tables and then a folder "Archiv" of 20 old ones, the 15th of them open: deep in a fold, beyond the 40. */
const folded = (): NavGroup[] => [
  {
    label: "Tabellen",
    items: [
      ...Array.from({ length: 60 }, (_, index) => ({
        label: `Tabelle ${index + 1}`,
        icon: "table",
        href: `/app/folders/tables/t${index + 1}`,
      })),
      {
        label: "Archiv",
        items: Array.from({ length: 20 }, (_, index) => ({
          label: `Alt ${index + 1}`,
          icon: "table",
          href: `/app/folders/tables/old${index + 1}`,
          ...(index === 14 ? { current: true } : {}),
        })),
      },
    ],
  },
];

const app = defineApp({
  id: "folders",
  name: "Ordner",
  icon: "ti ti-folder",
  description: "Phone menu fixture",
  baseUrl: "http://folders:3000",
  routes: ["/app/folders"],
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/folders", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/folders",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullPage: true,
          title: "Ordner",
          get children() {
            const registered = c.req.query("menu") !== "0";
            const entries = Number(c.req.query("entries") ?? 0);
            const shown =
              c.req.query("deep") === "1"
                ? folded()
                : c.req.query("same") === "1"
                  ? sameNames
                  : entries
                    ? tables(entries, Number(c.req.query("open") ?? 1) - 1)
                    : groups;
            return [
              registered && createComponent(V2WorkspaceNavigation, { label: "Ordner", groups: shown }),
              createComponent(Workspace, {
                get sidebar() {
                  return createComponent(Nav, { title: "Ordner", icon: "folder", groups: shown });
                },
                get children() {
                  return createComponent(Pane, {
                    label: "Liste",
                    get children() {
                      return createComponent(Text, { children: "Eingang" });
                    },
                  });
                },
              }),
            ];
          },
        }),
    ),
  );

const shellOf = (html: string) => /<div class="layout-shell-content[^"]*"[^>]*>/.exec(html)?.[0] ?? "";

test("a v2 page with V2WorkspaceNavigation marks its shell, so the phone title is the menu in the first render", async () => {
  const html = await (await server.request("/app/folders")).text();
  expect(shellOf(html)).toContain("data-workspace-navigation");
  const snapshot = /<script type="application\/json" data-cloud-workspace-navigation[^>]*>([^<]*)<\/script>/.exec(html)?.[1];
  expect(JSON.parse(snapshot ?? "null")).toEqual({
    label: "Ordner",
    items: [
      {
        id: "group:0",
        label: "Ordner",
        section: true,
        children: [{ id: "/app/folders?folder=in", label: "Eingang", icon: "ti ti-inbox", active: true, href: "/app/folders?folder=in" }],
      },
    ],
  });
});

test("an entry named like another carries its whole spoken name into the phone menu's first snapshot, with its count once", async () => {
  const html = await (await server.request("/app/folders?same=1")).text();
  const snapshot = /<script type="application\/json" data-cloud-workspace-navigation[^>]*>([^<]*)<\/script>/.exec(html)?.[1];
  const items = (
    JSON.parse(snapshot ?? "null") as {
      items: {
        children: { label: string; spokenLabel?: string; badge?: number; children?: { spokenLabel?: string; badge?: number }[] }[];
      }[];
    }
  ).items;
  const [apps, mail] = items[0]!.children;
  expect(apps).not.toHaveProperty("spokenLabel");
  expect(mail?.children?.[0]).toMatchObject({ spokenLabel: "Apps, Ausgehende Mail 2", badge: 2 });
});

test("without it the shell stays unmarked and the phone title stays the app's name", async () => {
  const html = await (await server.request("/app/folders?menu=0")).text();
  expect(shellOf(html)).not.toContain("data-workspace-navigation");
  expect(html).not.toContain("data-cloud-workspace-navigation");
});

// W4: a Grids base with 1000 tables. What the menu adds to the page is bounded, however many entries its Nav has; the
// Nav itself shows them, and the menu reads the rest once its island is alive. Measured 27.11.2026: 125,090 bytes
// before (a snapshot of every entry), 5,024 after (40 entries); the budget leaves room for longer labels and links.
const MENU_BYTES = 6 * 1024;
type Shown = { label: string; active?: boolean; defaultExpanded?: boolean; children?: Shown[] };
const snapshotOf = (html: string) =>
  JSON.parse(/<script type="application\/json" data-cloud-workspace-navigation[^>]*>([^<]*)<\/script>/.exec(html)?.[1] ?? "null") as {
    items: Shown[];
  };

test("with 1000 entries the page carries the first 40 and the way to the open one, for a menu before the island runs", async () => {
  const snapshot = snapshotOf(await (await server.request("/app/folders?entries=1000&open=500")).text());
  const labels = snapshot.items[0]?.children?.map((entry) => entry.label) ?? [];
  // the group's row counts as one of the 40
  expect(labels.slice(0, 39)).toEqual(Array.from({ length: 39 }, (_, index) => `Tabelle ${index + 1}`));
  expect(labels.slice(39)).toEqual(["Tabelle 500"]);
  expect(snapshot.items[0]?.children?.at(-1)?.active).toBe(true);
});
test("an open entry deep in a folder beyond the 40 keeps its way: the folder, open, with only that entry", async () => {
  const snapshot = snapshotOf(await (await server.request("/app/folders?deep=1")).text());
  const rows = snapshot.items[0]?.children ?? [];
  expect(rows.slice(0, 39).map((row) => row.label)).toEqual(Array.from({ length: 39 }, (_, index) => `Tabelle ${index + 1}`));
  const folder = rows.slice(39);
  expect(folder.map((row) => [row.label, row.defaultExpanded])).toEqual([["Archiv", true]]);
  expect(folder[0]?.children?.map((row) => [row.label, row.active])).toEqual([["Alt 15", true]]);
});
test("with 1000 entries the menu adds a bounded payload to the page, not one copy of every entry", async () => {
  const page = async (query: string) => (await (await server.request(`/app/folders?${query}`)).text()).length;
  const added = (await page("entries=1000")) - (await page("entries=1000&menu=0"));
  console.log(`V2WorkspaceNavigation with 1000 entries adds ${added} bytes`);
  expect(added).toBeLessThanOrEqual(MENU_BYTES);
});
