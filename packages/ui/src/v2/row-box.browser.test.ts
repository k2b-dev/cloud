import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-box.client";

// RowBox at its worst (test/v2-row-box.client.tsx): seven fields with long labels, a text without a break, an amount of
// eight figures, a wrong, a missing and a locked cell, and an empty editor. At 1440 px it is a table; at 390 px (a
// finger) its rows stack in floors. In both, nothing leaves its cell or the page, no two fields touch, and each control
// keeps its name.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-box.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number) => {
  const phone = width < 1024;
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return { page, errors };
};

/** What the drawn editor gets wrong: a field over another, a cell's text or control cut or outside it, rows that touch. */
const problems = (page: Page) =>
  page.locator(".k2-rowbox").evaluateAll((editors) => {
    const found: string[] = [];
    for (const editor of editors) {
      const column = editor.getBoundingClientRect();
      const rows = [...editor.querySelectorAll<HTMLElement>(".k2-rowbox-row")];
      rows.forEach((row, index) => {
        const box = row.querySelector<HTMLElement>(".k2-rowbox-box")!.getBoundingClientRect();
        if (box.left < column.left - 0.5 || box.right > column.right + 0.5) found.push(`row ${index} leaves its column`);
        const next = rows[index + 1]?.getBoundingClientRect();
        if (next && next.top - row.getBoundingClientRect().bottom < 7.5) found.push(`row ${index} touches the next`);
        const cells = [...row.querySelectorAll<HTMLElement>(".k2-rowbox-c")].filter((cell) => cell.getBoundingClientRect().width > 0);
        cells.forEach((cell, at) => {
          const area = cell.getBoundingClientRect();
          const name = `cell ${at} of row ${index}`;
          if (area.left < box.left - 0.5 || area.right > box.right + 0.5 || area.bottom > box.bottom + 0.5)
            found.push(`${name} leaves its box`);
          for (const other of cells.slice(at + 1)) {
            const them = other.getBoundingClientRect();
            const across = Math.min(area.right, them.right) - Math.max(area.left, them.left);
            const down = Math.min(area.bottom, them.bottom) - Math.max(area.top, them.top);
            if (across > 0.5 && down > 0.5) found.push(`${name} lies over another cell`);
          }
          // a control or a value is never cut; a long label ends in an ellipsis (its own `text-overflow`)
          for (const part of cell.querySelectorAll<HTMLElement>("input:not([aria-hidden]):not([tabindex='-1']), textarea, .k2-input-value"))
            if (part.clientWidth > 0 && part.scrollWidth > part.clientWidth + 1) found.push(`${name}: its control is cut`);
          const label = cell.querySelector<HTMLElement>(".k2-rowbox-l");
          if (label && getComputedStyle(label).clipPath === "none") {
            const style = getComputedStyle(label);
            if (label.scrollWidth > label.clientWidth + 1 && style.textOverflow !== "ellipsis") found.push(`${name}: its label is cut`);
          }
          if (cell.querySelector(".k2-input")) return;
          const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
          for (let text = words.nextNode(); text; text = words.nextNode()) {
            if (text.parentElement?.closest(".k2-rowbox-l")) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            for (const rect of range.getClientRects())
              if (rect.left < area.left - 0.5 || rect.right > area.right + 0.5) found.push(`${name}: its text leaves it`);
          }
        });
      });
      // a column's head stays over its column
      const head = editor.querySelector<HTMLElement>(".k2-rowbox-head");
      if (head && head.getBoundingClientRect().height > 0)
        for (const span of head.querySelectorAll<HTMLElement>("span")) {
          const own = span.getBoundingClientRect();
          if (own.right > column.right + 0.5) found.push("a head leaves the editor");
        }
    }
    return found;
  });

