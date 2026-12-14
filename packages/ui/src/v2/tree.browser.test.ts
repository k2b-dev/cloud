import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-tree.demo";

// Trees in v2 (test/v2-tree.demo.tsx): the folder tree of a `Nav` group (core's tree through `useTree`) and the same
// folders as rows in levels of a `Table` (`tree`, a treegrid with focused rows). Runs in Chromium and in WebKit
// (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

// a tree of twelve levels walked by key and a paged level; a busy runner needs more than the default five seconds
setDefaultTimeout(20_000);

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-tree"), serverMarkup("../v2-tree"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const tree = (page: Page) => page.getByRole("tree", { name: "Ordner" });
const place = (page: Page, name: string) => tree(page).getByRole("treeitem", { name, exact: true });
/** The name of the focused tree item or table row. */
const focusedName = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (active?.getAttribute("role") === "treeitem") return active.querySelector(":scope > .k2-nt-row > .k2-ni-name")?.textContent;
    return active?.querySelector(".k2-cell-line")?.textContent ?? active?.tagName;
  });
const grid = (page: Page) => page.getByRole("treegrid", { name: "Dateien als Baum" });
const row = (page: Page, name: string) => grid(page).locator("tr[data-tree-row]", { hasText: name }).first();
const tableEnd = async (page: Page) => {
  await settled(page);
  await grid(page).evaluate((table) => {
    table.parentElement!.scrollTop = table.parentElement!.scrollHeight;
  });
  await settled(page);
};

test("server markup: the open folder is marked, the way to it stands open, closed branches send no children", () => {
  const nav = markup.slice(markup.indexOf('role="tree"'), markup.indexOf('role="treegrid"'));
  expect(nav).toMatch(/role="treeitem"[^>]*aria-current="page"/);
  // Projekte › Website › Texte are open, so Entwürfe stands in the markup; Archiv (closed) sends nothing
  for (const name of ["Projekte", "Website", "Texte", "Entwürfe"]) expect(nav).toContain(name);
  expect(nav).not.toContain("Messe 2027 › ");
  expect(nav).not.toContain("IMG_00001");
  // the table: a treegrid whose rows say their level, and only the top level while nothing is open
  const table = markup.slice(markup.indexOf('role="treegrid"'));
  expect(table).toMatch(/<tr[^>]*aria-level="1"/);
  expect(table).not.toMatch(/aria-level="2"/);
});

test("nav tree: one Tab stop on the open folder; arrows, Right and Left fold, Enter follows the link", async () => {
  await withPage(async (page) => {
    await page.getByRole("link", { name: "Zuletzt" }).focus();
    await page.keyboard.press("Tab");
    expect(await focusedName(page)).toBe("Entwürfe");
    await page.keyboard.press("ArrowLeft");
    expect(await focusedName(page)).toBe("Texte");
    await page.keyboard.press("ArrowLeft");
    expect(await place(page, "Texte").getAttribute("aria-expanded")).toBe("false");
    await page.keyboard.press("ArrowRight");
    expect(await place(page, "Texte").getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("ArrowDown");
    expect(await focusedName(page)).toBe("Entwürfe");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => location.hash === "#entwuerfe");
    // the "…" of a folder is not a Tab stop: Tab leaves the tree
    await place(page, "Entwürfe").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest('[role="tree"]'))).toBeNull();
  });
});

test("nav tree: core's tree pattern check passes", async () => {
  await withPage(async (page) => {
    // The check presses Right on the first branch, then Left on its first child and expects the focus on the parent:
    // right for a closed child. "Website" stands open on the way to the open folder, and Left on an open branch
    // closes it first (APG), so it is closed before the check.
    await place(page, "Website").focus();
    await page.keyboard.press("ArrowLeft");
    expect(await page.evaluate(() => window.__checkPattern(document.querySelector('[role="tree"]')!, "tree").then(() => "ok"))).toBe("ok");
  });
});

