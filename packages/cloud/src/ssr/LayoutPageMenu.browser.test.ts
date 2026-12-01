import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled } from "../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import type { RuntimeContext } from "./runtime";

// The approved phone frame of a Space (W3, v6): the page's menu "…" stands in the shell's phone bar beside the search,
// and the head lets its own "…" go, so the head's start keeps the room for its four views. On a wide screen the "…"
// stays in the head. The page is the real `Layout`'s server HTML with the global stylesheet, the first frame a person
// sees; `?menu=0` is the same page without a page menu.
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const { default: Layout } = await import("./Layout");
const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
const rail = await import("../services/rail-snapshot");
const settings = await import("../server/middleware/settings");
const help = await import("./help");
const consent = await import("./panel-consent");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const { Bar, List, Menu, Nav, Pane, Row, Tabs, Workspace } = await import("@k2b/ui/v2");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(help, "preloadLayoutHelp").mockResolvedValue(null),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

const groups = [{ items: [{ label: "Projekt Nord", icon: "folder", href: "/app/space", current: true }] }];
const menuItems = [
  { label: "Space bearbeiten", icon: "pencil", href: "/app/space/edit" },
  { label: "Archivieren", icon: "archive", onClick: () => undefined },
];

/** A Space on v2: its four views in the head, its "…" at the head's end, the items below. */
const page = (withMenu: boolean) => [
  createComponent(V2WorkspaceNavigation, {
    label: "Projekt Nord",
    groups,
    ...(withMenu ? { menu: { label: "Weitere Aktionen", items: menuItems } } : {}),
  }),
  createComponent(Workspace, {
    get sidebar() {
      return createComponent(Nav, { title: "Spaces", icon: "layout-kanban", groups });
    },
    get head() {
      return createComponent(Bar, {
        get start() {
          return createComponent(Tabs, {
            label: "Ansichten",
            items: [
              { label: "Liste", href: "/app/space", current: true },
              { label: "Board", href: "/app/space?view=board" },
              { label: "Kalender", href: "/app/space?view=calendar" },
              { label: "Zeitplan", href: "/app/space?view=timeline" },
            ],
          });
        },
        get end() {
          return createComponent(Menu, { label: "Weitere Aktionen", hosted: true, items: menuItems });
        },
      });
    },
    get children() {
      return createComponent(Pane, {
        label: "Liste",
        get children() {
          return createComponent(List, {
            label: "Aufgaben",
            get children() {
              return createComponent(Row, { lines: ["Angebot schreiben", "bis Freitag"], href: "/app/space/i/1" });
            },
          });
        },
      });
    },
  }),
];

const app = defineApp({
  id: "space",
  name: "Spaces",
  icon: "ti ti-layout-kanban",
  description: "Page menu fixture",
  baseUrl: "http://space:3000",
  routes: ["/app/space"],
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [{ ...app.meta, nav: { href: "/app/space", section: "primary" } }] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/space",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullPage: true,
          title: [{ title: "Start", href: "/" }, { title: "Spaces", href: "/app/space" }, { title: "Projekt Nord" }],
          get children() {
            return page(c.req.query("menu") !== "0");
          },
        }),
    ),
  );

let browser: Browser;
let css: string;
beforeAll(async () => {
  const build = await Bun.build({ entrypoints: [resolve(import.meta.dir, "../../../../styles.css")], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, "Could not compile the global stylesheet.");
  css = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  for (const spy of spies) spy.mockRestore();
});

/** The real page from Layout's server HTML with the global stylesheet. */
const open = async (width: number, query = ""): Promise<Page> => {
  const response = await server.request(`/app/space${query}`);
  expect(response.status).toBe(200);
  const phone = width < 768;
  const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone });
  await page.setContent(await response.text());
  await page.addStyleTag({ content: css });
  await settled(page);
  return page;
};

/** The names of the phone bar's buttons, left to right: the title menu by its words, the rest by their labels. */
const barButtons = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".layout-header button")]
      .filter((button) => button.getBoundingClientRect().width > 0)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      .map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
  );

/** The head's "…" while it is in sight, the width of the head's end, and whether all four views stand inside the bar. */
const head = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector('.layout-content-main [data-slot="head"] > .k2-bar')!;
    const menu = bar.querySelector<HTMLElement>(".k2-bar-end > [data-hosted]");
    const right = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    const tabs = [...bar.querySelectorAll<HTMLElement>(".k2-tabs > .k2-tab")];
    return {
      menu: menu ? menu.getClientRects().length > 0 : null,
      end: Math.round(bar.querySelector(".k2-bar-end")?.getBoundingClientRect().width ?? 0),
      views: tabs.filter((tab) => tab.getBoundingClientRect().right <= right + 0.5).length,
    };
  });

test("390 px: the page's menu stands in the phone bar beside the search, and the head lets its own go", async () => {
  const [withMenu, without] = [await open(390), await open(390, "?menu=0")];
  try {
    // the server names the button generally; the page's own name follows once the shell runs
    expect(await barButtons(withMenu)).toEqual(["Spaces, Menu", "Search", "More actions", "Open help", "Open apps"]);
    expect(await barButtons(without)).toEqual(["Spaces, Menu", "Search", "Open help", "Open apps"]);
    const [shown, kept] = [await head(withMenu), await head(without)];
    expect(shown.menu).toBe(false);
    expect(kept.menu).toBe(true);
    // the head's end gives its room to the start: all four views stand inside the bar
    expect(kept.end - shown.end).toBeGreaterThanOrEqual(36);
    expect(shown.views).toBe(4);
  } finally {
    await withMenu.close();
    await without.close();
  }
}, 30_000);

test("1440 px: the head keeps its menu, and no phone bar shows", async () => {
  const page = await open(1440);
  try {
    expect(await barButtons(page)).toEqual([]);
    expect((await head(page)).menu).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);
