import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-choose.client";
import { measureV2Layout } from "./testing";

// Rows that can be chosen outside a selection (Row select, test/v2-row-choose.client.tsx), as Mail's list starts one:
// the box shows under the pointer and with the keyboard's focus, over the row's symbol, person or dot and in its place;
// a click on it with Shift, Space on the row and Shift+arrow choose, the app reads `range`.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-choose.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
  page.setDefaultTimeout(2000);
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

/** Each row: whether its box shows, whether its lead's own part shows, and where its title starts. */
const rows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[aria-label="Nachrichten"] > .k2-row')].map((row) => {
      const lead = row.querySelector<HTMLElement>(":scope > .k2-row-lead")!;
      const box = lead.querySelector<HTMLElement>(":scope > .k2-mark")!;
      const own = [...lead.children].filter((part) => part !== box) as HTMLElement[];
      return {
        box: getComputedStyle(box).opacity === "1",
        own: own.length === 0 ? null : own.every((part) => getComputedStyle(part).opacity === "1"),
        title: Math.round(row.querySelector(".k2-row-title")!.getBoundingClientRect().left),
      };
    }),
  );

test("outside a selection a row shows its lead; under the pointer its box stands in the lead's place, and nothing moves", async () => {
  await withPage(async (page) => {
    const before = await rows(page);
    expect(before.map((row) => [row.box, row.own])).toEqual([
      [false, true],
      [false, true],
      [false, true],
      [false, true],
      [false, true],
    ]);
    await hoverInPlace(page.locator('[aria-label="Nachrichten"] > .k2-row').nth(2));
    await settled(page);
    const hovered = await rows(page);
    expect(hovered.map((row) => [row.box, row.own])).toEqual([
      [false, true],
      [false, true],
      [true, false],
      [false, true],
      [false, true],
    ]);
    // the titles start where they did: the box takes the lead's place, it adds none
    expect(hovered.map((row) => row.title)).toEqual(before.map((row) => row.title));
    expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
  });
});

test("the keyboard's focus on a row shows its box; Space chooses the row, and then every row shows its box", async () => {
  await withPage(async (page) => {
    await page.locator('[aria-label="Nachrichten"] > .k2-row').first().locator(".k2-row-open").focus();
    await page.keyboard.press("Tab");
    await settled(page);
    // the box of the first row comes next in the Tab order and shows while it holds the focus
    expect((await rows(page))[0]?.box).toBe(true);
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press(" ");
    await settled(page);
    expect(await page.evaluate(() => window.__k2Picked?.())).toEqual(["brandt"]);
    expect((await rows(page)).every((row) => row.box && row.own !== true)).toBe(true);
    // Space on the row does not open it
    expect(await page.evaluate(() => location.hash)).toBe("");
  });
});

test("a click on a box with Shift chooses the range from the last one chosen; Shift+Down chooses the next row as well", async () => {
  await withPage(async (page) => {
    const list = page.locator('[aria-label="Nachrichten"] > .k2-row');
    await list.nth(1).hover();
    await list.nth(1).locator('input[type="checkbox"]').click();
    await list
      .nth(3)
      .locator('input[type="checkbox"]')
      .click({ modifiers: ["Shift"] });
    expect(await page.evaluate(() => window.__k2Picked?.())).toEqual(["hartwig", "amsel", "stadtwerke"]);
    expect(await page.evaluate(() => window.__k2Changes?.map((change) => change.range))).toEqual([false, true]);
    await list.nth(3).locator(".k2-row-open").focus();
    await page.keyboard.press("Shift+ArrowDown");
    expect(await page.evaluate(() => window.__k2Picked?.())).toEqual(["hartwig", "amsel", "stadtwerke", "kaya"]);
    // the focus moved on with the range
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-row")?.querySelector(".k2-row-title")?.textContent)).toBe(
      "Deniz Kaya",
    );
  });
});

// Review of #4604: the row's keys belong to its link and its box only; a "…" in the row keeps its own.
test("Shift+Down on a row's '…' chooses nothing and keeps the focus with the '…', never on the next row", async () => {
  await withPage(async (page) => {
    const trigger = page.getByRole("button", { name: "Aktionen für Stadtwerke Auental" });
    await trigger.focus();
    await page.keyboard.press("Shift+ArrowDown");
    expect(await page.evaluate(() => window.__k2Changes)).toEqual([]);
    // the "…" keeps its own keys (it may open its menu); the row does not move the focus to its neighbour
    expect(
      await page.evaluate(
        () => document.activeElement?.closest(".k2-row")?.querySelector(".k2-row-title")?.textContent ?? "outside the rows",
      ),
    ).not.toBe("Deniz Kaya");
  });
});

// Row drag onto Nav item drop (Mail's folders): the pointer carries the row; a folder that takes it says so while it is
// over it and receives its data on release, one that does not take it stays as it is; no link opens.
test("a row dragged with the mouse onto a folder that takes it lands there, and the folder shows it while the row is over it", async () => {
  await withPage(async (page) => {
    const row = page.locator('[aria-label="Nachrichten"] > .k2-row').nth(1);
    const folder = (name: string) => page.locator('[data-k2-part="Nav.Item"]', { hasText: name });
    const carry = async (name: string) => {
      await settled(page);
      const from = (await row.boundingBox())!;
      const to = (await folder(name).boundingBox())!;
      await page.mouse.move(from.x + 60, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 10 });
      // settled: the place's sign while the row is still carried (the pointer is down) is the subject
      const over = await folder(name).evaluate((element) => ({
        over: element.hasAttribute("data-drop-over"),
        tint: getComputedStyle(element).boxShadow !== "none",
      }));
      await page.mouse.up();
      return over;
    };
    // the rows start without `drag` and get it once the page is live (review of #4604: bound on the first render only,
    // a `drag` given later never dragged)
    expect(await carry("Archiv")).toEqual({ over: false, tint: false });
    await page.evaluate(() => window.__k2Drag?.(true));
    // Lieferanten takes only Holzwerk Brandt's mail: no sign, and nothing lands there
    expect(await carry("Lieferanten")).toEqual({ over: false, tint: false });
    expect(await page.evaluate(() => window.__k2Dropped)).toEqual([]);
    // Archiv takes every mail
    expect(await carry("Archiv")).toEqual({ over: true, tint: true });
    expect(await page.evaluate(() => window.__k2Dropped)).toEqual([{ folder: "Archiv", data: "hartwig" }]);
    expect(await folder("Archiv").evaluate((element) => element.hasAttribute("data-drop-over"))).toBe(false);
    expect(await row.evaluate((element) => element.hasAttribute("data-dragging"))).toBe(false);
    expect(await page.evaluate(() => location.hash)).toBe("");
    // `drag` taken away again (review of #4604): the row no longer drags, nothing lands
    await page.evaluate(() => window.__k2Drag?.(false));
    expect(await carry("Archiv")).toEqual({ over: false, tint: false });
    expect(await page.evaluate(() => window.__k2Dropped?.length)).toBe(1);
  });
});