test("nav tree: the arrow folds without leaving the page; a folder loads its children once, a failure says so and retries", async () => {
  await withPage(async (page) => {
    const archive = place(page, "Archiv");
    await archive.locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    expect(await page.evaluate(() => location.hash)).toBe("");
    await page.waitForFunction(() => document.querySelector('[role="treeitem"][aria-busy="true"]') !== null);
    await page.evaluate(() => window.__release?.());
    await place(page, "2025").waitFor();
    expect(await archive.getAttribute("aria-expanded")).toBe("true");
    // closed and opened again, nothing loads a second time
    await archive.locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    await archive.locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    expect(await page.evaluate(() => window.__loads?.filter((key) => key === "archiv").length)).toBe(1);

    const remote = place(page, "Fernablage");
    await remote.locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    await page.waitForFunction(() => document.querySelector('[role="treeitem"] [data-failed]') !== null);
    expect(await remote.getAttribute("aria-expanded")).toBe("false");
    // the red mark shows in place of the arrow, and the row keeps its height
    expect(await remote.locator(":scope > .k2-nt-row").evaluate((element) => element.getBoundingClientRect().height)).toBe(32);
    await remote.locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    await page.evaluate(() => window.__release?.());
    await page.waitForFunction(() => document.querySelector('[role="treeitem"] [data-failed]') === null);
  });
});

test("nav tree: 'Weitere laden' pages a level of 10 000 and hands the focus to the first new place", async () => {
  await withPage(async (page) => {
    const photos = place(page, "Fotos");
    await photos.focus();
    await page.keyboard.press("ArrowRight");
    const more = tree(page).getByRole("treeitem", { name: /^Weitere .* laden$/ });
    expect(await more.textContent()).toContain("Weitere 9.950 laden");
    await more.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("IMG_00051") === true);
    expect(await more.textContent()).toContain("Weitere 9.900 laden");
  });
});

test("nav tree: Shift+F10 and a right-click open a folder's deeds; a deed never opens the folder", async () => {
  await withPage(async (page) => {
    await place(page, "Projekte").focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Umbenennen" }).click();
    expect(await page.evaluate(() => window.__treeDeeds)).toEqual(["rename:projekte"]);
    expect(await page.evaluate(() => location.hash)).toBe("");
    // a nested place opens its own deeds, not those of the place around it
    await place(page, "Website").locator(":scope > .k2-nt-row").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    expect(await page.evaluate(() => window.__treeDeeds)).toEqual(["rename:projekte", "delete:website"]);
    expect(await page.evaluate(() => location.hash)).toBe("");
  });
});

test("nav tree: a place that becomes the open one later opens the way to it", async () => {
  await withPage(async (page) => {
    await place(page, "Projekte").locator(":scope > .k2-nt-row > .k2-nt-chev").click();
    expect(await place(page, "Projekte").getAttribute("aria-expanded")).toBe("false");
    await page.evaluate(() => window.__open?.("bilder"));
    await page.waitForFunction(() => document.querySelector('[role="treeitem"][aria-current="page"]')?.textContent?.startsWith("Bilder"));
    expect(await place(page, "Projekte").getAttribute("aria-expanded")).toBe("true");
  });
});

test("nav tree, worst case: twelve levels and long names stay in the sidebar, cut with '…', at most six steps in", async () => {
  await withPage(async (page) => {
    await place(page, "Tief").focus();
    for (let level = 0; level < 11; level += 1) {
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
    }
    // the twelfth level stands open, and the page has drawn it
    await page.waitForFunction(() => document.querySelector('.k2-nt-item[aria-level="12"]') !== null);
    await settled(page);
    const nav = await page.locator(".k2-nav").evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
    expect(nav.scroll).toBeLessThanOrEqual(nav.client);
    const indents = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>('.k2-nt-item[aria-level="9"] > .k2-nt-row, .k2-nt-item[aria-level="12"] > .k2-nt-row'),
      ].map((element) => getComputedStyle(element).paddingLeft),
    );
    expect(indents.length).toBe(2);
    expect(indents[0]).toBe(indents[1]);
    const name = page.locator('.k2-nt-item[aria-level="6"] > .k2-nt-row > .k2-ni-name');
    expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  });
});

