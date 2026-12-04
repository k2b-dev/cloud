import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-focus.client";

// A row that goes away while it holds the focus hands it on (test/v2-row-focus.client.tsx): to the same deed of the
// row after it, else of the row before it, both as they stood before the change; else to the list, the table or its
// empty state, which says that no entry is left. A row that goes while another one holds the focus moves nothing.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Scene = NonNullable<Window["__rowFocusScene"]>;
const withPage = async (scene: Scene, run: (page: Page) => Promise<void>, width = 1024) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((scene) => {
      window.__rowFocusScene = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where the focus stands: the row it is in (its first words) and the control, or the list, table or empty state. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return "body";
    if (active.matches('.k2-list, table, [data-k2-part="Empty"]'))
      return `${active.getAttribute("aria-label") ?? active.textContent?.trim()} (tabindex ${active.getAttribute("tabindex")})`;
    const row = active.closest(".k2-row, tr");
    const name = row?.querySelector(".k2-row-title, td:not([data-select])")?.textContent?.trim();
    return `${name} · ${active.tagName === "A" ? "link" : active.matches(".k2-row-open") ? "open" : active.textContent?.trim()}`;
  });
const said = (page: Page, news: string) =>
  page.waitForFunction((text) => document.querySelector('[data-k2-news="polite"]')?.textContent === text, news, { timeout: 2000 });
const deed = (page: Page, list: string, row: string, name = "Löschen") => {
  const rows = page
    .locator(`[aria-label="${list}"]`)
    .locator(".k2-row, tr")
    .filter({ hasText: new RegExp(`^${row}(?!\\d)`) });
  return name === "link" ? rows.locator("a[href]").first() : rows.getByRole("button", { name });
};
const remove = (page: Page, list: Parameters<NonNullable<Window["__rowFocus"]>>[0], keys: string[]) =>
  page.evaluate(([list, keys]) => window.__rowFocus?.(list, keys), [list, keys] as const);
