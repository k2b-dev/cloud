import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-fab-menu.client";
import { describeV2Page, measureV2Layout } from "./testing";

// The page's main action with entries (`Workspace primary` with `items`, test/v2-fab-menu.client.tsx), such as "Neu" in
// a folder: on the phone the floating button opens them as its menu, a sheet, and an entry does what it says. Before,
// the floating button ran only `onClick`, so "Neu" did nothing on the phone. `FAB_MENU_SHOTS=<dir>` keeps a picture.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.FAB_MENU_SHOTS;
const dist = resolve(import.meta.dir, "../../dist");
const fonts = shots
  ? readFileSync(join(dist, "onest.css"), "utf8").replaceAll("./fonts/", "http://fab.test/fonts/") +
    readFileSync(join(dist, "tabler.css"), "utf8").replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "http://fab.test/$1")
  : "";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-fab-menu.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://fab.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: readFileSync(join(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${fonts}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  try {
    await page.goto("http://fab.test/");
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("390: the floating 'Neu' opens its entries as a menu, and an entry does what it says", async () => {
  await withPage(390, async (page) => {
    const fab = page.locator(".k2-ws > .k2-fab");
    await fab.waitFor({ state: "visible" });
    expect(await fab.getAttribute("aria-label")).toBeNull();
    expect((await fab.innerText()).trim()).toBe("Neu");
    // it stays where the floating action stands: 16 px from the right and the bottom
    const at = await fab.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return { right: Math.round(innerWidth - rect.right), bottom: Math.round(innerHeight - rect.bottom) };
    });
    expect(at).toEqual({ right: 16, bottom: 16 });
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    // the outline names it as the Workspace's primary, as a floating action without entries, not as a lone Button
    const outline = await describeV2Page(page, "#root");
    expect(outline).toContain('primary "Neu"');
    expect(outline.includes("Problems (") ? outline : "").toBe("");
    await fab.tap();
    const menu = page.getByRole("menu").filter({ visible: true });
    await menu.getByRole("menuitem", { name: "Neuer Ordner" }).waitFor();
    expect((await menu.getByRole("menuitem").allInnerTexts()).map((entry) => entry.trim())).toEqual([
      "Dateien hochladen",
      "Ordner hochladen",
      "Neuer Ordner",
      "Markdown-Dokument",
    ]);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await settled(page);
      await page.screenshot({ path: join(shots, "fab-menu-390.png") });
    }
    await menu.getByRole("menuitem", { name: "Neuer Ordner" }).tap();
    await menu.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2FabChosen)).toEqual(["Neuer Ordner"]);
  });
});

test("390: the floating 'Neu' with entries ends in the chevron of a menu, as its twin in the head does, its name still 'Neu'", async () => {
  await withPage(390, async (page) => {
    const fab = page.locator(".k2-ws > .k2-fab");
    await fab.waitFor({ state: "visible" });
    const face = await fab.evaluate((button) => {
      const parts = [...button.children] as HTMLElement[];
      const label = button.querySelector<HTMLElement>(":scope > .k2-btn-label")!.getBoundingClientRect();
      const last = parts.at(-1)!;
      const chevron = last.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return {
        parts: parts.map((part) => part.dataset.name ?? part.className),
        hidden: last.getAttribute("aria-hidden"),
        // after the words and centred on them
        after: chevron.left >= label.right,
        centred: Math.abs(chevron.top + chevron.height / 2 - (label.top + label.height / 2)) <= 1,
        // as far from the button's end as the plus from its start
        even: Math.round(box.right - chevron.right) === Math.round(parts[0]!.getBoundingClientRect().left - box.left),
      };
    });
    expect(face).toEqual({ parts: ["plus", "k2-btn-label", "chevron-down"], hidden: "true", after: true, centred: true, even: true });
    expect(await fab.getAttribute("aria-haspopup")).toBe("menu");
    expect((await fab.innerText()).trim()).toBe("Neu");
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, "fab-chevron-390.png") });
    }
  });
});

test("the wide screen shows no floating action, with entries as without", async () => {
  await withPage(1440, async (page) => {
    expect(await page.locator(".k2-fab").evaluate((button) => getComputedStyle(button).display)).toBe("none");
  });
});