/** Waits until the focused table row is the one named `name` (a key's effect lands within a frame or two). */
const rowFocused = (page: Page, name: string) =>
  page.waitForFunction(
    (wanted) =>
      document.activeElement?.matches("tr[data-tree-row]") && document.activeElement.querySelector(".k2-cell-line")?.textContent === wanted,
    name,
  );

/** Waits until the table row named `name` has `attribute` set to `value` (`null`: not set). */
const rowState = (page: Page, name: string, attribute: string, value: string | null) =>
  page.waitForFunction(
    ([wanted, attr, expected]) =>
      [...document.querySelectorAll("tr[data-tree-row]")].some(
        (tr) => tr.querySelector(".k2-cell-line")?.textContent === wanted && tr.getAttribute(attr) === expected,
      ),
    [name, attribute, value] as const,
  );

test("table tree: rows say level, place and state; Right loads and opens, Left goes back, Enter opens the row", async () => {
  await withPage(async (page) => {
    const projects = row(page, "Projekte");
    expect(await projects.getAttribute("aria-level")).toBe("1");
    expect(await projects.getAttribute("aria-expanded")).toBe("false");
    expect(await projects.getAttribute("aria-setsize")).toBe("6");
    // one Tab stop: the first row
    expect(await grid(page).locator('tr[tabindex="0"]').count()).toBe(1);
    await projects.focus();
    await page.keyboard.press("ArrowRight");
    // open, with its first child one level further in
    await rowState(page, "Projekte", "aria-expanded", "true");
    await rowState(page, "Website", "aria-level", "2");
    await rowFocused(page, "Projekte");
    await page.keyboard.press("ArrowRight");
    await rowFocused(page, "Website");
    await page.keyboard.press("ArrowLeft");
    await rowFocused(page, "Projekte");
    await page.keyboard.press("End");
    await rowFocused(page, "Notiz.txt");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('tr[aria-current="true"]')?.textContent?.includes("Notiz.txt"));

    // a lazy row: the arrow turns while it loads, the children come one level further in
    const archive = row(page, "Archiv");
    await archive.locator(".k2-tree-chev").click();
    await rowState(page, "Archiv", "aria-busy", "true");
    await page.evaluate(() => window.__release?.());
    await rowState(page, "2025", "aria-level", "2");
    await rowState(page, "Archiv", "aria-expanded", "true");
    // Left on an open row closes it
    await archive.focus();
    await page.keyboard.press("ArrowLeft");
    await rowState(page, "Archiv", "aria-expanded", "false");
  });
});

test("table tree: branch failures retry and paged levels load automatically", async () => {
  await withPage(async (page) => {
    const remote = row(page, "Fernablage");
    await remote.locator(".k2-tree-chev").click();
    await page.waitForFunction(() => document.querySelector("tr[data-tree-row] .k2-tree-chev[data-failed]") !== null);
    expect(await remote.getAttribute("aria-expanded")).toBe("false");
    await remote.locator(".k2-tree-chev").click();
    await page.evaluate(() => window.__release?.());
    await page.waitForFunction(() => document.querySelector("tr[data-tree-row] .k2-tree-chev[data-failed]") === null);
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await tableEnd(page);
    const more = grid(page).locator("tr[data-more]");
    await more.focus();
    expect(await more.getAttribute("aria-busy")).toBe("true");
    expect(await more.locator(".k2-skel").count()).toBe(3);
    await page.evaluate(() => window.__releaseMore?.());
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("IMG_00051") === true);
    expect(await grid(page).locator('tr[aria-level="2"]').count()).toBeLessThanOrEqual(34);
  });
});

test("table tree on the phone: the top level as rows of the list, also while rows stand open on the desktop", async () => {
  await withPage(async (page) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await row(page, "Fotos").locator(".k2-tree-chev").click();
    await page.setViewportSize({ width: 390, height: 800 });
    // the phone form builds its rows when it shows, before that frame is painted: read them once the page settled
    await settled(page);
    const names = await page
      .locator(".k2-table-phone .k2-row")
      .evaluateAll((rows) => rows.map((element) => element.textContent?.trim() ?? ""));
    expect(names.length).toBe(6);
    expect(names.some((name) => name.includes("Website"))).toBe(false);
    // Hidden child levels must not start endless requests while the phone presents only the roots.
    expect(await page.evaluate(() => window.__releaseMore !== undefined)).toBe(false);
  });
});

