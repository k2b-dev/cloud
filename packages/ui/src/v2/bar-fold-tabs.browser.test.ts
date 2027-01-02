import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-bar-tabs.client";
import { besides, type Head, labelsOf, type Scene } from "../../test/v2-bar-tabs.labels";
import { bundleV2Entry } from "../../test/v2-bundle";
import { foldScript } from "./fold-prepaint";

// A `Bar` with only `Tabs` in its start and no end folds them into "More" as one with an end (#7300): on the server's
// page before the first paint, and once the page is alive. Each tab is seen in the row or listed in "More".

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } .case { position: relative; height: 160px; display: flex; } solid-client, solid-island { display: contents; }";
const fonts = [400, 500, 600]
  .map((weight) => {
    const file = readFileSync(resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`));
    return `@font-face { font-family: "Onest"; font-weight: ${weight}; src: url(data:font/woff2;base64,${file.toString("base64")}) format("woff2"); }`;
  })
  .join(" ");

let browser: Browser;
let client: string;
let render: (scene: Scene) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-bar-tabs-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-bar-tabs.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("v2-bar-tabs.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** The server's page at `width`, its page script run where it stands; `hydrate` makes it live. */
const serverPage = async (scene: Scene, width: number, hasTouch = false) => {
  const server = render(scene);
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch });
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  await page.setContent(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<script>${foldScript}</script><style>${fonts}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-k2-host-navigation><div id="root"></div></body></html>`,
  );
  await page.evaluate(() => Promise.all(["400 14px", "500 14px", "600 14px"].map((font) => document.fonts.load(`${font} Onest`))));
  await page.evaluate((html) => {
    const root = document.getElementById("root")!;
    const range = document.createRange();
    range.selectNodeContents(root);
    root.append(range.createContextualFragment(html));
  }, server.html);
  const hydrate = async () => {
    await page.evaluate((scene) => {
      window.__k2Heads = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
  };
  return { page, errors, hydrate };
};

type Row = { shown: string[]; hidden: string[]; more: boolean; cut: string[] };

/**
 * Each head's row: the labels of the tabs in sight (whole, inside the row), the ones it hid for "More", whether "More"
 * stands, and the tabs that are neither: cut, narrowed or left of the row without being hidden.
 */
const rows = async (page: Page): Promise<Row[]> => {
  await settled(page);
  return page.evaluate(() =>
    [...document.querySelectorAll(".case")].map((box) => {
      const nav = box.querySelector(".k2-tabs-nav")!;
      const strip = nav.querySelector(".k2-tabs")!.getBoundingClientRect();
      const tabs = [...nav.querySelectorAll<HTMLElement>(":scope > .k2-tabs > .k2-tab")];
      const name = (tab: Element) =>
        [...tab.childNodes].find((part) => part.nodeType === Node.TEXT_NODE && part.textContent?.trim())?.textContent?.trim() ?? "";
      const inSight = (tab: HTMLElement) => {
        const own = tab.getBoundingClientRect();
        // whole: as wide as its words, inside the row, on its first line
        return (
          own.width + 0.5 >= tab.scrollWidth &&
          tab.scrollWidth <= tab.clientWidth &&
          tab.scrollHeight <= tab.clientHeight + 1 &&
          own.left >= strip.left - 0.5 &&
          own.right <= strip.right + 0.5 &&
          own.top < strip.bottom - 1
        );
      };
      const hidden = tabs.filter((tab) => tab.hasAttribute("data-overflow"));
      const rest = tabs.filter((tab) => !tab.hasAttribute("data-overflow"));
      const more = nav.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]");
      return {
        shown: rest.filter(inSight).map(name),
        hidden: hidden.map(name),
        more: more !== null && more.getClientRects().length > 0,
        cut: rest.filter((tab) => !inSight(tab)).map(name),
      };
    }),
  );
};

/** What a reader must find in each head: every label in the row or in "More", the open one in the row. */
const complete = async (page: Page, scene: Scene) => {
  const found = await rows(page);
  for (const [at, head] of scene.heads.entries()) {
    const row = found[at]!;
    const labels = labelsOf(head);
    expect({ head: at, cut: row.cut }).toEqual({ head: at, cut: [] });
    expect({ head: at, tabs: [...row.shown, ...row.hidden].sort() }).toEqual({ head: at, tabs: [...labels].sort() });
    expect(row.shown).toContain(labels[head.current]!);
    expect({ head: at, more: row.more }).toEqual({ head: at, more: row.hidden.length > 0 });
  }
  return found;
};

const heads: Head[] = [
  { lang: "en", current: 5 },
  { lang: "en", current: 9, longest: 9, counts: false },
  { lang: "de", current: 0, longest: 0 },
  { lang: "de", current: 7, longest: 5 },
  { lang: "en", current: 5, end: true },
];

for (const width of [1280, 1100, 1024, 390]) {
  test(`ten tabs in a head without an end are each seen or in "More" at ${width} px, on the server's page and live`, async () => {
    const scene: Scene = { heads };
    const { page, errors, hydrate } = await serverPage(scene, width);
    try {
      // the page script's picture, before the page comes alive
      const sent = await complete(page, scene);
      await hydrate();
      const live = await complete(page, scene);
      expect(live).toEqual(sent);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}

/** A head in less room than ten tabs take, also where they stand closer together. */
const narrow = async (page: Page) => {
  await page.addStyleTag({ content: ".case { width: 820px; }" });
  await settled(page);
};

test('"More" of a head without an end opens with the keyboard, and the arrow keys reach every tab in it', async () => {
  const scene: Scene = { heads: [{ lang: "en", current: 5 }] };
  const { page, errors, hydrate } = await serverPage(scene, 1024);
  try {
    await hydrate();
    await narrow(page);
    const [row] = await complete(page, scene);
    expect(row!.hidden.length).toBeGreaterThan(0);
    const more = page.locator(".k2-tab[data-k2-more]");
    await more.focus();
    await page.keyboard.press("Enter");
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await items.first().waitFor();
    const listed = await items.locator(".k2-mi-label").allTextContents();
    expect(listed.map((label) => label.trim())).toEqual(row!.hidden);
    const reached: string[] = [];
    for (let step = 0; step < listed.length; step++) {
      reached.push(await page.evaluate(() => document.activeElement?.querySelector(".k2-mi-label")?.textContent?.trim() ?? ""));
      await page.keyboard.press("ArrowDown");
    }
    expect(reached).toEqual(row!.hidden);
    await page.keyboard.press("Escape");
    await page.locator('[role="menu"]').waitFor({ state: "hidden" });
    expect(await more.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a head without an end folds again as tabs come, go and count on, also tabs that come back to its start", async () => {
  const scene: Scene = { heads: [{ lang: "en", current: 2 }] };
  const { page, errors, hydrate } = await serverPage(scene, 1024);
  try {
    await hydrate();
    await complete(page, scene);
    await page.evaluate(() => window.__k2Count?.(10));
    await settled(page);
    await complete(page, scene);
    await page.evaluate(() => window.__k2Views?.(false));
    await settled(page);
    expect((await rows(page))[0]!.cut).toEqual([]);
    await page.evaluate(() => window.__k2Views?.(true));
    await page.evaluate(() => window.__k2Tabs?.(false));
    await settled(page);
    await page.evaluate(() => window.__k2Tabs?.(true));
    await settled(page);
    await complete(page, scene);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test('a tab with the focus that loses its room as the window narrows hands the focus to "More"', async () => {
  const scene: Scene = { heads: [{ lang: "en", current: 5 }] };
  const { page, errors, hydrate } = await serverPage(scene, 1440);
  try {
    await hydrate();
    await page.locator(".k2-tabs > .k2-tab", { hasText: "Paid out" }).focus();
    await page.setViewportSize({ width: 1024, height: 900 });
    await narrow(page);
    await complete(page, scene);
    expect(await page.evaluate(() => document.activeElement?.hasAttribute("data-k2-more"))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test('"More" of a head without an end opens by touch', async () => {
  const scene: Scene = { heads: [{ lang: "en", current: 5 }] };
  const { page, errors, hydrate } = await serverPage(scene, 1024, true);
  try {
    await hydrate();
    await narrow(page);
    const [row] = await complete(page, scene);
    await page.locator(".k2-tab[data-k2-more]").tap();
    const items = page.locator('[role="menu"] [role="menuitem"]');
    await items.first().waitFor();
    expect(await items.count()).toBe(row!.hidden.length);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// Where a row of tabs is over its room by a fraction of a pixel the browser wraps its last one: the measure must count
// it as over too (at 989 and 1035 px in WebKit).
test("no tab of a head drops out of sight at single widths, with and without an end", async () => {
  const scene: Scene = {
    heads: [
      { lang: "en", current: 5 },
      { lang: "en", current: 5, end: true },
    ],
  };
  const { page, errors, hydrate } = await serverPage(scene, 1060);
  try {
    await hydrate();
    for (let width = 1060; width >= 960; width--) {
      await page.setViewportSize({ width, height: 900 });
      const found = await rows(page);
      expect({ width, cut: found.map((row) => row.cut) }).toEqual({ width, cut: [[], []] });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

// A part beside the tabs shares the bar's shortage with them, so their row gets less than "More" and its gap back when
// "More" goes: the measure must read that room. At every width each tab is in the row or in "More", the open one, here
// the last, in the row.
test("every tab is in the row or in More beside a title, a button or a text, with and without an end, at every width", async () => {
  const scene: Scene = {
    heads: besides.flatMap((part) => [false, true].map((end): Head => ({ lang: "de", current: 9, beside: part, end }))),
  };
  const { page, errors, hydrate } = await serverPage(scene, 1300);
  try {
    await hydrate();
    for (let width = 1300; width >= 1100; width--) {
      await page.setViewportSize({ width, height: 900 });
      const lost = (await rows(page)).flatMap((row, at) => {
        const head = scene.heads[at]!;
        const whole = row.cut.length === 0 && row.shown.length + row.hidden.length === 10 && row.more === row.hidden.length > 0;
        return whole && row.shown.includes("Archiv") ? [] : [`${head.beside}${head.end ? " with an end" : ""}`];
      });
      expect({ width, lost }).toEqual({ width, lost: [] });
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 180_000);
