import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Case, LiveState } from "../../test/v2-tab-line.client";
import { heights, textEdge } from "./tokens";

// In a head bar the tabs share the row's centre with its controls. Standalone tabs stay 9 px above their mark.
// Name and count share a baseline and icons sit on the middle of the words' line. A FilterBar in a row
// of its own starts its first control the edge below its top, as far as from its start; a FilterBar that is its list's
// status row keeps the status row's 52 px. In the real fonts (Onest, Tabler) the shipped package serves.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tab-line.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * A window of `width` px, its workspace `host` px wide (by default the whole window): in a desktop window a column beside
 * the workspace (the panel) takes the rest, so a narrow workspace keeps the desktop's form.
 */
const withPage = async (width: number, which: Case, run: (page: Page) => Promise<void>, host = width) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://tab-line.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0 ${width - host}px 0 0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      });
    });
    await page.goto("http://tab-line.test/");
    await page.addScriptTag({ content: `window.__k2TabLine = ${JSON.stringify(which)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each tab in sight: where its words' baseline, its count's baseline, its words' line and its symbols stand, from its bottom edge. */
const tabs = (page: Page) =>
  page.evaluate(() => {
    // a zero-height mark on the baseline of the words it follows
    const baseline = (host: Element, before: Node | null) => {
      const mark = document.createElement("span");
      mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      host.insertBefore(mark, before);
      const y = mark.getBoundingClientRect().bottom;
      mark.remove();
      return y;
    };
    return [...document.querySelectorAll<HTMLElement>(".k2-tab")]
      .filter((tab) => tab.getBoundingClientRect().width > 0 && !tab.hasAttribute("data-overflow"))
      .map((tab) => {
        const { bottom, height } = tab.getBoundingClientRect();
        const words = [...tab.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (!words) throw new Error(`tab without words: ${tab.textContent}`);
        // the words as an item of their own, as the browser lays them out: their line is the item's box
        const line = document.createElement("span");
        tab.insertBefore(line, words);
        line.append(words);
        const lineBox = line.getBoundingClientRect();
        const label = baseline(line, null);
        tab.insertBefore(words, line);
        line.remove();
        const count = tab.querySelector(".k2-tab-count");
        const symbols = [...tab.querySelectorAll(":scope > .k2-icon, :scope > [data-end]")].map((symbol) => {
          const box = symbol.getBoundingClientRect();
          return Math.round((box.top + box.height / 2 - (lineBox.top + lineBox.height / 2)) * 10) / 10;
        });
        return {
          name: words.textContent?.trim(),
          lineToBottom: bottom - lineBox.bottom,
          height,
          countOff: count ? Math.round((baseline(count, null) - label) * 10) / 10 : 0,
          symbols,
          label,
        };
      });
  });

/** The FilterBar: its first control's room above and beside it, and its height. */
const filters = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-fbar")!.getBoundingClientRect();
    // the first control in sight (on the phone the statements fold into one button)
    const first = [...document.querySelectorAll(".k2-fbar-flow > *, .k2-fbar .k2-btn")]
      .map((control) => control.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .sort((a, b) => a.top - b.top || a.left - b.left)[0]!;
    return { above: Math.round(first.top - bar.top), beside: Math.round(first.left - bar.left), height: Math.round(bar.height) };
  });

/**
 * The head row that holds the tabs: the open tab's baseline and the middle of its words' line, and for everything else
 * in sight in that row (words beside the tabs, a deed's words, the quiet toolbar's words, a symbol, a face) how far its
 * baseline, or its middle where it has no words, stands from them.
 */
const headRow = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value * 10) / 10;
    const seen = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== "hidden";
    };
    // the baseline of an element's first words: they and a zero-height mark in a box of their own, as laid out
    const baseline = (element: Element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        // the words in sight: not a keycap's other platform, not the words it says to assistive technology only
        acceptNode: (node) =>
          node.textContent?.trim() &&
          node.parentElement?.getClientRects().length &&
          !node.parentElement.closest(".k2-hidden-text, .k2-kbd-name")
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT,
      });
      const words = walker.nextNode();
      if (!words?.parentNode) return undefined;
      const wrap = document.createElement("span");
      const mark = document.createElement("span");
      mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      words.parentNode.insertBefore(wrap, words);
      wrap.append(words, mark);
      const y = mark.getBoundingClientRect().bottom;
      wrap.parentNode!.insertBefore(words, wrap);
      wrap.remove();
      return y;
    };
    const bar = document.querySelector('[data-slot="head"] > .k2-bar:has(.k2-tabs-nav)')!;
    const open = bar.querySelector('.k2-tab[aria-current="page"]')!;
    const tabBox = open.getBoundingClientRect();
    const tabBase = baseline(open)!;
    // The tab extends 1 px past the row to meet its hairline.
    const line = tabBox.top + (tabBox.height - 1) / 2;
    // in the tabs' row: not a tab, not a toolbar in a row of its own, its middle beside the open tab (on the phone the
    // name and a toolbar's count stand in rows of their own)
    const inRow = (element: Element) => {
      if (element.closest(".k2-tabs-nav") || element.closest('[data-slot="status"] > .k2-fbar:not([data-quiet])')) return false;
      const box = element.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      // A shortcut without room wraps below the clipped line. Its centre can still be within the tab's mark.
      const keys = element.closest(".k2-status-keys");
      if (keys && middle >= keys.getBoundingClientRect().bottom) return false;
      return middle > tabBox.top && middle < tabBox.bottom;
    };
    // every kind of words: a name, a StatusRow's lead (18 px, 14 px while selecting, also as a link), its figures, keys
    // and chips (12 and 13 px), a deed's words and a toolbar's
    const words = [
      ...bar.querySelectorAll(
        ".k2-bar-start .k2-text, .k2-status-lead, .k2-fact, .k2-status-key, .k2-chip-text, .k2-btn-label, .k2-fbar-results",
      ),
    ].filter((element) => inRow(element) && seen(element) && !element.closest("[data-k2-folded], [data-k2-wrapped]"));
    // every sign: a symbol beside the tabs, a deed with only a symbol, a face, a StatusRow's box, its state's sign and
    // its link's "›"
    const symbols = [
      ...bar.querySelectorAll(
        ".k2-bar-start > .k2-icon, .k2-bar-start .k2-inline > .k2-icon, .k2-bar-end .k2-btn:not(:has(> .k2-btn-label)), .k2-bar-end .k2-av, .k2-mark, .k2-status-sign, .k2-number-link > [aria-hidden]",
      ),
    ].filter((element) => inRow(element) && seen(element));
    return {
      tabBase: round(tabBase),
      words: words.map((element) => ({ text: element.textContent?.trim(), off: round(baseline(element)! - tabBase) })),
      symbols: symbols.map((element) => {
        const box = element.getBoundingClientRect();
        return { what: element.getAttribute("aria-label") ?? element.className, off: round(box.top + box.height / 2 - line) };
      }),
    };
  });

/** What stands above the list in the `live` case: each tab, each deed at the head's end, and the list's top. */
const aboveList = (page: Page) =>
  page.evaluate(() => {
    const round = (value: number) => Math.round(value * 10) / 10;
    const place = (element: Element) => {
      const box = element.getBoundingClientRect();
      return [round(box.left), round(box.top), round(box.bottom)];
    };
    return {
      tabs: [...document.querySelectorAll('[data-slot="head"] .k2-tab')].map(place),
      open: [...document.querySelectorAll('[data-slot="head"] .k2-tab[aria-current="page"]')].map(place),
      end: [...document.querySelectorAll('[data-slot="head"] .k2-bar-end > .k2-btn')].map((button) => [
        button.textContent?.trim() || button.getAttribute("aria-label"),
        ...place(button),
      ]),
      list: round(document.querySelector(".k2-table-scroll, .k2-table-phone, .k2-pane > .k2-scroll > *")!.getBoundingClientRect().top),
    };
  });
type AboveList = Awaited<ReturnType<typeof aboveList>>;

/** Switches the `live` case and measures what stands above the list once it has settled. */
const switched = async (page: Page, next: Partial<LiveState>) => {
  await page.evaluate((next) => window.__k2TabLineSet!(next), next);
  await settled(page);
  return aboveList(page);
};

const oneRowCases = ["head", "titled", "space", "live", "selecting", "stated", "statedLink"] as const;

// Words that stand in the tabs' row where the head has room for one row (on the phone the name and the count fold into
// rows of their own, and a StatusRow stands under the head below 1080 px of pane; whatever stays beside the tabs is
// measured all the same).
const rowWords: Record<(typeof oneRowCases)[number], string[]> = {
  head: ["Posten"],
  titled: ["Werkstatt"],
  space: ["Werkstatt", "Teilen", "Ansicht", "Aufgabe"],
  live: ["Filter", "214 Posten", "Teilen", "Posten"],
  selecting: ["3 ausgewählt", "Teilen", "Auswahl aufheben", "Teilen", "Posten"],
  // the linked fact's "›" and the value menu's name for assistive technology ("Zeitraum: ") are in its words' text
  stated: [
    "214 Posten",
    "1 ohne Ort",
    "12› offen",
    "Summe 4.210 €",
    "Pfeil nach oben↑Pfeil nach unten↓Wählen",
    "Ort",
    "Zeitraum: Monat",
    "Posten",
  ],
  statedLink: [
    "214 Posten›",
    "1 ohne Ort",
    "12› offen",
    "Summe 4.210 €",
    "Pfeil nach oben↑Pfeil nach unten↓Wählen",
    "Ort",
    "Zeitraum: Monat",
    "Posten",
  ],
};

/**
 * One baseline per row (Valentin): in the head row with tabs every word stands on the tabs' baseline, whatever its
 * size, and every sign on the middle of the tabs' words; no tolerance.
 */
const oneBaseline = (width: number, which: (typeof oneRowCases)[number], seen: readonly string[] = rowWords[which]) =>
  withPage(width, which, async (page) => {
    const row = await headRow(page);
    if (width >= textEdge.phoneBelow) expect(row.words.map((word) => word.text)).toEqual([...seen]);
    for (const word of row.words) expect({ word: word.text, off: word.off }).toEqual({ word: word.text, off: 0 });
    for (const symbol of row.symbols) expect({ symbol: symbol.what, off: symbol.off }).toEqual({ symbol: symbol.what, off: 0 });
  });

/** A fact that is a link stands whole in its figures' line, which clips: its words and its hit box are not cut. */
const wholeLinkedFact = (width: number, which: "stated" | "statedLink") =>
  withPage(width, which, async (page) => {
    const found = await page.evaluate(() => {
      const link = document.querySelector<HTMLElement>(".k2-status-facts .k2-fact .k2-number-link");
      if (!link || link.getClientRects().length === 0) return null;
      const facts = link.closest(".k2-status-facts")!.getBoundingClientRect();
      const box = link.getBoundingClientRect();
      // a fact the row has no room for wraps wholly below the figures' line, out of sight (by design)
      if (box.top >= facts.bottom) return null;
      const words = document.createRange();
      words.selectNodeContents(link);
      const text = words.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        box: box.top >= facts.top && box.bottom <= facts.bottom,
        words: text.top >= facts.top && text.bottom <= facts.bottom,
        hit: hit !== null && link.contains(hit),
      };
    });
    // in sight it is never cut; from 1080 px of pane the row has room for it
    if (width >= 1080 || found) expect(found).toEqual({ box: true, words: true, hit: true });
  });

/** What stands above the list stays while the list switches; each switch round-trips to the start. */
const switchesStay = (width: number, host = width) =>
  withPage(
    width,
    "live",
    async (page) => {
      const start = await aboveList(page);
      expect(start.end.length).toBeGreaterThan(0);
      const switches: [string, Partial<LiveState>, (keyof AboveList)[]][] = [
        ["a selection", { selecting: true }, ["tabs", "end", "list"]],
        // the set filters take a row of their own under the head: only the list moves down
        ["a filter", { filtered: true }, ["tabs", "end"]],
        ["loading", { loading: true }, ["tabs", "end", "list"]],
        ["a count that gains a digit", { count: 10 }, ["end", "list"]],
      ];
      for (const [name, next, stays] of switches) {
        const now = await switched(page, next);
        for (const part of stays) expect({ switch: name, [part]: now[part] }).toEqual({ switch: name, [part]: start[part] });
        expect(await switched(page, { selecting: false, filtered: false, loading: false, count: 9 })).toEqual(start);
      }
    },
    host,
  );

/** #5898: the selection takes the quiet toolbar's place in the head's one row (56 px) and moves nothing above the list. */
const selectionJoins = (width: number, which: "live" | "split" = "live", host = width) =>
  withPage(
    width,
    which,
    async (page) => {
      const start = await aboveList(page);
      const head = () =>
        page.evaluate(() => document.querySelector('.k2-pane > [data-slot="head"] > .k2-bar')!.getBoundingClientRect().height);
      const height = await head();
      expect(await switched(page, { selecting: true })).toEqual(start);
      expect(await head()).toBe(height);
      // the quiet head's 48 px (`--k2-h-block`), its line within
      if (width >= textEdge.phoneBelow) expect(height).toBe(48);
    },
    host,
  );

/** The desktop window that holds a workspace of `host` px: the host itself, or the narrowest desktop with a column beside it. */
const desktop = (host: number) => Math.max(textEdge.phoneBelow, host);

// Panes between the phone and 1080 px in a desktop window (the workspace is the pane and its two edge lines): the quiet
// head is one row there too, so a selection takes its place without a second row.
describe.each([768, 900, 1079])("%i px of pane", (pane) => {
  test("live: a selection, a filter, loading and a count leave what stands above the list in place", () =>
    switchesStay(desktop(pane + 2), pane + 2));
  test("live: a selection that joins the head's row moves nothing above the list", () =>
    selectionJoins(desktop(pane + 2), "live", pane + 2));
});

// The quiet head is one row by the window, not by the pane, so a selection joins it there too: a list beside the room
// of its detail, in a pane narrower than 768 px of a desktop window, with an end and without one (`splitBare`). Where the
// quiet toolbar's place holds the selection (a window of 1440 px, 719 px of pane) nothing moves. In a narrower pane the
// start gives way, its other tabs into "Mehr", as beside the quiet toolbar: the toolbar in the row keeps its least
// (`--k2-quiet-least`, which the head's fold writes for a quiet toolbar and for a selection, with an end or without),
// the head its height and the list its place. Under 480 px of pane, the quiet toolbar and the selection share a status
// row under the head's line (`splitSelects`).
const paneWidth = (page: Page) =>
  page.evaluate(() => document.querySelector('.k2-pane:has(> [data-slot="head"])')!.getBoundingClientRect().width);
const least = (page: Page) =>
  page.evaluate(() =>
    document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"] > .k2-bar')!.style.getPropertyValue("--k2-quiet-least"),
  );

type Span = [number, number] | null;
type Frame = { height: number; list: number; start: Span; toolbar: Span; end: Span; edges: [number, number]; row: boolean };

/**
 * Switches the `live` case and records twelve frames in one chain of frame callbacks: the head's height, the list's
 * top and the horizontal spans of what the start, the toolbar and the end show (folded parts and those out of sight
 * left out). The chain is asked for after the switch's own work, so each frame is read after the fold's callback.
 */
const frames = (page: Page, next: Partial<LiveState>) =>
  page.evaluate(
    (next) =>
      new Promise<Frame[]>((done) => {
        const bar = document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"] > .k2-bar')!;
        const list = document.querySelector(".k2-table-scroll, .k2-table-phone, .k2-pane > .k2-scroll > *")!;
        const round = (value: number) => Math.round(value * 10) / 10;
        // the part's box as far as it shows: cut by every box around it in the head that clips (the quiet toolbar's end
        // hides a part that wrapped to its second line, before FilterBar marks it), null where nothing of it is left
        const clipped = (part: Element) => {
          const box = part.getBoundingClientRect();
          let [left, right, top, bottom] = [box.left, box.right, box.top, box.bottom];
          for (let up = part.parentElement; up && up !== bar.parentElement; up = up.parentElement) {
            const style = getComputedStyle(up);
            const around = up.getBoundingClientRect();
            if (style.overflowX !== "visible") [left, right] = [Math.max(left, around.left), Math.min(right, around.right)];
            if (style.overflowY !== "visible") [top, bottom] = [Math.max(top, around.top), Math.min(bottom, around.bottom)];
          }
          return left < right && top < bottom ? { left, right, top, bottom } : null;
        };
        const span = (selector: string): Span => {
          // what a person sees or what lies under another part: every part not folded and not hidden, as far as no box
          // around it cuts it away (a part that overflows the head into another pane counts; one covered by another part
          // of the head counts too, so it overlaps)
          const shown = [...bar.querySelectorAll(selector)].flatMap((part) => {
            if (part.getClientRects().length === 0 || part.closest("[data-k2-folded]")) return [];
            if (getComputedStyle(part).visibility === "hidden") return [];
            const box = clipped(part);
            return box ? [box] : [];
          });
          if (shown.length === 0) return null;
          return [round(Math.min(...shown.map((box) => box.left))), round(Math.max(...shown.map((box) => box.right)))];
        };
        const seen: Frame[] = [];
        const read = () => {
          const own = getComputedStyle(bar);
          const box = bar.getBoundingClientRect();
          seen.push({
            height: box.height,
            list: round(list.getBoundingClientRect().top),
            start: span(":scope > .k2-bar-start :is(.k2-tab, .k2-btn)"),
            toolbar: span(':scope > [data-slot="status"] :is(.k2-btn, .k2-status-lead, .k2-fbar-results)'),
            end: span(":scope > .k2-bar-end .k2-btn"),
            edges: [round(box.left + Number.parseFloat(own.paddingLeft)), round(box.right - Number.parseFloat(own.paddingRight))],
            // whether the toolbar stands in the head's one row (56 px) or in a row of its own under it
            row: (bar.querySelector(':scope > [data-slot="status"] > *')?.getBoundingClientRect().top ?? box.bottom) < box.top + 40,
          });
          if (seen.length < 12) requestAnimationFrame(read);
          else done(seen);
        };
        window.__k2TabLineSet!(next);
        queueMicrotask(() => requestAnimationFrame(read));
      }),
    next,
  );

/**
 * In a frame the start, the toolbar (where it stands in their row) and the end follow each other without overlapping,
 * within the bar's edges; a toolbar in a row of its own stands within them on its own.
 */
const apart = (frame: Frame) => {
  const within = (span: [number, number]) => span[0] >= frame.edges[0] - 0.5 && span[1] <= frame.edges[1] + 0.5;
  const spans = [frame.start, frame.row ? frame.toolbar : null, frame.end].filter((span): span is [number, number] => span !== null);
  const ordered = spans.every((span, index) => within(span) && (index === 0 || span[0] >= spans[index - 1]![1]));
  return { ordered, toolbar: frame.toolbar !== null && within(frame.toolbar) };
};

/**
 * Choosing never moves the quiet head (#5898). From a pane of 480 px the quiet toolbar stands in the head's row and a
 * selection takes its place ("fits": nothing moves; "gives way": the start gives way as beside the quiet toolbar). In a
 * pane under 480 px of a wide window ("own row") the start, a selection and the end have no room in one row: the quiet
 * toolbar stands as a status row under the head's line (which keeps its 56 px, so it meets a detail's), and a selection
 * takes its place there. In every frame of both switches the head keeps its height, the list its top and
 * the toolbar its row, and the start, the toolbar and the end stand apart within the bar; once the selection ended,
 * all is as it was, `--k2-quiet-least` too.
 */
const splitSelects = (host: number, which: "split" | "splitBare" | "splitQuick", room: "fits" | "gives way" | "own row") =>
  withPage(
    desktop(host),
    which,
    async (page) => {
      expect(await paneWidth(page)).toBeLessThan(768);
      const start = await aboveList(page);
      const before = await least(page);
      const [quiet] = await frames(page, {});
      // the head's one row (56 px) and its line in every case: the toolbar in it or in the status row under its line
      expect({ height: quiet!.height, row: quiet!.row, least: before !== "" }).toEqual({
        height: 56,
        row: room !== "own row",
        least: room !== "own row",
      });
      const same = (frame: Frame) => [frame.height, frame.list, frame.row];
      for (const frame of await frames(page, { selecting: true })) {
        expect({ selecting: same(frame) }).toEqual({ selecting: [quiet!.height, start.list, quiet!.row] });
        expect({ selecting: apart(frame), frame }).toEqual({ selecting: { ordered: true, toolbar: true }, frame });
      }
      await settled(page);
      const now = await aboveList(page);
      if (room === "gives way") expect({ list: now.list, end: now.end }).toEqual({ list: start.list, end: start.end });
      else expect(now).toEqual(start);
      // the open tab stays where it stood (RV5921b: with a quick filter at 1024 px it moved from 156 to 21)
      if (which === "splitQuick") expect(now.open).toEqual(start.open);
      for (const frame of await frames(page, { selecting: false })) {
        expect({ cleared: same(frame) }).toEqual({ cleared: [quiet!.height, start.list, quiet!.row] });
        expect({ cleared: apart(frame), frame }).toEqual({ cleared: { ordered: true, toolbar: true }, frame });
      }
      await settled(page);
      expect(await aboveList(page)).toEqual(start);
      expect(await least(page)).toBe(before);
    },
    host,
  );

describe.each([
  [1440, "split", "fits"],
  [1024, "split", "gives way"],
  [1024, "splitBare", "gives way"],
  // with a quick filter (RV5921b): at 1024 px (a pane of 510.5) it is an entry of the head's "…", and the toolbar keeps
  // the count's room, which the selection takes: the open tab stays where it stood (the start gives way as without it)
  [1440, "splitQuick", "fits"],
  [1024, "splitQuick", "gives way"],
  [962, "splitQuick", "own row"],
  // the boundary, panes of 480, 479.5 and 479 px: a pane of a fraction under 480 px is narrow too (RV5897j); a workspace
  // narrower than 1024 px stands in a desktop window of 1024 px beside a column of its own (the panel)
  [963, "split", "gives way"],
  [963, "splitBare", "gives way"],
  [962, "split", "own row"],
  [962, "splitBare", "own row"],
  [961, "split", "own row"],
  [961, "splitBare", "own row"],
  [900, "split", "own row"],
  [900, "splitBare", "own row"],
  [800, "split", "own row"],
  [800, "splitBare", "own row"],
  [768, "split", "own row"],
  [768, "splitBare", "own row"],
] as const)("a workspace of %i px beside a detail, %s", (host, which, room) => {
  const boundary: Record<number, number> = { 961: 479, 962: 479.5, 963: 480 };
  if (boundary[host] !== undefined)
    test(`the pane is ${boundary[host]} px`, () =>
      withPage(desktop(host), which, async (page) => expect(await paneWidth(page)).toBe(boundary[host]!), host));
  test("the quiet toolbar stands apart from the start and the end, in their row from a pane of 480 px", () =>
    withPage(
      desktop(host),
      which,
      async (page) => {
        expect((await least(page)) !== "").toBe(room !== "own row");
        for (const frame of await frames(page, {})) {
          expect({ row: frame.row, height: frame.height }).toEqual({ row: room !== "own row", height: 56 });
          expect({ apart: apart(frame), frame }).toEqual({ apart: { ordered: true, toolbar: true }, frame });
        }
      },
      host,
    ));
  test("a selection starts and ends without a frame that moves the head or the list or lays one part over another", () =>
    splitSelects(host, which, room));
});

// The boundary: a window of 1082 px gives the fixture's pane 1080 px (its two edge lines), where a StatusRow joins the
// head's row; there the selection's first action, the StatusRow's keys and its filter fold into their "…".
const without = (which: (typeof oneRowCases)[number], ...at: number[]) => rowWords[which].filter((_, index) => !at.includes(index));
describe("1080 px of pane", () => {
  test.each([
    ["live", rowWords.live],
    ["selecting", without("selecting", 1)],
    ["stated", without("stated", 4, 5)],
    ["statedLink", without("statedLink", 4, 5)],
  ] as const)("%s: one baseline in the head row with tabs", (which, seen) => oneBaseline(1082, which, seen));
  test.each(["stated", "statedLink"] as const)("%s: a linked fact keeps its words and its hit box whole", (which) =>
    wholeLinkedFact(1082, which),
  );
});

describe.each([1440, 390])("%i px", (width) => {
  const edge = width < textEdge.phoneBelow ? textEdge.phone : textEdge.wide;

  test.each(["head", "tabsHead", "record", "titled"] as const)(
    "%s: tab words keep their place and the count shares their baseline",
    async (which) => {
      await withPage(width, which, async (page) => {
        const found = await tabs(page);
        expect(found.length).toBeGreaterThan(1);
        for (const tab of found) {
          // A head bar centres the 20 px line above the hairline. Other tabs keep 9 px plus the 2 px mark.
          const lineToBottom = which === "head" || which === "titled" || which === "tabsHead" ? (tab.height + 1 - 20) / 2 : 11;
          expect({ tab: tab.name, lineToBottom: tab.lineToBottom }).toEqual({ tab: tab.name, lineToBottom });
          expect({ tab: tab.name, count: Math.abs(tab.countOff) <= 0.5 }).toEqual({ tab: tab.name, count: true });
          // a symbol on the middle of the words' line
          for (const off of tab.symbols) expect({ tab: tab.name, symbol: Math.abs(off) <= 0.5 }).toEqual({ tab: tab.name, symbol: true });
        }
        if (which === "titled" && width >= textEdge.phoneBelow) {
          const name = await page.evaluate(() => {
            const title = document.querySelector(".k2-inline > .k2-text")!;
            const mark = document.createElement("span");
            mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
            title.append(mark);
            const y = mark.getBoundingClientRect().bottom;
            mark.remove();
            return y;
          });
          expect(Math.abs(name - found[0]!.label)).toBeLessThanOrEqual(0.5);
        }
      });
    },
  );

  test.each(["head", "tabsHead", "status", "record"] as const)("%s: as much room above the filters as beside them", async (which) => {
    await withPage(width, which, async (page) => {
      expect(await filters(page)).toMatchObject({ above: edge, beside: edge });
    });
  });

  test.each([...oneRowCases])("%s: one baseline in the head row with tabs", (which) => oneBaseline(width, which));

  // Nothing above the list moves when its state changes; a count that gains a digit still moves the tabs after it
  // (#5899).
  test("live: a selection, a filter, loading and a count leave what stands above the list in place", () => switchesStay(width));

  test("live: a selection that joins the head's row moves nothing above the list", () => selectionJoins(width));

  test.each(["stated", "statedLink"] as const)("%s: a linked fact keeps its words and its hit box whole", (which) =>
    wholeLinkedFact(width, which),
  );

  test.todo("live: a tab count that gains a digit leaves the tabs after it in place (#5899 turns it green)", async () => {
    await withPage(width, "live", async (page) => {
      const start = await aboveList(page);
      expect((await switched(page, { count: 10 })).tabs).toEqual(start.tabs);
    });
  });

  test("a FilterBar that is its list's status row keeps the status row's height", async () => {
    await withPage(width, "statusRow", async (page) => {
      expect((await filters(page)).height).toBe(heights.status);
    });
  });
});
