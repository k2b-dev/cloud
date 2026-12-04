import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tools.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The deeds at a card's corner (test/v2-tools.client.tsx): `Tools` makes its icon buttons 28 px where no bar stands, and
// on a touch screen gives each 44 px to touch without growing or moving the card's head.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; } [data-card] { margin: 16px; } [data-card-head] { display: flex; align-items: center; justify-content: space-between; gap: 8px; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tools.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (width: number, touch: boolean) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch });
  page.setDefaultTimeout(2000);
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Mounted === true);
  await settled(page);
  return page;
};

const measure = (page: Page) =>
  page.evaluate(() => {
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      return `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`;
    };
    const tools = document.querySelector<HTMLElement>(".k2-tools")!;
    const style = getComputedStyle(tools);
    return {
      head: rect(document.querySelector("[data-card-head]")!),
      tools: rect(tools),
      toolsOwn: [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth],
      buttons: [...tools.querySelectorAll<HTMLElement>(".k2-btn")].map((button) => {
        const hit = getComputedStyle(button, "::after");
        return {
          name: button.getAttribute("aria-label"),
          box: rect(button),
          hit: hit.content === "none" ? null : `${hit.top} ${hit.right} ${hit.bottom} ${hit.left}`,
        };
      }),
      body: Math.round(document.querySelector("[data-card] > .k2-btn")!.getBoundingClientRect().height),
    };
  });

const size = (box: string) => box.split(" ")[1] ?? box;
const height = (box: string) => box.split("x")[1];

for (const width of [1440, 390])
  test(`at ${width} Tools makes a card's icon buttons 28 px and adds no height, padding or line of its own`, async () => {
    const page = await open(width, false);
    try {
      const found = await measure(page);
      expect(found.buttons.map((one) => [one.name, size(one.box)])).toEqual([
        ["Karte bearbeiten", "28x28"],
        ["Weitere Aktionen", "28x28"],
      ]);
      // no hit area beyond the button where the pointer is fine
      expect(found.buttons.every((one) => one.hit === null)).toBe(true);
      // Tools is exactly as tall as its buttons, and the head as tall as Tools: no padding, line or height of its own
      expect(height(found.tools)).toBe("28");
      expect(found.toolsOwn).toEqual(["0px", "0px", "0px", "0px"]);
      expect(height(found.head)).toBe("28");
      // a button outside Tools keeps the normal size: the place decides, not the button
      expect(found.body).toBe(36);
      await page.getByRole("button", { name: "Karte bearbeiten" }).click();
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Kopieren" }).click();
      expect(await page.evaluate(() => window.__k2Pressed)).toEqual(["edit", "copy"]);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("on a touch screen Tools keeps its buttons at 28 px, gives a finger 44 px around each, and moves nothing", async () => {
  const fine = await open(390, false);
  const before = await measure(fine);
  await fine.close();
  const page = await open(390, true);
  try {
    const found = await measure(page);
    expect(found.buttons.map((one) => one.hit)).toEqual(found.buttons.map(() => "-8px -8px -8px -8px"));
    // the card's head, Tools and every button stand where and as large as with a fine pointer
    expect({ head: found.head, tools: found.tools, buttons: found.buttons.map((one) => one.box) }).toEqual({
      head: before.head,
      tools: before.tools,
      buttons: before.buttons.map((one) => one.box),
    });
    // a tap 6 px above the button, inside its hit area, presses it
    const box = (await page.getByRole("button", { name: "Karte bearbeiten" }).boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y - 6);
    expect(await page.evaluate(() => window.__k2Pressed)).toEqual(["edit"]);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    expect(await describeV2Page(page)).not.toContain("cuts its label");
  } finally {
    await page.close();
  }
});
