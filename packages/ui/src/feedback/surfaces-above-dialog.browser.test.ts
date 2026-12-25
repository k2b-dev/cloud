import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/surfaces-above-dialog.client";
import type {} from "../../test/surfaces-above-dialog-v1.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// What opens above a v2 dialog is a layer above it (#6703): a press in it is no press outside the dialog, and Escape
// closes the top one alone. Mouse and keyboard are the person's real ones: a script's `element.click()` has no
// `pointerdown`, which is what the layers of v2 listen to. The dialogs of `dialogCore` have a file of their own
// (dialog-layers.browser.test.ts).

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8") + readFileSync(resolve(ui, "src/v2/v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let scripts: string[];
beforeAll(async () => {
  [scripts, browser] = await Promise.all([
    Promise.all(["surfaces-above-dialog-v1.client.tsx", "surfaces-above-dialog.client.tsx"].map((entry) => bundleV2Entry(entry, "dom"))),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const receipt = (page: Page) => page.getByRole("dialog", { name: "New receipt" });
const press = (page: Page, name: string) => receipt(page).getByRole("button", { name, exact: true }).click();
/** Beside the dialog, which stands in the middle, and beside a toast at the right edge. */
const beside = { x: 40, y: 860 };
const pressBeside = (page: Page) => page.mouse.click(beside.x, beside.y);
/** How many layers the page has open: 1 is the dialog alone. */
const layers = (page: Page) =>
  page.evaluate(() => (Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2")) as { stack: unknown[] }).stack.length);

/** The page with the v2 dialog open and its field filled; `before` runs while nothing is open yet. */
const withReceipt = async (run: (page: Page) => Promise<void>, before?: (page: Page) => Promise<void>, touch = false) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui k2-ui"><div id="root"></div></body></html>`,
    );
    for (const content of scripts) await page.addScriptTag({ content });
    await before?.(page);
    await page.getByRole("button", { name: "New receipt" }).click();
    await receipt(page).waitFor();
    await page.getByLabel("Subject").fill("Pallets");
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
/** The dialog is open with what was typed, and `count` layers are open in all. */
const kept = async (page: Page, count: number) => {
  await settled(page);
  expect(await receipt(page).count()).toBe(1);
  expect(await page.getByLabel("Subject").inputValue()).toBe("Pallets");
  expect(await layers(page)).toBe(count);
};
const focusInReceipt = (page: Page) => receipt(page).evaluate((dialog) => dialog.contains(document.activeElement));
const receiptGone = async (page: Page) => {
  await receipt(page).waitFor({ state: "hidden" });
  await settled(page);
};

type Surface = {
  name: string;
  open: (page: Page) => Promise<void>;
  /** What a press in the surface lands on. */
  inside: (page: Page) => Locator;
  /** Where in it, when its middle would do something. */
  at?: { x: number; y: number };
  /** The surface is part of the dialog for the stack, and answers Escape on the element the focus is in. */
  own?: boolean;
};
const byButton = (name: string) => (page: Page) => press(page, name);
const edge = { x: 3, y: 3 };
const surfaces: Surface[] = [
  {
    name: "a context menu",
    open: (page) => receipt(page).getByText("Row", { exact: true }).click({ button: "right" }),
    inside: (page) => page.locator(".k2b-context-menu"),
    at: edge,
  },
  { name: "a menu", open: byButton("Sort"), inside: (page) => page.locator(".k2b-dropdown__menu:popover-open"), at: edge },
  { name: "a popover", open: byButton("Panel"), inside: (page) => page.getByText("Text of the panel") },
  { name: "a floating window", open: byButton("Window"), inside: (page) => page.getByText("Text of Notes 1") },
  { name: "a Lightbox in the dialog", open: byButton("Lightbox inside"), inside: (page) => page.getByText("Site plan") },
  { name: "a Lightbox beside the dialog", open: byButton("Lightbox outside"), inside: (page) => page.getByText("Site plan") },
  { name: "a menu of v2", open: byButton("Menu of v2"), inside: (page) => page.getByRole("menu"), at: edge },
  { name: "a popover of v2", open: byButton("Popover of v2"), inside: (page) => page.getByText("Text of v2") },
  {
    name: "the list of a code field",
    open: (page) => page.getByRole("textbox", { name: "Query" }).pressSequentially("s"),
    inside: (page) => page.locator(".k2-codefield-options"),
    at: { x: 2, y: 2 },
    own: true,
  },
  {
    name: "the calendar of a date field",
    open: (page) => receipt(page).locator(".k2b-date-picker, .k2b-date-field").first().getByRole("button").last().click(),
    inside: (page) => receipt(page).locator(".k2b-date-popover:popover-open"),
    at: edge,
  },
  {
    name: "the list of a select",
    open: (page) => receipt(page).getByRole("combobox", { name: "Tree" }).click(),
    inside: (page) => page.locator(".k2b-choice-popover:popover-open"),
    at: edge,
  },
  { name: "a hover card", open: byButton("Card"), inside: (page) => page.locator(":popover-open").getByText("Text of the card") },
];

describe("above a v2 dialog", () => {
  for (const { name, open, inside, at, own } of surfaces)
    test(`${name} takes the press in it and the first Escape`, async () => {
      await withReceipt(async (page) => {
        const above = own ? 1 : 2;
        await open(page);
        await inside(page).waitFor();
        await kept(page, above);
        await inside(page).click({ position: at });
        await kept(page, above);
        await inside(page).waitFor();
        await page.keyboard.press("Escape");
        await inside(page).waitFor({ state: "hidden" });
        await kept(page, 1);
        expect(await focusInReceipt(page)).toBe(true);
        await pressBeside(page);
        await receiptGone(page);
        expect(await layers(page)).toBe(0);
      });
    }, 15_000);

  test("a toast takes the press in it, and Escape stays the dialog's", async () => {
    await withReceipt(async (page) => {
      await press(page, "Toast");
      const text = page.locator(".k2b-toast").getByText("Saved for later");
      await text.click();
      await kept(page, 1);
      await page.keyboard.press("Escape");
      await receiptGone(page);
      await text.waitFor();
    });
  }, 15_000);

  test("after a pressed toast has gone the focus is back in the dialog, which hears Escape", async () => {
    await withReceipt(async (page) => {
      const toast = page.locator(".k2b-toast");
      await press(page, "Toast");
      await toast.getByText("Saved for later").click();
      await toast.getByRole("button").click();
      await toast.waitFor({ state: "hidden" });
      await kept(page, 1);
      expect(await focusInReceipt(page)).toBe(true);
      await page.keyboard.press("Escape");
      await receiptGone(page);
    });
  }, 15_000);

  test("a tooltip takes the first Escape", async () => {
    await withReceipt(async (page) => {
      const tip = page.locator("[role=tooltip]:popover-open").getByText("Text of the tip");
      await receipt(page).getByText("Tip", { exact: true }).hover();
      await tip.waitFor();
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await kept(page, 1);
      await page.keyboard.press("Escape");
      await receiptGone(page);
    });
  }, 15_000);

  test("a chart that has the focus closes its tooltip first; under the pointer alone Escape is the dialog's", async () => {
    await withReceipt(async (page) => {
      const chart = receipt(page).locator("[data-interactive=true]");
      const tip = page.locator(".k2b-chart__tooltip:popover-open");
      await chart.focus();
      await page.keyboard.press("ArrowRight");
      await tip.waitFor();
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await kept(page, 1);
      await page.getByLabel("Subject").focus();
      await chart.hover();
      await tip.waitFor();
      await page.keyboard.press("Escape");
      await receiptGone(page);
      expect(await layers(page)).toBe(0);
    });
  }, 15_000);

  test("a hint and a selection toolbar take Escape only with the focus in them", async () => {
    await withReceipt(async (page) => {
      const hint = page.locator(":popover-open").getByText("It stands here now");
      await press(page, "Moved");
      await hint.waitFor();
      await page.keyboard.press("Escape");
      await hint.waitFor({ state: "hidden" });
      await kept(page, 1);
      const bold = page.getByRole("button", { name: "Bold" });
      await press(page, "Select text");
      await bold.focus();
      await page.keyboard.press("Escape");
      await bold.waitFor({ state: "hidden" });
      await kept(page, 1);
      await press(page, "Select text");
      await bold.waitFor();
      await page.getByLabel("Subject").focus();
      await page.keyboard.press("Escape");
      await receiptGone(page);
      expect(await layers(page)).toBe(0);
    });
  }, 15_000);

  test("a finger's tap works as a click does", async () => {
    await withReceipt(
      async (page) => {
        await press(page, "Toast");
        await page.locator(".k2b-toast").getByText("Saved for later").tap();
        await kept(page, 1);
        await press(page, "Window");
        await page.getByText("Text of Notes 1").tap();
        await kept(page, 2);
        await page.touchscreen.tap(beside.x, beside.y);
        await receiptGone(page);
      },
      undefined,
      true,
    );
  }, 15_000);
});

describe("in another order", () => {
  const note = (page: Page, number: number) => page.getByRole("dialog", { name: `Notes ${number}` });

  test("three above each other close one by one", async () => {
    await withReceipt(async (page) => {
      await press(page, "Window");
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Line of Notes 1");
      await note(page, 1).getByRole("button", { name: "Sort Notes 1" }).click();
      const menu = page.getByRole("menuitem", { name: "Oldest first" });
      await menu.waitFor();
      await kept(page, 3);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await kept(page, 2);
      await page.keyboard.press("Escape");
      await note(page, 1).waitFor({ state: "hidden" });
      await kept(page, 1);
      await page.keyboard.press("Escape");
      await receiptGone(page);
      expect(await layers(page)).toBe(0);
    });
  }, 15_000);

  test("of two windows the pressed one comes to the front, and Escape closes that one", async () => {
    await withReceipt(async (page) => {
      const front = () =>
        page.evaluate(() => document.elementFromPoint(500, 300)?.closest('[role="dialog"]')?.textContent?.includes("Notes 1"));
      const scroll = () =>
        note(page, 1)
          .locator(".lines")
          .evaluate((lines) => lines.scrollTop);
      await press(page, "Window");
      await kept(page, 2);
      await note(page, 1)
        .locator(".lines")
        .evaluate((lines) => lines.scrollTo(0, 10));
      // The first covers the button by now.
      await receipt(page).getByRole("button", { name: "Window", exact: true }).press("Enter");
      await note(page, 2).waitFor();
      await kept(page, 3);
      expect(await front()).toBe(false);
      expect(await scroll()).toBe(10);
      await page.getByText("Text of Notes 1").click({ position: { x: 60, y: 8 } });
      await kept(page, 3);
      expect(await front()).toBe(true);
      expect(await scroll()).toBe(10);
      await page.keyboard.press("Escape");
      await note(page, 1).waitFor({ state: "hidden" });
      await kept(page, 2);
      await note(page, 2).waitFor();
    });
  }, 15_000);

  test("a window stays while the dialog closes, and the next window stands in front of it", async () => {
    await withReceipt(async (page) => {
      await press(page, "Window");
      await pressBeside(page);
      await receiptGone(page);
      await page.getByText("Text of Notes 1").click({ position: { x: 60, y: 8 } });
      await page.getByRole("button", { name: "Window", exact: true }).press("Enter");
      await note(page, 2).waitFor();
      await settled(page);
      expect(await page.evaluate(() => document.elementFromPoint(500, 300)?.closest('[role="dialog"]')?.textContent)).toContain("Notes 2");
      await page.keyboard.press("Escape");
      await note(page, 2).waitFor({ state: "hidden" });
      await page.getByText("Text of Notes 1").click({ position: { x: 60, y: 8 } });
      await page.keyboard.press("Escape");
      await note(page, 1).waitFor({ state: "hidden" });
      expect(await layers(page)).toBe(0);
    });
  }, 15_000);

  test("Escape in the dialog below a window is the dialog's", async () => {
    await withReceipt(async (page) => {
      await press(page, "Window");
      // The window takes the focus in the first frame after it opens, and only then can a person put it elsewhere.
      await kept(page, 2);
      await page.getByLabel("Subject").focus();
      await page.keyboard.press("Escape");
      await receiptGone(page);
      await note(page, 1).waitFor();
    });
  }, 15_000);

  test("a menu that opens twice, and one removed while it is open, leave nothing behind", async () => {
    await withReceipt(async (page) => {
      const menu = page.locator(".k2b-dropdown__menu:popover-open");
      for (let round = 0; round < 2; round++) {
        await press(page, "Sort");
        await menu.waitFor();
        await kept(page, 2);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        await kept(page, 1);
      }
      await press(page, "Sort");
      await menu.waitFor();
      await menu.evaluate((element) => element.remove());
      await kept(page, 1);
      await page.keyboard.press("Escape");
      await receiptGone(page);
    });
  }, 15_000);

  test("a toast from before the dialog stays in front of it and takes its press", async () => {
    await withReceipt(
      async (page) => {
        const toast = page.locator(".k2b-toast");
        await toast.getByText("Saved for later").click();
        await kept(page, 1);
        await toast.getByRole("button").click();
        await toast.waitFor({ state: "hidden" });
        await kept(page, 1);
        expect(await focusInReceipt(page)).toBe(true);
        await pressBeside(page);
        await receiptGone(page);
      },
      async (page) => {
        await page.getByRole("button", { name: "Toast", exact: true }).click();
        await page.locator(".k2b-toast").waitFor();
      },
    );
  }, 15_000);

  test("a window from before the dialog stays below it: a press there closes the dialog", async () => {
    await withReceipt(
      async (page) => {
        await kept(page, 1);
        await page.mouse.click(210, 390);
        await receiptGone(page);
        await page.getByText("Text of Notes 1").click({ position: { x: 60, y: 8 } });
        expect(await layers(page)).toBe(0);
      },
      async (page) => {
        await page.getByRole("button", { name: "Window", exact: true }).click();
        await note(page, 1).waitFor();
      },
    );
  }, 15_000);
});
