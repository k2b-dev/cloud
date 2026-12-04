import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-deeds.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The deeds of a table's rows (`Table menu`, test/v2-table-deeds.client.tsx), as Files' rows have them: a "…" at the
// row's end shows on hover and focus in a column that keeps its room, a right-click, a long press and Shift+F10 open
// the same menu, and an entry's key (F2, Delete) runs it on the focused row, while the page's own key (U), the
// table's moves and a field keep theirs. `TABLE_DEEDS_SHOTS=<dir>` keeps pictures.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.TABLE_DEEDS_SHOTS;
const dist = resolve(import.meta.dir, "../../dist");
const fonts = shots
  ? readFileSync(join(dist, "onest.css"), "utf8").replaceAll("./fonts/", "http://deeds.test/fonts/") +
    readFileSync(join(dist, "tabler.css"), "utf8").replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "http://deeds.test/$1")
  : "";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-deeds.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, { width = 1440, search = "", touch = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, isMobile: touch, hasTouch: touch });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://deeds.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: readFileSync(join(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${fonts}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  try {
    await page.goto(`http://deeds.test/${search}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

const deeds = (page: Page) => page.evaluate(() => window.__deeds ?? []);
const row = (page: Page, name: string) => page.locator("table tbody tr").filter({ hasText: name });
const dots = (page: Page, name: string) => row(page, name).locator("td[data-row-menu] > .k2-btn");
const opacity = (page: Page, name: string) => dots(page, name).evaluate((button) => getComputedStyle(button).opacity);
/** The left edge and width of every cell of every row: what must not move when a "…" shows. */
const cells = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table tr > :is(td, th)")].map((cell) => {
      const box = cell.getBoundingClientRect();
      return [Math.round(box.left), Math.round(box.width)];
    }),
  );
const menu = (page: Page) => page.getByRole("menu").filter({ visible: true });

test("1440: a row's '…' shows on hover in its own column, nothing moves, and an entry runs instead of the row's link", async () => {
  await withPage(async (page) => {
    const before = await cells(page);
    expect(await opacity(page, "Angebot")).toBe("0");
    await hoverInPlace(row(page, "Angebot"));
    await page.waitForFunction(() => getComputedStyle(document.querySelectorAll("td[data-row-menu] > .k2-btn")[1]!).opacity === "1");
    expect(await cells(page)).toEqual(before);
    // the "…" is the pointer's only: no Tab stop and hidden from assistive technology, its row names Shift+F10
    expect(await dots(page, "Angebot").getAttribute("tabindex")).toBe("-1");
    expect(await dots(page, "Angebot").getAttribute("aria-hidden")).toBe("true");
    const link = row(page, "Angebot").locator(".k2-row-open");
    expect(await link.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
    expect(await link.getAttribute("aria-description")).toBe("Aktionen: lange drücken oder Umschalt+F10");
    // the button sits at the row's end, in the middle of the row, within the table's edge
    const [button, line] = await Promise.all([dots(page, "Angebot").boundingBox(), row(page, "Angebot").boundingBox()]);
    if (!button || !line) throw new Error("no row");
    expect(Math.round(line.x + line.width - (button.x + button.width))).toBeGreaterThanOrEqual(6);
    expect(Math.abs(button.y + button.height / 2 - (line.y + line.height / 2))).toBeLessThanOrEqual(1);
    await dots(page, "Angebot").click();
    await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
    expect((await menu(page).getByRole("menuitem").allInnerTexts()).map((entry) => entry.replace(/\s+/g, " ").trim())).toEqual([
      "Öffnen",
      "Umbenennen F2",
      "In den Papierkorb Entf",
    ]);
    await shoot(page, "table-deeds-1440");
    await menu(page).getByRole("menuitem", { name: "Umbenennen" }).click();
    await menu(page).waitFor({ state: "hidden" });
    expect([await deeds(page), await page.evaluate(() => location.hash)]).toEqual([["rename:angebot"], ""]);
    // the focus a closing menu gives back goes to the row's link
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2-row-open"));
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Angebot 2026-118.pdf");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    const outline = await describeV2Page(page, "#root");
    expect(outline.includes("Problems (") ? outline : "").toBe("");
  });
});

test("a right-click on a row opens the same menu at the pointer", async () => {
  await withPage(async (page) => {
    await row(page, "Aufmaß").click({ button: "right", position: { x: 300, y: 10 } });
    await menu(page).getByRole("menuitem", { name: "In den Papierkorb" }).click();
    await menu(page).waitFor({ state: "hidden" });
    expect([await deeds(page), await page.evaluate(() => location.hash)]).toEqual([["trash:aufmass"], ""]);
  });
});

test("the keys: Shift+F10 opens the menu, F2 and Delete run their entries on the focused row, U stays the page's", async () => {
  await withPage(async (page) => {
    const link = row(page, "Angebot").locator(".k2-row-open");
    await link.focus();
    await settled(page);
    // the focus in the row shows its "…" too
    expect(await opacity(page, "Angebot")).toBe("1");
    await page.keyboard.press("Shift+F10");
    await menu(page).getByRole("menuitem", { name: "Öffnen" }).waitFor();
    await page.keyboard.press("Escape");
    await menu(page).waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2-row-open"));
    await page.keyboard.press("F2");
    await page.keyboard.press("Delete");
    await page.keyboard.press("u");
    // with Shift, Ctrl or a letter the row's keys stay out of it
    await page.keyboard.press("Shift+Delete");
    expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "page:u"]);
    // a field keeps its keys
    await page.getByRole("textbox", { name: "Notiz" }).focus();
    await page.keyboard.press("F2");
    await page.keyboard.press("Delete");
    expect(await deeds(page)).toEqual(["rename:angebot", "trash:angebot", "page:u"]);
    expect(await page.evaluate(() => location.hash)).toBe("");
  });
});

test("in levels the row takes the focus: it names Shift+F10, its keys run there, and the arrows still move", async () => {
  await withPage(
    async (page) => {
      const first = row(page, "Fotos");
      expect(await first.getAttribute("aria-keyshortcuts")).toBe("Shift+F10");
      await first.focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(() => document.activeElement?.textContent?.includes("Angebot"));
      await page.keyboard.press("F2");
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(() => document.activeElement?.textContent?.includes("Aufmaß"));
      await page.keyboard.press("Delete");
      await page.keyboard.press("Shift+F10");
      await menu(page).getByRole("menuitem", { name: "Umbenennen" }).waitFor();
      await page.keyboard.press("Escape");
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:angebot", "trash:aufmass"]);
    },
    { search: "?tree" },
  );
});

test("390 on a touch screen: no '…' stands on a row, and the layout and outline stay clean", async () => {
  await withPage(
    async (page) => {
      const phone = page.locator(".k2-table-phone .k2-row").filter({ hasText: "Angebot" });
      await phone.waitFor();
      expect(await phone.locator(".k2-row-end").evaluate((end) => getComputedStyle(end).display)).toBe("none");
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      await shoot(page, "table-deeds-390");
    },
    { width: 390, touch: true },
  );
});

test("390: a finger held on a row opens its deeds", async () => {
  // Playwright drives WebKit touch only as a whole tap; a held finger needs Chromium's touch input
  if (browserName !== "chromium") return;
  await withPage(
    async (page) => {
      const phone = page.locator(".k2-table-phone .k2-row").filter({ hasText: "Angebot" });
      const box = await phone.boundingBox();
      if (!box) throw new Error("no row");
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 60, y: box.y + box.height / 2 }] });
        await page.getByRole("menuitem", { name: "Umbenennen" }).waitFor();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } finally {
        await cdp.detach();
      }
      await shoot(page, "table-deeds-390-menu");
      await page.getByRole("menuitem", { name: "Umbenennen" }).tap();
      await menu(page).waitFor({ state: "hidden" });
      expect(await deeds(page)).toEqual(["rename:angebot"]);
    },
    { width: 390, touch: true },
  );
});
