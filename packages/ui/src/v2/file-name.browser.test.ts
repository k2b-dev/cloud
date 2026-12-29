import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-file-name.client";

// File names in one line (test/v2-file-name.client.tsx): without room a name gives way in its middle and its extension
// stays whole, in a table and on a media tile; a media tile carries its deeds behind a "…" and runs their keys; a menu
// for the phone only is there below 1024 px and nowhere else.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-file-name.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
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

for (const width of [1440, 390])
  test(`${width} px: a name without room keeps its extension, in a list and on a tile, in any script`, async () => {
    await withPage(width, async (page) => {
      const names = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-ends")]
          .filter((name) => name.checkVisibility())
          .map((name) => {
            const [start, end] = [name.querySelector<HTMLElement>(".k2-ends-start")!, name.querySelector<HTMLElement>(".k2-ends-end")!];
            const [box, last] = [name.getBoundingClientRect(), end.getBoundingClientRect()];
            const whole = name.querySelector(".k2-hidden-text")!.textContent!;
            const widthOf = (text: string) => {
              const plain = document.createElement("span");
              plain.style.cssText = "position: absolute; white-space: pre";
              plain.textContent = text;
              name.append(plain);
              const { width } = plain.getBoundingClientRect();
              plain.remove();
              return width;
            };
            return {
              whole,
              // what a name with room is narrower than the same words in one piece, such as by a space that got lost
              lost: widthOf(whole) - start.getBoundingClientRect().width - last.width,
              end: end.textContent!,
              endWhole: widthOf(end.textContent!) <= last.width + 0.1 && last.left >= box.left - 1 && last.right <= box.right + 1,
              oneLine: box.height <= 24,
              cut: start.scrollWidth > start.clientWidth,
            };
          }),
      );
      // five of the eight names have something before their extension to give way, once in the list and once as a tile
      expect(names).toHaveLength(10);
      for (const name of names) {
        expect(name).toMatchObject({ endWhole: true, oneLine: true });
        expect(name.whole).toEndWith(name.end);
        expect(name.end).toMatch(/\.(docx|pdf|png|md)$/);
        // never half an emoji
        expect(name.end.isWellFormed()).toBe(true);
        expect(name.end).not.toMatch(/^\u200d/);
        if (!name.cut) expect(name.lost).toBeLessThan(1.5);
      }
      // a wide list has room for some of the long ones, a tile for none
      for (const { whole } of names.filter(({ whole }) => whole.length > 60))
        expect(names.some((name) => name.whole === whole && name.cut)).toBe(true);
      expect(names.filter(({ whole }) => whole === "kurz.md").every(({ cut }) => !cut)).toBe(true);
    });
  });

test("a media tile runs the deeds behind its “…”, and the key of one while it has the focus", async () => {
  await withPage(1440, async (page) => {
    const pressed = () => page.evaluate(() => window.__fileNamePressed);
    await page.getByRole("button", { name: /: kurz\.md$/ }).click();
    await page.getByRole("menuitem", { name: "Herunterladen" }).click();
    expect(await pressed()).toEqual(["download kurz.md"]);
    await page.locator(".k2-tile .k2-row-open", { hasText: "kurz.md" }).focus();
    await page.keyboard.press("F2");
    expect(await pressed()).toEqual(["download kurz.md", "rename kurz.md"]);
    await page.keyboard.press("Enter");
    expect(await pressed()).toEqual(["download kurz.md", "rename kurz.md", "open kurz.md"]);
  });
});

test("a menu for the phone only leaves a wide screen, also while it is open", async () => {
  await withPage(1023, async (page) => {
    const menu = page.getByRole("button", { name: "Sortieren" });
    await menu.click();
    await page.getByRole("menuitem", { name: "Name" }).waitFor();
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.getByRole("menuitem", { name: "Name" }).waitFor({ state: "detached" });
    await menu.waitFor({ state: "hidden" });
  });
});
