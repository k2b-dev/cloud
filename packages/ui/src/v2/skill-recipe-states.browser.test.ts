import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-recipes.entry";
import { describeV2Page, measureV2Layout } from "./testing";

// Every state of every k2b-ui recipe, mounted in the browser as Fibel's Example shows it. A state with `press` opens an
// overlay (a menu, a panel, a dialog, a toast) by pressing the buttons and menu entries it names, as a person would;
// then the page and each open surface keep the v2 rules at 1440 and 390 px, so a picture of an open menu never teaches
// a mistake either.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const recipesDir = resolve(import.meta.dir, "../../skills/k2b-ui/recipes");
const files = readdirSync(recipesDir)
  .filter((name) => name.endsWith(".tsx"))
  .sort();
const surfaces = "[data-k2-part='Dialog'], [data-k2-part='Menu'], .k2-pop";

let browser: Browser;
let bundle: string;
let listed: Record<string, Record<string, readonly string[]>> = {};

const open = async (width: number, recipe?: { name: string; state?: string }): Promise<{ page: Page; errors: string[] }> => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 1024, isMobile: width < 1024 });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.addScriptTag({ content: `window.__recipe = ${JSON.stringify(recipe ?? null)};` });
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => window.__mounted === true);
  await settled(page);
  return { page, errors };
};

/** Presses the visible button, link or menu entry with exactly this name. */
const press = async (page: Page, name: string) => {
  const target = page
    .getByRole("button", { name, exact: true })
    .or(page.getByRole("menuitem", { name, exact: true }))
    .or(page.getByRole("menuitemradio", { name, exact: true }))
    .locator("visible=true")
    .first();
  await target.click();
  await settled(page);
};

