import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-phone-head-actions.client";
import { describeV2Page } from "./testing";

// On the phone, in a host that offers the page's search in its own bar (Cloud's shell, `data-k2-host-search`), a head
// gives way only while it holds nothing but where the page stands: its path, its search, and the main action the
// floating button repeats (`Button floats`). A chat's head with its menu "…" keeps its height and stays usable; a
// list's head gives way, and its main action is the floating button alone. The search stays in reach of the host.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-phone-head-actions.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  kind: NonNullable<Window["__k2HeadKind"]>,
  width: number,
  run: (page: Page) => Promise<void>,
  /** The browser's default font size in px (Chromium only), which moves where 64rem stands. */
  font?: number,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    if (font) await (await page.context().newCDPSession(page)).send("Page.setFontSizes", { fontSizes: { standard: font } });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-k2-host-search><div id="root"></div></body></html>`,
    );
    await page.evaluate((shape) => {
      window.__k2HeadKind = shape;
    }, kind);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const headHeight = (page: Page) =>
  page.evaluate(() => document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect().height);

// The head's search leaves for the host's bar exactly where that bar shows: under 64rem, whatever the browser's font
// size. With 12 px 64rem is 768 px, with 20 px it is 1280 px; on each side of that edge one search shows, never none and
// never two. Where it left, the bar's focus still reaches it and it opens. Only Chromium sets the font size.
for (const { font, edge, widths } of [
  { font: 12, edge: 768, widths: [752, 800, 1000] },
  { font: 20, edge: 1280, widths: [1100, 1270, 1290, 1340] },
])
  for (const width of widths)
    test.skipIf(browserName === "webkit")(
      `${width}px with a ${font} px font: the head's search stands where no host bar shows`,
      async () => {
        await withPage(
          "list",
          width,
          async (page) => {
            const field = page.locator('[data-slot="head"] [data-k2-part="Input"][data-search]');
            const stands = () => field.evaluate((element) => element.getBoundingClientRect().width > 2);
            expect(await stands()).toBe(width >= edge);
            // the host's bar focuses the page's search: the field opens, also where it had left the head
            await field.locator("input").focus();
            await settled(page);
            expect(await stands()).toBe(true);
          },
          font,
        );
      },
      30_000,
    );

test("390: a chat's head with its menu keeps its height, and the menu opens and acts", async () => {
  await withPage("chat", 390, async (page) => {
    expect(await headHeight(page)).toBeGreaterThan(40);
    // where the page stands leaves for the host's bar; the actions stay
    expect(await page.locator('[data-slot="head"] .k2-path').isVisible()).toBe(false);
    await page.getByRole("button", { name: "Aktionen des Chats" }).click();
    await page.getByRole("menuitem", { name: "In diesem Chat" }).click();
    expect(await page.evaluate(() => window.__k2HeadOpened)).toBe("context");
    expect(await describeV2Page(page)).not.toContain("primary buttons");
  });
}, 30_000);

test("390: a head that repeats the floating button without `floats` is named, with its fix", async () => {
  await withPage("twin", 390, async (page) => {
    const text = await describeV2Page(page);
    expect(text).toContain('the head\'s "Neuer Chat" repeats the floating button: mark it `floats`');
    expect(text).not.toContain("primary buttons");
  });
}, 30_000);

test("390: a list's head gives way, its main action is the floating button alone and cannot be reached in the head", async () => {
  await withPage("list", 390, async (page) => {
    expect(await headHeight(page)).toBe(0);
    expect(await page.locator(".k2-fab").isVisible()).toBe(true);
    // the head's twin of the floating button is gone: not shown, not focusable, not counted as a second primary
    const twin = page.locator('[data-slot="head"] [data-floats]');
    expect(await twin.isVisible()).toBe(false);
    expect(
      await twin.evaluate((button) => {
        (button as HTMLElement).focus();
        return document.activeElement === button;
      }),
    ).toBe(false);
    expect(await describeV2Page(page)).not.toContain("primary buttons");
  });
}, 30_000);

test("390: a head with only a quiet line and its search gives way, and the host still reaches the search", async () => {
  await withPage("quiet", 390, async (page) => {
    expect(await headHeight(page)).toBe(0);
    expect(await page.evaluate(() => document.querySelector(".k2-pane")!.getBoundingClientRect().top)).toBe(0);
    await page.evaluate(() =>
      document
        .querySelector<HTMLInputElement>('[data-k2-host-search] [data-slot="head"] [data-k2-part="Input"][data-search] > input')!
        .focus(),
    );
    await page.keyboard.type("Büro");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__k2Searched)).toBe("Büro");
  });
}, 30_000);

