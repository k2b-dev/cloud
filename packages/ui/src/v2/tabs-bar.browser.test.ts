import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tabs-bar.client";

// `Tabs links` in a real head (test/v2-tabs-bar.fixture.tsx), made on the server and hydrated: a `Bar` with a deed and a
// menu at its end, views with a menu tab "Weitere +2", then the links "Kunde" and "Quelle" behind their line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");

let browser: Browser;
let client: string;
let server: { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "k2-tabs-bar-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-tabs-bar.server.tsx", "ssr"));
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-tabs-bar.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (page: Page) => {
  await page.route("http://tabs-bar.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    });
  });
  await page.goto("http://tabs-bar.test/");
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Hydrated === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};

const width = async (page: Page, to: number) => {
  await page.setViewportSize({ width: to, height: 600 });
  await settled(page);
};

/** What stands in the row: the shown tabs by name with their counts, the link behind the line, and whether a tab is cut. */
const row = (page: Page) =>
  page.evaluate(() => {
    const name = (tab: Element) =>
      Array.from(tab.childNodes)
        .find((part) => part.nodeType === Node.TEXT_NODE && part.textContent?.trim())
        ?.textContent?.trim() ?? "";
    const nav = document.querySelector(".k2-tabs-nav")!;
    const strip = nav.getBoundingClientRect();
    const shown = Array.from(nav.querySelectorAll<HTMLElement>(".k2-tab")).filter(
      (tab) => !tab.hasAttribute("data-overflow") && tab.getClientRects().length > 0,
    );
    const divided = shown.find((tab) => tab.hasAttribute("data-divided"));
    return {
      shown: shown.map((tab) => [name(tab), tab.querySelector(".k2-tab-count")?.textContent?.trim() ?? ""].filter(Boolean).join(" ")),
      divided: divided ? name(divided) : null,
      cut: shown.some((tab) => tab.getBoundingClientRect().right > strip.right + 0.5),
    };
  });

/** The room between the shown tabs, left to right; at the line, the room before it and between it and the link's words. */
const gaps = (page: Page) =>
  page.evaluate(() => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>(".k2-tabs-nav .k2-tab")).filter(
      (tab) => !tab.hasAttribute("data-overflow") && tab.getClientRects().length > 0,
    );
    shown.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    return shown.slice(1).flatMap((tab, at) => {
      const before = Math.round(tab.getBoundingClientRect().left - shown[at]!.getBoundingClientRect().right);
      if (!tab.hasAttribute("data-divided")) return [before];
      const word = Array.from(tab.childNodes).find((part) => part.nodeType === Node.TEXT_NODE && part.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(word);
      // the line is the link's first part, 1 px at its start
      return [before, Math.round(range.getBoundingClientRect().left - (tab.getBoundingClientRect().left + 1))];
    });
  });

/** The entries of the open menu in their order, a line as "|". */
const entries = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] [role="separator"]'), (entry) =>
      entry.getAttribute("role") === "separator"
        ? "|"
        : Array.from(entry.querySelectorAll(".k2-mi-label"), (label) => label.textContent?.trim()).join("") ||
          entry.textContent?.trim() ||
          "",
    ),
  );

const all = ["Übersicht", "Verlauf 12", "Notizen", "Kunde", "Quelle", "Weitere +2"];

test("the head hydrates the server's tabs without a mismatch, each tab once, and the bar keeps its deed and menu", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 600 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    for (const tab of ["Übersicht", "Verlauf", "Notizen", "Kunde", "Quelle"])
      expect(await page.locator(".k2-tabs-nav .k2-tab:not([data-k2-more])", { hasText: tab }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Bearbeiten", exact: true }).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Weitere Aktionen" }).count()).toBe(1);
    expect(await row(page)).toEqual({ shown: all, divided: "Kunde", cut: false });
    // the menu tab opens its own entries
    await page.locator(".k2-tabs-nav .k2-tab", { hasText: "Weitere" }).click();
    await page.locator('[role="menu"]').waitFor();
    expect(await entries(page)).toEqual(["Anhänge", "Archiv"]);
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "hidden" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("in a wide head the tabs part by 24 px, under 768 px by 20 px, and the line keeps the same room on both sides", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 600 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    // Übersicht | Verlauf | Notizen | (line) Kunde | Quelle | Weitere
    expect(await gaps(page)).toEqual([24, 24, 24, 24, 24, 24]);
    // under 768 px a head with actions sets its tabs closer, the line before the links too
    await width(page, 640);
    expect(await row(page)).toEqual({ shown: all, divided: "Kunde", cut: false });
    expect(await gaps(page)).toEqual([20, 20, 20, 20, 20, 20]);
    // folded, the views keep that room; the menu tab stands at the end of the room the tabs measure
    await width(page, 390);
    expect(await row(page)).toEqual({ shown: ["Übersicht", "Verlauf 12", "Weitere +5"], divided: null, cut: false });
    expect((await gaps(page))[0]).toBe(20);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);

test("narrowed, the tabs fold into the menu tab and its count grows; widened again, every tab comes back", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 600 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    await width(page, 520);
    expect(await row(page)).toEqual({ shown: ["Übersicht", "Verlauf 12", "Notizen", "Kunde", "Weitere +3"], divided: "Kunde", cut: false });
    await width(page, 390);
    const more = page.locator(".k2-tabs-nav .k2-tab", { hasText: "Weitere" });
    await more.click();
    await page.locator('[role="menu"]').waitFor();
    expect(await entries(page)).toEqual(["Notizen", "|", "Kunde", "Quelle", "|", "Anhänge", "Archiv"]);
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "hidden" });
    await width(page, 1440);
    expect(await row(page)).toEqual({ shown: all, divided: "Kunde", cut: false });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("the focus mark keeps to a link's words, and with forced colors every tab shows a focus outline", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 600 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await open(page);
    const kunde = page.getByRole("link", { name: /^Kunde.*öffnet eine andere Seite$/ });
    const mark = (tab: typeof kunde) =>
      tab.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          shadow: style.boxShadow,
          image: style.backgroundImage,
          size: style.backgroundSize,
          outline: `${style.outlineWidth} ${style.outlineStyle}`,
        };
      });
    const reach = async () => {
      await page.getByRole("link", { name: "Notizen" }).focus();
      await page.keyboard.press("Tab");
      await settled(page);
      expect(await kunde.evaluate((element) => element === document.activeElement)).toBe(true);
    };
    await reach();
    const plain = await mark(kunde);
    expect(plain.shadow).toBe("none");
    expect(plain.image).toContain("linear-gradient");
    expect(plain.size).toBe("calc(100% - 25px) 2px");
    // under 768 px the room after the line is 20 px: the mark leaves out the line and those 20 px
    await page.setViewportSize({ width: 640, height: 600 });
    await settled(page);
    await reach();
    const near = await mark(kunde);
    expect(near.shadow).toBe("none");
    expect(near.image).toContain("linear-gradient");
    expect(near.size).toBe("calc(100% - 21px) 2px");
    // forced colors drop the gradient and the shadow: an outline marks the focus instead
    await page.emulateMedia({ forcedColors: "active" });
    await settled(page);
    expect((await mark(kunde)).outline).toBe("2px solid");
    const view = page.getByRole("link", { name: "Notizen" });
    await view.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await view.evaluate((element) => element === document.activeElement)).toBe(true);
    expect((await mark(view)).outline).toBe("2px solid");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 20_000);
