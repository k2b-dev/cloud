import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-focus.client";

// A row that goes away while it holds the focus hands it on (test/v2-row-focus.client.tsx): to the same deed of the
// row after it, else of the row before it, else to the list or table, which says that no entry is left. A row that
// goes while another one holds the focus moves nothing.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-focus.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where the focus stands: the row it is in (its first words) and the control, or the list or table itself. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return "body";
    if (active.matches(".k2-list, table")) return `${active.getAttribute("aria-label")} (tabindex ${active.getAttribute("tabindex")})`;
    const row = active.closest(".k2-row, tr");
    const name = row?.querySelector(".k2-row-title, td:not([data-select])")?.textContent?.trim();
    return `${name} · ${active.tagName === "A" ? "link" : active.textContent?.trim()}`;
  });
const said = (page: Page, news: string) =>
  page.waitForFunction((text) => document.querySelector('[data-k2-news="polite"]')?.textContent === text, news, { timeout: 2000 });
const deed = (page: Page, list: string, row: string, name: "Löschen" | "link") => {
  const rows = page.locator(`[aria-label="${list}"]`).locator(".k2-row, tr").filter({ hasText: row });
  return name === "link" ? rows.locator("a[href]").first() : rows.getByRole("button", { name: "Löschen" });
};

test("list: the deed of the row after, else before; a row that goes elsewhere moves nothing; the last one leaves the focus on the list", async () => {
  await withPage(async (page) => {
    // a middle row is deleted: its neighbour's "Löschen"
    await deed(page, "Personen", "Bert", "Löschen").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Carla · Löschen");
    // the last row leaves with a live update while its link has the focus: the link of the row before it
    await deed(page, "Personen", "Dora", "link").focus();
    await page.evaluate(() => window.__rowFocus?.list(["Dora"]));
    expect(await focus(page)).toBe("Carla · link");
    // another row leaves while Anna's deed holds the focus: it stays
    await deed(page, "Personen", "Anna", "Löschen").focus();
    await page.evaluate(() => window.__rowFocus?.list(["Carla"]));
    expect(await focus(page)).toBe("Anna · Löschen");
    // the only row: the list itself, and it says so
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Personen (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});

test("table: the same deed of the row after, else before, else the table, which says no entry is left", async () => {
  await withPage(async (page) => {
    await deed(page, "Möbel", "Stuhl", "Löschen").focus();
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

test("virtual list: the deed of the row after, also when a filter takes its neighbours with it", async () => {
  await withPage(async (page) => {
    await deed(page, "Einträge", "Eintrag 3", "Löschen").focus();
    await page.keyboard.press("Enter");
    expect(await focus(page)).toBe("Eintrag 4 · Löschen");
    // a filter takes the focused row and the two after it at once
    await deed(page, "Einträge", "Eintrag 4", "link").focus();
    await page.evaluate(() => window.__rowFocus?.virtual(["Eintrag 4", "Eintrag 5", "Eintrag 6"]));
    expect(await focus(page)).toBe("Eintrag 7 · link");
    // a live removal of other rows moves nothing
    await page.evaluate(() => window.__rowFocus?.virtual(["Eintrag 1", "Eintrag 9"]));
    expect(await focus(page)).toBe("Eintrag 7 · link");
    // every row goes
    await page.evaluate(() => window.__rowFocus?.virtual(Array.from({ length: 300 }, (_, at) => `Eintrag ${at + 1}`)));
    expect(await focus(page)).toBe("Einträge (tabindex -1)");
    await said(page, "Keine Einträge mehr.");
  });
});
