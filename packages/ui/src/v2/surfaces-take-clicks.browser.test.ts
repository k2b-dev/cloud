import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-surfaces-take-clicks.client";

// A surface that opens above the page is a child of what opened it and inherits its `pointer-events` (#6683): opened
// from an element that takes no clicks, it let every press through to the page under it. Here the whole page takes no
// clicks, the keyboard opens each surface, and the mouse presses a button in it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } body { pointer-events: none; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-surfaces-take-clicks.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withScene = async (scene: string, width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((name) => {
      location.hash = name;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Moves the mouse onto the middle of `target` and presses there, whatever lies under it. */
const pressWithMouse = async (page: Page, target: Locator) => {
  await target.waitFor();
  await settled(page);
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
  await page.mouse.down();
  await page.mouse.up();
  await settled(page);
};
const did = (page: Page) => page.evaluate(() => window.__k2Did);

type Open = (page: Page) => Promise<void>;
const enter =
  (name: string | RegExp, ...keys: string[]): Open =>
  async (page) => {
    await page.getByRole("button", { name, exact: true }).focus();
    for (const key of ["Enter", ...keys]) {
      await page.keyboard.press(key);
      await settled(page);
    }
  };
/** The menu open, and the pointer on the entry that holds more. */
const submenu: Open = async (page) => {
  await enter("Open")(page);
  const box = (await page.getByRole("menuitem", { name: "Move" }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
};
const list =
  (key: string): Open =>
  async (page) => {
    await page.getByRole("combobox").focus();
    await settled(page);
    await page.keyboard.press(key);
  };
const button = (name: string) => (page: Page) => page.getByRole("button", { name, exact: true });
const option = (name: string) => (page: Page) => page.getByRole("option", { name, exact: true });
const item = (name: string) => (page: Page) => page.getByRole("menuitem", { name, exact: true });

const surfaces: { name: string; scene: string; width?: number; open: Open; press: (page: Page) => Locator; did: string }[] = [
  { name: "Popover", scene: "popover", open: enter("Open"), press: button("Remember"), did: "remember" },
  { name: "Popover as a sheet", scene: "popover", width: 390, open: enter("Open"), press: button("Remember"), did: "remember" },
  { name: "Menu", scene: "menu", open: enter("Open"), press: item("Archive"), did: "archive" },
  { name: "Menu as a sheet", scene: "menu", width: 390, open: enter("Open"), press: item("Archive"), did: "archive" },
  { name: "a menu's submenu", scene: "menu", open: submenu, press: item("Shelf B"), did: "shelf" },
  { name: "a menu's panel", scene: "menu", open: enter("Open", "End", "Enter"), press: button("Apply"), did: "apply" },
  {
    name: "Menu.Context",
    scene: "context",
    open: (page) => page.getByTestId("area").dispatchEvent("contextmenu", { clientX: 200, clientY: 200 }),
    press: item("Archive"),
    did: "archive",
  },
  { name: "Dialog", scene: "dialog", open: enter("Open"), press: button("Discard"), did: "discard" },
  { name: "Dialog as a sheet", scene: "dialog", width: 390, open: enter("Open"), press: button("Discard"), did: "discard" },
  { name: "SearchDialog", scene: "search", open: enter("Open"), press: button("Discard"), did: "discard" },
  { name: "Dialog.confirm", scene: "question", open: enter("Open"), press: button("Yes"), did: "answer:true" },
  { name: "SettingsDialog", scene: "settings", open: enter("Open"), press: button("Rename"), did: "rename" },
  { name: "Select", scene: "select", open: list("ArrowDown"), press: option("Biberach"), did: "Biberach" },
  { name: "Select with a search in its list", scene: "long", open: list("ArrowDown"), press: option("Biberach"), did: "Biberach" },
  { name: "Select as a search", scene: "field", open: list("ArrowDown"), press: option("Biberach"), did: "Biberach" },
  { name: "Combobox", scene: "combobox", open: list("b"), press: option("Biberach"), did: "Biberach" },
  { name: "TagsInput", scene: "tags", open: list("b"), press: option("Biberach"), did: "Biberach" },
  { name: "Picker", scene: "picker", open: enter("Towns: Open"), press: option("Biberach"), did: "Biberach" },
  {
    name: "DateInput",
    scene: "date",
    open: enter("Open calendar"),
    press: (page) => page.getByRole("gridcell", { name: /17/ }),
    did: "2026-12-17",
  },
  { name: "PeriodPicker", scene: "period", open: enter(/Due/), press: button("Apply"), did: "range" },
  { name: "ColorInput", scene: "color", open: enter("Custom colour"), press: (page) => page.locator(".k2-color-wheel"), did: "color" },
  { name: "IconInput", scene: "icon", open: enter(/Symbol/), press: (page) => page.getByRole("gridcell"), did: "database" },
  { name: "FilterBar", scene: "filter", open: enter("Filter", "Enter"), press: option("Biberach"), did: "filter" },
  { name: "the rest of a Calendar's day", scene: "calendar", open: enter(/more/), press: button("01:15 PM Visit 13"), did: "13" },
  { name: "CodeField", scene: "code", open: enter("Open"), press: option("SUM"), did: "sum" },
  {
    name: "a Table's cell editor",
    scene: "cells",
    open: enter("Edit Amount, 3", "ControlOrMeta+a", "4"),
    press: button("Save"),
    did: "amount:4",
  },
  { name: "Lightbox", scene: "lightbox", open: enter("Open"), press: button("Close"), did: "close" },
  {
    name: "the sidebar as a drawer",
    scene: "drawer",
    width: 800,
    open: enter("Show sidebar"),
    press: button("Open orders"),
    did: "orders",
  },
  { name: "a side column as a drawer", scene: "side", width: 1100, open: enter("Open"), press: button("Pay"), did: "pay" },
  { name: "a toast", scene: "toast", open: enter("Open"), press: button("Undo"), did: "undo" },
];

describe("a surface takes the mouse although what opened it takes no clicks", () => {
  for (const surface of surfaces)
    test(surface.name, async () => {
      await withScene(surface.scene, surface.width ?? 1280, async (page) => {
        await surface.open(page);
        await pressWithMouse(page, surface.press(page));
        expect(await did(page)).toEqual([surface.did]);
      });
    }, 15_000);
});

test("a press beside a dialog reaches its backdrop, not the page under it", async () => {
  await withScene("dialog", 1280, async (page) => {
    await enter("Open")(page);
    await page.getByRole("dialog").waitFor();
    await settled(page);
    expect(await page.evaluate(() => document.elementFromPoint(5, 5)?.className)).toBe("k2-backdrop");
  });
}, 15_000);

test("a hint and the frame around the toasts still take no press on a page that does", async () => {
  const taken = (page: Page, selector: string) => page.locator(selector).evaluate((element) => getComputedStyle(element).pointerEvents);
  for (const [scene, name, surface] of [
    ["tip", "Archive", ".k2-tip"],
    ["toast", "Open", ".k2-toasts"],
  ] as const)
    await withScene(scene, 1280, async (page) => {
      await page.evaluate(() => {
        document.body.style.pointerEvents = "auto";
      });
      if (scene === "tip") await page.getByRole("button", { name }).hover();
      else await enter(name)(page);
      await page.locator(surface).waitFor();
      await settled(page);
      expect({ surface, takes: await taken(page, surface) }).toEqual({ surface, takes: "none" });
    });
}, 20_000);
