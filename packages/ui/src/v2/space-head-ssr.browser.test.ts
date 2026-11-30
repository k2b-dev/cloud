import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-space-head.client";
import type {} from "../../test/v2-space-head.render";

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
    const controls = [...bar.querySelectorAll<HTMLElement>(".k2-tab, .k2-btn, .k2-input, .k2-avs")].filter(inSight);
    return {
      pane: Math.round(pane.getBoundingClientRect().width),
      tabs: [...bar.querySelectorAll<HTMLElement>(".k2-tab")].filter(inSight).map(name),
      current: [...bar.querySelectorAll<HTMLElement>('.k2-tab[aria-current="page"]')].some(inSight),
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
