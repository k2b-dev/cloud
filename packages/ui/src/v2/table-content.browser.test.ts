import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-content.client";

// The look of a table's rows ends at the rows: a list, a card, a button or a chip in the details of a row, and in a
// panel, a dialog or a menu that a cell opens, looks as it does beside the table, also under the pointer (#7367).
const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "v2.css"), "utf8"));
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-content.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => browser?.close());

/** What every element in here looks like, by its place in the markup. */
const looks = (root: Locator) =>
  root.evaluate((root) =>
    [root, ...root.querySelectorAll("*")].map((element, at) => {
      const style = getComputedStyle(element);
      return [
        `${at} ${element.tagName.toLowerCase()}.${element.classList[0] ?? ""}`,
        `ink ${style.color}`,
        `ground ${style.backgroundColor}`,
        `size ${style.fontSize}`,
        `weight ${style.fontWeight}`,
        `line ${style.textDecorationLine} ${style.textDecorationColor}`,
        `edges ${style.borderTopColor} ${style.borderBottomColor} ${style.boxShadow}`,
        `pointer ${style.cursor}`,
      ].join(", ");
    }),
  );

const openPage = async (width: number, theme: "light" | "dark") => {
  const page = await browser.newPage({ viewport: { width, height: 1600 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="en" class="${theme}"><head><style>${css}</style><style>html, body { margin: 0; height: 100%; } body { --k2-app: #be123c; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div><script>window.__tableContent = { scene: "foreign" }</script></body></html>`,
  );
  await page.addScriptTag({ content: client });
  await page.mouse.move(width - 1, 1599);
  await settled(page);
  return { page, errors };
};

/** Opens the layer behind this button, reads it with the pointer on `on`, and closes it again. */
const layer = async (page: Page, button: string, on: string) => {
  await page.getByRole("button", { name: button, exact: true }).click();
  const open = page.locator(":is([popover]:popover-open, dialog[open])").last();
  await hoverInPlace(open.getByText(on, { exact: true }).first());
  await settled(page);
  // the frame of a layer may be a bare box around it, which draws nothing
  const drawn = open.locator(":scope:is(.k2-pop, .k2-dialog, .k2-menu), :scope > :is(.k2-pop, .k2-dialog, .k2-menu)").first();
  const found = await looks(drawn);
  await page.keyboard.press("Escape");
  await settled(page);
  return found;
};

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme}, ${width} px: other parts keep their look in the details of a row and in the layers of a cell`, async () => {
      const { page, errors } = await openPage(width, theme);
      try {
        const table = page.locator('[data-copy="table"]');
        const beside = await looks(page.locator('[data-copy="beside"] > [data-parts]'));
        expect(beside.length).toBeGreaterThan(40);
        // the list stands as a list: its rows with a page have a title, which has no line at rest
        const titles = beside.filter((look) => look.includes(".k2-row-title"));
        expect(titles.length).toBeGreaterThan(3);
        expect(titles.filter((look) => look.includes("line underline"))).toEqual([]);

        await table.locator(".k2-row-expand:visible").first().click();
        const details = table.locator("[data-parts]:visible").first();
        await hoverInPlace(table.locator("tbody > tr:visible, .k2-row:visible").filter({ hasText: "Blue Harbor Books" }).first());
        await settled(page);
        expect(await looks(details)).toEqual(beside);
        // with the pointer in the details
        await hoverInPlace(details.getByText("Packed on Tuesday"));
        await settled(page);
        expect(await looks(details)).toEqual(beside);

        for (const [name, on] of [
          ["Panel", "Packed on Tuesday"],
          ["Dialog", "Packed on Tuesday"],
          ["Menu", "Copy"],
        ] as const)
          expect({ name, looks: await layer(page, `${name} of inside`, on) }).toEqual({
            name,
            looks: await layer(page, `${name} of beside`, on),
          });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
