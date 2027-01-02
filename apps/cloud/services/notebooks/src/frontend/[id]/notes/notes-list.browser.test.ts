import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { iconFontFile, iconSheet } from "../../../../../../../../packages/ui/test/icon-font";
import type { PageListEntry } from "../../../service/page-list";
import { measureSidebarGutter, SIDEBAR_GUTTER } from "../_components/sidebar/sidebar-gutter.test-fixture";
import { filterNotes, sampleNotes, tagsOf } from "./notes-list.fixture";
import { notesQuery, parseNotesAddress } from "./query";

// The notes list in a real browser: a tag filter and the search write the address and the list follows it, favorites
// are a tab, a reader stays in Book, the phone shows the worst case without sideways scrolling, and 1,200 notes keep
// a small window of rows. The test stands in for the server: the page renders the sample for its address.
const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const shots = process.env.CLOUD_NOTEBOOKS_NOTES_SHOTS ?? process.env.NOTEBOOKS_V2_SHOTS;
const PATH = "/app/notebooks/Lager1/notes";

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "notes-list.browser-harness.tsx")],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-notes-list-test",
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
  if (!build.success) throw new AggregateError(build.logs, "Notes list harness build failed");
  return build.outputs[0]!.text();
};

const buildCss = async (entry: string): Promise<string> => {
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../packages/cloud")}/`))
  ).default;
  const build = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
  if (!build.success) throw new AggregateError(build.logs, `Could not compile ${entry}`);
  return build.outputs[0]!.text();
};

