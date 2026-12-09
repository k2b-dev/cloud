import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-side-sheet.client";

// #6194: a context column with a `Button opensSide` in its split. Beside its list where the split has room, the
// button is not there; where the split stacks it (1680 px beside an open host rail, the phone), the column gives way,
// the button shows, the split says `--k2-stacked: 1`, and the button opens the column as a drawer from the end (on the
// phone as a sheet), which gives the column back when it closes. Nothing in the list moves meanwhile.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-side-sheet.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, rail: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  // the host's rail stands left of the page's root
  const testCss = `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 0 0 ${rail}px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;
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

const state = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector<HTMLElement>(".k2-split > .k2-pane[aria-label='Belege']");
    const context = document.querySelector<HTMLElement>(".k2-split > .k2-pane[data-side]");
    const button = document.querySelector<HTMLElement>(".k2-btn[data-opens-side]");
    if (!main || !context || !button) throw new Error("side-sheet: a part is missing");
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const rows = [...main.querySelectorAll(".k2-row")].slice(0, 3).map((row) => box(row));
    return {
      main: box(main),
      context: context.getClientRects().length > 0 ? box(context) : undefined,
      contextHolds: context.querySelector(".k2-scroll")?.textContent?.includes("Zuletzt bezahlt") ?? false,
      button: button.getClientRects().length > 0,
      stacked: getComputedStyle(main).getPropertyValue("--k2-stacked").trim(),
      rows,
    };
  });

test("1920 px beside a collapsed rail: the context column stands beside, and its button is not there", async () => {
  await withPage(1920, 56, async (page) => {
    const now = await state(page);
    expect(now.context).toBeDefined();
    expect(now.context?.y).toBe(now.main.y);
    expect(now.context?.x).toBeGreaterThanOrEqual(now.main.x + now.main.width);
    expect(now.button).toBe(false);
    expect(now.stacked).toBe("");
  });
});

test("1680 px beside an open rail: the column gives way to its button, which opens it as a drawer and takes it back", async () => {
  await withPage(1680, 208, async (page) => {
    const before = await state(page);
    expect(before.context).toBeUndefined();
    expect(before.button).toBe(true);
    expect(before.stacked).toBe("1");
    expect(before.contextHolds).toBe(true);
    const button = page.getByRole("button", { name: "Auswertungen" });
    await button.click();
    const drawer = page.locator(".k2-drawer[data-k2-side]");
    await drawer.waitFor();
    await settled(page);
    const open = await drawer.evaluate((element) => {
      const { x, width } = element.getBoundingClientRect();
      return { right: x + width, width, sheet: element.getAttribute("data-presentation"), text: element.textContent ?? "" };
    });
    // from the end of the window, as wide as the column, with the column's content
    expect(Math.round(open.right)).toBe(1680);
    expect(Math.round(open.width)).toBe(360);
    expect(open.sheet).not.toBe("sheet");
    expect(open.text).toContain("Zuletzt bezahlt");
    expect(await button.getAttribute("aria-haspopup")).toBe("dialog");
    // the list stays where it stood
    const during = await state(page);
    expect(during.rows).toEqual(before.rows);
    expect(during.contextHolds).toBe(false);
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached" });
    await settled(page);
    const after = await state(page);
    expect(after.contextHolds).toBe(true);
    expect(after.rows).toEqual(before.rows);
    expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
    // pressed again, it opens again (now the drawer's own trigger answers it)
    await button.click();
    await drawer.waitFor();
    expect(await drawer.textContent()).toContain("Zuletzt bezahlt");
    // the window grows: the split holds the column beside again, the drawer closes and gives the column back
    await page.setViewportSize({ width: 1920, height: 900 });
    await page.evaluate(() => {
      const root = document.getElementById("root");
      if (root) root.style.left = "56px";
    });
    await drawer.waitFor({ state: "detached" });
    await settled(page);
    const wide = await state(page);
    expect(wide.context).toBeDefined();
    expect(wide.contextHolds).toBe(true);
    expect(wide.button).toBe(false);
  });
});

test("390 px: the button opens the column as a sheet", async () => {
  await withPage(390, 0, async (page) => {
    const before = await state(page);
    expect(before.context).toBeUndefined();
    expect(before.button).toBe(true);
    expect(before.stacked).toBe("1");
    await page.getByRole("button", { name: "Auswertungen" }).click();
    const sheet = page.locator('.k2-drawer[data-k2-side][data-presentation="sheet"]');
    await sheet.waitFor();
    expect(await sheet.textContent()).toContain("Zuletzt bezahlt");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect((await state(page)).contextHolds).toBe(true);
  });
});
