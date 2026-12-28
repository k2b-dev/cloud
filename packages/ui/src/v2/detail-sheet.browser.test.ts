import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-detail-sheet.client";
import { measureV2Layout } from "./testing";

// A detail as a sheet on the phone (`Pane detail phone="sheet"`, test/v2-detail-sheet.client.tsx, Notebooks' details):
// beside the note on a wide screen; on the phone over the note, which stays in sight with its head, 14 px below the
// window's top with a grip. It is a modal dialog there: the focus is inside and stays inside, what it holds scrolls
// inside, and Escape, a tap on the dimmed note or a swipe down past a quarter of its height take its way back.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-detail-sheet.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, flags: string, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: `window.__k2Sheet = ${JSON.stringify(flags)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the sheet's behaviour comes with its own module: it is there once the pane is a dialog
    if (phone) await page.waitForFunction(() => document.querySelector(".k2-pane[data-detail]")?.getAttribute("role") === "dialog");
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const read = (page: Page) =>
  page.evaluate(() => {
    const detail = document.querySelector<HTMLElement>(".k2-pane[data-detail]");
    const note = document.querySelector<HTMLElement>(".k2-pane:not([data-detail])")!;
    // the head's slot passes its bar through (`display: contents`): the bar is what is in sight
    const head = document.querySelector<HTMLElement>(".k2-ws-main > [data-slot='head'] > .k2-bar");
    const style = detail ? getComputedStyle(detail) : null;
    return {
      open: detail !== null,
      position: style?.position,
      role: detail?.getAttribute("role") ?? null,
      modal: detail?.getAttribute("aria-modal") ?? null,
      focusInside: detail?.contains(document.activeElement) ?? false,
      noteShown: note.getClientRects().length > 0,
      headShown: head ? head.getClientRects().length > 0 : null,
      grip: detail ? getComputedStyle(detail, "::before").width : null,
      sheetTop: detail ? getComputedStyle(detail, "::after").top : null,
      closed: window.__k2Closed,
    };
  });

test("at 1440 the details stand beside the note as a column, no sheet and no dialog", async () => {
  await withPage(1440, "", async (page) => {
    const found = await read(page);
    expect(found).toMatchObject({ open: true, role: null, modal: null, noteShown: true, headShown: true });
    expect(found.position).not.toBe("fixed");
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
});

test("at 390 the details are a sheet over the note: 14 px below the top with its grip, the note and its head in sight behind", async () => {
  await withPage(390, "", async (page) => {
    const found = await read(page);
    expect(found).toMatchObject({
      open: true,
      position: "fixed",
      role: "dialog",
      modal: "true",
      focusInside: true,
      noteShown: true,
      headShown: true,
      grip: "36px",
      sheetTop: "14px",
    });
    // the sheet holds the focus as a dialog does, without a ring around the whole window
    expect(await page.locator(".k2-pane[data-detail]").evaluate((pane) => getComputedStyle(pane).outlineStyle)).toBe("none");
    // the sheet's head stands under its grip, and its close stays (the way back gives way)
    const head = await page.locator(".k2-pane[data-detail] > [data-slot='head'] > .k2-bar").boundingBox();
    expect(head!.y).toBeGreaterThanOrEqual(30);
    await page.getByRole("button", { name: "Details schließen" }).waitFor({ state: "visible" });
    await page.locator(".k2-pane[data-detail] > .k2-pane-back").waitFor({ state: "hidden" });
    // the way back of a sheet is no part `Back` a shell would take into its bar
    expect(await page.locator("[data-k2-part='Back']").count()).toBe(0);
    expect((await measureV2Layout(page)).problems).toEqual([]);
    if (process.env.K2_SHEET_SHOT) await page.screenshot({ path: process.env.K2_SHEET_SHOT });
  });
});

test("at 390 the focus stays in the sheet, and what it holds scrolls inside while the note stays", async () => {
  await withPage(390, "", async (page) => {
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.querySelector(".k2-pane[data-detail]")!.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => document.querySelector(".k2-pane[data-detail]")!.contains(document.activeElement))).toBe(true);
    await settled(page);
    const before = await page.evaluate(
      () => document.querySelector<HTMLElement>(".k2-pane:not([data-detail])")!.getBoundingClientRect().top,
    );
    await page.locator(".k2-pane[data-detail] > .k2-scroll").evaluate((scroll) => scroll.scrollBy({ top: 300 }));
    await settled(page);
    expect(await page.locator(".k2-pane[data-detail] > .k2-scroll").evaluate((scroll) => scroll.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".k2-pane:not([data-detail])")!.getBoundingClientRect().top)).toBe(
      before,
    );
  });
});

