import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-deed-narrows.client";

// Deeds of a record's head that a narrow window does without (`Button wideOnly`, `Menu wideOnly`, `Popover wideOnly`): what
// they opened closes with them, and the focus stays within reach. And the parts of a record's content beside each other.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-deed-narrows.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, deeds: "split" | "controlled" | "article", run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((deeds) => {
      window.__narrowScene = deeds;
    }, deeds);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Live === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const pane = ".k2-pane[data-detail]";

for (const width of [1440, 390])
  test(`${width}: deeds (a button, a menu) for a wide screen only are there on a wide screen only`, async () => {
    await withPage(width, "split", async (page) => {
      const names = await page.evaluate(
        (pane) =>
          // a deed that stands, or that folded into the head's "…" where it had no room beside the name
          [...document.querySelectorAll<HTMLElement>(`${pane} .k2-ohead-end > .k2-btn`)]
            .filter((deed) => deed.checkVisibility({ visibilityProperty: true }) || deed.hasAttribute("data-k2-folded"))
            .map((deed) => (deed.getAttribute("aria-label") ?? deed.textContent ?? "").trim()),
        pane,
      );
      expect(names).toEqual(
        width < 1024
          ? ["Laufzettel", "Weitere Aktionen"]
          : ["Archivieren", "Später", "Markieren", "Hinweis", "Laufzettel", "Weitere Aktionen"],
      );
    });
  });

// a menu and a panel that turn into sheets on the phone, and a menu that stays beside its button there (keepFocus)
for (const [deed, overlay] of [
  ["Später", "menu"],
  ["Markieren", "menu"],
  ["Hinweis", "dialog"],
] as const)
  test(`a ${overlay} of a deed that drops away (${deed}) closes when the window narrows, and the focus stays on a deed in sight`, async () => {
    await withPage(1440, "split", async (page) => {
      await page.locator(`${pane} .k2-ohead .k2-ohead-end .k2-btn[aria-label='${deed}']:visible`).click();
      await page.getByRole(overlay).waitFor();
      await page.setViewportSize({ width: 390, height: 700 });
      // closed the usual way, not left open beside a button that has gone
      await page.getByRole(overlay).waitFor({ state: "hidden" });
      // its deed has gone on the phone: the focus stands on a control of the pane in sight and within reach (the way
      // back or the "…"), never on the page or on what has gone
      await settled(page);
      expect(
        await page.evaluate((pane) => {
          const focused = document.activeElement;
          return (
            focused instanceof HTMLElement &&
            focused.closest(pane) !== null &&
            focused.matches("a[href], button") &&
            focused.checkVisibility({ visibilityProperty: true }) &&
            focused.closest("[inert]") === null
          );
        }, pane),
      ).toBe(true);
    });
  });

test("390: a panel that drops away, which its caller opens on the phone itself, stays open", async () => {
  await withPage(390, "controlled", async (page) => {
    await page.evaluate(() => window.__openPanel?.(true));
    await page.getByRole("dialog").waitFor();
    await settled(page);
    // only the turn to the phone closes it, not its caller opening it there: once the page settled, it is still open
    await page.getByRole("dialog").waitFor({ state: "visible" });
    expect(await page.evaluate(() => document.querySelector("[role='dialog']")?.checkVisibility() === true)).toBe(true);
  });
});

for (const width of [390, 1180])
  test(`${width}: a short split column passes scrolling to the record`, async () => {
    await withPage(width, "article", async (page) => {
      const grid = page.locator(".k2-fact-grid");
      expect(await grid.locator("dt small").innerText()).toBe("Pflicht");
      expect(await grid.locator("[data-missing] dd").innerText()).toBe("Fehlt");
      expect(await grid.evaluate((grid) => grid.scrollWidth <= grid.clientWidth)).toBe(true);
      expect(await page.locator(".k2-ohead-fact[data-lead] dd").innerText()).toBe("120 €");
      expect(await grid.evaluate((el) => getComputedStyle(el.closest(".k2-scroll")!).overscrollBehaviorY)).toBe("auto");
      await grid.hover();
      await page.mouse.wheel(0, 550);
      await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll[data-head]")!.scrollTop > 100);
    });
  });

test("the image button has a stable crop, one name and a keyboard action", async () => {
  await withPage(390, "article", async (page) => {
    const preview = page.getByRole("img", { name: "Fotos · Noch keine Fotos" });
    expect(await preview.innerText()).toContain("Noch keine Fotos");
    const button = page.getByRole("button", { name: "Foto wählen" });
    await button.locator("img").waitFor();
    expect(await button.innerText()).toBe("+3");
    expect(await button.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual([120, 90]);
    await button.press("Space");
    expect(await button.getAttribute("aria-pressed")).toBe("true");
  });
});

for (const width of [390, 1800])
  test("media and free section content share one text edge at " + width, async () => {
    await withPage(width, "article", async (page) => {
      const parts = await page.locator(".k2-media-layout").evaluate((el) => {
        const photo = el.querySelector(".k2-preview")!;
        const body = el.querySelector(".k2-prose")!;
        const lines = [...document.querySelectorAll(".k2-section-body .k2-inline")];
        return {
          gap: getComputedStyle(el).gap,
          same: photo.getBoundingClientRect().y === body.getBoundingClientRect().y,
          edges: lines.map((row) => row.getBoundingClientRect().x === photo.getBoundingClientRect().x),
          inset: getComputedStyle(body).paddingLeft,
          padding: getComputedStyle(photo).padding,
          flows: lines.map((row) => getComputedStyle(row).gap),
        };
      });
      expect(parts).toEqual({
        gap: "24px",
        same: width === 1800,
        edges: [true, true],
        inset: "0px",
        padding: "16px",
        flows: ["8px 16px", "4px 12px"],
      });
    });
  });