for (const width of [1440, 390])
  test(`a row box of seven fields with long labels and values stays whole at ${width} px`, async () => {
    const { page, errors } = await open(width);
    try {
      expect(await problems(page)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // a table at 1440, floors at 390: the head shows only over a table, each stacked field shows its label
      await page
        .locator(".k2-rowbox-head")
        .first()
        .waitFor({ state: width > 768 ? "visible" : "hidden" });
      await page
        .getByText("Menge in Einheiten", { exact: true })
        .nth(width > 768 ? 0 : 1)
        .waitFor({ state: "visible" });
      // each control keeps its name, its problem and its state
      const quantity = page.getByRole("textbox", { name: "Menge in Einheiten, Position 2", exact: true });
      expect(await quantity.getAttribute("aria-invalid")).toBe("true");
      await page.getByText("Die Menge „zwei“ ist keine Zahl.", { exact: true }).waitFor({ state: "visible" });
      expect(await page.getByRole("combobox", { name: "Einheit der Menge, Position 3", exact: true }).count()).toBe(1);
      expect(
        await page
          .getByRole("textbox", { name: "Einzelpreis netto in Euro, Position 3", exact: true })
          .evaluate((element) => (element as HTMLInputElement).required),
      ).toBe(false);
      // the empty editor: its sentence and the way to the first row
      await page.getByText("Noch kein Konto.", { exact: true }).waitFor({ state: "visible" });
      await page.getByRole("button", { name: "Konto hinzufügen", exact: true }).click();
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.closest(".k2-rowbox-c") !== null)).toBe(true);
      expect(await page.getByRole("textbox", { name: "IBAN, Konto 1", exact: true }).count()).toBe(1);
      expect(await problems(page)).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("at 390 px a finger reaches each row's menu in a 44 px area inside the box, beside the first field's text", async () => {
  const { page, errors } = await open(390);
  try {
    const row = page.locator(".k2-rowbox-row").first();
    const menu = (await row.getByRole("button", { name: "Weitere Aktionen, Position 1", exact: true }).boundingBox())!;
    const box = (await row.locator(".k2-rowbox-box").boundingBox())!;
    const text = (await row.getByRole("textbox", { name: "Beschreibung der Leistung oder des Artikels, Position 1" }).boundingBox())!;
    expect(Math.round(menu.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(menu.height)).toBeGreaterThanOrEqual(44);
    expect(menu.x + menu.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(menu.y).toBeGreaterThanOrEqual(box.y - 0.5);
    // the text wraps before the menu
    const written = await row.locator("textarea").evaluate((area) => {
      const style = getComputedStyle(area);
      return area.getBoundingClientRect().right - parseFloat(style.paddingInlineEnd);
    });
    expect(written).toBeLessThanOrEqual(menu.x + 0.5);
    expect(text.width).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("Enter on a Select in the last cell of the last row opens it and adds no row", async () => {
  const { page, errors } = await open(1440);
  try {
    const editor = page.getByRole("group", { name: "Telefonnummern", exact: true });
    await editor.getByRole("combobox", { name: "Art, Nummer 1", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("listbox").waitFor({ state: "visible" });
    expect(await editor.locator(".k2-rowbox-row").count()).toBe(1);
    await page.keyboard.press("Escape");
    // a one-line text field in the last cell still adds the next row
    await page.getByRole("textbox", { name: "Menge in Einheiten, Position 3", exact: true }).fill("4");
    await page.getByRole("textbox", { name: "Einzelpreis netto in Euro, Position 3", exact: true }).fill("2,00");
    await page.getByRole("textbox", { name: "Einzelpreis netto in Euro, Position 3", exact: true }).press("Enter");
    await page.getByRole("group", { name: "Position 4", exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("removing the last row where none can be added leaves the focus on the editor, named by its label", async () => {
  const { page, errors } = await open(1440);
  try {
    await page.getByRole("button", { name: "Weitere Aktionen, Kennung 1", exact: true }).click();
    await page.getByRole("menuitem", { name: "Entfernen", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Kennungen");
    const focused = await page.evaluate(() => ({
      role: document.activeElement?.getAttribute("role"),
      rows: document.activeElement?.querySelectorAll(".k2-rowbox-row").length,
    }));
    expect(focused).toEqual({ role: "group", rows: 0 });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);