test("at 390 a field in the sheet takes its Escape first, with a handler that Solid runs at the document", async () => {
  await withPage(390, "field", async (page) => {
    const filter = page.getByLabel("Filter");
    await filter.fill("Rampe");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await filter.inputValue()).toBe("");
    expect((await read(page)).open).toBe(true);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(1);
  });
});

test("at 390 a list of suggestions in the sheet closes before it", async () => {
  await withPage(390, "field", async (page) => {
    await page.getByLabel("Ort").fill("R");
    const list = page.getByRole("option", { name: "Rampe" });
    await list.waitFor();
    // the first Escape closes the list, the second one gives back the text before, and the third one is the sheet's
    for (const text of ["R", ""]) {
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await list.count()).toBe(0);
      expect(await page.getByLabel("Ort").inputValue()).toBe(text);
      expect((await read(page)).open).toBe(true);
    }
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(1);
  });
});

test("at 390 a popover in a dialog from the sheet closes first, then the dialog, then the sheet", async () => {
  await withPage(390, "field", async (page) => {
    const press = async (name: string) => {
      await page.getByRole("button", { name, exact: true }).focus();
      await page.keyboard.press("Enter");
    };
    await press("Umbenennen");
    await page.getByLabel("Name").fill("Rampe 2");
    await press("Farbe");
    await page.getByLabel("Ton").fill("Blau");

    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.getByLabel("Ton").count()).toBe(0);
    expect(await page.getByLabel("Name").inputValue()).toBe("Rampe 2");
    await page.getByRole("button", { name: "Farbe", exact: true }).and(page.locator(":focus")).waitFor();

    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.getByLabel("Name").count()).toBe(0);
    expect((await read(page)).open).toBe(true);
    await page.getByRole("button", { name: "Umbenennen", exact: true }).and(page.locator(":focus")).waitFor();

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(1);
  });
});

test("at 390 Escape, a tap on the dimmed note and a swipe down past a quarter close the sheet by its way back", async () => {
  await withPage(390, "", async (page) => {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(1);

    await page.evaluate(() => window.__k2Open?.());
    await page.waitForFunction(() => document.querySelector(".k2-pane[data-detail]")?.getAttribute("role") === "dialog");
    await page.mouse.click(195, 6);
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(2);

    await page.evaluate(() => window.__k2Open?.());
    await page.waitForFunction(() => document.querySelector(".k2-pane[data-detail]")?.getAttribute("role") === "dialog");
    await settled(page);
    // a short, slow swipe on the head: the sheet follows and settles back
    const head = (await page.locator(".k2-pane[data-detail] > [data-slot='head'] > .k2-bar").boundingBox())!;
    const x = head.x + 40;
    const y = head.y + head.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 40, { steps: 8 });
    expect(await page.locator(".k2-pane[data-detail]").evaluate((pane) => pane.style.getPropertyValue("--k2-sheet-drag"))).toBe("40px");
    await page.waitForTimeout(400);
    await page.mouse.up();
    await settled(page);
    expect(await page.locator(".k2-pane[data-detail]").count()).toBe(1);
    expect(await page.locator(".k2-pane[data-detail]").evaluate((pane) => pane.style.getPropertyValue("--k2-sheet-drag"))).toBe("0px");
    // a swipe past a quarter of its height closes it
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 300, { steps: 12 });
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(3);
  });
});

test("at 390 a sheet without a head is named by its way back, which also closes it", async () => {
  await withPage(390, "bare", async (page) => {
    const back = page.locator(".k2-pane[data-detail] > .k2-pane-back");
    await back.waitFor({ state: "visible" });
    expect(await back.textContent()).toContain("Details zur Notiz");
    await back.getByRole("button", { name: "Notiz" }).click();
    await page.waitForFunction(() => !document.querySelector(".k2-pane[data-detail]"));
    expect((await read(page)).closed).toBe(1);
  });
});
