import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-space-head.client";
import type {} from "../../test/v2-space-head.render";
import { measureV2Layout } from "./testing";

// A space's list head (W3, #4671; test/v2-space-head.fixture.tsx): tabs of views, a search, people, the space's "…" and
// the primary. In a head the open tab and the primary never give way, and the page the server sends is the page the
// browser keeps: the page's own script folds every head before the first paint (fold-measure.ts), with the measuring
// the live page uses, so the same controls stand in sight before and after the page comes alive and nothing jumps.
// Without scripts the head takes more lines, and every tab and button stays whole.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } .case { position: relative; height: 400px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-space-head-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-space-head.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-space-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** The page as the server sent it (its own script runs); `live` hydrates it, `scripts: false` turns scripts off. */
const withPage = async (
  width: number,
  run: (page: Page) => Promise<void>,
  { live = false, scripts = true, extra = "" }: { live?: boolean; scripts?: boolean; extra?: string } = {},
) => {
  const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: scripts });
  const page = await context.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<style>${css}</style><style>${testCss} ${extra}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    if (live) {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    if (scripts) await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** What the list's head shows: the pane's width, the tabs and controls in sight, and what lies over the bar's edges. */
const look = (page: Page, which: string) =>
  page.evaluate((which) => {
    const pane = document.querySelector<HTMLElement>(`[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"]`)!;
    const bar = pane.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-bar')!;
    const box = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const left = box.left + Number.parseFloat(style.paddingLeft);
    const right = box.right - Number.parseFloat(style.paddingRight);
    // in sight: shown, not cut away by a box that clips it (a tab that wrapped below the line of the tabs), and not
    // covered at its middle
    const inSight = (element: HTMLElement) => {
      const own = element.getBoundingClientRect();
      if (!element.checkVisibility({ visibilityProperty: true }) || own.width < 1) return false;
      for (let around = element.parentElement; around && around !== document.body; around = around.parentElement) {
        const clip = getComputedStyle(around);
        if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
        const edge = around.getBoundingClientRect();
        if (Math.min(own.right, edge.right) - Math.max(own.left, edge.left) < 1) return false;
        if (Math.min(own.bottom, edge.bottom) - Math.max(own.top, edge.top) < 1) return false;
      }
      const top = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, own.left + own.width / 2)), own.top + own.height / 2);
      return top !== null && (element === top || element.contains(top));
    };
    const name = (element: HTMLElement) => (element.getAttribute("aria-label") || element.textContent || "").trim();
    const controls = [...bar.querySelectorAll<HTMLElement>(".k2-tab, .k2-btn, .k2-input, .k2-avs, .k2-fbar-results")].filter(inSight);
    const shownTabs = [...bar.querySelectorAll<HTMLElement>(".k2-tab")].filter(inSight);
    return {
      pane: Math.round(pane.getBoundingClientRect().width),
      // the head's block: its toolbar in the head's row (`line`) or in a row of its own, and its height
      block: pane.querySelector(':scope > [data-slot="head"]')?.getAttribute("data-block") ?? null,
      height: Math.round(box.height),
      // the lines the tabs in sight take: one, never a tab wrapped under the others (W3: "Kanban" under "Filter" at 390)
      tabLines: new Set(shownTabs.map((tab) => Math.round(tab.getBoundingClientRect().top))).size,
      tabs: [...bar.querySelectorAll<HTMLElement>(".k2-tab")].filter(inSight).map(name),
      current: [...bar.querySelectorAll<HTMLElement>('.k2-tab[aria-current="page"], .k2-tab[aria-selected="true"]')].some(inSight),
      shown: controls.map(name),
      // a control whose box reaches over the bar's content edges by more than half a pixel
      over: controls
        .filter((element) => {
          const own = element.getBoundingClientRect();
          return own.right > right + 0.5 || own.left < left - 0.5;
        })
        .map((element) => `${name(element)} ${Math.round(element.getBoundingClientRect().right - right)}`),
    };
  }, which);

/** The entries of the head's "…" (the space's menu, which takes what folds), read from its open menu. */
const foldEntries = async (page: Page, which: string) => {
  const host = page.locator(
    `[data-case="${which}"] [data-k2-part="Pane"][aria-label="Aufgaben"] > [data-slot="head"] .k2-bar-end button[aria-label="Space-Menü"]`,
  );
  await host.first().click();
  const entries = await page
    .locator('[role="menu"]:popover-open [role^="menuitem"]')
    .evaluateAll((items) => items.map((item) => (item.textContent ?? "").replace(/›/g, "").trim()));
  await page.keyboard.press("Escape");
  await settled(page);
  return entries;
};