/** Scrolls the page's scroller far down, as a person does while a row far above keeps the focus. */
const scrollFar = (page: Page, selector: string) =>
  page.evaluate(async (selector) => {
    const scroller = document.querySelector<HTMLElement>(selector)!;
    scroller.scrollTop = 6000;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, selector);

test("list: the deed of the row after, else before; a row that goes elsewhere moves nothing; the last one leaves the focus on the list", async () => {
  await withPage("main", async (page) => {
    // a middle row is deleted: its neighbour's "Löschen"
    await deed(page, "Personen", "Bert").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Carla · Löschen");
    // the last row leaves with a live update while its link has the focus: the link of the row before it
    await deed(page, "Personen", "Dora", "link").focus();
    await remove(page, "list", ["Dora"]);
    expect(await focus(page)).toBe("Carla · link");
    // another row leaves while Anna's deed holds the focus: it stays
    await deed(page, "Personen", "Anna").focus();
    await remove(page, "list", ["Carla"]);
    expect(await focus(page)).toBe("Anna · Löschen");
    // the only row: the list itself, and it says so
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Personen (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});

test("list: the deed with the same name wins over the one at the same place", async () => {
  await withPage("main", async (page) => {
    // "Angebot" has [link, Löschen]; "Rechnung" has [link, Bearbeiten, Löschen]
    await deed(page, "Aufgaben", "Angebot").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Rechnung · Löschen");
  });
});

test("list: rows that go together are judged as they stood before; the focused row's own neighbour wins", async () => {
  await withPage("main", async (page) => {
    // A B C D E, the focus on E; B and E go at once: D stood before E, C did not
    await deed(page, "Buchstaben", "E").focus();
    await remove(page, "letters", ["B", "E"]);
    expect(await focus(page)).toBe("D · Löschen");
  });
});

test("table: the same deed of the row after, else before, else the table, which says no entry is left", async () => {
  await withPage("main", async (page) => {
    await deed(page, "Möbel", "Stuhl").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Lampe · Löschen");
    // the last row: the row before it
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Tisch · Löschen");
    // the only row
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Möbel (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});

test("table with an empty state: its last row hands the focus to the state that takes the table's place", async () => {
  await withPage("main", async (page) => {
    await deed(page, "Ablage", "Letzter").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Die Ablage ist leer. (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});

test("virtual list: the deed of the row after, also when a filter takes its neighbours with it", async () => {
  await withPage("virtual", async (page) => {
    await deed(page, "Einträge", "Eintrag 3").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Eintrag 4 · Löschen");
    // a filter takes the focused row and the two after it at once
    await deed(page, "Einträge", "Eintrag 4", "link").focus();
    await remove(page, "virtual", ["Eintrag 4", "Eintrag 5", "Eintrag 6"]);
    expect(await focus(page)).toBe("Eintrag 7 · link");
    // a live removal of other rows moves nothing
    await remove(page, "virtual", ["Eintrag 1", "Eintrag 9"]);
    expect(await focus(page)).toBe("Eintrag 7 · link");
    // every row goes
    await remove(
      page,
      "virtual",
      Array.from({ length: 300 }, (_, at) => `Eintrag ${at + 1}`),
    );
    expect(await focus(page)).toBe("Einträge (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});

test("virtual list: a focused row far above the window hands on to its neighbour in the data, not to a row in view", async () => {
  await withPage("virtual", async (page) => {
    await deed(page, "Einträge", "Eintrag 3").focus();
    await scrollFar(page, ".k2-pane > .k2-scroll");
    await remove(page, "virtual", ["Eintrag 3"]);
    expect(await focus(page)).toBe("Eintrag 4 · Löschen");
  });
});

test("virtual table: a focused row far above the window hands on to its neighbour in the data", async () => {
  await withPage("table-virtual", async (page) => {
    await deed(page, "Lager", "Artikel 3").focus();
    await scrollFar(page, ".k2-table-scroll");
    await remove(page, "stock", ["Artikel 3"]);
    expect(await focus(page)).toBe("Artikel 4 · Löschen");
  });
});

test("table: an app's deed goes to the same deed, not to the row's open button that bears the same words", async () => {
  await withPage("main", async (page) => {
    // the row "Löschen" opens with a button that its first cell names "Löschen"
    await deed(page, "Belege", "Angebot").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Löschen · Löschen");
  });
});

test("list: the app's words changed their language before the row went; the same deed still takes the focus", async () => {
  await withPage("main", async (page) => {
    // "Angebot" has [link, Löschen]; "Rechnung" has [link, Bearbeiten, Löschen]
    await deed(page, "Aufträge", "Angebot").focus();
    await page.evaluate(() => window.__rowFocusLanguage?.("en"));
    await remove(page, "orders", ["Angebot"]);
    expect(await focus(page)).toBe("Rechnung · Delete");
  });
});

for (const scene of ["unkeyed-virtual", "unkeyed-paging"] as const)
  test(`${scene}: a table without rowKey hands B's deed to C, not to the row that took C's place`, async () => {
    await withPage(scene, async (page) => {
      await deed(page, "Ohne Schlüssel", "B").focus();
      await page.keyboard.press("Enter");
      expect(await focus(page)).toBe("C · Löschen");
    });
  });

for (const scene of ["phone-virtual", "phone-paging"] as const)
  test(`${scene}: a phone row hands its link on to the next row, also from far above the window, and the last one to the list`, async () => {
    const list = scene === "phone-paging" ? "paged" : "stock";
    await withPage(
      scene,
      async (page) => {
        await deed(page, "Lager", "Artikel 2", "link").focus();
        await remove(page, list, ["Artikel 2"]);
        expect(await focus(page)).toBe("Artikel 3 · link");
        await scrollFar(page, ".k2-pane > .k2-scroll");
        // the paging table reached its end and loaded its second page meanwhile
        if (scene === "phone-paging") {
          await page.waitForFunction(() => window.__rowFocusPages === 2);
          await settled(page);
        }
        await remove(page, list, ["Artikel 3"]);
        expect(await focus(page)).toBe("Artikel 4 · link");
        await remove(
          page,
          list,
          Array.from({ length: 300 }, (_, at) => `Artikel ${at + 1}`),
        );
        expect(await focus(page)).toBe("Lager (tabindex -1)");
        await said(page, "Keine Einträge mehr.");
      },
      390,
    );
  });
