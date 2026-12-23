import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-row-unavailable-virtual.demo";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const reason = "Already part of payment run 1042";
let browser: Browser;
let markup: string;
let client: string;
beforeAll(async () => {
  [browser, markup, client] = await Promise.all([
    launchBrowser(),
    serverMarkup("../v2-row-unavailable"),
    demoBundle("../v2-row-unavailable"),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("unavailable selection boxes arrive with unique, readable descriptions and keep the focus", () => {
  const ids = [...markup.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => match[1]);
  // four boxes, and the openers of the two rows that are no table rows
  expect(ids).toHaveLength(6);
  expect(new Set(ids).size).toBe(4);
  for (const id of ids) expect(markup).toContain(`id="${id}">${reason}</span>`);
  expect(markup.match(/ aria-disabled="true"/g)).toHaveLength(4);
  expect(markup).not.toMatch(/ disabled/);
});

for (const width of [1440, 390])
  test(`${width}: unavailable rows explain the disabled box, skip bulk/range selection and still open`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.route("http://row-unavailable.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://row-unavailable.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.locator("#root").evaluate((root) => {
            root.replaceChildren();
          });
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        for (const name of [
          "Grid Stadtwerke Auental",
          width === 390 ? "Phone Stadtwerke Auental" : "Responsive Stadtwerke Auental",
          "List Stadtwerke Auental",
        ]) {
          const box = page.getByRole("checkbox", { name, exact: true });
          expect(await box.getAttribute("aria-disabled")).toBe("true");
          if (mounted) await page.waitForFunction(() => !document.querySelector(".k2-mark[title]"));
          const description = await box.getAttribute("aria-describedby");
          expect(description).toBeTruthy();
          expect(await page.locator(`[id="${description}"]`).textContent()).toBe(reason);
          const geometry = await box.evaluate((input) => {
            const mark = input.parentElement!;
            const row = input.closest("tr, .k2-row")!;
            const normal = row.parentElement!.firstElementChild!;
            return {
              title: mark.getAttribute("title"),
              opacity: getComputedStyle(input.nextElementSibling!).opacity,
              height: row.getBoundingClientRect().height,
              normalHeight: normal.getBoundingClientRect().height,
              faceWidth: input.nextElementSibling!.getBoundingClientRect().width,
              faceHeight: input.nextElementSibling!.getBoundingClientRect().height,
            };
          });
          // the browser's own hint until the tip is there
          expect(geometry.title).toBe(mounted ? null : reason);
          expect(geometry.opacity).toBe("0.5");
          expect(geometry.height).toBe(geometry.normalHeight);
          expect(geometry.faceWidth).toBe(16);
          expect(geometry.faceHeight).toBe(16);
          if (name.startsWith("Grid")) expect(geometry.height).toBe(52);
        }
        const listBox = page.getByRole("checkbox", { name: "List Stadtwerke Auental", exact: true });
        expect(await listBox.evaluate((input) => getComputedStyle(input.parentElement!).opacity)).toBe("0");
        await page.getByRole("button", { name: "List Stadtwerke Auental", exact: true }).focus();
        await settled(page);
        expect(await listBox.evaluate((input) => getComputedStyle(input.parentElement!).opacity)).toBe("1");
      }
      const all = page.getByRole("checkbox", { name: "Select grid invoices", exact: true });
      expect(await all.isChecked()).toBe(false);
      await page.getByRole("checkbox", { name: "Grid Holzwerk Brandt", exact: true }).check();
      expect(await all.evaluate((input) => input instanceof HTMLInputElement && input.indeterminate)).toBe(true);
      await all.check();
      await page.getByText("Table keys: a,c", { exact: true }).waitFor();
      expect(await all.isChecked()).toBe(true);
      expect(await page.getByRole("checkbox", { name: "Grid Stadtwerke Auental", exact: true }).isChecked()).toBe(false);
      await all.uncheck();
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      await page.getByRole("checkbox", { name: "Grid Holzwerk Brandt", exact: true }).check();
      await page.getByRole("button", { name: "Only last invoice", exact: true }).click();
      // A key outside the filter leaves the head box mixed. One press selects only the filtered row, so no hidden row stays
      // selected; the next press clears it.
      expect(await all.evaluate((input) => input instanceof HTMLInputElement && input.indeterminate)).toBe(true);
      await all.click();
      await page.getByText("Table keys: c", { exact: true }).waitFor();
      expect(await all.isChecked()).toBe(true);
      await all.click();
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      // A filter without any row keeps the selection, and the head box clears it.
      await all.click();
      await page.getByText("Table keys: c", { exact: true }).waitFor();
      await page.getByRole("button", { name: "No invoice", exact: true }).click();
      expect(await all.isDisabled()).toBe(false);
      await all.click();
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      // With an empty state the head is gone; the state itself then offers to clear, and nothing above moves.
      await page.getByRole("button", { name: "Only last invoice", exact: true }).click();
      await all.click();
      await page.getByText("Table keys: c", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Empty state", exact: true }).click();
      await page.getByRole("button", { name: "No invoice", exact: true }).click();
      const state = page.locator('[data-k2-part="Empty"]');
      const clear = state.getByRole("button", { name: "Clear selection", exact: true });
      await clear.waitFor();
      await settled(page);
      const place = () =>
        state.locator(".k2-ill, .k2-state-text").evaluateAll((parts) => {
          const tops = parts.map((part) => part.getBoundingClientRect().top);
          // the state stands in the middle of its place: without the button both move by the same half of its room
          return tops[1]! - tops[0]!;
        });
      const stands = await place();
      await clear.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      expect(await clear.count()).toBe(0);
      await settled(page);
      expect(await place()).toEqual(stands);
      // the button is gone: the focus stays in the state, or goes to its own way out
      expect(await state.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.getByRole("button", { name: "Only last invoice", exact: true }).click();
      await all.click();
      await page.getByText("Table keys: c", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Empty state with a way out", exact: true }).click();
      await page.getByRole("button", { name: "No invoice", exact: true }).click();
      await clear.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      const way = state.getByRole("button", { name: "Reset filter", exact: true });
      expect(await way.evaluate((element) => element === document.activeElement)).toBe(true);
      await page.getByRole("button", { name: "Only last invoice", exact: true }).click();
      const tip = page.locator(".k2-tip:visible");
      const lockedRow = page.getByRole("button", { name: "List Stadtwerke Auental", exact: true });
      await lockedRow.focus();
      await page.keyboard.press("Space");
      expect(await page.getByText("List keys: none", { exact: true }).textContent()).toBe("List keys: none");
      // The keyboard reaches the reason on the row and on its box, which stays what it was; Escape hides it.
      const boxes = () =>
        page.locator(".k2-row, tbody tr").evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));
      await settled(page);
      const before = await boxes();
      await tip.getByText(reason, { exact: true }).waitFor();
      expect(await lockedRow.getAttribute("aria-describedby")).toBe(
        await page.getByRole("checkbox", { name: "List Stadtwerke Auental", exact: true }).getAttribute("aria-describedby"),
      );
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "detached" }).catch(() => tip.waitFor({ state: "hidden" }));
      await page.keyboard.press("Tab");
      const lockedBox = page.getByRole("checkbox", { name: "List Stadtwerke Auental", exact: true });
      expect(await lockedBox.evaluate((input) => input === document.activeElement)).toBe(true);
      await tip.getByText(reason, { exact: true }).waitFor();
      await settled(page);
      expect(await boxes()).toEqual(before);
      await page.keyboard.press("Space");
      expect(await lockedBox.isChecked()).toBe(false);
      expect(await page.getByText("List keys: none", { exact: true }).textContent()).toBe("List keys: none");
      await lockedRow.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Opened: b", { exact: true }).waitFor();
      await page.getByRole("button", { name: "List Holzwerk Brandt", exact: true }).focus();
      await page.keyboard.press("Shift+ArrowDown");
      await page.getByText("List keys: a,c", { exact: true }).waitFor();
      expect(
        await page.getByRole("button", { name: "List Jule Amsel", exact: true }).evaluate((button) => button === document.activeElement),
      ).toBe(true);
      expect(await page.getByRole("checkbox", { name: "List Stadtwerke Auental", exact: true }).isChecked()).toBe(false);
      await page.getByRole("button", { name: "Unlock invoice", exact: true }).click();
      const unlocked = page.getByRole("checkbox", { name: "Responsive Stadtwerke Auental", exact: true, includeHidden: true });
      expect(await unlocked.getAttribute("aria-disabled")).toBeNull();
      expect(await unlocked.getAttribute("aria-describedby")).toBeNull();
      await all.check();
      await page.getByText("Table keys: c", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Lock all invoices", exact: true }).click();
      // Availability does not rewrite controlled selection: the app must remove keys that become unavailable.
      expect(await page.getByText("Table keys: c", { exact: true }).textContent()).toBe("Table keys: c");
      const selectedUnavailable = page.getByRole("checkbox", { name: "Grid Jule Amsel", exact: true });
      expect(await selectedUnavailable.isChecked()).toBe(true);
      expect(await selectedUnavailable.getAttribute("aria-disabled")).toBe("true");
      // Only unavailable rows show: the head box still clears what is selected, and then it has nothing to do.
      expect(await all.isDisabled()).toBe(false);
      await all.click();
      await page.getByText("Table keys: none", { exact: true }).waitFor();
      expect(await all.isDisabled()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("tree-grid Space skips unavailable rows while Enter still opens them", async () => {
  const [markup, client] = await Promise.all([serverMarkup("../v2-row-unavailable-tree"), demoBundle("../v2-row-unavailable-tree")]);
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.locator("#root").evaluate((root) => {
      root.replaceChildren();
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await page.locator(`tr[data-tree-row]:has(input[aria-label="Grid Holzwerk Brandt"])`).focus();
    await page.keyboard.press("ArrowDown");
    const row = page.locator(`tr[data-tree-row]:has(input[aria-label="Grid Stadtwerke Auental"])`);
    expect(await row.evaluate((element) => element === document.activeElement)).toBe(true);
    // the row has the focus, so it says the reason
    await page.locator(".k2-tip:visible").getByText(reason, { exact: true }).waitFor();
    expect(await page.locator(`[id="${await row.getAttribute("aria-describedby")}"]`).textContent()).toBe(reason);
    await page.keyboard.press("Space");
    expect(await page.getByText("Table keys: none", { exact: true }).textContent()).toBe("Table keys: none");
    await page.keyboard.press("Enter");
    await page.getByText("Opened: b", { exact: true }).waitFor();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await page.getByText("Table keys: c", { exact: true }).waitFor();
    expect(await page.getByRole("checkbox", { name: "Grid Stadtwerke Auental", exact: true }).isChecked()).toBe(false);
  } finally {
    await page.close();
  }
});

test("390: a tap on the box of an unavailable row shows its reason and chooses nothing", async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 1000 }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  try {
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__mounted === true && !document.querySelector(".k2-mark[title]"));
    await settled(page);
    const box = page.getByRole("checkbox", { name: "Phone Stadtwerke Auental", exact: true });
    await box.scrollIntoViewIfNeeded();
    const place = await box.boundingBox();
    await page.touchscreen.tap(place!.x + place!.width / 2, place!.y + place!.height / 2);
    await page.locator(".k2-tip:visible").getByText(reason, { exact: true }).waitFor();
    expect(await box.isChecked()).toBe(false);
    expect(await page.getByText("Table keys: none", { exact: true }).textContent()).toBe("Table keys: none");
  } finally {
    await context.close();
  }
}, 20_000);

for (const form of ["list", "table"] as const)
  test(`virtual ${form}: Shift+arrow reaches the next row that can be chosen, also across a window`, async () => {
    const script = await demoBundle("../v2-row-unavailable-virtual");
    const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
    page.setDefaultTimeout(3000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.evaluate((form) => {
        window.__unavailableForm = form;
      }, form);
      await page.addScriptTag({ content: script });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const opener = (name: string) => page.getByRole("button", { name, exact: true });
      await opener("Row 0").focus();
      await page.keyboard.press("Shift+ArrowDown");
      await page.getByText("Keys: r0,r2", { exact: true }).waitFor();
      expect(await opener("Row 2").evaluate((button) => button === document.activeElement)).toBe(true);
      for (let index = 3; index < 10; index++) await page.keyboard.press("Shift+ArrowDown");
      await page.getByText(/^Keys: .*r9$/).waitFor();
      // the next 30 rows cannot be chosen: more than the window holds
      await page.keyboard.press("Shift+ArrowDown");
      await page.getByText(/^Keys: .*r9,r40$/).waitFor();
      await settled(page);
      expect(await opener("Row 40").evaluate((button) => button === document.activeElement)).toBe(true);
      await page.keyboard.press("Shift+ArrowUp");
      await settled(page);
      expect(await opener("Row 9").evaluate((button) => button === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
