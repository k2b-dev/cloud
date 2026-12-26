import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-search-head.client";
import { measureV2Layout } from "./testing";

// The head of a search window (SearchHead) and the results it drives (List results), test/v2-search-head.client.tsx.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-search-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withSearch = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 1024 });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.getByRole("button", { name: "Open" }).click();
    await page.getByRole("combobox", { name: "Search orders" }).waitFor();
    await waitForField(page);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const waitForField = (page: Page) => page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
/** What the field names as its marked result: that result's value, and whether it is marked and wholly in view. */
const active = (page: Page) =>
  page.evaluate(() => {
    const field = document.activeElement;
    const row = document.getElementById(field?.getAttribute("aria-activedescendant") ?? "");
    const box = row?.getBoundingClientRect();
    const view = row?.closest(".k2-scroll")?.getBoundingClientRect();
    return {
      field: field?.getAttribute("role"),
      value: row?.dataset.value,
      selected: [...document.querySelectorAll('[role="option"][aria-selected="true"]')].map((each) => each.getAttribute("data-value")),
      inView: !!box && !!view && box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
    };
  });
const marks = (value: string) => ({ field: "combobox", value, selected: [value], inView: true });

for (const width of [1440, 390])
  test(`${width} px: the whole line is the field, with ${width === 1440 ? "Esc" : "Cancel"} at its end`, async () => {
    await withSearch(width, async (page) => {
      const head = page.locator('[data-k2-part="SearchHead"]');
      const seen = await head.evaluate((line) => {
        const field = line.querySelector("input")!;
        const style = getComputedStyle(field);
        const box = field.getBoundingClientRect();
        const next = field.nextElementSibling!.getBoundingClientRect();
        const before = field.previousElementSibling!.getBoundingClientRect();
        return {
          height: line.getBoundingClientRect().height,
          full: Math.round(box.left - before.right) === 10 && Math.round(next.left - box.right) === 10,
          frame: [style.borderTopWidth, style.outlineStyle, style.boxShadow, style.backgroundColor],
          size: Number.parseFloat(style.fontSize),
        };
      });
      expect(seen).toEqual({ height: 56, full: true, frame: ["0px", "none", "none", "rgba(0, 0, 0, 0)"], size: 16 });
      expect((await measureV2Layout(page)).problems).toEqual([]);
      const cancel = head.getByRole("button", { name: "Cancel" });
      const esc = head.getByText("Esc", { exact: true });
      await (width === 1440 ? esc : cancel).waitFor();
      await (width === 1440 ? cancel : esc).waitFor({ state: "hidden" });
      if (width === 1440) await page.keyboard.press("Escape");
      else {
        // a finger at the very end of the line reaches the button
        await settled(page);
        const line = (await head.boundingBox())!;
        await page.touchscreen.tap(line.x + line.width - 3, line.y + 5);
      }
      await head.waitFor({ state: "detached" });
    });
  }, 20_000);

test("a press anywhere in the line outside a button puts the cursor into the field", async () => {
  await withSearch(1440, async (page) => {
    const head = page.locator('[data-k2-part="SearchHead"]');
    await settled(page);
    const line = (await head.boundingBox())!;
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement).blur());
    for (const place of [head.locator("i").first(), head.getByText("busy"), head.getByText("Esc", { exact: true })]) {
      await blur();
      await place.click();
      await waitForField(page);
    }
    await blur();
    // at the edge of the line, below the rounded corner of the window
    await page.mouse.click(line.x + 2, line.y + line.height - 4);
    await waitForField(page);
    // a button in the line keeps its own press
    await head.getByRole("button", { name: "Leave the archive" }).click();
    await head.getByRole("button", { name: "Leave the archive" }).waitFor({ state: "detached" });
    // the search hears that the caret may have moved
    await head.getByRole("combobox").focus();
    const before = await page.evaluate(() => window.__k2Carets ?? 0);
    await page.keyboard.press("Home");
    await page.waitForFunction((count) => (window.__k2Carets ?? 0) > count, before);
  });
}, 20_000);

test("the focus stays in the field while the marked result moves, is named to it and comes into view", async () => {
  await withSearch(1440, async (page) => {
    expect(await active(page)).toEqual(marks("Order-1"));
    await page.keyboard.press("ArrowUp");
    await settled(page);
    expect(await active(page)).toEqual(marks("Order-30"));
    await page.keyboard.type("order 1");
    await settled(page);
    expect(await active(page)).toEqual(marks("Order-1"));
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await active(page)).toEqual(marks("Order-10"));
    const list = page.getByRole("listbox", { name: "Orders" });
    expect(await page.getByRole("combobox").getAttribute("aria-controls")).toBe(await list.getAttribute("id"));
    // one option says its words once, and is no stop of the Tab key
    expect(await list.ariaSnapshot()).toContain('option "Order 10 Kitchen" [selected]');
    expect(await list.evaluate((element) => element.querySelectorAll('[tabindex="0"], a:not([tabindex="-1"])').length)).toBe(0);
    expect(
      await list.evaluate((element) =>
        [...element.querySelectorAll(".k2-row-title")].map((title) => getComputedStyle(title).textDecorationLine),
      ),
    ).not.toContain("underline");
  });
}, 20_000);

test("a result stays a link: a press follows it and leaves the focus in the field, also when assistive technology presses the result", async () => {
  await withSearch(1440, async (page) => {
    await page.getByRole("option", { name: "Order 3 Kitchen" }).click();
    await page.waitForFunction(() => location.hash === "#Order-3");
    await waitForField(page);
    await page.getByRole("option", { name: "Order 4 Kitchen" }).evaluate((option: HTMLElement) => option.click());
    await page.waitForFunction(() => location.hash === "#Order-4");
    for (const press of [{ modifiers: ["ControlOrMeta" as const] }, { button: "middle" as const }]) {
      const tab = page.context().waitForEvent("page");
      await page.getByRole("option", { name: "Order 5 Kitchen" }).click(press);
      await (await tab).close();
    }
    expect(await page.evaluate(() => location.hash)).toBe("#Order-4");
  });
}, 20_000);