let browser: Browser;
let css: string;
let harness: string;
beforeAll(async () => {
  harness = await buildHarness();
  // the sidebar body is still v1 (k2b-ui gap: Nav tree), so the page loads Cloud's and the app's stylesheets beside v2
  const [globalCss, appCss] = await Promise.all([
    buildCss(resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css")),
    buildCss(resolve(import.meta.dir, "../../../styles/app.css")),
  ]);
  const v2Css = readFileSync(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css")), "utf8");
  css = ["@layer properties, theme, base, components, utilities;", globalCss, appCss, v2Css].join("\n");
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type View = { width: number; height: number; touch: boolean };
const wide: View = { width: 1440, height: 900, touch: false };
const phone: View = { width: 390, height: 844, touch: true };

// `hostSearch` marks the v2 scope as the Cloud shell does on a signed-in page: its phone bar then owns the head's search.
const page = (sample: string, permission: string, hostSearch = false) =>
  `<!doctype html><html lang="de" class="light" data-sample="${sample}" data-permission="${permission}"><head><meta charset="utf-8">` +
  `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${origin}/tabler-icons.css">` +
  `<style>${css}</style><style>html,body{height:100%;margin:0}#root{position:fixed;inset:0;display:flex}</style></head>` +
  `<body class="k2b-ui"><main class="k2-ui" id="root"${hostSearch ? " data-k2-host-search" : " data-k2-host-navigation"}></main><script src="/harness.js"></script></body></html>`;

const open = async (
  view: View,
  address: string,
  options: { sample?: string; permission?: "read" | "write"; hostSearch?: boolean } = {},
) => {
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
  const pages: string[] = [];
  await tab.route(`${origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === PATH) {
      pages.push(url.search);
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: page(options.sample ?? "normal", options.permission ?? "write", options.hostSearch),
      });
    }
    // the sidebar's filtered list (its quick filters); the guard below only needs the chips to answer
    if (/^\/api\/notebooks\/[^/]+\/tree\/list$/.test(url.pathname)) return route.fulfill({ json: { total: 0, offset: 0, items: [] } });
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
    if (url.pathname.startsWith("/icon-font/")) return route.fulfill({ path: iconFontFile(url.pathname) });
    return route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  await tab.goto(`${origin}${address}`);
  // the list (or its empty state) stands; its size, not a wall-clock time, is what a large notebook must keep small
  await tab.locator('.nb-notes, [data-k2-part="Empty"]').first().waitFor({ state: "attached" });
  await tab.evaluate(() => document.fonts.ready);
  await settled(tab);
  return { context, tab, errors, pages };
};

const titles = (tab: Page) => tab.locator(".nb-notes .nb-tbl .nb-t").allTextContents();
const shoot = async (tab: Page, name: string) => {
  if (shots) await tab.screenshot({ path: join(shots, `notebooks-notes-v2-${name}.png`) });
};
declare global {
  interface Window {
    axe?: {
      run: (
        context: unknown,
        options: unknown,
      ) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }>;
    };
  }
}
const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", `${ui}/`), "utf8");
/** What axe finds against WCAG 2.2 AA on the page, one line per rule. */
const axeViolations = async (tab: Page) => {
  await tab.addScriptTag({ content: axeSource });
  return tab.evaluate(async () => {
    const result = await window.axe!.run(document, {
      resultTypes: ["violations"],
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      // the harness page has no title of its own; the app's Layout gives every page one
      rules: { "document-title": { enabled: false } },
    });
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`);
  });
};
const expectOutlineClean = async (tab: Page) => {
  await tab.mouse.move(0, 0);
  const outline = await describeV2Page(tab, "#root");
  expect(outline.includes("Problems (") ? outline : "").toBe("");
};

describe("the notes list on v2", () => {
  for (const width of [1024, 1180]) {
    test(`${width}: the title, tags, author, date and actions stay inside a narrow table`, async () => {
      const { context, tab, errors } = await open({ ...wide, width }, PATH, { sample: "worst" });
      try {
        const rows = tab.locator(".nb-notes tr.nb-row:visible");
        await rows.first().waitFor();
        await settled(tab);
        const overflow = await rows.evaluateAll((items) =>
          items.flatMap((row) =>
            Array.from(row.querySelectorAll("td"))
              .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
              .map((cell) => cell.cellIndex),
          ),
        );
        expect(overflow).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test("a search keeps the active tag across reload and clears only its words", async () => {
    const { context, tab, errors } = await open(wide, PATH + "?tag=logistik");
    try {
      const search = tab.locator('.k2-fbar input[type="search"]');
      await search.fill("Messe");
      await search.press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("q") === "Messe");
      expect(new URL(tab.url()).searchParams.get("tag")).toBe("logistik");
      await tab.reload();
      await tab.locator('.nb-notes, [data-k2-part="Empty"]').first().waitFor({ state: "attached" });
      await settled(tab);
      await search.waitFor();
      expect(await search.inputValue()).toBe("Messe");
      await search.press("Escape");
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      expect(new URL(tab.url()).searchParams.get("tag")).toBe("logistik");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a tag filter writes the address, the list follows it, and a reload shows the same notes", async () => {
    const { context, tab, errors, pages } = await open(wide, PATH);
    try {
      expect(await titles(tab)).toHaveLength(10);
      await expectOutlineClean(tab);
      await shoot(tab, "light-1440");
      // no figures above the list: only the current tab counts the rows
      expect(await tab.locator('[data-k2-part="Cells"]').count()).toBe(0);
      expect(await tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count').textContent()).toBe("10");
      await tab.getByRole("button", { name: "Filter", exact: true }).click();
      await tab.getByRole("menuitem", { name: /Tag/ }).click();
      await tab.getByRole("option", { name: /#logistik/ }).click();
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("tag") === "logistik");
      await tab.waitForFunction(() => document.querySelectorAll(".nb-notes .nb-tbl tr.nb-row").length === 2);
      expect(await titles(tab)).toEqual(["Tourenplanung KW 48", "Retouren Oktober"]);
      // the active tab follows the confirmed result
      expect(await tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count').textContent()).toBe("2");
      await tab.reload();
      await settled(tab);
      expect(await titles(tab)).toEqual(["Tourenplanung KW 48", "Retouren Oktober"]);
      expect(pages.at(-1)).toBe("?tag=logistik");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the local search shows the query alongside filters and leaves notebook navigation available", async () => {
    const { context, tab, errors } = await open(wide, `${PATH}?q=${encodeURIComponent("Stand 4B")}`);
    try {
      const head = tab.locator('[data-k2-workspace] [data-k2-part="Bar"]').first();
      expect(await tab.locator('[data-k2-part="FilterBar"]').getByRole("searchbox").inputValue()).toBe("Stand 4B");
      expect(await head.getByRole("button", { name: "Neue Notiz" }).count()).toBe(0);
      const side = tab.locator(".notebook-sidebar-head");
      const search = side.getByRole("button", { name: "Notizen durchsuchen" });
      const create = side.getByRole("button", { name: "Neue Notiz", exact: true });
      const [searchBox, createBox] = [await search.boundingBox(), await create.boundingBox()];
      expect(Math.abs(searchBox!.y + searchBox!.height / 2 - createBox!.y - createBox!.height / 2)).toBeLessThanOrEqual(1);
      expect(searchBox!.x).toBeLessThan(createBox!.x);
      await tab.waitForFunction(() => document.querySelectorAll(".nb-notes .nb-tbl tr.nb-row").length === 1);
      expect(await titles(tab)).toEqual(["Messe Leipzig"]);
      await tab.getByRole("link", { name: "Favoriten" }).click();
      await tab.waitForFunction(() => new URL(location.href).searchParams.get("view") === "favorites");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [phone, wide]) {
    test(`${view.width}: empty favorites explain how to add notes and All notes keeps Book mode`, async () => {
      const { context, tab, errors } = await open(view, `${PATH}?favorite=yes&view=favorites&mode=book`, { sample: "empty" });
      try {
        const empty = tab.locator('[data-k2-part="Empty"]');
        const all = tab.locator('[data-k2-part="Tabs"]').getByRole("link", { name: "Alle Notizen" });
        await expectOutlineClean(tab);
        expect(await empty.getByRole("heading").count()).toBe(0);
        expect(await empty.locator(".k2-state-text").textContent()).toBe("Füge Favoriten über das Menü einer Notiz hinzu.");
        expect(await empty.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe("folder");
        await shoot(tab, `favorites-none-${view.width}`);
        await all.press("Enter");
        await tab.waitForURL((url) => !url.searchParams.has("view"));
        expect(new URL(tab.url()).search).toBe("?mode=book");
        expect(await empty.locator(".k2-state-text").textContent()).toBe("Hier kannst du die erste Notiz schreiben.");
        await shoot(tab, `none-${view.width}`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("empty favorites with a search offer to reset the filters in Book", async () => {
    const { context, tab, errors } = await open(wide, `${PATH}?favorite=yes&view=favorites&mode=book&q=missing`);
    try {
      const empty = tab.locator('[data-k2-part="Empty"]');
      expect(await empty.locator(".k2-state-text").textContent()).toBe(
        "Keine Notiz passt zu diesen Filtern. Du kannst die Filter zurücksetzen.",
      );
      await empty.getByRole("link", { name: "die Filter zurücksetzen" }).click();
      await tab.locator(".nb-notes").waitFor();
      expect(new URL(tab.url()).search).toBe("?mode=book");
      expect(await titles(tab)).toHaveLength(10);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader in Book opens notes in Book and cannot create one", async () => {
    const { context, tab, errors } = await open(wide, `${PATH}?mode=book`, { permission: "read" });
    try {
      const first = tab.locator(".nb-notes .nb-tbl .nb-t").first();
      expect(await first.getAttribute("href")).toMatch(/\/app\/notebooks\/Lager1\/notes\/N\d{5}\?mode=book$/);
      expect(await tab.getByRole("button", { name: "Neue Notiz" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the sidebar's switcher, views and rows start on the v2 gutter, and nothing touches its edge", async () => {
    const { context, tab, errors } = await open(wide, PATH);
    try {
      const { starts, touching } = await measureSidebarGutter(tab);
      expect(touching).toEqual([]);
      // one start for the whole sidebar: the top block on the rows' edge
      expect(starts.map(({ name, left }) => [name, left])).toEqual([
        ["switcher", SIDEBAR_GUTTER],
        ["first row", SIDEBAR_GUTTER],
        ["foot row", SIDEBAR_GUTTER],
      ]);
      // the views lead the nav, All notes current on this page, each in one row of the same height
      const views = await tab.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-ws-side .notebook-sidebar-views .k2b-app-workspace__sidebar-item")].map((row) => ({
          label: row.querySelector(".k2b-app-workspace__sidebar-item-label-text")?.textContent,
          current: row.getAttribute("aria-current"),
          top: Math.round(row.getBoundingClientRect().top),
          height: Math.round(row.getBoundingClientRect().height),
        })),
      );
      expect(views.map((row) => row.label)).toEqual(["Alle Notizen", "Tags", "Verknüpfungen", "Anhänge"]);
      expect(views.filter((row) => row.current).map((row) => row.label)).toEqual(["Alle Notizen"]);
      expect(new Set(views.map((row) => row.height)).size).toBe(1);
      // one even step from row to row: the tag menu beside its row takes no place among them
      expect(new Set(views.slice(1).map((row, index) => row.top - views[index]!.top)).size).toBe(1);
      const right = Object.fromEntries(starts.map(({ name, right }) => [name, right]));
      expect([right["first row"], right["foot row"]]).toEqual([SIDEBAR_GUTTER, SIDEBAR_GUTTER]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("by title the rows need no groups, and the active tab keeps the count", async () => {
    const { context, tab, errors } = await open(wide, `${PATH}?sort=title.asc`);
    try {
      expect(await titles(tab)).toHaveLength(10);
      expect(await tab.locator(".nb-notes .nb-tbl tr.nb-grp").count()).toBe(0);
      expect(await tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count').textContent()).toBe("10");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("choosing a long tag in the sidebar keeps it on its one row; no view row moves or changes its size", async () => {
    const { context, tab, errors } = await open(wide, PATH, { sample: "worst" });
    try {
      const fixed = () =>
        tab.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".k2-ws-side .notebook-sidebar-views .k2b-app-workspace__sidebar-item")].map((row) => {
            const box = row.getBoundingClientRect();
            return [Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)];
          }),
        );
      const before = await fixed();
      expect(before).toHaveLength(4);
      await tab.locator(".k2-ws-side .notebook-sidebar-views").getByRole("button", { name: "Tags" }).click();
      await tab.getByRole("menuitemradio", { name: /sehr-langer-tag-name-ohne-ende/ }).click();
      await tab
        .locator(".k2-ws-side .notebook-sidebar-views")
        .getByRole("button", { name: "Tags: sehr-langer-tag-name-ohne-ende" })
        .waitFor();
      await settled(tab);
      expect(await fixed()).toEqual(before);
      const views = await tab.evaluate(() => {
        const section = document.querySelector<HTMLElement>(".k2-ws-side .notebook-sidebar-views")!;
        return section.scrollWidth - section.clientWidth;
      });
      expect(views).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("open on phone: the worst case stays within the phone's width", async () => {
    const { context, tab, errors } = await open(phone, PATH, { sample: "worst" });
    try {
      await expectOutlineClean(tab);
      await shoot(tab, "worst-light-390");
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await titles(tab)).toHaveLength(14);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // `huge` has more notes than the page draws, so spacer rows stand for the rest (they once brought the hidden columns back)
  for (const sample of ["worst", "huge"])
    test(`${sample} on a phone: a note's name gets the row beside its star and menu, and its time stands under it`, async () => {
      const { context, tab, errors } = await open(phone, PATH, { sample });
      try {
        await shoot(tab, `${sample}-row-390`);
        const rows = await tab.locator(".nb-notes tr.nb-row").evaluateAll((items) =>
          items.map((row) => {
            const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
            const [name, time, actions] = [box(".nb-name"), box(".nb-at"), box(".nb-acts")];
            return {
              cells: [...row.querySelectorAll("td")].filter((cell) => cell.getClientRects().length > 0).length,
              half: name.width >= window.innerWidth / 2,
              under: time.width > 0 && time.top >= box(".nb-t").bottom - 1,
              beside: name.right <= actions.left && actions.right <= window.innerWidth,
            };
          }),
        );
        expect(rows.length).toBeGreaterThan(5);
        expect(rows.filter((row) => row.cells !== 2 || !row.half || !row.under || !row.beside)).toEqual([]);
        expect(await tab.locator(".k2-virtual-gap").count()).toBe(sample === "huge" ? 1 : 0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a long notebook name keeps one line and most of the sidebar's head, with every button inside", async () => {
    const { context, tab, errors } = await open(wide, PATH, { sample: "worst" });
    try {
      const head = await tab.locator(".notebook-sidebar-head").evaluate((element) => {
        const box = element.getBoundingClientRect();
        const name = element.querySelector<HTMLElement>(".k2b-sidebar-switcher__copy > span")!;
        const words = document.createRange();
        words.selectNodeContents(name);
        const parts = [...element.querySelectorAll("button")]
          .map((button) => button.getBoundingClientRect())
          .filter((part) => part.width > 0 && part.top < box.bottom && part.bottom > box.top);
        return {
          lines: new Set([...words.getClientRects()].map((line) => Math.round(line.top))).size,
          cut: name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === "ellipsis",
          // the notebook's sign and its name
          named:
            (name.getBoundingClientRect().right - element.querySelector(".k2b-sidebar-switcher__icon")!.getBoundingClientRect().left) /
            box.width,
          buttons: parts.length,
          inside: parts.every((part) => part.left >= box.left - 1 && part.right <= box.right + 1),
          apart: parts.every((part, index) => index === 0 || part.left >= parts[index - 1]!.right - 1),
          // the pencil and the templates' chevron are one button in two parts
          joined: Math.abs(parts.at(-1)!.left - parts.at(-2)!.right) <= 1,
        };
      });
      expect(head).toMatchObject({ lines: 1, cut: true, buttons: 4, inside: true, apart: true, joined: true });
      expect(head.named).toBeGreaterThanOrEqual(0.5);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on a phone the notebook search stays in the filter bar, and New note is the floating button", async () => {
    const { context, tab, errors } = await open(phone, PATH, { hostSearch: true });
    try {
      await tab.locator('.k2-fbar input[type="search"]').waitFor({ state: "visible" });
      expect(await tab.getByRole("button", { name: "Neue Notiz" }).count()).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a wide table shows attachment counts and editors even with long names", async () => {
    const { context, tab, errors } = await open(wide, PATH, { sample: "worst" });
    try {
      await expectOutlineClean(tab);
      await shoot(tab, "worst-light-1440");
      expect(await tab.locator(".nb-tbl td .ti-paperclip").count()).toBeGreaterThan(0);
      expect(await tab.getByRole("columnheader", { name: "Anhänge" }).getByRole("link").getAttribute("href")).toContain(
        "sort=attachments.desc",
      );
      // who changed a note last: one face and the name
      const editor = tab.locator(".nb-notes .nb-tbl tr.nb-row").first().locator('[data-k2-part="Avatar"]');
      expect(await editor.count()).toBeLessThanOrEqual(1);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone]) {
    test(`${view.width}: the table loads further notes on scroll, with a bounded DOM and a retry`, async () => {
      const { context, tab, errors, pages } = await open(view, PATH, { sample: "huge" });
      try {
        const requested: number[] = [];
        const all = sampleNotes(1200);
        await tab.route("**/api/notebooks/Lager1/note-list?*", async (route) => {
          const params = new URL(route.request().url()).searchParams;
          const page = Number(params.get("page"));
          requested.push(page);
          if (requested.length === 1) return route.fulfill({ status: 503, json: { message: "Busy" } });
          const items = all
            .slice((page - 1) * 50, page * 50)
            .map(({ shortId, ...note }) => ({ ...note, id: shortId, favorite: shortId === "N00099" }));
          return route.fulfill({ json: { page, items, hasMore: page < 24 } });
        });
        const table = tab.locator(".nb-tbl");
        const list = tab.locator(".k2-pane > .k2-scroll:has(.nb-notes)");
        const bottom = () =>
          list.evaluate((area) => {
            area.scrollTop = area.scrollHeight;
          });
        expect(await table.getAttribute("aria-rowcount")).toBe("1201");
        expect((await titles(tab)).length).toBeLessThan(50);
        expect((await titles(tab))[0]).toBe("Tourenplanung KW 48");
        expect(await tab.getByRole("link", { name: "Weiter" }).count()).toBe(0);
        await bottom();
        await tab.getByText("Weitere Notizen konnten nicht geladen werden.").waitFor();
        expect(requested).toEqual([2]);
        expect(await table.locator('tr[aria-rowindex="51"] .nb-t').textContent()).toBe("Kundenanfrage Kraus (5)");
        await tab.locator(".nb-notes [data-k2-part=Failed] button").click();
        await tab.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")!.scrollHeight > 4000);
        await bottom();
        const hundredth = table.locator('tr[aria-rowindex="101"]');
        expect(await hundredth.locator(".nb-t").textContent()).toBe("Kundenanfrage Kraus (10)");
        expect(await hundredth.locator("button[aria-pressed]").getAttribute("aria-pressed")).toBe("true");
        await tab.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll:has(.nb-notes)")!.scrollHeight > 6000);
        // a phone's rows are taller, since the time stands under the name
        await list.evaluate((area) => {
          area.scrollTop = 114 * area.querySelector("tr.nb-row")!.getBoundingClientRect().height;
        });
        await table.locator('[data-virtual-index="115"]').waitFor();
        expect(requested).toEqual([2, 2, 3]);
        expect((await titles(tab)).length).toBeLessThan(50);
        expect(await tab.evaluate(() => document.querySelectorAll("*").length)).toBeLessThan(4000);
        expect(pages).toEqual([""]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("an old page link loads from its page with the original filters and order and stops at the last batch", async () => {
    const { context, tab, errors } = await open(wide, PATH + "?page=2&tag=team&favorite=no&sort=title.asc&q=e&mode=book", {
      sample: "huge",
      permission: "read",
    });
    try {
      const requests: URL[] = [];
      await tab.route("**/api/notebooks/Lager1/note-list?*", async (route) => {
        const url = new URL(route.request().url());
        requests.push(url);
        const { shortId, ...row } = sampleNotes(1)[0]!;
        await route.fulfill({ json: { page: 3, items: [{ ...row, id: "Tail01", title: "Ende der Treffer" }], hasMore: false } });
      });
      const first = tab.getByRole("link", { name: "Vorherige Einträge" });
      expect(await first.getAttribute("href")).toContain("tag=team");
      await tab.locator(".k2-pane > .k2-scroll:has(.nb-notes)").evaluate((area) => {
        area.scrollTop = area.scrollHeight;
      });
      const last = tab.getByRole("link", { name: "Ende der Treffer" });
      await last.waitFor();
      expect(await last.getAttribute("href")).toContain("Tail01?mode=book");
      expect(requests.map((url) => Object.fromEntries(url.searchParams))).toEqual([
        { page: "3", sort: "title", direction: "asc", q: "e", tag: "team", favorite: "no" },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  test("search, Filter and the order align below the views and axe finds nothing", async () => {
    const { context, tab, errors } = await open(wide, PATH);
    try {
      const pane = tab.locator('[data-k2-part="Pane"]').filter({ has: tab.locator(".nb-notes") });
      const views = await pane.getByRole("link", { name: "Alle Notizen" }).boundingBox();
      const filter = await pane
        .getByRole("button", { name: /Filter/ })
        .first()
        .boundingBox();
      expect(await pane.locator(".k2-fbar-results").count()).toBe(0);
      const order = await pane.locator('[data-k2-part="ListOrder"] button').first().boundingBox();
      const search = await pane.locator('.k2-fbar input[type="search"]').boundingBox();
      expect(search!.y).toBeGreaterThanOrEqual(views!.y + views!.height - 1);
      expect(Math.abs(filter!.y + filter!.height / 2 - (search!.y + search!.height / 2))).toBeLessThanOrEqual(4);
      expect(Math.abs(order!.y + order!.height / 2 - (search!.y + search!.height / 2))).toBeLessThanOrEqual(4);
      expect(await axeViolations(tab)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a row's star and menu show on hover and focus, keep their room, reach the keyboard and leave the row its link", async () => {
    const { context, tab, errors } = await open(wide, PATH);
    const favorites: unknown[] = [];
    await tab.route(`${origin}/api/notebooks/Lager1/notes/*/favorite`, async (route) => {
      favorites.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true } });
    });
    try {
      await tab.mouse.move(0, 0);
      await settled(tab);
      const row = tab.locator(".nb-notes .nb-tbl tr.nb-row").first();
      const star = row.getByRole("button", { name: "Favorit: Tourenplanung KW 48" });
      const menu = row.getByRole("button", { name: "Aktionen für Tourenplanung KW 48" });
      const opacity = (locator: typeof star) => locator.evaluate((element) => getComputedStyle(element).opacity);
      const before = { row: await row.boundingBox(), title: await row.locator(".nb-t").boundingBox() };
      // hidden until the row has the pointer or the focus; their room stays, so the row never moves
      expect([await opacity(star), await opacity(menu)]).toEqual(["0", "0"]);
      await row.locator(".nb-t").focus();
      await settled(tab);
      expect([await opacity(star), await opacity(menu)]).toEqual(["1", "1"]);
      expect({ row: await row.boundingBox(), title: await row.locator(".nb-t").boundingBox() }).toEqual(before);
      // the keyboard reaches the star in the row's order, after the title and its tags
      for (let step = 0; step < 4 && !(await star.evaluate((element) => element === document.activeElement)); step++)
        await tab.keyboard.press("Tab");
      expect(await star.evaluate((element) => element === document.activeElement)).toBe(true);
      await tab.keyboard.press("Space");
      await tab.waitForFunction(
        () =>
          document.querySelector('.nb-notes tr.nb-row button[aria-label="Favorit: Tourenplanung KW 48"]')?.getAttribute("aria-pressed") ===
          "true",
      );
      expect(favorites).toEqual([{ favorite: true }]);
      // a favourite keeps its star where the pointer is not
      await row.locator(".nb-t").blur();
      expect(await opacity(star)).toBe("1");
      // the menu is the note's own (the sidebar's): it offers to remove the favourite just set
      await menu.focus();
      await tab.keyboard.press("Enter");
      await tab.getByRole("menuitem", { name: /Aus Favoriten entfernen/ }).waitFor();
      await shoot(tab, "actions-light-1440");
      await tab.keyboard.press("Escape");
      await settled(tab);
      // a press beside the actions still opens the note; a press on them is theirs
      const hit = await tab.evaluate(() => {
        const first = document.querySelector<HTMLElement>(".nb-notes tr.nb-row")!;
        const about = first.querySelector<HTMLElement>(".nb-about")!.getBoundingClientRect();
        const starBox = first.querySelector<HTMLElement>(".nb-acts button")!.getBoundingClientRect();
        const at = (box: DOMRect) => document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return [at(about)?.closest("a")?.className, at(starBox)?.closest("button")?.getAttribute("aria-label")];
      });
      expect(hit).toEqual(["nb-t", "Favorit: Tourenplanung KW 48"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

// break-ui: every sample at the phone's and a wide width keeps the v2 rules (lines, type, cuts with "…"), the page never
// scrolls sideways, and nothing throws: worst-case names, non-Latin text (Japanese, Chinese, Arabic, Vietnamese),
// an empty notebook and 1,200 notes.
describe("the notes list under worst-case data", () => {
  for (const sample of ["normal", "worst", "intl", "empty", "huge"])
    for (const view of [phone, wide])
      test(`${sample} at ${view.width}: the v2 rules hold and the page fits its width`, async () => {
        const { context, tab, errors } = await open(view, PATH, { sample });
        try {
          // k2b-ui gap: Nav tree – the v1 sidebar body (its fade without "…", v1 type sizes) stands in the slot, so the
          // sidebar's inside is measured once v2 has the tree; the line it draws itself still counts.
          const { problems } = await measureV2Layout(tab, { root: "[data-k2-workspace]", skip: "[data-k2-canvas], .k2-ws-side" });
          // k2b-ui gap: Table cells (R) – a tag chip cannot end its label with "…", so a tag longer than its column is
          // cut at the column's edge (the worst case's long tag); every other rule holds.
          expect(
            problems.filter((problem) => !problem.startsWith('control a.k2-chip cuts its label "#sehr-langer-tag-name-ohne-ende"')),
          ).toEqual([]);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});

test("a filter in the sidebar keeps the list's own tag, also through a reload and a changed order", async () => {
  const { context, tab, errors } = await open(wide, PATH + "?tag=logistik");
  try {
    await tab.locator(".notebook-sidebar-frame").getByRole("button", { name: "Zuletzt" }).click();
    const params = () => new URL(tab.url()).searchParams;
    expect(params().get("tag")).toBe("logistik");
    expect(params().get("sidebarView")).toBe("recents");
    await tab.reload();
    await tab.locator(".nb-row").first().waitFor();
    expect(await titles(tab)).toHaveLength(2);
    expect(await tab.locator('[data-k2-part="Notice"]').count()).toBe(0);
    await tab.locator(".nb-tbl th a").first().click();
    await tab.waitForURL((url) => url.searchParams.has("sort"));
    expect(params().get("tag")).toBe("logistik");
    expect(params().get("sidebarView")).toBe("recents");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const width of [390, 680])
  test(`${width}: the title keeps its room, and a note leaves the favorites with its star`, async () => {
    const { context, tab, errors } = await open({ ...phone, width }, PATH + "?view=favorites");
    try {
      await tab.route(origin + "/api/notebooks/Lager1/notes/*/favorite", (route) => route.fulfill({ json: { ok: true } }));
      const row = tab.locator(".nb-notes tr.nb-row").first();
      expect((await row.locator("td").first().boundingBox())!.width).toBeGreaterThan(150);
      const count = tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count');
      expect(await count.textContent()).toBe("5");
      await row.getByRole("button", { name: /Aktionen für/ }).waitFor({ state: "visible" });
      await row
        .getByRole("button", { name: /Tourenplanung KW 48/ })
        .first()
        .click();
      await tab.waitForFunction(
        () => document.querySelector('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count')?.textContent === "4",
      );
      expect(await titles(tab)).not.toContain("Tourenplanung KW 48");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

const announce = (tab: Page, event: Record<string, unknown>) =>
  tab.evaluate(
    (event) =>
      window.dispatchEvent(
        new CustomEvent("notebooks.workspace.event", {
          detail: {
            cursor: "1-0",
            cover: (pending: Promise<void>) => pending.catch(() => undefined),
            event: { v: 1, notebookId: "Lager1", ...event },
          },
        }),
      ),
    event,
  );
/** What the server publishes: the deleted note by name, and the notes below it only as a changed tree. */
const announceDeletion = async (tab: Page, noteId: string, below = false) => {
  await announce(tab, { type: "note.deleted", noteId });
  if (below) await announce(tab, { type: "workspace.invalidated", reason: "bulk", scopes: ["tree", "permissions"] });
};
const announceRestore = (tab: Page) =>
  announce(tab, { type: "workspace.invalidated", reason: "bulk", scopes: ["tree", "tags", "references"] });

/** Answers the table's requests from the notes that `current` returns at that moment. */
const serveNotes = (tab: Page, current: () => PageListEntry[]) =>
  tab.route("**/api/notebooks/Lager1/note-list?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const page = Number(params.get("page"));
    const state = parseNotesAddress(notesQuery("de", tagsOf(sampleNotes())), new URLSearchParams(params)).state;
    const { items, total } = filterNotes(current(), { ...state, sort: { field: "updated", direction: "desc" } }, page, []);
    return route.fulfill({
      json: {
        page,
        items: items.map(({ shortId, ...note }) => ({ ...note, id: shortId, favorite: false })),
        hasMore: page * 50 < total,
        ...(params.get("total") ? { total } : {}),
      },
    });
  });
const shownCount = (tab: Page, count: string) =>
  tab.waitForFunction(
    (count) => document.querySelector('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count')?.textContent === count,
    count,
  );

test("deleting the last match leaves no empty table: the count and the way out follow", async () => {
  const { context, tab } = await open(wide, PATH + "?q=Tourenplanung&tag=logistik");
  try {
    await serveNotes(tab, () => sampleNotes().filter((note) => note.shortId !== "N00000"));
    await announceDeletion(tab, "N00000");
    await tab.getByText("Keine Notiz passt zu diesen Filtern.").waitFor();
    await shownCount(tab, "0");
    expect(await tab.getByRole("link", { name: "die Filter zurücksetzen" }).getAttribute("href")).toBe(PATH);
    expect(await tab.locator(".nb-tbl").count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

test("a deleted note leaves with the notes below it, and all come back to their places when it is restored", async () => {
  const { context, tab, errors } = await open(wide, PATH);
  try {
    const all = sampleNotes();
    // N00004 and N00007 stand below N00002; only N00002 is named
    const branch = ["N00002", "N00004", "N00007"];
    let current = all.filter((note) => !branch.includes(note.shortId));
    await serveNotes(tab, () => current);
    const before = await titles(tab);
    expect(before).toHaveLength(10);

    await announceDeletion(tab, "N00002", true);
    await shownCount(tab, "7");
    expect(await titles(tab)).toEqual(current.map((note) => note.title));
    expect(await tab.locator(".nb-tbl").getAttribute("aria-rowcount")).toBe("8");

    current = all;
    await announceRestore(tab);
    await shownCount(tab, "10");
    expect(await titles(tab)).toEqual(before);

    // the same note can go and come back again
    current = all.filter((note) => !branch.includes(note.shortId));
    await announceDeletion(tab, "N00002", true);
    await shownCount(tab, "7");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("a list that cannot be read again after a deletion says so, and Retry reads it", async () => {
  const { context, tab } = await open(wide, PATH);
  try {
    await tab.route("**/api/notebooks/Lager1/note-list?*", (route) => route.fulfill({ status: 503, json: { message: "Busy" } }));
    await announceDeletion(tab, "N00000");
    const failed = tab.locator(".nb-notes [data-k2-part=Failed]");
    await failed.getByText("Die Notizen konnten nicht geladen werden.").waitFor();
    expect(await titles(tab)).toHaveLength(10);
    await tab.unroute("**/api/notebooks/Lager1/note-list?*");
    await serveNotes(tab, () => sampleNotes().slice(1));
    await failed.locator("button").click();
    await shownCount(tab, "9");
    expect(await titles(tab)).not.toContain("Tourenplanung KW 48");
    expect(await failed.count()).toBe(0);
  } finally {
    await context.close();
  }
}, 60_000);

test("a deletion skips no note when the next rows load", async () => {
  const { context, tab, errors } = await open(wide, PATH, { sample: "huge" });
  try {
    // the server's order after the deletion: every later note stands one place further up
    const left = sampleNotes(1200).filter((note) => note.shortId !== "N00000");
    await serveNotes(tab, () => left);
    await announceDeletion(tab, "N00000");
    await tab.waitForFunction(() => document.querySelector(".nb-tbl")?.getAttribute("aria-rowcount") === "1200");
    await tab.locator(".k2-pane > .k2-scroll:has(.nb-notes)").evaluate((area) => {
      area.scrollTop = area.scrollHeight;
    });
    // the first note of the second page moved onto the first page
    await tab.locator(`.nb-tbl a[href$="/${left[49]!.shortId}"]`).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
