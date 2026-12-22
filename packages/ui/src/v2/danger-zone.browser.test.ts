import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-danger-zone.client";
import { measureV2Layout } from "./testing";

// The deeds that cannot be taken back (test/v2-danger-zone.client.tsx): a named frame with a thin edge in the colour of
// wrong on the text edge, a row per deed with its words and its button at the end, one line between the rows and none
// after the last; the buttons speak in the colour of wrong and act on a press.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-danger-zone.client.tsx", "dom"), launchBrowser()]);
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
  test(`${width} px: a framed zone on the text edge, a row per deed, its button in the colour of wrong`, async () => {
    await withPage(width, async (page) => {
      const zone = page.getByRole("group", { name: "Gefahrenbereich" });
      const found = await zone.evaluate((frame) => {
        const style = getComputedStyle(frame);
        const head = frame.closest(".k2-sec")!.querySelector<HTMLElement>(".k2-sh h2, .k2-sh")!;
        const headText = document.createRange();
        headText.selectNodeContents(head.querySelector("h2") ?? head);
        const rows = [...frame.querySelectorAll<HTMLElement>(":scope > .k2-danger-row")];
        return {
          edge: Math.round(frame.getBoundingClientRect().left) === Math.round(headText.getBoundingClientRect().left),
          frame: [style.borderTopWidth, style.borderTopStyle],
          lines: rows.map((row) => getComputedStyle(row).borderTopWidth),
          button: getComputedStyle(rows[0]!.querySelector(".k2-btn")!).color,
          // the button stands at the end of its row
          // the frame is the zone's end: the section it ends draws no line of its own under it (no second line 9 px below)
          sectionLine: getComputedStyle(frame.closest(".k2-sec")!).borderBottomWidth,
          end: rows.every((row) => {
            const button = row.querySelector(".k2-btn")!.getBoundingClientRect();
            return Math.abs(button.right - (row.getBoundingClientRect().right - 16)) <= 1;
          }),
        };
      });
      expect(found).toEqual({
        edge: true,
        frame: ["1px", "solid"],
        lines: ["0px", "1px"],
        button: "rgb(184, 8, 32)",
        sectionLine: "0px",
        end: true,
      });
      await zone.getByRole("button", { name: "Space löschen" }).click();
      expect(await page.evaluate(() => window.__k2DangerPressed)).toEqual(["delete"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("an unframed deed that destroys speaks in the colour of wrong on no ground and no edge", async () => {
  await withPage(1440, async (page) => {
    const found = await page.evaluate(() => {
      const root = document.createElement("div");
      root.innerHTML =
        '<button class="k2-btn" data-variant="ghost" data-danger>Löschen</button>' +
        '<button class="k2-btn" data-variant="text" data-danger>Löschen</button>' +
        '<button class="k2-btn" data-variant="ghost">Abbrechen</button>' +
        '<span id="bad" style="color: var(--k2-button-danger)">x</span>';
      document.body.append(root);
      const look = (element: Element) => {
        const style = getComputedStyle(element);
        return [style.color, style.backgroundColor, style.borderTopColor];
      };
      const [ghost, text, plain] = [...root.querySelectorAll(".k2-btn")].map(look);
      return { ghost, text, plain, bad: getComputedStyle(root.querySelector("#bad")!).color };
    });
    expect(found.ghost![0]).toBe(found.bad);
    expect(found.text![0]).toBe(found.bad);
    for (const look of [found.ghost!, found.text!]) {
      expect(look[1]).toBe("rgba(0, 0, 0, 0)");
      expect(look[2]).toBe("rgba(0, 0, 0, 0)");
    }
    expect(found.plain![0]).not.toBe(found.bad);
  });
});
