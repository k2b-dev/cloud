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

// On a signed-in phone an open v2 detail's way back (the part `Back`) takes the title's place in the phone bar:
// "‹ Posteingang", then search and the app menu, which stay usable. Only the shell's stylesheet does it. The
// page is the real `Layout`'s server HTML (as in `Layout.unchanged`), so the test sees every element Layout puts
// between the bar and the content; a hand-built page missed the page trail's script once.
registerSsrTestPlugin({ dev: true, rootDir: resolve(import.meta.dir, "../.."), componentRoots: [] });

const { defineApp } = await import("../_internal/define-app");
const { person } = await import("../_internal/define-app.test-fixture");
const { default: Layout } = await import("./Layout");
const { default: V2WorkspaceNavigation } = await import("./V2WorkspaceNavigation");
const rail = await import("../services/rail-snapshot");
const settings = await import("../server/middleware/settings");
const consent = await import("./panel-consent");
const { defaultRailPreferences } = await import("../contracts/rail-preferences");
const { Bar, Button, Canvas, Menu, Pane, RecordHead, Text, Workspace } = await import("@k2b/ui/v2");
const { default: CodeProject } = await import("./code-page/v2/CodeProject");
const { codePageFixture } = await import("./code-page/code-page.fixture");
const spies = [
  spyOn(rail, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
  spyOn(settings, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
  spyOn(consent, "preloadPanelConsent").mockResolvedValue(undefined),
];

/**
 * A record whose head scrolls away (`Pane headScrolls`), as a detail beside its list: on the phone its way back carries
 * the head's deeds at its end; one deed is for a wide screen only (`wideOnly`).
 */
const record = () =>
  createComponent(RecordHead, {
    name: "Angebot Eichenplatten",
    facts: [{ label: "Stand", value: "offen" }],
    get actions() {
      return [
        createComponent(Button, { icon: "archive", wideOnly: true, children: "Archivieren" }),
        createComponent(Button, { icon: "printer", children: "Laufzettel" }),
        createComponent(Menu, { label: "Weitere Aktionen", items: [{ label: "Löschen", icon: "trash" }] }),
      ];
    },
  });

/**
 * One Code as Gustav hosts it: a pane whose content brings the page's head (`ownHead`, the shared Code page), with the
 * way back to the list of Code on the phone.
 */
const codePage = () =>
  createComponent(Workspace, {
    get children() {
      return createComponent(Pane, {
        label: "Wochenbericht Vertrieb",
        back: { label: "Code", href: "/app/phone?code=list" },
        ownHead: true,
        get children() {
          return createComponent(Canvas, {
            label: "Wochenbericht Vertrieb",
            height: "fill",
            get children() {
              return createComponent(CodeProject, { data: codePageFixture("long") });
            },
          });
        },
      });
    },
  });

/** A Space's open task: a detail whose content brings the head, with the task's own "…" at the way back's end. */
const task = () =>
  createComponent(Workspace, {
    get children() {
      return createComponent(Pane, {
        detail: true,
        ownHead: true,
        label: "Angebot schreiben",
        back: { label: "Projekt Nord", href: "/app/phone" },
        get backActions() {
          return createComponent(Menu, { label: "Aktionen der Aufgabe", items: [{ label: "Löschen", icon: "trash" }] });
        },
        get children() {
          return createComponent(Text, { children: "Angebot schreiben" });
        },
      });
    },
  });

/** Mail's mailbox on v2: the list and, when `open`, a conversation with its way back to the list named `list`. */
const workspace = (open: boolean, list: string, scrolls = false) =>
  createComponent(Workspace, {
    get head() {
      return createComponent(Bar, { start: "Alle · Handlungsbedarf" });
    },
    get children() {
      return createComponent(Pane.Split, {
        get children() {
          return [
            createComponent(Pane, {
              label: "Liste",
              get children() {
                return createComponent(Text, { children: "Holzwerk Brandt" });
              },
            }),
            open &&
              createComponent(Pane, {
                detail: true,
                headScrolls: scrolls,
                label: "Nachricht",
                back: { label: list, href: "/app/phone" },
                get head() {
                  return scrolls ? record() : createComponent(Bar, { start: "Angebot Eichenplatten" });
                },
                get children() {
                  return createComponent(Text, { children: "Guten Tag Frau Solberg" });
                },
              }),
          ];
        },
      });
    },
  });

const app = defineApp({
  id: "phone",
  name: "Mail",
  icon: "ti ti-mail",
  description: "Phone bar fixture",
  baseUrl: "http://phone:3000",
  routes: ["/app/phone"],
});
/** An app with a panel of its own, so the bar carries the panel's button too. */
const panelApp = defineApp({
  id: "helper",
  name: "Assistant",
  icon: "ti ti-sparkles",
  description: "Panel fixture",
  baseUrl: "http://helper:3000",
  routes: ["/app/helper"],
  panel: { href: "/app/helper/panel?base=1", label: "Assistant", icon: "ti ti-sparkles" },
});
type Env = { Variables: { runtime: RuntimeContext; user: User | undefined } };
const server = new Hono<Env>()
  .use(async (c, next) => {
    const own = { ...app.meta, nav: { href: "/app/phone", section: "primary" as const } };
    c.set("runtime", { apps: c.req.query("menu") === "1" ? [own, panelApp.meta] : [own] });
    c.set("user", person);
    await next();
  })
  .get(
    "/app/phone",
    ...app.ssr<Env>(
      (c) => () =>
        createComponent(Layout, {
          c,
          ui: "v2",
          fullPage: true,
          // Mail's title has no page above it; `up` gives the page one, so the shell's row of the way up exists.
          title:
            c.req.query("trail") === "up"
              ? [{ title: "Projekte", href: "/app/phone/projects" }, { title: "Posteingang" }]
              : [{ title: "Start", href: "/" }, { title: "Mail", href: "/app/phone" }, { title: "Kontakt" }],
          get children() {
            if (c.req.query("code") === "1") return codePage();
            const page =
              c.req.query("task") === "1"
                ? task()
                : workspace(c.req.query("open") === "1", c.req.query("list") ?? "Posteingang", c.req.query("record") === "1");
            // a page that hands its menu to the shell, as a Space does
            if (c.req.query("menu") !== "1") return page;
            const menu = { label: "Weitere Aktionen", items: [{ label: "Bearbeiten", icon: "pencil", href: "/app/phone/edit" }] };
            return [createComponent(V2WorkspaceNavigation, { label: "Posteingang", groups: [], menu }), page];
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

type Shell = {
  open?: boolean;
  list?: string;
  trail?: "up";
  banner?: boolean;
  width?: number;
  record?: boolean;
  code?: boolean;
  task?: boolean;
  /** The page hands its own menu to the bar, beside an app with a panel: the bar at its fullest. */
  menu?: boolean;
};

/** The real page from Layout's server HTML with the global stylesheet; `banner` adds one below the bar, as Layout's warnings stand. */
const open = async (shell: Shell): Promise<Page> => {
  const { open = true, list, trail, banner = false, width = 390, record = false, code = false, task = false, menu = false } = shell;
  const query = new URLSearchParams({
    open: open ? "1" : "0",
    ...(list ? { list } : {}),
    ...(trail ? { trail } : {}),
    ...(record ? { record: "1" } : {}),
    ...(code ? { code: "1" } : {}),
    ...(task ? { task: "1" } : {}),
    ...(menu ? { menu: "1" } : {}),
  });
  const response = await server.request(`/app/phone?${query}`);
  expect(response.status).toBe(200);
  let html = await response.text();
  // one bar of the shell (a record's head draws a header of its own)
  expect(html.match(/<header[^>]*class="[^"]*\blayout-header\b/g)?.length).toBe(1);
  if (banner) html = html.replace("</header>", '</header><div role="status">Neue Version verfügbar</div>');
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  await page.setContent(html);
  await page.addStyleTag({ content: css });
  await settled(page);
  return page;
};

/**
 * What a person sees in the phone bar's row, left to right: each control's name and left edge, whether a tap on its
 * middle reaches it, and whether it runs into the next one (a text's width depends on the engine's font).
 */
const barRow = (page: Page) =>
  page.evaluate(() => {
    const name = (element: Element) => element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "";
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    const inRow = Array.from(document.querySelectorAll("a[href], button"))
      .filter((element) => visible(element) && element.getBoundingClientRect().bottom <= 46.5)
      .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    return inRow.map((element, index) => {
      const box = element.getBoundingClientRect();
      const tapped = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest("a[href], button");
      const next = inRow[index + 1]?.getBoundingClientRect();
      return [
        `${name(element)} at ${Math.round(box.left)}`,
        tapped === element ? "" : ` (a tap reaches ${tapped ? name(tapped) : "nothing"})`,
        next && box.right > next.left ? " (runs into the next)" : "",
      ].join("");
    });
  });

/** The names the keyboard reaches with Tab, from the start of the page. */
const tabOrder = async (page: Page, steps: number) => {
  const names: string[] = [];
  for (let step = 0; step < steps; step += 1) {
    await page.keyboard.press("Tab");
    names.push(
      await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? ""),
    );
  }
  return names;
};

/** Where the card (the page's content) begins: below the bar, or at the top when the way back shares the bar's row. */
const cardTop = (page: Page) => page.evaluate(() => document.querySelector(".layout-content-main")!.getBoundingClientRect().top);

/** How far the way back's name may reach (its padding keeps the bar's controls free) and where those controls begin. */
const backRoom = (page: Page) =>
  page.evaluate(() => {
    const back = document.querySelector('[data-k2-part="Back"]')!;
    const end = back.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(back).paddingRight);
    const controls = Math.min(
      ...Array.from(document.querySelectorAll(".layout-header button"), (button) => button.getBoundingClientRect()).flatMap((box) =>
        box.width > 0 ? [box.left] : [],
      ),
    );
    return { nameEndsBeforeControls: end <= controls };
  });

// `Back` ends a long name in "…" within its bar (#4088), so the name stops before the bar's controls.
test("a long list name ends before the bar's controls", async () => {
  const page = await open({ list: "Suchergebnisse für Eichenplatten aus dem Lager Nord" });
  try {
    expect(await barRow(page)).toEqual(["Suchergebnisse für Eichenplatten aus dem Lager Nord at 8", "Search at 314", "Open apps at 350"]);
  } finally {
    await page.close();
  }
}, 30_000);

test("without an open detail the phone bar keeps its title and the card starts below it", async () => {
  const page = await open({ open: false });
  try {
    expect(await page.locator(".layout-header-title").isVisible()).toBe(true);
    expect(await cardTop(page)).toBe(46);
    expect(await page.getByText("Alle · Handlungsbedarf").isVisible()).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

test("a banner between the bar and the content keeps the bar whole and the way back in its own row", async () => {
  const page = await open({ banner: true });
  try {
    expect(await page.locator(".layout-header-title").isVisible()).toBe(true);
    const banner = await page.getByRole("status").filter({ hasText: "Neue Version" }).boundingBox();
    expect(banner?.y).toBe(46);
    const back = await page.getByRole("link", { name: "Posteingang" }).boundingBox();
    expect(back?.y).toBeGreaterThan(46 + (banner?.height ?? 0));
  } finally {
    await page.close();
  }
}, 30_000);

// A v2 workspace brings its own head and way back, as a v1 workspace does: the shell's row of the way up gives way,
// so the page has one way back, not two.
test("a v2 page with a page above it shows no second row of the way up", async () => {
  for (const open_ of [false, true]) {
    const page = await open({ open: open_, trail: "up" });
    try {
      expect(await page.locator(".layout-page-head").isVisible()).toBe(false);
    } finally {
      await page.close();
    }
  }
}, 30_000);

// The page above, from the title array by the trail's one rule, is the phone bar's way up: "‹ Projekte" in the title's
// place, a trail link (its runtime returns to the page as this tab left it); the title and its menu step back.
test("a v2 page with a page above it names that page as its way up in the phone bar", async () => {
  const page = await open({ open: false, trail: "up" });
  try {
    expect(await barRow(page)).toEqual(["Back to Projekte at 8", "Search at 314", "Open apps at 350"]);
    const up = page.getByRole("link", { name: "Back to Projekte" });
    expect(await up.getAttribute("href")).toBe("/app/phone/projects");
    expect(await up.getAttribute("data-k2b-page-trail-link")).toBe("");
    expect(await up.innerText()).toBe("Projekte");
    await page.locator(".layout-header-title").waitFor({ state: "hidden" });
    expect(await cardTop(page)).toBe(46);
    expect(await tabOrder(page, 3)).toEqual(["Back to Projekte", "Search", "Open apps"]);
  } finally {
    await page.close();
  }
}, 30_000);

test("an open detail's way back stands in the bar instead of the page's way up", async () => {
  const page = await open({ trail: "up" });
  try {
    expect(await barRow(page)).toEqual(["Posteingang at 8", "Search at 314", "Open apps at 350"]);
    await page.getByRole("link", { name: "Back to Projekte" }).waitFor({ state: "hidden" });
  } finally {
    await page.close();
  }
}, 30_000);

test("a page without a page above it keeps the app's name; from 768 px the way up is hidden with the bar", async () => {
  const plain = await open({ open: false });
  try {
    expect(await plain.locator(".layout-header-up").count()).toBe(0);
  } finally {
    await plain.close();
  }
  const wide = await open({ open: false, trail: "up", width: 1024 });
  try {
    await wide.getByRole("link", { name: "Back to Projekte" }).waitFor({ state: "hidden" });
  } finally {
    await wide.close();
  }
}, 30_000);

test("from 768 px the way back stays hidden and nothing of the phone bar applies", async () => {
  const page = await open({ width: 1024 });
  try {
    expect(await page.getByRole("link", { name: "Posteingang" }).isVisible()).toBe(false);
    expect(await page.locator(".layout-header").isVisible()).toBe(false);
  } finally {
    await page.close();
  }
}, 30_000);

test("an open detail's way back takes the title's place in the phone bar; search and apps stay usable", async () => {
  const page = await open({});
  try {
    // One row: the way back where the title was, then the bar's controls, each reached by a tap on it.
    expect(await barRow(page)).toEqual(["Posteingang at 8", "Search at 314", "Open apps at 350"]);
    expect(await backRoom(page)).toEqual({ nameEndsBeforeControls: true });
    expect(await cardTop(page)).toBe(0);
    expect(await page.locator(".layout-header-title").isVisible()).toBe(false);
    // The only way back, named by the list it leads to; the workspace head (the views) gives way (#4085).
    expect(await page.getByRole("link", { name: "Posteingang" }).count()).toBe(1);
    expect(await page.getByText("Alle · Handlungsbedarf").isVisible()).toBe(false);
    // The keyboard meets the bar's controls first and then the way back, the first stop of the content.
    expect(await tabOrder(page, 3)).toEqual(["Search", "Open apps", "Posteingang"]);
  } finally {
    await page.close();
  }
}, 30_000);
test("a v2 list page shows the app's name, search and the app menu in the phone bar", async () => {
  const page = await open({ open: false });
  try {
    const title = await page.locator(".layout-header-title").boundingBox();
    expect(await page.locator(".layout-header-title").textContent()).toBe("Mail");
    expect(title && title.y + title.height <= 46).toBe(true);
    expect(await barRow(page)).toEqual(["Search at 314", "Open apps at 350"]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a record whose head scrolls away keeps its way back, with the head's deeds at its end before the bar's controls", async () => {
  const page = await open({ record: true });
  try {
    // alive, the page's watcher keeps those deeds within reach (pane-head-scroll.ts); this page runs no script
    await page.evaluate(() => {
      for (const line of document.querySelectorAll<HTMLElement>(".k2-ohead-line")) line.inert = false;
    });
    // one row: the way back, the deeds as symbols (not the one that drops away), then the bar's controls, each
    // reached by a tap on it and none running into the next
    expect(await barRow(page)).toEqual([
      "Posteingang at 8",
      "Laufzettel at 192",
      "Weitere Aktionen at 234",
      "Search at 314",
      "Open apps at 350",
    ]);
    const room = await page.evaluate(() => {
      const back = document.querySelector('[data-k2-part="Back"]')!;
      const deeds = Array.from(document.querySelectorAll(".k2-ohead-line-end .k2-btn"), (deed) => deed.getBoundingClientRect()).filter(
        (box) => box.width > 0,
      );
      const end = back.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(back).paddingRight);
      const row = back.getBoundingClientRect();
      return {
        nameEndsBeforeDeeds: end <= Math.min(...deeds.map((box) => box.left)),
        deedsInRow: deeds.every((box) => box.top >= row.top && box.bottom <= row.bottom),
      };
    });
    expect(room).toEqual({ nameEndsBeforeDeeds: true, deedsInRow: true });
    if (process.env.CLOUD_SHELL_SHOTS) await page.screenshot({ path: resolve(process.env.CLOUD_SHELL_SHOTS, "record-390.png") });
  } finally {
    await page.close();
  }
}, 30_000);

// With the page's own menu the bar carries four buttons: the record's deeds step aside for all of them (a Space's open
// task, whose "…" ran under the search).
test("a record's deeds end before a bar with search, page menu, panel and apps", async () => {
  const page = await open({ record: true, menu: true });
  try {
    await page.evaluate(() => {
      for (const line of document.querySelectorAll<HTMLElement>(".k2-ohead-line")) line.inert = false;
    });
    const row = await barRow(page);
    expect(row).toHaveLength(7);
    expect(row.slice(0, 4)).toEqual(["Posteingang at 8", "Laufzettel at 156", "Weitere Aktionen at 198", "Search at 242"]);
    expect(row.filter((control) => control.includes("("))).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// The page's menu belongs to the page the task covers; two "…" side by side said nothing about which is which.
test("an open task's own menu is the only one in the phone bar, and nothing moves for it", async () => {
  const page = await open({ task: true, menu: true });
  try {
    const row = await barRow(page);
    expect(row.map((control) => control.replace(/ at \d+/, "")).slice(0, 3)).toEqual(["Projekt Nord", "Aktionen der Aufgabe", "Search"]);
    expect(row).toHaveLength(5);
    expect(row.filter((control) => control.includes("("))).toEqual([]);
  } finally {
    await page.close();
  }
  // without the task the page keeps its menu
  const list = await open({ open: false, menu: true });
  try {
    // the bar's own name for it, until the page's script brings the menu's
    expect((await barRow(list)).map((control) => control.replace(/ at \d+/, ""))).toContain("More actions");
  } finally {
    await list.close();
  }
}, 30_000);

// Gustav's Code page (mockup code-ueberall v4): the pane's content brings the head, so the shell's bar is the only bar
// above it: "‹ Code" where the title was, then search and apps; the Code's name stands once, in the page's head.
test("a page whose pane brings its own head puts its way back into the phone bar: one bar, the head right below", async () => {
  const page = await open({ code: true });
  try {
    await page.locator(".layout-header-title").waitFor({ state: "hidden" });
    expect(await barRow(page)).toEqual(["Code at 8", "Search at 314", "Open apps at 350"]);
    expect(await cardTop(page)).toBe(0);
    expect(await page.getByRole("link", { name: "Code", exact: true }).count()).toBe(1);
    // The page's head starts right below the bar's row: no second row between them.
    const back = await page.locator('[data-k2-part="Back"]').boundingBox();
    const head = await page.locator(".cp-head").boundingBox();
    expect(head?.y).toBe((back?.y ?? 0) + (back?.height ?? 0));
    expect(await page.getByRole("heading", { level: 1 }).count()).toBe(1);
    if (process.env.CLOUD_SHELL_SHOTS) await page.screenshot({ path: resolve(process.env.CLOUD_SHELL_SHOTS, "code-390.png") });
  } finally {
    await page.close();
  }
}, 30_000);
