import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-lookup-dialog.client";

// A Lookup directly in a Dialog stands on the dialog's text edge, as its title and its buttons do (Mail's "Verknüpfen",
// Accounts' "Mitglieder hinzufügen"): the search field's box and the words of "Gewählt", "Treffer", the rows and the
// hint. In a popover or a filter it keeps the popover's geometry.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-lookup-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`at ${width} a lookup in a dialog stands on the edge of the dialog's title and buttons`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      const dialog = page.getByRole("dialog", { name: "Mitglieder hinzufügen" });
      await dialog.getByRole("option", { name: "Ben Schulz" }).waitFor();
      await settled(page);
      const edges = await dialog.evaluate((element) => {
        const frame = element.getBoundingClientRect();
        const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
        // where the words of a part start: its box and its padding
        const words = (selector: string) => {
          const part = element.querySelector(selector)!;
          return part.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(part).paddingLeft);
        };
        const left = (x: number) => Math.round(x - frame.left - element.clientLeft);
        const right = (x: number) => Math.round(frame.right - element.clientLeft - x);
        return {
          title: left(box(".k2-dialog-title").left),
          search: left(box(".k2-lookup-search").left),
          heads: [...element.querySelectorAll(".k2-opt-head")].map((head) =>
            left(head.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(head).paddingLeft)),
          ),
          row: left(words(".k2-opt")),
          hint: left(words(".k2-lookup-hint")),
          searchEnd: right(box(".k2-lookup-search").right),
          buttonsEnd: right(box('[data-slot="foot"] .k2-btn[data-variant="primary"]').right),
        };
      });
      const edge = width < 768 ? 16 : 20;
      expect(edges).toEqual({
        title: edge,
        search: edge,
        heads: [edge, edge],
        row: edge,
        hint: edge,
        searchEnd: edges.buttonsEnd,
        buttonsEnd: edges.buttonsEnd,
      });
      expect(edges.buttonsEnd).toBe(edge);
      expect(await dialog.getByRole("searchbox", { name: "Personen suchen" }).getAttribute("placeholder")).toBe("Name oder Adresse");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
