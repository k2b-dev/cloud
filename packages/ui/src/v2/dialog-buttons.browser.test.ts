import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-buttons.client";

// The buttons of a dialog's foot (v2-dialog-buttons.client.tsx): those that do not fit side by side stand below each other,
// the main one last, and every label is read whole.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-buttons.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type State = Window["__k2ButtonsStart"];

const withPage = async (width: number, start: State, run: (page: Page) => Promise<void>, height = width < 1024 ? 844 : 900) => {
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((state) => {
      window.__k2ButtonsStart = state;
    }, start);
    await page.addScriptTag({ content: client });
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const feet: Record<string, string[]> = {
  "two long labels": ["Weiter bearbeiten", "Änderungen verwerfen und schließen"],
  "three buttons": ["Abbrechen", "!Endgültig löschen", "Änderungen speichern und veröffentlichen"],
  "four buttons": ["Abbrechen", "!Endgültig löschen", "Als Vorlage speichern", "Änderungen veröffentlichen"],
  "one very long word": ["Abbrechen", "Datenschutzgrundverordnungseinwilligungsbestätigung"],
};

/** Every button's box, and whether its words lie inside it and it inside the dialog. */
const buttons = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>(".k2-dialog")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>('.k2-dialog [data-slot="foot"] .k2-btn')].map((button) => {
      const box = button.getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(button);
      const whole = [...words.getClientRects()].every((line) => line.left >= box.left - 0.5 && line.right <= box.right + 0.5);
      return {
        top: box.top,
        bottom: box.bottom,
        left: box.left,
        width: Math.round(box.width),
        height: Math.round(box.height),
        whole: whole && box.left >= dialog.left - 0.5 && box.right <= dialog.right + 0.5,
      };
    });
  });

for (const [name, foot] of Object.entries(feet))
  for (const [width, text] of [
    [1440, 100],
    [390, 100],
    [320, 100],
    [390, 200],
  ] as const)
    test(`${width} px, text at ${text} %, ${name}: every label is whole, and the buttons keep their order`, async () => {
      await withPage(width, { foot }, async (page) => {
        // v2 sizes its type in pixels: twice the buttons' words stand for text at 200 %
        if (text === 200) await page.addStyleTag({ content: ".k2-ui .k2-dialog .k2-btn { font-size: 26px; line-height: 32px; }" });
        await settled(page);
        const all = await buttons(page);
        expect(all.map((button) => button.whole)).toEqual(foot.map(() => true));
        // reading order is the keyboard's order: each one stands after the one before it, or on a line under it
        for (let index = 1; index < all.length; index++) {
          const [before, button] = [all[index - 1]!, all[index]!];
          if (button.top < before.bottom - 0.5) expect(button.left).toBeGreaterThan(before.left);
          else expect(button.top - before.bottom).toBeGreaterThanOrEqual(12);
        }
      });
    }, 20_000);

test("buttons that fit side by side keep their line and size", async () => {
  for (const width of [1440, 390])
    await withPage(width, {}, async (page) => {
      const [cancel, main] = await buttons(page);
      expect(main!.top).toBe(cancel!.top);
      expect([cancel!.height, main!.height]).toEqual(width < 1024 ? [48, 48] : [36, 36]);
      // on the sheet the main one takes the room the other leaves; in the middle of the window each is as wide as its words
      if (width < 1024) expect(main!.width).toBeGreaterThan(2 * cancel!.width);
      else expect(main!.width).toBeLessThan(2 * cancel!.width);
    });
}, 20_000);

test("in a touch workspace the main button takes the room the other leaves", async () => {
  for (const width of [1440, 390])
    await withPage(width, { touch: true }, async (page) => {
      const [cancel, main] = await buttons(page);
      expect(main!.top).toBe(cancel!.top);
      // the other one is as wide as its words: what it is when nothing may make it grow (engines round halves apart)
      await page.addStyleTag({ content: ".k2-ui .k2-ws .k2-dialog .k2-bar-end > .k2-btn:first-child { flex: none !important; }" });
      await settled(page);
      const fixed = await buttons(page);
      for (const [index, button] of [cancel!, main!].entries()) expect(Math.abs(fixed[index]!.width - button.width)).toBeLessThanOrEqual(1);
      expect(main!.width).toBeGreaterThan(1.5 * cancel!.width);
    });
}, 20_000);

// a small phone with the keyboard open leaves a sheet this little height
test("in a low sheet, stacked buttons leave a field its room, and the main one is still reached", async () => {
  for (const [width, height] of [
    [390, 400],
    [320, 320],
  ] as const)
    for (const touch of [false, true])
      await withPage(
        width,
        { foot: feet["four buttons"], touch },
        async (page) => {
          const room = await page.evaluate(() => {
            const content = document.querySelector(".k2-dialog-body")!.getBoundingClientRect();
            return content.height - document.querySelector(".k2-dialog-body input")!.getBoundingClientRect().height;
          });
          expect(room).toBeGreaterThanOrEqual(0);
          const main = page.locator('.k2-dialog [data-slot="foot"] .k2-btn').last();
          await main.focus();
          await settled(page);
          const box = (await main.boundingBox())!;
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(height + 0.5);
        },
        height,
      );
}, 20_000);
