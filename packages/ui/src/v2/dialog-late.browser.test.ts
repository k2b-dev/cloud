import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-dialog-late.client";

// A dialog takes the height of its loaded content, also when a status in its foot comes or goes before it, with it or
// after it (Dialog late, test/v2-dialog-late.client.tsx). A status that changes while the content stays the same does
// not move the field in use.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

const short = "Es fehlt: Begründung.";
const long = "Es fehlt noch die Begründung für diese Änderung. Ohne sie wird die Anfrage nicht gesendet, bitte ergänze sie.";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-dialog-late.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type State = Window["__k2LateStart"];

const withPage = async (width: number, start: State, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: width < 1024 ? 844 : 900 } });
  try {
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((state) => {
      window.__k2LateStart = state;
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

const set = async (page: Page, state: State) => {
  await page.evaluate((next) => window.__k2Set!(next), state);
  await page.waitForFunction(() => [...document.images].every((image) => image.complete));
  await settled(page);
};

/** What of the content is out of sight, and the height of the dialog. */
const read = (page: Page) =>
  page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>(".k2-dialog")!;
    const body = dialog.querySelector<HTMLElement>(".k2-dialog-body")!;
    return { hidden: body.scrollHeight - body.clientHeight, height: dialog.offsetHeight };
  });

const scenes: [name: string, start: State, steps: State[]][] = [
  ["content and status in one update", {}, [{ fields: 5, status: short }]],
  ["a status that wraps, with the content", {}, [{ fields: 5, status: long }]],
  ["status first, content later", {}, [{ status: long }, { fields: 5 }]],
  ["content first, status later", {}, [{ fields: 5 }, { status: long }]],
  ["a status that leaves as the content comes", { status: short }, [{ fields: 5, status: null }]],
  ["a status that leaves before the content", { status: short }, [{ status: null }, { fields: 5 }]],
  ["a status that leaves after the content", { status: short }, [{ fields: 5 }, { status: null }]],
  ["status first, a picture that loads later", {}, [{ status: long }, { fields: 0, picture: true }]],
  ["content that becomes smaller with a status", { fields: 5 }, [{ fields: 1, status: long }]],
  ["content that becomes smaller after a status", { fields: 5 }, [{ status: long }, { fields: 1 }]],
  ["content that becomes smaller as the status leaves", { fields: 5, status: long }, [{ fields: 1, status: null }]],
];

for (const width of [1440, 390])
  for (const [name, start, steps] of scenes)
    test(`${width} px, ${name}: the dialog is as high as one that opens like that`, async () => {
      const end: State = Object.assign({}, start, ...steps);
      let fresh = 0;
      await withPage(width, end, async (page) => {
        await page.waitForFunction(() => [...document.images].every((image) => image.complete));
        fresh = (await read(page)).height;
      });
      await withPage(width, start, async (page) => {
        for (const step of steps) await set(page, step);
        const now = await read(page);
        expect(now.hidden).toBeLessThanOrEqual(0);
        if (!end.picture) expect(now.height).toBe(fresh);
      });
    }, 20_000);

for (const width of [1440, 390])
  test(`${width} px: a status that changes under a cursor moves nothing, and other content is shown whole again`, async () => {
    await withPage(width, {}, async (page) => {
      await set(page, { fields: 5, status: "Entwurf" });
      const input = page.locator(".k2-dialog-body input").nth(1);
      await input.focus();
      await settled(page);
      const box = () => input.boundingBox();
      const before = await box();
      await set(page, { status: long });
      expect(await box()).toEqual(before);
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await settled(page);
      expect(await input.inputValue()).toBe("Wert!");
      expect(await box()).toEqual(before);
      await set(page, { status: "Entwurf" });
      expect(await box()).toEqual(before);
      // while the long status is kept, another part comes: the dialog takes its new height
      await set(page, { status: long });
      await set(page, { fields: 6 });
      expect((await read(page)).hidden).toBeLessThanOrEqual(0);
    });
  }, 20_000);