// ── Review findings (Codex, 26.11.) ──────────────────────────────────────────────────────────────────────────────

/** The text of the focused element's name, a tree item or a table row. */
const focusedText = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "body";
    return (active.querySelector(".k2-ni-name, .k2-cell-line")?.textContent ?? active.textContent ?? "").trim();
  });

test("nav tree: a slow 'Weitere laden' leaves the focus where the person moved it meanwhile", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await place(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    const more = tree(page).getByRole("treeitem", { name: /^Weitere .* laden$/ });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    expect(await focusedText(page)).toBe("IMG_00050.jpg");
    await page.evaluate(() => window.__releaseMore?.());
    await page.waitForFunction(() => document.querySelectorAll('[role="tree"] [role="treeitem"][aria-level="2"]').length > 60);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await focusedText(page)).toBe("IMG_00050.jpg");
  });
});

test("table tree: a slow 'Weitere laden' keeps the focus on a row: where the person moved, or on the first new row", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await tableEnd(page);
    const more = grid(page).locator("tr[data-more]");
    await more.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp");
    expect(await focusedText(page)).toBe("IMG_00050.jpg");
    await page.evaluate(() => window.__releaseMore?.());
    await row(page, "IMG_00051.jpg").waitFor();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await focusedText(page)).toBe("IMG_00050.jpg");
    // staying on the load row: the focus goes on to the first new row, never to the page
    await tableEnd(page);
    await grid(page).locator("tr[data-more]").focus();
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.__releaseMore?.());
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("IMG_00101") === true);
  });
});

test("table tree: Left while a row loads closes it, and the late answer does not open it", async () => {
  await withPage(async (page) => {
    const archive = row(page, "Archiv");
    await archive.focus();
    await page.keyboard.press("ArrowRight");
    expect(await archive.getAttribute("aria-busy")).toBe("true");
    await page.keyboard.press("ArrowLeft");
    expect(await archive.getAttribute("aria-busy")).toBeNull();
    expect(await focusedText(page)).toBe("Archiv");
    await page.evaluate(() => window.__release?.());
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await archive.getAttribute("aria-expanded")).toBe("false");
  });
});

test("table tree: with 10 000 loaded rows a key moves the focus without a noticeable wait", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__loadAll?.());
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await grid(page).evaluate((table) => {
      table.parentElement!.scrollTop = 5000 * 40;
    });
    await row(page, "IMG_05000.jpg").waitFor();
    expect(await grid(page).locator("tr[data-tree-row]").count()).toBeLessThanOrEqual(34);
    await row(page, "IMG_05000.jpg").focus();
    const ms = await page.evaluate(() => {
      const started = performance.now();
      for (let step = 0; step < 5; step += 1)
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      return (performance.now() - started) / 5;
    });
    expect(await focusedText(page)).toBe("IMG_05005.jpg");
    // Only the viewport is laid out; recycling must preserve the treegrid keyboard contract.
    expect(ms).toBeLessThan(process.env.TEST_BROWSER === "webkit" ? 250 : 50);
  }, 1440);
}, 60_000);