// "item" in 400 px: W3's measure, a list pane of 400 px beside the open item at 1024 px (the box narrowed by what the
// list has over 400 px). On the phone an open item is a page of its own: the list is not beside it.
const cases = [
  { width: 390, which: "list" },
  { width: 1024, which: "list" },
  { width: 1024, which: "item" },
  { width: 1024, which: "item", extra: '.case[data-case="item"] { width: 802px; }', pane: 400 },
  { width: 1440, which: "list" },
  { width: 1440, which: "item" },
];
for (const { width, which, extra = "", pane } of cases)
  test(`${width} px, ${which}${pane ? ` in ${pane} px` : ""}: the open tab and the primary stay, nothing lies over the edge, and the server's head is the live one`, async () => {
    let sent: Awaited<ReturnType<typeof look>> | undefined;
    await withPage(
      width,
      async (page) => {
        sent = await look(page, which);
        // the page's script runs again without a word and changes nothing
        await page.evaluate(() => {
          for (const script of document.querySelectorAll("script:not([type]):not([src])"))
            if (script.textContent?.includes("data-k2-fitted")) new Function(script.textContent)();
        });
        expect(await look(page, which)).toEqual(sent!);
      },
      { extra },
    );
    await withPage(
      width,
      async (page) => {
        const live = await look(page, which);
        if (pane) expect(live.pane).toBe(pane);
        expect(live.current).toBe(true);
        expect(live.over).toEqual([]);
        // on the phone the floating button stands for the primary (`floats`)
        if (width >= 768) expect(live.shown.some((name) => name.includes("Neue Aufgabe"))).toBe(true);
        // the tabs stand in one line on the server's page and live
        expect([sent!.tabLines, live.tabLines]).toEqual([1, 1]);
        // one "Filter" in sight on every width (W3: two side by side at 390), and beside an item at 1024 the filter
        // stays, as the tabs still give way there (W3: it went into "…" with 60 px free)
        expect(live.shown.filter((shown) => shown === "Filter").length).toBe(width === 1024 && pane === 400 ? 0 : 1);
        // nothing lies over anything, no control is cut (W3: "Ansicht" over the count at 1440 beside an item)
        expect((await measureV2Layout(page, { root: `[data-case="${which}"]` })).problems).toEqual([]);
        // The order of giving way (coordinator 29.11.): "+ Filter" to its symbol; the order and the grouping into
        // "Ansicht"; the head's buttons and people into "…"; the other tabs into "Mehr"; then the count; the filter's
        // symbol into "…" last, only where the open tab or the primary would fall otherwise.
        const count = live.shown.includes("41 offen");
        const view = live.shown.includes("Ansicht") || live.shown.includes("Fällig ↑");
        if (pane === 400) {
          expect([live.tabs, count, view]).toEqual([["Tabelle", "Mehr+3"], false, false]);
          // in "…" the filter and "Ansicht" stand first, each opening what it holds
          expect((await foldEntries(page, which)).slice(0, 2)).toEqual(["Filter", "Ansicht"]);
        } else if (width === 390) {
          // the phone: the quiet bar takes its own line under the tabs, "Filter · 41 offen · Fällig ↑ · …" (mockup)
          expect([count, live.shown.includes("Fällig ↑"), live.block, live.height > 80]).toEqual([true, true, "line", true]);
        } else {
          expect(view).toBe(true);
          // the count gives way only once every other tab has (1024 beside an item: "Tabelle, Mehr+3, Filter")
          if (!count) expect(live.tabs).toEqual(["Tabelle", "Mehr+3"]);
          if (width === 1440 && which === "list") expect(count).toBe(true);
        }
        // the page the server sent, folded by its own script before the first paint, is the live one (#4697)
        expect(sent).toEqual(live);
      },
      { live: true, extra },
    );
  });

// What every head shows, as a few words: its tabs (+ in sight, - hidden), "Mehr", its folded parts and its own "…".
const heads = () =>
  [...document.querySelectorAll<HTMLElement>('.k2-bar[data-k2-part="Bar"]')]
    .map((bar) =>
      [
        [...bar.querySelectorAll(".k2-tabs > .k2-tab")]
          .map((tab) => `${tab.hasAttribute("data-overflow") ? "-" : "+"}${tab.textContent?.trim()}`)
          .join(" "),
        [...bar.querySelectorAll<HTMLElement>(".k2-tab[data-k2-more]")]
          .map((more) => (more.hidden ? "no more" : more.textContent?.trim()))
          .join(""),
        bar.querySelectorAll(":scope > .k2-bar-end [data-k2-folded]").length,
        bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold")?.hidden ? "no …" : "…",
      ].join(" | "),
    )
    .join(" / ");

// Cloud mounts an island by rendering it anew over the server's markup (`@k2b/ssr`): the first frame of the new
// markup shows the heads as the page's script left them, and so does the page once it has settled.
let rendered = "";
beforeAll(async () => {
  rendered = await bundleV2Entry("v2-space-head.render.tsx", "dom");
}, launchHookMs);
for (const { width, extra = "", pane } of cases.filter((entry) => entry.which === "list" || entry.extra))
  test(`${width} px${pane ? ` with a list of ${pane} px` : ""}, an island made anew: its first frame and its settled page are the server's`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss} ${extra}</style></head><body class="k2-ui"><div id="root"><solid-island data-id="space-head">${server.html}</solid-island></div></body></html>`,
      );
      const sent = await page.evaluate(heads);
      await page.evaluate(`window.__k2Heads = ${heads.toString()}`);
      await page.addScriptTag({ content: rendered });
      await page.waitForFunction(() => window.__k2First !== undefined);
      const first = await page.evaluate(() => window.__k2First);
      await settled(page);
      expect([first, await page.evaluate(heads)]).toEqual([sent, sent]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

for (const { width, which, extra = "", pane } of cases)
  test(`${width} px, ${which}${pane ? ` in ${pane} px` : ""}, without scripts: every tab and button stands whole, nothing over the edge`, async () => {
    await withPage(
      width,
      async (page) => {
        const found = await look(page, which);
        expect(found.tabs).toEqual(["Liste", "Tabelle", "Kanban", "Kalender"]);
        expect(found.over).toEqual([]);
        if (width >= 768) expect(found.shown.some((name) => name.includes("Neue Aufgabe"))).toBe(true);
      },
      { scripts: false, extra },
    );
  });
