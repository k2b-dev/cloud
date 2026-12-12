import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { FootServerLayout } from "../../test/v2-pane-foot-ssr.fixture";

// The phone's fixed foot (`Pane footFixed`) in the server's markup, with the stylesheet and no script, in Chromium and
// WebKit: the marked foot stands fixed from the first picture, so nothing changes when the page comes alive
// (pane-foot.browser.test.ts checks the live page). A marked foot in a pane the phone does not show (under a hidden
// element, beside an open detail, a task for a wide screen) takes nothing from the page; an unmarked foot stays a bar.
// Every layout the reviews of #5518 raised is a case here (v2-pane-foot-ssr.fixture.tsx).

const ssrRoot = mkdtempSync(resolve(tmpdir(), "k2-v2-pane-foot-ssr-"));
registerSsrTestPlugin({ dev: true, rootDir: ssrRoot });
process.once("exit", () => rmSync(ssrRoot, { recursive: true, force: true }));
const { LocaleProvider } = await import("../intl/locale");
const { FootServerPage } = await import("../../test/v2-pane-foot-ssr.fixture");

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const markup = (layout: FootServerLayout) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(FootServerPage, { layout });
      },
    }),
  );

/** The server's page of `layout` at `width`, without the script that would attach it. */
const open = async (width: number, layout: FootServerLayout, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup(layout)}</div></body></html>`,
    );
    await run(page);
  } finally {
    await context.close();
  }
};

/** Every foot in the page's order with where it stands, and what the workspace takes for a fixed foot. */
const read = async (page: Page) => {
  await settled(page);
  const feet = await page.locator('[data-slot="foot"]').evaluateAll((all) =>
    all.map((foot) => {
      const box = foot.getBoundingClientRect();
      return {
        main: foot.querySelector(".k2-btn:last-child")?.textContent?.trim(),
        shown: foot.getClientRects().length > 0,
        position: getComputedStyle(foot).position,
        onBottom: Math.abs(box.bottom - window.innerHeight) <= 1,
      };
    }),
  );
  const workspace = await page.locator("[data-k2-workspace]").evaluate((element) => {
    const fab = element.querySelector(".k2-fab");
    const style = getComputedStyle(element);
    return {
      fab: fab ? fab.checkVisibility() : false,
      room: style.getPropertyValue("--k2-foot-room").trim(),
      bar: style.getPropertyValue("--k2-stack-bar").trim(),
    };
  });
  return { feet, workspace };
};

/**
 * Scrolled to the end, what stands between the end of the content that shows and the fixed foot: everything that
 * scrolls goes to its end first.
 */
const clearance = (page: Page) =>
  page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("[data-k2-workspace], [data-k2-workspace] *"))
      if (element.scrollHeight > element.clientHeight + 1) element.scrollTop = element.scrollHeight;
    const foot = [...document.querySelectorAll<HTMLElement>('[data-slot="foot"]')].find(
      (each) => getComputedStyle(each).position === "fixed",
    )!;
    const parts = [
      ...document.querySelectorAll("[data-k2-workspace] :is(.k2-band, .k2-field, .k2-row, [data-slot='foot'] .k2-btn)"),
    ].filter((part) => part.getClientRects().length > 0 && !foot.contains(part));
    return Math.round(foot.getBoundingClientRect().top - Math.max(...parts.map((part) => part.getBoundingClientRect().bottom)));
  });

test("the server's page runs no script: a workspace's one line calls the head's fold, which this page has not", async () => {
  await open(390, "two", async (page) => {
    // each workspace sends the line that calls `k2Fold` (`foldScript`, in a page's head); without it the line does nothing
    const scripts = await page.locator("script").evaluateAll((all) => all.map((script) => script.textContent));
    expect(new Set(scripts)).toEqual(new Set(["self.k2Fold&&k2Fold(document.currentScript.parentElement)"]));
    expect(await page.evaluate(() => "k2Fold" in self)).toBe(false);
    expect(await page.locator("[data-k2-ws-live]").count()).toBe(0);
  });
});

test("on the phone a marked foot in a pane the phone does not show takes nothing from the server's page", async () => {
  // beside an open detail without a foot (round 1: also a form in a list beside it), and a task for a wide screen
  for (const layout of ["hidden", "nested", "wide"] as const)
    await open(390, layout, async (page) => {
      const { feet, workspace } = await read(page);
      expect(feet).toEqual([expect.objectContaining({ main: "Speichern", shown: false, position: "static" })]);
      // no room under the page, no stack, and the floating main action stays
      expect(workspace).toEqual({ fab: true, room: "", bar: "" });
    });
});

test("on the phone of two forms on the server's page only the marked foot is fixed", async () => {
  // one under the other in a split (round 1), and in two splits one under the other in a pane without a foot (round 3)
  for (const layout of ["two", "twoSplits"] as const)
    await open(390, layout, async (page) => {
      const { feet, workspace } = await read(page);
      expect(feet).toEqual([
        expect.objectContaining({ main: "Speichern", shown: true, position: "static" }),
        expect.objectContaining({ main: "Kontakt speichern", shown: true, position: "fixed", onBottom: true }),
      ]);
      expect(workspace.fab).toBe(false);
      expect(workspace.room).not.toBe("");
      expect(workspace.bar).not.toBe("");
    });
});

test("on the phone a sheet's marked foot stands fixed over the page on the server's page", async () => {
  await open(390, "sheet", async (page) => {
    const { feet, workspace } = await read(page);
    expect(feet).toEqual([
      expect.objectContaining({ main: "Speichern", position: "fixed" }),
      expect.objectContaining({ main: "Liste speichern", position: "static" }),
    ]);
    expect(workspace.fab).toBe(false);
  });
  // also before a later pane with a foot (round 2), and its end keeps the room above the foot
  await open(390, "sheetBeside", async (page) => {
    const { feet, workspace } = await read(page);
    expect(feet).toEqual([
      expect.objectContaining({ main: "Speichern", position: "fixed" }),
      expect.objectContaining({ main: "Notiz speichern", position: "static" }),
    ]);
    expect(workspace.fab).toBe(false);
    expect(workspace.room).not.toBe("");
    expect(
      await page.evaluate(() => getComputedStyle(document.querySelector('.k2-pane[data-phone="sheet"] > .k2-scroll')!, "::after").content),
    ).not.toBe("none");
  });
});

test("on the phone a marked foot beside an open detail gives way to the detail's on the server's page", async () => {
  // round 2: a form's foot stands fixed before a pane whose list foot gives way to its open detail without one
  await open(390, "wrapped", async (page) => {
    const { feet, workspace } = await read(page);
    expect(feet).toEqual([
      expect.objectContaining({ main: "Speichern", shown: true, position: "fixed", onBottom: true }),
      expect.objectContaining({ main: "Kontakt speichern", shown: false, position: "static" }),
    ]);
    expect(workspace.fab).toBe(false);
    expect(workspace.room).not.toBe("");
  });
  // round 3: a sheet in a list the phone hides beside an open detail, and a side column beside it: the detail's foot
  await open(390, "hiddenSheet", async (page) => {
    const { feet } = await read(page);
    expect(feet).toEqual([
      expect.objectContaining({ main: "Speichern", shown: false, position: "static" }),
      expect.objectContaining({ main: "Notiz speichern", shown: true, position: "fixed", onBottom: true }),
    ]);
  });
  await open(390, "side", async (page) => {
    const { feet, workspace } = await read(page);
    expect(feet).toEqual([
      expect.objectContaining({ main: "Liste speichern", shown: false, position: "static" }),
      expect.objectContaining({ main: "Notiz speichern", shown: true, position: "fixed", onBottom: true }),
      expect.objectContaining({ main: "Verlauf speichern", shown: false, position: "static" }),
    ]);
    expect(workspace.fab).toBe(false);
    // round 4: the side column the phone hides after the detail does not take the room under the page's end, the
    // detail does: its last field stands 24 px above the fixed foot
    expect(await clearance(page)).toBe(24);
  });
});

test("on the phone an UnsavedBar of the fixed foot's pane stands 8 px above it on the server's page", async () => {
  await open(390, "unsaved", async (page) => {
    const { feet, workspace } = await read(page);
    expect(feet).toEqual([expect.objectContaining({ main: "Speichern", position: "fixed", onBottom: true })]);
    const gap = await page.evaluate(() => {
      const foot = document.querySelector('[data-slot="foot"]')!.getBoundingClientRect();
      const bar = document.querySelector(".k2-unsaved")!.getBoundingClientRect();
      return Math.round(foot.top - bar.bottom);
    });
    expect(gap).toBe(8);
    // the stack holds the bar too: 64 + 1 + 8 + 44 + 8 - 16 px
    expect(workspace.bar).toContain("44px");
  });
});

test("on a wide screen no foot of the server's page stands fixed, and nothing is kept for one", async () => {
  for (const layout of ["hidden", "two", "sheet", "sheetBeside", "wrapped", "hiddenSheet", "twoSplits", "side", "unsaved"] as const)
    await open(1440, layout, async (page) => {
      const { feet, workspace } = await read(page);
      expect(feet.map((foot) => foot.position)).toEqual(feet.map(() => "static"));
      expect(workspace).toEqual(expect.objectContaining({ room: "", bar: "" }));
    });
  // nine pages, each in a context of its own
}, 30_000);
