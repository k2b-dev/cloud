import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/surfaces-take-clicks.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// The first generation's surfaces inherit `pointer-events` from what opened them as those of v2 do (#6683, see
// src/v2/surfaces-take-clicks.browser.test.ts): the page takes no clicks, the keyboard opens each surface, and the mouse
// presses a button in it.

const css = readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8");
const testCss =
  "body { margin: 0; padding: 40px; min-height: 700px; pointer-events: none; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("surfaces-take-clicks.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const enter = async (page: Page) => {
  await page.getByRole("button", { name: "Open", exact: true }).focus();
  await page.keyboard.press("Enter");
};
const list = async (page: Page) => {
  await page.getByRole("combobox").focus();
  await page.keyboard.press("ArrowDown");
};
const typed = async (page: Page) => {
  await page.getByRole("combobox").focus();
  await page.keyboard.type("Bi");
};
/** The button of a field that opens its calendar or its list of periods. */
const calendar = async (page: Page) => {
  await page.getByRole("button", { name: /calendar|^Due/i }).focus();
  await page.keyboard.press("Enter");
};
const button = (name: string | RegExp) => (page: Page) => page.getByRole("button", { name, exact: true });
const item = (page: Page) => page.getByRole("menuitem", { name: "Archive" });
const town = (page: Page) => page.getByRole("option", { name: "Biberach" });
const day = (page: Page) => page.getByRole("gridcell", { name: /17/ });

type Press = (page: Page) => Locator;
const surfaces: { name: string; scene: string; open: (page: Page) => Promise<void>; press: Press | Press[]; did: string }[] = [
  { name: "Dropdown", scene: "dropdown", open: enter, press: item, did: "archive" },
  {
    name: "ContextMenu",
    scene: "context",
    open: (page) => page.getByTestId("area").dispatchEvent("contextmenu", { clientX: 200, clientY: 200 }),
    press: item,
    did: "archive",
  },
  { name: "AnchoredPopover", scene: "panel", open: enter, press: button("Remember"), did: "remember" },
  { name: "prompts.confirm", scene: "dialog", open: enter, press: button("Yes"), did: "answer:true" },
  { name: "Select", scene: "select", open: list, press: town, did: "Biberach" },
  { name: "MultiSelectInput", scene: "multiple", open: list, press: town, did: "Biberach" },
  { name: "RichSelect", scene: "rich", open: list, press: town, did: "Biberach" },
  { name: "Combobox", scene: "combobox", open: typed, press: town, did: "Biberach" },
  { name: "AutocompleteSelect", scene: "autocomplete", open: typed, press: town, did: "Biberach" },
  { name: "DatePicker", scene: "date", open: calendar, press: day, did: "2026-12-17" },
  { name: "DateTimePicker", scene: "moment", open: calendar, press: [day, button("Apply")], did: "2026-12-17" },
  {
    name: "PeriodPicker",
    scene: "period",
    open: calendar,
    press: (page) => page.getByRole("option", { name: /This month/ }),
    did: "this-month",
  },
  { name: "HoverCard with actions", scene: "card", open: enter, press: button("Report"), did: "report" },
  { name: "AvatarStack", scene: "people", open: enter, press: button(/Jana Berger/), did: "jana" },
];

describe("a surface takes the mouse although what opened it takes no clicks", () => {
  for (const surface of surfaces)
    test(surface.name, async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(3000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2b-ui"><div id="root"></div></body></html>`,
        );
        await page.evaluate((name) => {
          location.hash = name;
        }, surface.scene);
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__surfacesMounted === true);
        await settled(page);
        await surface.open(page);
        for (const press of [surface.press].flat()) {
          const target = press(page);
          await target.waitFor();
          await settled(page);
          const box = (await target.boundingBox())!;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
          await page.mouse.down();
          await page.mouse.up();
          await settled(page);
        }
        expect(await page.evaluate(() => window.__did)).toEqual([surface.did]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 15_000);
});
