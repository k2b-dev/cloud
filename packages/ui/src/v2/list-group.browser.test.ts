import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-list-group.client";
import { measureV2Layout } from "./testing";

// Groups inside one list (ListGroup, test/v2-list-group.client.tsx): a small quiet label with its count over its
// rows, a quiet line under it; the line of the row before a group is not in sight, so no two lines meet.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-list-group.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

for (const width of [1440, 1024, 390])
  test(`${width} px: a quiet label with its count over each group, one line under it, none above`, async () => {
    await withPage(width, async (page) => {
      const list = page.getByRole("list", { name: "Aktivität" });
      // the labels are entries of the list, with their count
      expect(await list.getByRole("listitem").allTextContents()).toEqual([
        "Heute20",
        "ada.renz hat das Konto jonas.kern angelegt",
        "felix.thal hat ein Mitglied zu Werkstatt hinzugefügt",
        "lena.hartwig wollte das Passwort von mira.solberg zurücksetzen",
        "Gestern1.284",
        "felix.thal hat einen API Key von Rechnungs-Import widerrufen",
        "lena.hartwig hat das Konto lena.hartwig bearbeitet",
      ]);
      const found = await page.evaluate(() => {
        const groups = [...document.querySelectorAll<HTMLElement>(".k2-list-group")];
        const style = getComputedStyle(groups[0]!);
        const before = groups[1]!.previousElementSibling as HTMLElement;
        const row = before.getBoundingClientRect();
        // the row's own line is not in sight: it draws none, or the label stands on its last pixel
        const atLine = document.elementFromPoint(row.left + 40, row.bottom - 0.5);
        const noLine = getComputedStyle(before).borderBottomWidth === "0px";
        return {
          type: `${style.fontSize} ${style.fontWeight}`,
          quiet: style.color !== getComputedStyle(document.querySelector(".k2-row")!).color,
          under: groups.map((group) => getComputedStyle(group).borderBottomWidth),
          rowLineHidden: noLine || atLine === groups[1] || groups[1]!.contains(atLine),
        };
      });
      expect(found).toEqual({ type: "12px 600", quiet: true, under: ["1px", "1px"], rowLineHidden: true });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