test("390: a folder's head of path and search leaves only its quiet toolbar, at the head's height, and the host reaches the search", async () => {
  await withPage("folder", 390, async (page) => {
    // no empty row above the toolbar: the path and the folded search gave way to the host's bar
    const rows = await page.evaluate(() => {
      const bar = document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect();
      const toolbar = document.querySelector('[data-slot="head"] .k2-fbar')!.getBoundingClientRect();
      return { top: Math.round(toolbar.top - bar.top), bar: Math.round(bar.height), toolbar: Math.round(toolbar.height) };
    });
    expect(rows.top).toBe(0);
    expect(rows.bar).toBeLessThanOrEqual(rows.toolbar + 1);
    expect(rows.toolbar).toBeGreaterThan(40);
    await page.getByText("13 Einträge · 182 MB", { exact: true }).waitFor({ state: "visible" });
    await page.locator('[data-slot="head"] .k2-path').waitFor({ state: "hidden" });
    await page.evaluate(() =>
      document
        .querySelector<HTMLInputElement>('[data-k2-host-search] [data-slot="head"] [data-k2-part="Input"][data-search] > input')!
        .focus(),
    );
    await page.keyboard.type("Angebot");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__k2Searched)).toBe("Angebot");
  });
}, 30_000);

/** Whether the menu "Ansicht" can be seen in the quiet toolbar's line: not covered at its middle, and what left. */
const viewMenu = (page: Page) =>
  page.evaluate(() => {
    const more = document.querySelector<HTMLElement>(".k2-fbar-more")!;
    const box = more.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    const tail = document.querySelector<HTMLElement>(".k2-fbar-tail")!.getBoundingClientRect();
    const parts = [
      ...document.querySelectorAll<HTMLElement>(".k2-fbar-tail > :is(.k2-fbar-results, .k2-fbar-display), .k2-fbar-tail .k2-order > *"),
    ];
    return {
      seen: top !== null && more.contains(top),
      // a part that left stands on the line below, out of sight
      left: parts.filter((part) => part.getBoundingClientRect().top > tail.top + tail.height / 2).map((part) => part.textContent?.trim()),
    };
  });

for (const [width, left] of [
  [440, false],
  [340, true],
] as const)
  test(`${width}: a folder's toolbar shows "Ansicht" only ${left ? "once a part left its line" : "never while every part has room"}`, async () => {
    await withPage("folder", width, async (page) => {
      const view = await viewMenu(page);
      expect({ left: view.left.length > 0, seen: view.seen, parts: view.left }).toEqual({ left, seen: left, parts: view.left });
      if (left) return;
      // the narrowest lines that still hold every part, with 0 to 3 px left: less than the end's gap between two parts
      const at = async (narrow: number) => {
        await page.setViewportSize({ width: narrow, height: 800 });
        await settled(page);
        return viewMenu(page);
      };
      let lo = 300;
      let hi: number = width;
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if ((await at(mid)).left.length === 0) hi = mid;
        else lo = mid;
      }
      for (const narrow of [hi, hi + 1, hi + 2, hi + 3]) {
        const tight = await at(narrow);
        expect({ narrow, left: tight.left, seen: tight.seen }).toEqual({ narrow, left: [], seen: false });
      }
    });
  }, 30_000);

test("1440: a folder's head keeps its path beside its toolbar", async () => {
  await withPage("folder", 1440, async (page) => {
    await page.getByRole("link", { name: "Werkstatt" }).waitFor({ state: "visible" });
    await page.getByText("13 Einträge · 182 MB", { exact: true }).waitFor({ state: "visible" });
  });
}, 30_000);

test("390: a head whose quiet line is a link keeps its row, and the link answers a press", async () => {
  await withPage("linked", 390, async (page) => {
    expect(await headHeight(page)).toBeGreaterThan(40);
    const link = page.getByRole("link", { name: "12 Gruppen", exact: true });
    await link.waitFor({ state: "visible" });
    await link.click();
    await page.waitForFunction(() => location.hash === "#gruppen");
  });
}, 30_000);

test("1440: a head with only a quiet line keeps its row", async () => {
  await withPage("quiet", 1440, async (page) => {
    expect(await headHeight(page)).toBeGreaterThan(40);
    await page.getByText("12 Gruppen", { exact: true }).waitFor({ state: "visible" });
  });
}, 30_000);