test("table tree: the treegrid itself takes the focus and hands it to its stop row; a press on a column head scrolls nothing", async () => {
  await withPage(async (page) => {
    // a press on the treegrid, which Playwright focuses first, reaches the rows' keys
    await grid(page).press("ArrowDown");
    await settled(page);
    expect(await focusedText(page)).toBe("Archiv");
    const away = page.getByRole("link", { name: "Zuletzt" });
    const where = () =>
      grid(page).evaluate((table) => ({ top: table.parentElement!.scrollTop, row: document.activeElement?.matches("tr") ?? false }));
    // a press on a column head hands the focus to the stop, and the keys go on from there
    await away.focus();
    await grid(page).locator("thead th").first().click();
    await settled(page);
    expect(await focusedText(page)).toBe("Archiv");
    await page.keyboard.press("ArrowUp");
    await settled(page);
    expect(await focusedText(page)).toBe("Projekte");
    // the stop far down in the window, the focus elsewhere, the table scrolled back to its top
    await page.evaluate(() => window.__loadAll?.());
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await grid(page).evaluate((table) => {
      table.parentElement!.scrollTop = 5000 * 40;
    });
    await row(page, "IMG_05000.jpg").waitFor();
    await row(page, "IMG_05000.jpg").focus();
    await away.focus();
    await grid(page).evaluate((table) => {
      table.parentElement!.scrollTop = 0;
    });
    await settled(page);
    // a press on a column head scrolls nothing: the stop out of the window keeps out of it
    await grid(page).locator("thead th").first().click();
    await settled(page);
    expect(await where()).toEqual({ top: 0, row: false });
    // a script's focus on the table reaches the stop, mounted again where it stands
    await away.focus();
    await grid(page).evaluate((table) => (table as HTMLElement).focus());
    await settled(page);
    expect(await focusedText(page)).toBe("IMG_05000.jpg");
    // the table itself is no stop of the Tab key: Shift+Tab from its row leaves it
    await page.keyboard.press("Shift+Tab");
    expect(await grid(page).evaluate((table) => document.activeElement === table)).toBe(false);
  }, 1440);
}, 60_000);

test("a paged level says its whole size; an unknown size says -1", async () => {
  await withPage(async (page) => {
    await place(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    const first = tree(page).getByRole("treeitem", { name: "IMG_00001.jpg", exact: true });
    expect(await first.getAttribute("aria-setsize")).toBe("10000");
    const more = tree(page).getByRole("treeitem", { name: /^Weitere .* laden$/ });
    expect(await more.getAttribute("aria-posinset")).toBe("51");
    expect(await more.getAttribute("aria-setsize")).toBe("10000");
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    expect(await row(page, "IMG_00001.jpg").getAttribute("aria-setsize")).toBe("10000");
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await tableEnd(page);
    expect(await grid(page).locator("tr[data-more]").getAttribute("aria-posinset")).toBe("51");
    await grid(page).evaluate((table) => {
      table.parentElement!.scrollTop = 0;
    });
    await row(page, "Archiv").waitFor();
    // a level whose size nobody knows yet
    await row(page, "Archiv").locator(".k2-tree-chev").click();
    await page.evaluate(() => window.__release?.());
    await page.waitForFunction(() => [...document.querySelectorAll("tr[aria-level='2']")].some((tr) => tr.textContent?.includes("2025")));
    expect(await row(page, "2025").getAttribute("aria-setsize")).toBe("-1");
  });
});

test("table tree with a selection: the boxes are no Tab stops; Space on the focused row selects it", async () => {
  await withPage(async (page) => {
    const boxes = await grid(page)
      .locator("tbody input[type=checkbox]")
      .evaluateAll((inputs) => inputs.map((input) => input.getAttribute("tabindex")));
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.every((tabindex) => tabindex === "-1")).toBe(true);
    await row(page, "Notiz.txt").focus();
    await page.keyboard.press("Space");
    expect(await row(page, "Notiz.txt").getAttribute("aria-selected")).toBe("true");
    expect(await page.evaluate(() => window.__selected)).toEqual(["notiz"]);
  });
});

test("a level's row of more holds exactly its room while loading, also in a table with marks", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__holdMore = true;
    });
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await tableEnd(page);
    const more = grid(page).locator("tr[data-more]");
    await more.waitFor();
    for (const marks of [false, true]) {
      // a table with marks gives its cells padding to stand their line in the middle; the row of more takes none, so
      // its loading rows fill its room and the row does not grow
      await grid(page).evaluate((element, marks) => {
        (element.closest(".k2-table") ?? element.querySelector(".k2-table"))!.toggleAttribute("data-marks", marks);
      }, marks);
      const room = await more.evaluate((element) => {
        const inner = element.querySelector("td")!.firstElementChild!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return { inner: [inner.top, inner.bottom], row: [box.top, box.bottom] };
      });
      expect([marks, room.inner]).toEqual([marks, room.row]);
    }
  });
});