beforeAll(async () => {
  [bundle, browser] = await Promise.all([demoBundle("../v2-recipes"), launchBrowser()]);
  const { page } = await open(1440);
  listed = await page.evaluate(() => window.__recipes);
  await page.close();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

describe("k2b-ui recipe states keep the v2 rules in the browser", () => {
  test("overview.tsx keeps the full request link, alert and activity details on a phone", async () => {
    const { page, errors } = await open(390, { name: "overview.tsx" });
    try {
      const status = page.locator('[data-k2-part="StatusRow"]');
      const link = status.getByRole("link", { name: "3 requests need you" });
      const warning = status.getByText("Reordering workshop supplies failed", { exact: true });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const title = link.locator(".k2-number-link-value");
        expect(await title.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(await warning.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect((await warning.boundingBox())!.y).toBeGreaterThanOrEqual(await link.evaluate((node) => node.getBoundingClientRect().bottom));
      }
      const change = page.getByRole("button", { name: "Lindqvist kitchen, survey created" });
      await change.tap();
      const form = page.getByRole("link", { name: "Take in order", exact: true });
      expect(await form.getAttribute("href")).toBe("/forms/intake");
      await page.keyboard.press("Escape");
      await form.waitFor({ state: "hidden" });
      expect(await change.getAttribute("aria-expanded")).toBe("false");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  for (const width of [1440, 390])
    test(`conversation follows new entries unless the reader scrolls up at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "conversations.tsx" });
      try {
        const history = page.locator('[data-v2="Thread"]');
        const position = () => history.evaluate((element) => element.scrollTop);
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        expect(await history.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
        const append = async (text: string) => {
          await page.getByRole("textbox", { name: "Reply to Nora Weber", exact: true }).fill(text);
          await page.getByRole("button", { name: "Send", exact: true }).click();
          await settled(page);
          expect(await history.getByText(text, { exact: true }).count()).toBe(1);
        };
        await append("The correction has been requested.");
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        await history.evaluate((element) => {
          element.scrollTop = -200;
        });
        await settled(page);
        const first = history.locator('[data-v2="Thread.Entry"]').first();
        const before = await first.evaluate((element) => element.getBoundingClientRect().top);
        await append("Another message arrives while you read the conversation.");
        expect(await position()).toBeLessThan(-2);
        expect(Math.abs((await first.evaluate((element) => element.getBoundingClientRect().top)) - before)).toBeLessThanOrEqual(2);
        await history.evaluate((element) => {
          element.scrollTop = 0;
        });
        await settled(page);
        await append("The invoice is now corrected.");
        expect(Math.abs(await position())).toBeLessThanOrEqual(2);
        const composer = await page.getByRole("textbox", { name: "Reply to Nora Weber", exact: true }).boundingBox();
        const box = await history.boundingBox();
        expect(composer && box && composer.y >= box.y + box.height).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  // What a row box gets wrong: a box outside its column, a line or a state off its cell, a corner without the box's
  // inner radius, a separator on the wrong side, a cell that cuts its text or control.
  const rowBoxProblems = (page: Page) =>
    page.locator(".k2-rowbox").evaluateAll((editors) => {
      const problems: string[] = [];
      const near = (a: number, b: number) => Math.abs(a - b) <= 1.1;
      for (const editor of editors) {
        const column = editor.getBoundingClientRect();
        const rtl = getComputedStyle(editor).direction === "rtl";
        const rows = [...editor.querySelectorAll<HTMLElement>(".k2-rowbox-row")];
        rows.forEach((row, index) => {
          const box = row.querySelector<HTMLElement>(".k2-rowbox-box");
          if (!box) return problems.push("a row without its box");
          const at = box.getBoundingClientRect();
          for (const part of [box, ...row.querySelectorAll(":scope > .k2-rowbox-tail")]) {
            const own = part.getBoundingClientRect();
            if (own.left < column.left - 0.5 || own.right > column.right + 0.5) problems.push(`row ${index} leaves its column`);
          }
          const line = getComputedStyle(row);
          if (parseFloat(line.borderTopWidth) + parseFloat(line.borderBottomWidth) > 0) problems.push(`row ${index} draws a line`);
          if (box.hasAttribute("data-state") || row.hasAttribute("data-state")) problems.push(`row ${index} carries a state`);
          const next = rows[index + 1]?.getBoundingClientRect();
          if (next && next.top - row.getBoundingClientRect().bottom < 7.5) problems.push(`row ${index} touches the next`);
          for (const cell of box.querySelectorAll<HTMLElement>(".k2-rowbox-c")) {
            const area = cell.getBoundingClientRect();
            if (area.width === 0) continue;
            const name = `${cell.querySelector(".k2-rowbox-l")?.firstChild?.textContent} in row ${index}`;
            const style = getComputedStyle(cell);
            const corner = (there: boolean, radius: string, place: string) => {
              if (parseFloat(radius) !== (there ? 7 : 0)) problems.push(`${name}: ${place} ${radius}`);
            };
            const [left, right] = [near(area.left, at.left + 1), near(area.right, at.right - 1)];
            const [top, bottom] = [near(area.top, at.top + 1), near(area.bottom, at.bottom - 1)];
            corner(left && top, style.borderTopLeftRadius, "top left");
            corner(right && top, style.borderTopRightRadius, "top right");
            corner(left && bottom, style.borderBottomLeftRadius, "bottom left");
            corner(right && bottom, style.borderBottomRightRadius, "bottom right");
            const sides = rtl
              ? [right, style.borderRightWidth, style.borderLeftWidth]
              : [left, style.borderLeftWidth, style.borderRightWidth];
            if (parseFloat(sides[1] as string) !== (sides[0] ? 0 : 1) || parseFloat(sides[2] as string) !== 0)
              problems.push(`${name}: its separator stands on the wrong side`);
            // what is drawn: a label only where it shows, never the words for assistive technology alone
            const drawn = (part: HTMLElement) => getComputedStyle(part).clipPath === "none" && !part.closest(".k2-hidden-text");
            for (const part of [
              cell,
              ...cell.querySelectorAll<HTMLElement>("input:not([aria-hidden]):not([tabindex='-1']), textarea, span, label"),
            ])
              if (drawn(part) && part.clientWidth > 0 && part.scrollWidth > part.clientWidth + 1) problems.push(`${name} is cut`);
            if (cell.querySelector(".k2-input")) continue;
            const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            for (let text = words.nextNode(); text; text = words.nextNode()) {
              // a label's words: its own width, which the check above reads
              if (!text.parentElement || text.parentElement.closest(".k2-rowbox-l")) continue;
              const range = document.createRange();
              range.selectNodeContents(text);
              for (const rect of range.getClientRects())
                if (rect.left < area.left || rect.right > area.right) problems.push(`${name} leaves its cell`);
            }
          }
        });
      }
      return problems;
    });
  /** Whether the control of this role and name has the focus now. */
  const focusIs = (page: Page, role: "textbox" | "combobox" | "button", name: string) =>
    page.getByRole(role, { name, exact: true }).evaluate((element) => element === document.activeElement);
  const texts = (page: Page) =>
    page.locator(".k2-rowbox textarea").evaluateAll((areas) => areas.map((area) => (area as HTMLTextAreaElement).value));
  for (const dir of ["ltr", "rtl"])
    for (const width of [1440, 1024, 767, 680, 480, 390, 320])
      test(`a row box keeps its states on the cells and its corners whole at ${width} px, ${dir}`, async () => {
        for (const state of [undefined, "long texts", "one row", "cells"]) {
          const { page, errors } = await open(width, { name: "row-box.tsx", state });
          try {
            await page.evaluate((value) => (document.documentElement.dir = value), dir);
            await settled(page);
            expect([state, await rowBoxProblems(page)]).toEqual([state, []]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
            expect(errors).toEqual([]);
          } finally {
            await page.close();
          }
        }
      }, 60_000);
  // The recipe's columns: 140 + 56 + 76 + 84 + 56 + 80 + 84 px, a grip of 28 and a menu of 32: a table from 636 px.
  // Below 464 (the second floor's 436 and the grip) the grip and the derived net amount go; below 356 (the fields a
  // person writes or reads) the second floor parts in two.
  test("a row box follows its column on both sides of each of its widths", async () => {
    const { page, errors } = await open(1440, { name: "row-box.tsx" });
    try {
      for (const width of [300, 340, 355, 356, 400, 463, 464, 520, 635, 636, 637, 735, 736]) {
        await page.locator(".k2-rowbox").evaluate((element, value) => {
          element.style.width = `${value}px`;
          element.style.paddingInline = "0";
        }, width);
        await settled(page);
        expect([width, await rowBoxProblems(page)]).toEqual([width, []]);
        expect([width, await page.locator(".k2-rowbox-head").isVisible()]).toEqual([width, width >= 636]);
        expect([width, await page.locator(".k2-rowbox-lead").first().isVisible()]).toEqual([width, width >= 464]);
        // the net amount of the first row
        expect([width, await page.locator(".k2-rowbox-c", { hasText: "980.00" }).first().isVisible()]).toEqual([width, width >= 464]);
        // three floors: Tax under Quantity
        const quantity = (await page.locator(".k2-rowbox-c").nth(1).boundingBox())!;
        const tax = (await page.locator(".k2-rowbox-c").nth(4).boundingBox())!;
        expect([width, tax.y > quantity.y + 1]).toEqual([width, width < 356]);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
  for (const width of [1440, 390])
    test(`a row box writes a row on one baseline at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "row-box.tsx" });
      try {
        const row = page.locator(".k2-rowbox-row").first();
        for (const name of ["Description", "Qty", "Price"])
          await page.getByRole("textbox", { name: `${name}, Line item 1`, exact: true }).fill("1");
        await page.getByRole("textbox", { name: "Qty, Line item 1", exact: true }).blur();
        await settled(page);
        // the first and the last painted line of a cell's "1"; a control's own text has no box to read
        const ink = async (cell: number) => {
          const area = (await row.locator(".k2-rowbox-c").nth(cell).boundingBox())!;
          // below a floor's label, inside the cell's edges
          const label = width < 1024 && cell > 0 ? 22 : 2;
          const png = await page.screenshot({
            clip: { x: area.x + 2, y: area.y + label, width: area.width - 4, height: area.height - label - 2 },
          });
          return page.evaluate(
            async ({ data, from }) => {
              const image = new Image();
              image.src = `data:image/png;base64,${data}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              [canvas.width, canvas.height] = [image.width, image.height];
              const context = canvas.getContext("2d")!;
              context.drawImage(image, 0, 0);
              const pixels = context.getImageData(0, 0, image.width, image.height).data;
              const lines = Array.from({ length: image.height }, (_, y) => y).filter((y) =>
                Array.from({ length: image.width }, (_, x) => pixels[(y * image.width + x) * 4]!).some((red) => red < 110),
              );
              return { top: from + lines[0]!, bottom: from + lines.at(-1)! };
            },
            { data: png.toString("base64"), from: area.y + label },
          );
        };
        const [text, quantity, price] = [await ink(0), await ink(1), await ink(3)];
        // the long text stands on a floor of its own on the phone
        expect(quantity).toEqual(price);
        if (width === 1440) expect(quantity).toEqual(text);
        // computed text in the same row: its "1.19" starts at the same line
        expect((await ink(6)).top).toBe(quantity.top);
        // one line of text: the box is a field's height
        if (width === 1440) expect((await row.locator(".k2-rowbox-box").boundingBox())!.height).toBe(36);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  test("a row box says each cell's own problem", async () => {
    const { page, errors } = await open(1440, { name: "row-box.tsx" });
    try {
      const quantity = page.getByRole("textbox", { name: "Qty, Line item 4", exact: true });
      const price = page.getByRole("textbox", { name: "Price, Line item 4", exact: true });
      const said = (field: typeof price) =>
        field.evaluate((element) =>
          (element.getAttribute("aria-describedby") ?? "")
            .split(" ")
            .map((id) => (id ? document.getElementById(id)?.textContent : ""))
            .join(" "),
        );
      await quantity.fill("three");
      await settled(page);
      expect(await said(quantity)).toBe("Quantity “three” is not a number.");
      expect(await said(price)).toBe("Price “58.OO” is not a number.");
      expect(await quantity.getAttribute("aria-invalid")).toBe("true");
      expect((await page.locator(".k2-rowbox-msg").innerText()).replace(/\s+/g, " ").trim()).toBe(
        "Quantity “three” is not a number. Price “58.OO” is not a number.",
      );
      const missing = page.getByRole("textbox", { name: "Qty, Line item 3", exact: true });
      expect(await missing.evaluate((element) => (element as HTMLInputElement).required)).toBe(true);
      expect(await said(missing)).toBe("Quantity is missing.");
      // what is missing is only heard: its amber cell keeps its label
      expect(
        await page.getByText("Quantity is missing.", { exact: true }).evaluate((element) => element.closest(".k2-hidden-text") !== null),
      ).toBe(true);
      await missing.fill("6");
      await settled(page);
      expect(await missing.getAttribute("aria-describedby")).toBe(null);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
  for (const width of [1440, 390])
    test(`a row box keeps the focus and what was written through remove and undo at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "row-box.tsx" });
      try {
        const focused = async (role: "textbox" | "button", name: string) => {
          const target = await page.getByRole(role, { name, exact: true }).elementHandle();
          await page
            .waitForFunction((element) => element === document.activeElement, target)
            .catch(async (cause: unknown) => {
              const there = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 160));
              throw new Error(`the focus belongs on ${name}, it is on ${there}`, { cause });
            });
        };
        const before = await texts(page);
        const remove = async (row: number) => {
          await press(page, `More actions, Line item ${row}`);
          await page.getByRole("menuitem", { name: "Remove" }).click();
          await settled(page);
        };
        // the next row, then what a person wrote and added meanwhile stays, and the row is back where it stood
        await remove(2);
        await focused("button", "More actions, Line item 2");
        await page.getByRole("textbox", { name: "Description, Line item 1", exact: true }).fill("Coat rack, ash");
        await page.getByRole("button", { name: "Line item", exact: true }).click();
        await focused("textbox", "Description, Line item 4");
        await page.getByRole("textbox", { name: "Description, Line item 4", exact: true }).fill("Delivery");
        await press(page, "Undo");
        await focused("button", "More actions, Line item 2");
        expect(await texts(page)).toEqual(["Coat rack, ash", before[1]!, before[2]!, before[3]!, "Delivery"]);
        // the last row: the one before it; moving keeps the focus on the row
        await remove(5);
        await focused("button", "More actions, Line item 4");
        await press(page, "More actions, Line item 4");
        await page.getByRole("menuitem", { name: "Move up" }).click();
        await focused("button", "More actions, Line item 3");
        for (const row of [4, 3, 2, 1]) await remove(row);
        await focused("button", "Add Line item");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  for (const width of [1440, 390])
    test(`a row box moves and removes its rows from their menu at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "row-box.tsx" });
      try {
        const before = await texts(page);
        const choose = async (row: number, entry: string) => {
          await press(page, `More actions, Line item ${row}`);
          await page.getByRole("menuitem", { name: entry }).click();
          await settled(page);
        };
        await choose(2, "Move up");
        expect(await texts(page)).toEqual([before[1]!, before[0]!, before[2]!, before[3]!]);
        await choose(1, "Move down");
        expect(await texts(page)).toEqual(before);
        await press(page, "More actions, Line item 1");
        expect(await page.getByRole("menuitem", { name: "Move up" }).getAttribute("aria-disabled")).toBe("true");
        await page.keyboard.press("Escape");
        await settled(page);
        await choose(3, "Remove");
        expect(await texts(page)).toEqual([before[0]!, before[1]!, before[3]!]);
        await press(page, "Undo");
        expect(await texts(page)).toEqual(before);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  test("a row box moves a row by its grip", async () => {
    const { page, errors } = await open(1440, { name: "row-box.tsx" });
    try {
      const before = await texts(page);
      await page.locator(".k2-rowbox-lead").first().dragTo(page.locator(".k2-rowbox-lead").nth(2));
      await settled(page);
      expect(await texts(page)).toEqual([before[1]!, before[2]!, before[0]!, before[3]!]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
  test("a row box is written with the keyboard alone", async () => {
    const { page, errors } = await open(1440, { name: "row-box.tsx" });
    try {
      await page.getByRole("textbox", { name: "Description, Line item 1", exact: true }).focus();
      for (const [role, next] of [
        ["textbox", "Qty"],
        ["combobox", "Unit"],
        ["textbox", "Price"],
      ] as const) {
        await page.keyboard.press("Tab");
        expect([next, await focusIs(page, role, `${next}, Line item 1`)]).toEqual([next, true]);
      }
      // Enter moves nowhere but in the last cell of the last row
      await page.keyboard.press("Enter");
      expect((await texts(page)).length).toBe(4);
      // Alt moves the row from any cell and keeps the focus in it; a Select does not open
      await page.getByRole("combobox", { name: "Unit, Line item 2", exact: true }).focus();
      await page.keyboard.press("Alt+ArrowDown");
      await settled(page);
      expect(await focusIs(page, "combobox", "Unit, Line item 3")).toBe(true);
      expect((await texts(page))[2]).toBe("Bench with lid");
      expect(await page.getByRole("listbox").count()).toBe(0);
      // said after the burst of news has ended
      await page.getByRole("status").filter({ hasText: "Line item 3 of 4" }).waitFor({ state: "attached" });
      await page.keyboard.press("Alt+ArrowUp");
      await settled(page);
      expect((await texts(page))[1]).toBe("Bench with lid");
      await page.getByRole("textbox", { name: "Price, Line item 4", exact: true }).focus();
      await page.keyboard.press("Enter");
      await settled(page);
      expect((await texts(page)).length).toBe(5);
      expect(await focusIs(page, "textbox", "Description, Line item 5")).toBe(true);
      // an input method that composes keeps its Enter: no row is added
      await page.getByRole("textbox", { name: "Price, Line item 5", exact: true }).focus();
      await page.getByRole("textbox", { name: "Price, Line item 5", exact: true }).evaluate((element) => {
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
      });
      await settled(page);
      expect((await texts(page)).length).toBe(5);
      // the error is named at its control
      const price = page.getByRole("textbox", { name: "Price, Line item 4", exact: true });
      expect(await price.getAttribute("aria-invalid")).toBe("true");
      await price.fill("58.00");
      await settled(page);
      expect(await price.getAttribute("aria-invalid")).toBe(null);
      expect(await page.locator(".k2-rowbox-msg").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
  for (const width of [1440, 390])
    test(`conversation has one head and a full-width composer at ${width} px`, async () => {
      const { page, errors } = await open(width, { name: "conversations.tsx" });
      try {
        const head = page.locator('[data-v2="Thread.Head"]');
        // the way back only where the list does not stand beside the thread
        expect(await head.getByRole("link", { name: "Chats", exact: true }).count()).toBe(width < 1024 ? 1 : 0);
        expect(await page.locator('[data-k2-part="Back"]').count()).toBe(0);
        expect(await page.locator(".k2-fab").count()).toBe(0);
        if (width === 390) expect((await head.boundingBox())?.height).toBe(44);
        const area = page.getByRole("textbox", { name: "Reply to Nora Weber", exact: true });
        const send = page.getByRole("button", { name: "Send", exact: true });
        const frame = page.locator('[data-v2="Thread.Composer"]');
        expect(await frame.locator("label").count()).toBe(0);
        expect(await frame.locator('[data-k2-part="Input"] button').count()).toBe(1);
        const measure = async () => {
          const field = await area.boundingBox();
          const action = await send.boundingBox();
          const row = await frame.locator('[data-k2-part="Input"]').boundingBox();
          const history = await page.locator('[data-v2="Thread"]').boundingBox();
          if (!field || !action || !row || !history) throw new Error("Missing thread/composer geometry");
          expect(history.width - row.width).toBeLessThanOrEqual(48);
          expect(field.x + field.width).toBeLessThanOrEqual(action.x);
          // the button belongs to the last line of 20 px: its middle on that line's, and it stays inside the frame
          expect(Math.abs(action.y + action.height / 2 - (field.y + field.height - 10))).toBeLessThanOrEqual(0.5);
          expect(action.y).toBeGreaterThanOrEqual(row.y);
          expect(action.y + action.height).toBeLessThanOrEqual(row.y + row.height);
          expect(row.y + row.height).toBeGreaterThanOrEqual(900 - 16);
          return field.height;
        };
        const initial = await measure();
        await area.fill("First line\nSecond line\nThird line\nFourth line");
        await settled(page);
        expect(await measure()).toBeGreaterThan(initial);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
      if (width === 390) {
        const { page } = await open(width, { name: "conversations.tsx", state: "list" });
        try {
          await page.locator(".k2-fab").waitFor({ state: "visible" });
          expect(await page.locator(".k2-fab").textContent()).toContain("New chat");
        } finally {
          await page.close();
        }
      }
    }, 30_000);
  test("the bundle knows every recipe", () => {
    expect(Object.keys(listed).sort()).toEqual(files);
  });
  for (const name of files) {
    // The states come from the bundle, which imports every recipe compiled for the browser; the test process never
    // imports a recipe's .tsx itself (its own JSX transform is not the browser's). A file that exports `states` while
    // the bundle lists none still fails.
    test(`${name}: states`, async () => {
      const states = Object.keys(listed[name] ?? {});
      const exportsStates = /^export const states\b/m.test(readFileSync(resolve(recipesDir, name), "utf8"));
      expect(states.length > 0).toBe(exportsStates);
      for (const state of states)
        for (const width of [1440, 390]) {
          const { page, errors } = await open(width, { name, state });
          try {
            const where = `${name} ${state} at ${width} px`;
            if (name === "code-field.tsx" && state === "suggestions") {
              await page.getByRole("option", { name: /projects/ }).waitFor({ state: "visible" });
            }
            for (const step of listed[name]?.[state] ?? [])
              await press(page, step).catch((error: unknown) => {
                throw new Error(`${where}: could not press \"${step}\"`, { cause: error });
              });

            // A list that opens further down is measured at its start: a row can end right behind the sticky headings, where
            // its covered line counts as a double. A scroll would close what the presses opened.
            if (!listed[name]?.[state]?.length) {
              await page.locator(".k2-table-scroll[data-virtual]").evaluateAll((lists) => {
                // under a search the table scrolls with its pane, on the phone with the whole split
                for (const list of lists) for (let at: Element | null = list; at; at = at.parentElement) at.scrollTo({ top: 0 });
              });
              await settled(page);
            }
            const outline = await describeV2Page(page, "body");
            expect(`${where}\n${outline}`).not.toContain("Problems");
            const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
            expect([where, layout.problems]).toEqual([where, []]);
            if ((listed[name]?.[state] ?? []).length > 0) {
              // what the presses opened stands above the page: a surface, or a toast
              const opened = page.locator(`${surfaces}, [data-slot='toast']`).locator("visible=true");
              expect([where, await opened.count()]).not.toEqual([where, 0]);
              for (const surface of await page.locator(surfaces).locator("visible=true").all()) {
                const id = await surface.evaluate((element) => {
                  element.setAttribute("data-k2-measured", "");
                  return element.getAttribute("data-k2-part") ?? element.className;
                });
                const found = await measureV2Layout(page, { root: "[data-k2-measured]" });
                expect([where, id, found.problems]).toEqual([where, id, []]);
                await surface.evaluate((element) => element.removeAttribute("data-k2-measured"));
              }
            }
            expect([where, errors]).toEqual([where, []]);
          } finally {
            await page.close();
          }
        }
    }, 120_000);
  }
});