test("390: a head without a start keeps its menu ⋯ at its height, and the menu acts", async () => {
  await withPage("bare", 390, async (page) => {
    expect(await headHeight(page)).toBeGreaterThan(40);
    await page.getByRole("button", { name: "Aktionen des Chats" }).click();
    await page.getByRole("menuitem", { name: "In diesem Chat" }).click();
    expect(await page.evaluate(() => window.__k2HeadOpened)).toBe("context");
  });
}, 30_000);

test("390: the host's bar still reaches the folded search of a head that gave way, and Enter sends it", async () => {
  await withPage("list", 390, async (page) => {
    // as Cloud's shell does it (packages/cloud/src/browser/page-search.ts)
    await page.evaluate(() =>
      document
        .querySelector<HTMLInputElement>('[data-k2-host-search] [data-slot="head"] [data-k2-part="Input"][data-search] > input')!
        .focus(),
    );
    await page.keyboard.type("Angebot");
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.__k2Searched)).toBe("Angebot");
  });
}, 30_000);

test("390: an open detail is the page, the list's main action does not float over it, and the check says nothing", async () => {
  await withPage("detail", 390, async (page) => {
    expect(await page.locator(".k2-fab").count()).toBe(0);
    expect(await describeV2Page(page)).not.toContain("the primary action is hidden at this width");
    // one way back: the bar above the detail; the head's close x (`closes`) leaves the head here
    expect(await page.locator('[data-k2-part="Back"]').isVisible()).toBe(true);
    expect(await page.getByRole("link", { name: "Schließen" }).isVisible()).toBe(false);
  });
}, 30_000);

test("390: a pane for a wide screen only keeps its main action there, shows its note, and the check says nothing", async () => {
  await withPage("wide", 390, async (page) => {
    await page.getByText("Auf dem Telefon liest du nur.", { exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Neue Regel" }).waitFor({ state: "hidden" });
    expect(await page.locator(".k2-fab").count()).toBe(0);
    expect(await describeV2Page(page)).not.toContain("the primary action is hidden at this width");
  });
}, 30_000);

test("390: a head's main action marked floats without a floating button still gets the check's finding", async () => {
  await withPage("nofab", 390, async (page) => {
    expect(await describeV2Page(page)).toContain("the primary action is hidden at this width");
  });
}, 30_000);

test("1440: an open detail keeps its close x beside the list", async () => {
  await withPage("detail", 1440, async (page) => {
    expect(await page.getByRole("link", { name: "Schließen" }).isVisible()).toBe(true);
  });
}, 30_000);

// A search with a filter at its end, under a host that folds the head's search (#6134): the filter's menu opens as a
// sheet and takes the focus out of the field, so the field stays open while the menu is (`data-held`) and the sheet
// keeps its height. A plain `Input` (Mail's head) and a `HeadSearch` behave the same.
for (const kind of ["filter", "headfilter"] as const)
  test(`390: the filter at a hosted head search (${kind}) opens its sheet, and the field stays open while it is`, async () => {
    await withPage(kind, 390, async (page) => {
      const field = page.locator('[data-slot="head"] [data-k2-part="Input"][data-search]');
      await field.locator("input").focus();
      await field.getByRole("button", { name: "Filter" }).click();
      const choice = page.getByRole("menuitem", { name: "Ungelesen" });
      await choice.waitFor({ state: "visible" });
      const open = await page.evaluate(() => {
        const box = document.querySelector('[data-slot="head"] [data-k2-part="Input"][data-search]')!;
        const item = [...document.querySelectorAll('[role="menuitem"]')].find((entry) => entry.textContent?.includes("Ungelesen"))!;
        const menu = item.closest('[role="menu"]')!.getBoundingClientRect();
        return { held: box.hasAttribute("data-held"), width: Math.round(box.getBoundingClientRect().width), menu: Math.round(menu.height) };
      });
      expect(open.held).toBe(true);
      expect(open.width).toBeGreaterThan(100);
      expect(open.menu).toBeGreaterThan(40);
      await choice.click();
      expect(await page.evaluate(() => window.__k2HeadOpened)).toBe("unread");
      // the menu closed: the field folds again once the focus leaves it
      await page.waitForFunction(
        () => !document.querySelector('[data-slot="head"] [data-k2-part="Input"][data-search]')!.hasAttribute("data-held"),
      );
    });
  }, 30_000);

test("1440: the list's head keeps its main action, and nothing floats", async () => {
  await withPage("list", 1440, async (page) => {
    expect(await page.locator('[data-slot="head"] [data-floats]').isVisible()).toBe(true);
    expect(await page.locator(".k2-fab").isVisible()).toBe(false);
    expect(await describeV2Page(page)).not.toContain("primary buttons");
  });
}, 30_000);