test("a failed 'Weitere laden' says so on its row and tries again on Enter (table and nav)", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__failMore = true;
    });
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    await tableEnd(page);
    const more = grid(page).locator("tr[data-more]");
    await more.focus();
    await page.waitForFunction(() => document.querySelector("tr[data-more][data-failed]") !== null);
    expect(await more.textContent()).toContain("nicht geladen");
    expect(await more.getAttribute("aria-posinset")).toBe("51");
    // the failed row keeps the room it held while loading (three rows), so nothing below it moves; its line closes it
    const room = await more.evaluate((element) => {
      const state = element.querySelector(".k2-state")!.getBoundingClientRect();
      const above = element.previousElementSibling!.getBoundingClientRect();
      const row = element.getBoundingClientRect();
      return { rows: row.height / above.height, state: [state.height, state.bottom], row: [row.height, row.bottom] };
    });
    expect(room.rows).toBe(3);
    expect(room.state).toEqual(room.row);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.textContent?.includes("IMG_00051") === true);

    await page.evaluate(() => {
      window.__failMore = true;
    });
    await place(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    const navMore = tree(page).getByRole("treeitem", { name: /Weitere .* laden|nicht geladen/ });
    await navMore.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('[role="treeitem"][data-failed-more]') !== null);
    expect(await navMore.textContent()).toContain("nicht geladen");
  });
});

// A reader that filters after paging can answer a page without rows that still goes on: the branch loads on by itself,
// and only a branch that keeps coming back empty stops and says so.
test("table tree: a page without rows that goes on is no failure; ten in a row stop and offer to try again", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      window.__emptyMore = 2;
    });
    await row(page, "Fotos").focus();
    await page.keyboard.press("ArrowRight");
    // the end of the level loads on by itself, through the empty pages to the next pictures
    await tableEnd(page);
    await row(page, "IMG_00051.jpg").waitFor();
    expect(await page.evaluate(() => window.__emptyMore)).toBe(0);
    expect(await grid(page).locator("tr[data-more][data-failed]").count()).toBe(0);
    // a cursor that never moves: the tenth empty page in a row stops the branch, and it says so
    await page.evaluate(() => {
      window.__emptyMore = 1_000;
    });
    await tableEnd(page);
    await page.waitForFunction(() => document.querySelector("tr[data-more][data-failed]") !== null);
    expect(await page.evaluate(() => 1_000 - (window.__emptyMore ?? 0))).toBe(10);
  });
});

// ── Delta review (Codex, 26.11.) ─────────────────────────────────────────────────────────────────────────────────

test("table and nav tree: the same rows loaded again as new objects keep their elements and the focus", async () => {
  await withPage(async (page) => {
    await row(page, "Projekte").focus();
    await page.keyboard.press("ArrowRight");
    await rowState(page, "Website", "aria-level", "2");
    await row(page, "Website").focus();
    await page.evaluate(() => {
      (document.activeElement as HTMLElement & { __mark?: boolean }).__mark = true;
      window.__refresh?.();
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await page.evaluate(() => (document.activeElement as (HTMLElement & { __mark?: boolean }) | null)?.__mark === true)).toBe(true);
    await rowFocused(page, "Website");
    // the rows show the new data: still open, still in their place
    await rowState(page, "Projekte", "aria-expanded", "true");

    await place(page, "Projekte").focus();
    await page.evaluate(() => {
      (document.activeElement as HTMLElement & { __mark?: boolean }).__mark = true;
      window.__refresh?.();
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await page.evaluate(() => (document.activeElement as (HTMLElement & { __mark?: boolean }) | null)?.__mark === true)).toBe(true);
  });
});

test("table tree: a row renamed by a refetch (same key, new object) shows its new name and address, also on the phone", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => window.__rename?.("notiz", "Umbenannt.txt"));
    await rowState(page, "Umbenannt.txt", "aria-level", "1");
    expect(await row(page, "Umbenannt.txt").locator("a.k2-row-open").getAttribute("href")).toBe("#datei-Umbenannt.txt");
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".k2-table-phone .k2-row")].some((row) => row.textContent?.includes("Umbenannt.txt")),
    );
    const phoneLink = page.locator(".k2-table-phone .k2-row", { hasText: "Umbenannt.txt" }).locator("a.k2-row-open");
    expect(await phoneLink.getAttribute("href")).toBe("#datei-Umbenannt.txt");
    expect(await page.locator(".k2-table-phone .k2-row", { hasText: "Notiz.txt" }).count()).toBe(0);
  });
});

test("table tree: a focused row that a refetch moves keeps the focus", async () => {
  await withPage(async (page) => {
    await row(page, "Notiz.txt").focus();
    await page.evaluate(() => window.__reverse?.());
    await page.waitForFunction(() => document.querySelector("tr[data-tree-row]")?.textContent?.includes("Notiz.txt") === true);
    await rowFocused(page, "Notiz.txt");
  });
});

test("server markup: a place's '…' is for the pointer only; the place names Shift+F10 and its row opens the deeds on a long press", () => {
  const nav = markup.slice(markup.indexOf('role="tree"'), markup.indexOf('role="treegrid"'));
  const triggers = [...nav.matchAll(/<span class="k2-nt-menu"[^>]*><button([^>]*)>/g)].map((match) => match[1] ?? "");
  expect(triggers.length).toBeGreaterThan(0);
  for (const trigger of triggers) {
    expect(trigger).toContain('tabindex="-1"');
    // a tree owns only its items; the "…" is the pointer's shortcut
    expect(trigger).toContain('aria-hidden="true"');
  }
  expect(nav).toMatch(/<div[^>]*aria-keyshortcuts="Shift\+F10"[^>]*role="treeitem"/);
});

test("table tree: a refetch never takes back the focus a person moved elsewhere in the same moment", async () => {
  await withPage(async (page) => {
    await row(page, "Notiz.txt").focus();
    await page.evaluate(() => {
      window.__reverse?.();
      // in the same pass the person goes to the search or a panel outside the table
      document.querySelector<HTMLElement>('.k2-nav a[href="#zuletzt"]')?.focus();
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await page.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("#zuletzt");
  });
});

test("nav tree: a place's row opens its deeds on a long press (a phone, also with VoiceOver, has no Shift+F10)", async () => {
  await withPage(async (page) => {
    // core's long press binding marks the area with its delay in every engine
    expect(
      await place(page, "Projekte")
        .locator(":scope > .k2-nt-row")
        .evaluate((row) => (row as HTMLElement).style.getPropertyValue("--hold-delay")),
    ).toBe("500ms");
  });
});

// ── Review r4 (Opus, 26.11.) ─────────────────────────────────────────────────────────────────────────────────────

test("server markup: a place with deeds says it has a menu and how to open it without keys", () => {
  const nav = markup.slice(markup.indexOf('role="tree"'), markup.indexOf('role="treegrid"'));
  const item = nav.match(/<div[^>]*id="[^"]*-item-projekte"[^>]*>/)?.[0] ?? "";
  expect(item).toContain('aria-haspopup="menu"');
  expect(item).toContain('aria-description="Aktionen: lange drücken oder Umschalt+F10"');
});

test("nav tree: a finger held on a place opens its deeds", async () => {
  // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
  if (browserName !== "chromium") return;
  await withPage(
    async (page) => {
      const row = place(page, "Projekte").locator(":scope > .k2-nt-row");
      const box = await row.boundingBox();
      if (!box) throw new Error("no row");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 40, y: box.y + box.height / 2 }] });
        await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
    },
    1440,
    true,
  );
});

test("nav tree: a menu opened on a place's row gives the focus back to the place when it closes", async () => {
  await withPage(async (page) => {
    await place(page, "Projekte").locator(":scope > .k2-nt-row").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "treeitem");
    expect(await focusedName(page)).toBe("Projekte");
  });
});

test("nav tree: the menu key on a place leaves the menu to the context menu event: one menu opens", async () => {
  await withPage(async (page) => {
    await place(page, "Projekte").focus();
    await page.evaluate(() => {
      const item = document.activeElement;
      item?.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true, cancelable: true }));
      // Firefox and Windows send the context menu event after the key, to the focused place
      item?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await page.getByRole("menuitem", { name: "Umbenennen" }).first().waitFor();
    await settled(page);
    expect(await page.getByRole("menu").count()).toBe(1);
  });
});
