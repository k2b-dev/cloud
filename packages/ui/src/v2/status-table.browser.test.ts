import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-table.client";
import { describeV2Page, measureV2Layout } from "./testing";
import { textEdge } from "./tokens";

// A filtered list as an operations log draws it (test/v2-status-table.client.tsx): the status row measures its own
// column, lets its key figures and then its lead give way so the order controls keep their words, folds those controls
// to their symbols below 600 px, and holds a place for its loading mark; the large table with a sticky first column
// starts body, head and group rows on one text edge; a phone row ends in the state of its entry.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the global base sheet and the shipped sheet of .k2b-ui, for a test that needs their rules too (their stop of motion
// under reduced motion, as a v2 island in the Cloud shell gets them)
const shellCss = ["../base/base.css", "../../dist/styles.css"]
  .map((path) => readFileSync(resolve(import.meta.dir, path), "utf8"))
  .join("\n");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-table.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * Opens the fixture in a window of `width`; the column (the root) is `column` wide, so it narrows without the window.
 * `host` marks the v2 scope as a host's that offers the page's search in a bar of its own (`data-k2-host-search`);
 * `path` gives the head a `Path` instead of its views.
 */
const withPage = async (
  run: (page: Page) => Promise<void>,
  {
    width = 1440,
    column = width,
    host = false,
    path = false,
    bare = false,
    shell = false,
    reducedMotion = false,
    hostReduced = false,
  }: {
    width?: number;
    column?: number;
    host?: boolean;
    path?: boolean;
    bare?: boolean;
    shell?: boolean;
    reducedMotion?: boolean;
    hostReduced?: boolean;
  } = {},
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: reducedMotion ? "reduce" : "no-preference" });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${hostReduced ? ' data-k2b-motion="reduced"' : ""}><head><meta charset="utf-8">${shell ? `<style>${shellCss}</style>` : ""}<style>${css}</style><style>${testCss}</style></head><body class="${shell ? "k2b-ui k2-ui" : "k2-ui"}"${host ? " data-k2-host-search" : ""}><div id="root" style="width: ${column}px"></div></body></html>`,
    );
    if (path)
      await page.evaluate(() => {
        window.__k2PathHead = true;
      });
    if (bare)
      await page.evaluate(() => {
        window.__k2BareHead = true;
      });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    // the column is the width of its rows: the frame of the workspace around them takes its own pixels
    await page.evaluate((wanted) => {
      const root = document.getElementById("root")!;
      const pane = document.querySelector(".k2-pane")!;
      root.style.width = `${wanted + wanted - pane.getBoundingClientRect().width}px`;
    }, column);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/**
 * The status row: its width, which figures are in sight and whether each is whole and clear of the end, the gaps
 * before them, and whether its controls stay whole within its edge. Self-contained (Playwright sends its source).
 */
const statusRow = () => {
  const row = document.querySelector('[data-k2-part="StatusRow"]')!;
  const box = row.getBoundingClientRect();
  const inner = box.right - Number.parseFloat(getComputedStyle(row).paddingRight);
  const end = row.querySelector(".k2-bar-end")?.getBoundingClientRect().left ?? inner;
  const lead = row.querySelector(".k2-status-lead")!.getBoundingClientRect();
  const figures = [...row.querySelectorAll<HTMLElement>(".k2-fact")].map((fact) => {
    const shape = fact.getBoundingClientRect();
    // what of the figure is in sight: within every box between it and the row that clips what overflows it
    let [left, right, top, bottom] = [shape.left, shape.right, shape.top, shape.bottom];
    for (let parent = fact.parentElement; parent && parent !== row.parentElement; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflow === "visible") continue;
      const clip = parent.getBoundingClientRect();
      [left, right, top, bottom] = [
        Math.max(left, clip.left),
        Math.min(right, clip.right),
        Math.max(top, clip.top),
        Math.min(bottom, clip.bottom),
      ];
    }
    return {
      shape,
      seen: fact.getClientRects().length > 0 && right - left > 0.5 && bottom - top > 0.5,
      whole: right - left >= shape.width - 0.5 && bottom - top >= shape.height - 0.5,
      clear: shape.right <= end,
    };
  });
  const seen = figures.filter((figure) => figure.seen);
  const before = row.querySelector(".k2-status-busy")?.getBoundingClientRect() ?? lead;
  return {
    width: Math.round(box.width * 64) / 64,
    shown: figures.map((figure) => figure.seen),
    wrong: seen.filter((figure) => !(figure.whole && figure.clear)).length,
    gaps: [before, ...seen.map((figure) => figure.shape)].flatMap((shape, index, shapes) =>
      index === 0 ? [] : [Math.round(shape.left - shapes[index - 1]!.right)],
    ),
    // the buttons and the switches at the end (a switch is a `Check` in a `.k2-choice`)
    controls: [...row.querySelectorAll<HTMLElement>(".k2-bar-end :is(.k2-btn, .k2-choice)")].map((button) => ({
      name: button.textContent?.trim(),
      inside: button.getBoundingClientRect().right <= inner + 0.5,
      whole: button.scrollWidth <= button.clientWidth,
      clear: button.getBoundingClientRect().left >= lead.right,
    })),
    /** The lead: whether its words are cut, and whether a cut ends in "…" instead of running on. */
    lead: (() => {
      const element = row.querySelector<HTMLElement>(".k2-status-lead")!;
      const style = getComputedStyle(element);
      return {
        cut: element.scrollWidth > element.clientWidth + 0.5,
        ellipsis: style.textOverflow === "ellipsis" && style.overflow === "hidden",
        // a cut lead keeps about a word (4.5 em) or all of it, never a letter and "…"
        word: element.clientWidth >= Math.min(4.5 * Number.parseFloat(style.fontSize), element.scrollWidth) - 0.5,
      };
    })(),
    /** The words of each control in sight (a folded control keeps them only as its name). */
    words: [...row.querySelectorAll<HTMLElement>(".k2-bar-end .k2-btn")].map((button) => {
      const label = button.querySelector(".k2-btn-label")?.getBoundingClientRect();
      return label !== undefined && label.width > 1 && label.height > 1;
    }),
  };
};

/**
 * The figures in sight are whole, clear of the controls, the first ones, 16 px apart; the controls stay whole within
 * the row and clear of the lead; a lead that does not fit is cut with "…".
 */
const expectHeld = (found: Awaited<ReturnType<typeof statusRow>>, word = true) => {
  expect(found.wrong).toBe(0);
  expect(found.shown).toEqual(found.shown.map((_, index) => index < found.shown.filter(Boolean).length));
  for (const gap of found.gaps) expect(gap).toBe(16);
  for (const control of found.controls) expect(control).toEqual({ name: control.name, inside: true, whole: true, clear: true });
  if (found.lead.cut) expect(found.lead).toEqual({ cut: true, ellipsis: true, word: word ? true : found.lead.word });
};

// Figures give way only where they do not fit before the controls, never by the row's width alone (#4149).
for (const column of [1024, 760, 600, 400])
  test(`a status row ${column} px wide: the figures that fit stay, the controls keep their words`, async () => {
    await withPage(
      async (page) => {
        const found = await page.evaluate(statusRow);
        expect(found.width).toBe(column);
        expectHeld(found);
        if (column >= 760) expect(found.shown).toEqual([true, true]);
        expect(found.controls.map((control) => control.name)).toEqual(["Neueste zuerst", "Nach Minute"]);
      },
      { column },
    );
  });

// More figures than fit before the controls: the later ones go first, whole; none is cut or runs under a control.
for (const column of [1440, 1024, 900, 760, 400])
  test(`a status row ${column} px wide with more figures than fit: whole figures from the first on, none under a control`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => window.__k2MoreFacts?.());
        await settled(page);
        const found = await page.evaluate(statusRow);
        expectHeld(found);
        if (column >= 1024) expect(found.shown.filter(Boolean).length).toBeGreaterThan(1);
      },
      { column },
    );
  });

// A lead and worded controls that do not fit beside each other: the lead is cut with "…" first, the controls keep
// their words; below 600 px the controls keep only their symbols and the words stay their names (#4166).
for (const long of [false, true])
  for (const column of [760, 600, 400, 320])
    test(`a status row ${column} px wide with a ${long ? "long" : "short"} lead: lead and controls never overlap`, async () => {
      await withPage(
        async (page) => {
          if (long) await page.evaluate(() => window.__k2LongLead?.());
          await settled(page);
          const found = await page.evaluate(statusRow);
          expect(found.width).toBe(column);
          expectHeld(found);
          const folded = column <= 600;
          expect(found.words).toEqual([!folded, !folded]);
          if (long && !folded) expect(found.lead.cut).toBe(true);
          for (const name of ["Neueste zuerst", "Nach Minute"])
            expect(await page.getByRole("button", { name, exact: true }).isVisible()).toBe(true);
        },
        { column },
      );
    });

// The operations log (break-ui finding 21): large counts, live as a toggle with a symbol and the short label "Live",
// and sort and grouping as framed menus in words. Live is on, or blocked (until now, first page): then the toggle is
// disabled and the reason is a figure. At every width, also the narrow list column beside an open entry, the figures
// give way before they reach a control, the lead keeps about a word and is cut before a control, and no control is cut
// or pushed past the row's edge. In a window of 1024 px, where the finding was seen, the list column is about 760 px
// beside the sidebar and 520 px with an entry open.
for (const live of ["on", "until-now", "first-page"] as const)
  for (const [width, column] of [
    [1440, 1440],
    [1440, 1024],
    [1024, 760],
    [1024, 520],
    [1440, 600],
    [1440, 400],
    [1440, 320],
  ] as const)
    test(`a status row ${column} px wide in a window of ${width} px as the operations log draws it, live ${live}: nothing overlaps`, async () => {
      await withPage(
        async (page) => {
          await page.evaluate((state) => window.__k2Logs?.(state), live);
          await settled(page);
          const found = await page.evaluate(statusRow);
          expect(found.width).toBe(column);
          // at 320 px three folded controls (two of them menus with their chevron) leave the lead less than a word
          expectHeld(found, column > 320);
          expect(found.controls.map((control) => control.name)).toEqual(["Live", "Eingang ↓", "Keine Gruppen"]);
          expect(found.words).toEqual(column <= 600 ? [false, false, false] : [true, true, true]);
          // where they fit beside the lead, every figure stays, also the reason live is blocked; at 1024 px the reason
          // does not fit beside the whole lead and the counts, and only it gives way
          if (column >= 1440) expect(found.shown.every(Boolean)).toBe(true);
          if (column === 1024) expect(found.shown.slice(0, 2)).toEqual([true, true]);
          const toggle = page.getByRole("button", { name: "Live", exact: true });
          expect(await toggle.isDisabled()).toBe(live !== "on");
          expect(await toggle.getAttribute("aria-pressed")).toBe(live === "on" ? "true" : "false");
        },
        { width, column },
      );
    });

// A list with an entry open beside it (proxy-auth, ipa-hosts; design review 26.11.): the narrower list column cuts the
// long lead with "…" before the chip at its end, never mid-word under the chip, and the whole statement stays as a hint
// on hover. measureV2Layout reports nothing cut in the row.
for (const width of [1440, 1024])
  test(`a list with an entry open in a window of ${width} px: the lead ends in "…" before the chip and keeps its words as hint`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => window.__k2Proxy?.());
        await settled(page);
        const found = await page.evaluate(() => {
          const row = document.querySelector('[data-k2-part="StatusRow"]')!;
          const lead = row.querySelector<HTMLElement>(".k2-status-lead")!;
          const chip = row.querySelector(".k2-bar-end .k2-chip")!.getBoundingClientRect();
          const style = getComputedStyle(lead);
          return {
            detail: document.querySelector(".k2-pane[data-detail]") !== null,
            cut: lead.scrollWidth > lead.clientWidth + 0.5,
            ellipsis: style.textOverflow === "ellipsis" && style.overflow === "hidden",
            clear: lead.getBoundingClientRect().right <= chip.left,
            title: lead.title,
          };
        });
        // at 1440 the list beside the entry holds the whole lead; at 1024 it is cut with "…"
        expect(found).toEqual({
          detail: true,
          cut: width === 1024,
          ellipsis: true,
          clear: true,
          title: "1 Client ist bis zur Konfiguration gesperrt",
        });
        expect((await measureV2Layout(page, { root: '[data-k2-part="StatusRow"]' })).cut).toEqual([]);
      },
      { width },
    );
  });

// The order of giving way (Tools, U3): the lead and the figures share the room before the filters, each up to its own
// width. In rows of 1440 and 1024 px the figures keep their width and only the lead gives way (cut with "…" at 1024 px);
// in a row of 700 px both are long for their part: the lead is cut and keeps 40 %, the later figures fold; below 600 px
// (560), where the controls fold, the lead comes first: longer than the row, it takes all of it and the figures fold.
// On the phone the lead takes the row as well.
for (const [width, column] of [
  [1440, 1440],
  [1440, 1024],
  [1440, 700],
  [1440, 560],
  [390, 390],
] as const)
  test(`a row of ${column} px, a long lead, three figures and filters: the lead gives way first, then the figures`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => {
          window.__k2LongLead?.();
          window.__k2ThreeFacts?.();
        });
        await settled(page);
        const found = await page.evaluate(statusRow);
        if (width < 1024) {
          // on the phone the figures and filters have left, so only the lead is measured there
          expect(found.lead).toEqual({ cut: true, ellipsis: true, word: true });
          return;
        }
        expectHeld(found);
        const room = await page.evaluate(() => {
          const row = document.querySelector('[data-k2-part="StatusRow"]')!;
          return {
            lead: row.querySelector(".k2-status-lead")!.getBoundingClientRect().width,
            facts: row.querySelector(".k2-status-facts")!.getBoundingClientRect().width,
          };
        });
        // the lead gives way first: every figure keeps its width, the lead is what is cut
        if (column >= 1024) expect(found.shown).toEqual([true, true, true]);
        if (column === 1024) expect(found.lead.cut).toBe(true);
        if (column === 700) {
          // then the figures: the lead is cut and keeps its 40 %, the later figures fold
          expect(found.lead.cut).toBe(true);
          expect(found.shown[0]).toBe(true);
          expect(found.shown.filter(Boolean).length).toBeLessThan(3);
          expect(Math.abs(room.lead / (room.lead + room.facts) - 0.4)).toBeLessThanOrEqual(0.02);
        }
        if (column === 560) {
          // below 600 px, where the controls fold, the lead comes first: longer than the row, it takes the start
          expect(found.lead.cut).toBe(true);
          expect(found.shown).toEqual([false, false, false]);
          expect(room.facts).toBeLessThanOrEqual(0.5);
        }
      },
      { width, column },
    );
  });

// Below 600 px (the phone, a list beside its detail) the lead comes first: it takes its whole width where the row holds
// it, and the figures take what it leaves, whole figure by whole figure. The managed Code list showed why: a 40 % share
// kept for its figures stood empty, as its first figure was wider than the share, and cut "25.000 Automatio…" for
// nothing. So a lead is cut only where the figures hold no room at all; a figure longer than the row folds and leaves
// the lead whole; a lead longer than the row is cut at the start's end with "…", no figure beside it.
for (const width of [320, 390])
  for (const side of ["short", "fits", "long", "longLead"] as const)
    test(`a phone row of ${width} px with ${side} figures: the lead comes first, the figures take what it leaves`, async () => {
      await withPage(
        async (page) => {
          await page.evaluate((wanted) => window.__k2Share?.(wanted), side);
          await settled(page);
          const found = await page.evaluate(statusRow);
          expectHeld(found);
          const facts = await page.evaluate(
            () => document.querySelector('[data-k2-part="StatusRow"] .k2-status-facts')!.getBoundingClientRect().width,
          );
          // the figures never keep room the lead needs: a cut lead stands beside no figure and an empty place
          if (found.lead.cut) {
            expect(found.shown.some(Boolean)).toBe(false);
            expect(facts).toBeLessThanOrEqual(0.5);
          }
          // a lead longer than the row is cut; a count of usual length beside a figure longer than the row stands whole,
          // as a short count does beside figures that fit (at 390 px the first stays, at 320 px it folds whole)
          if (side === "longLead") expect(found.lead.cut).toBe(true);
          if (side === "long") expect(found.shown).toEqual([false]);
          if (side === "long" && width === 390) expect(found.lead.cut).toBe(false);
          if (side === "fits") {
            expect(found.lead.cut).toBe(false);
            expect(found.shown).toEqual([width === 390, false]);
          }
        },
        { width },
      );
    });

// Mail's list column (a select box, a short lead, one long figure, no filters): beside the short lead the figure takes
// all the rest of the row (Opus review of #4259: a cap on the figures hid it). At 432 px the figure is longer than that
// rest where the type is wide, and folds whole; at 520 px it fits and stays in sight.
for (const column of [432, 520])
  test(`a status row ${column} px wide as Mail's list draws it gives its one long figure all the rest`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => window.__k2MailFact?.());
        await settled(page);
        const found = await page.evaluate(statusRow);
        expect(found.width).toBe(column);
        expectHeld(found);
        expect(found.lead.cut).toBe(false);
        // the figures reach the end of the row's start: they take the rest, no cap
        const rest = await page.evaluate(() => {
          const row = document.querySelector('[data-k2-part="StatusRow"]')!;
          return (
            row.querySelector(".k2-bar-start")!.getBoundingClientRect().right -
            row.querySelector(".k2-status-facts")!.getBoundingClientRect().right
          );
        });
        // at 432 px the figure is in sight where the engine's type lets it fit, else it was given all the rest
        if (column === 432) expect(found.shown[0] || rest <= 2).toBe(true);
        if (column === 520) expect(found.shown).toEqual([true]);
      },
      { column },
    );
  });

/**
 * The chips of a status row's statement and its lead: each chip in sight whole or not at all, after the lead or on a
 * line under it, and clear of the controls; whether the lead keeps about a word (4.5 em, or all of it), stands at that
 * floor (as it does when the chips have given way), or fills the row's start (where it is cut at the row's end); and
 * the row's height against its least height, with its start inside it. Self-contained (Playwright sends its source).
 */
const statusMarks = () => {
  const row = document.querySelector<HTMLElement>('[data-k2-part="StatusRow"]')!;
  const lead = row.querySelector<HTMLElement>(".k2-status-lead")!;
  const leadBox = lead.getBoundingClientRect();
  const start = row.querySelector(".k2-bar-start")!.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  const group = row.querySelector(".k2-status-marks")!.getBoundingClientRect();
  const end = row.querySelector(".k2-bar-end");
  const endLeft = end && getComputedStyle(end).display !== "none" ? end.getBoundingClientRect().left : Number.POSITIVE_INFINITY;
  const style = getComputedStyle(lead);
  const floor = Math.min(4.5 * Number.parseFloat(style.fontSize), lead.scrollWidth);
  return {
    chips: [...row.querySelectorAll<HTMLElement>(".k2-status-marks .k2-chip")].map((chip) => {
      const box = chip.getBoundingClientRect();
      const inside =
        box.left >= group.left - 0.5 && box.right <= group.right + 0.5 && box.top >= group.top - 0.5 && box.bottom <= group.bottom + 0.5;
      const outside = box.top >= group.bottom - 0.5 || box.left >= group.right - 0.5;
      return {
        name: chip.textContent?.trim(),
        seen: inside,
        whole: inside || outside,
        clear: !inside || ((box.left >= leadBox.right - 0.5 || box.top >= leadBox.bottom - 0.5) && box.right <= endLeft + 0.5),
        below: box.top >= leadBox.bottom - 0.5,
      };
    }),
    lead: {
      cut: lead.scrollWidth > lead.clientWidth + 0.5,
      ellipsis: style.textOverflow === "ellipsis" && style.overflow === "hidden",
      word: lead.clientWidth >= floor - 0.5,
      atFloor: Math.abs(leadBox.width - floor) <= 1,
      // a lead cut at the row's end, beside the place of the loading mark where the row has one (16 px and its gap)
      fills: leadBox.width + (row.querySelector(".k2-status-busy") ? 24 : 0) >= start.width - 1,
    },
    row: {
      height: box.height,
      least: Number.parseFloat(getComputedStyle(row).minHeight) || Number.parseFloat(getComputedStyle(row).height),
      holds: start.top >= box.top - 0.5 && start.bottom <= box.bottom + 0.5,
    },
    // where each line under the lead starts (its chips and the figures in sight), from the lead's left edge
    lines: (() => {
      const facts = row.querySelector(".k2-status-facts")?.getBoundingClientRect();
      const parts = [
        ...row.querySelectorAll<HTMLElement>(".k2-status-marks .k2-chip"),
        ...[...row.querySelectorAll<HTMLElement>(".k2-status-facts .k2-fact")].filter((fact) => {
          const at = fact.getBoundingClientRect();
          return facts !== undefined && at.top >= facts.top - 0.5 && at.bottom <= facts.bottom + 0.5;
        }),
      ].map((part) => part.getBoundingClientRect());
      // one line is what overlaps vertically: a chip and a smaller figure beside it have different tops
      const lines: { bottom: number; left: number }[] = [];
      for (const part of parts.filter((part) => part.top >= leadBox.bottom - 0.5).sort((a, b) => a.top - b.top)) {
        const line = lines.at(-1);
        if (line && part.top < line.bottom - 0.5) {
          line.left = Math.min(line.left, part.left);
          line.bottom = Math.max(line.bottom, part.bottom);
        } else lines.push({ bottom: part.bottom, left: part.left });
      }
      return lines.map((line) => Math.round((line.left - leadBox.left) * 2) / 2);
    })(),
  };
};

/** Every chip whole or not at all, the first ones stay, none under the lead or a control; the lead keeps a word. */
const expectMarksHeld = (found: ReturnType<typeof statusMarks>) => {
  expect(found.chips.map((chip) => chip.name)).toEqual(["1 ohne Zugriff", "2 laufen ab"]);
  for (const chip of found.chips)
    expect({ name: chip.name, seen: true, whole: chip.whole, clear: chip.clear }).toEqual({
      name: chip.name,
      seen: true,
      whole: true,
      clear: true,
    });
  const seen = found.chips.map((chip) => chip.seen);
  expect(seen).toEqual(seen.map((_, index) => index < seen.filter(Boolean).length));
  // about a word of the lead stays beside the chips, at every width
  expect(found.lead.word).toBe(true);
  if (found.lead.cut) expect(found.lead.ellipsis).toBe(true);
  // the chips are what gives way: a chip leaves only where the lead stands at its floor
  if (seen.includes(false)) expect(found.lead.atFloor).toBe(true);
};

/**
 * A narrow row (below 600 px): every chip in sight and whole, beside the lead or on a line of its own under it, clear of
 * the lead and the controls; the lead whole, or cut with "…" only where it is longer than the row, at the row's end
 * (#6164: "1.204 wart…" beside a chip); the row holds its lines.
 */
const expectNarrowMarks = (found: ReturnType<typeof statusMarks>) => {
  expect(found.chips.map((chip) => chip.name)).toEqual(["1 ohne Zugriff", "2 laufen ab"]);
  for (const chip of found.chips)
    expect({ name: chip.name, seen: chip.seen, whole: chip.whole, clear: chip.clear }).toEqual({
      name: chip.name,
      seen: true,
      whole: true,
      clear: true,
    });
  if (found.lead.cut) expect({ fills: found.lead.fills, ellipsis: found.lead.ellipsis }).toEqual({ fills: true, ellipsis: true });
  // a line under the lead starts on the lead's edge, a chip's or a figure's
  expect(found.lines.map((left) => (Math.abs(left) <= 0.5 ? 0 : left))).toEqual(found.lines.map(() => 0));
  expect(found.row.holds).toBe(true);
};

// Tinted chips of the statement (W2, Notebooks admin; rule 2): an exception "1 ohne Zugriff" stands as a red chip after
// the lead, also on the phone, beside a long lead, figures and the filters. Both chips are in sight at 1440 px, beside
// the lead; in a narrow row (the phone at 390 px, a desktop row of 320 px beside two folded controls) the lead longer
// than the row is cut at its end and both chips stand whole on a line under it (#6164).
for (const [width, column] of [
  [1440, 1440],
  [390, 390],
  [1440, 320],
] as const)
  test(`a row of ${column} px in a window of ${width} px: the statement carries its tinted chips, whole or not at all`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => {
          window.__k2LongLead?.();
          window.__k2Marks?.();
        });
        await settled(page);
        const found = await page.evaluate(statusMarks);
        if (column === 1440) {
          expectMarksHeld(found);
          expect(found.chips.map((chip) => chip.seen)).toEqual([true, true]);
        } else {
          expectNarrowMarks(found);
          expect(found.chips.map((chip) => chip.below)).toEqual([true, true]);
        }
        // the outline names the chips a person sees, not one that gave way
        const outline = await describeV2Page(page);
        for (const chip of found.chips) expect(outline.includes(`"${chip.name}"]`)).toBe(chip.seen);
      },
      { width, column },
    );
  });

// Narrow rows from 580 down to 320 px in steps of 20, with the long lead and with a short one ("11 von 11 Einträgen",
// the filters beside it): at every width both chips stay whole and in sight, and a lead that the row holds is never cut
// for them; they take a line of their own under it instead (#6164).
for (const lead of ["long", "short"] as const)
  test(`rows from 580 to 320 px with a ${lead} lead: the chips never cut the lead and stay whole, beside it or under it`, async () => {
    for (const column of [580, 560, 540, 520, 500, 480, 460, 440, 420, 400, 380, 360, 340, 320])
      await withPage(
        async (page) => {
          await page.evaluate((lead) => {
            if (lead === "long") window.__k2LongLead?.();
            window.__k2Marks?.();
          }, lead);
          await settled(page);
          const found = await page.evaluate(statusMarks);
          expectNarrowMarks(found);
        },
        { column },
      );
  }, 90_000);

// A narrow row whose chips fit beside its short lead ("4 neu", no filters) keeps its one line at the row's own height:
// the least height that lets a row with chips grow stands exactly where the fixed height stood.
test("a row of 390 px whose chips fit beside the lead keeps one line at its own height", async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => {
        window.__k2NoFilters?.();
        window.__k2Marks?.();
      });
      await settled(page);
      const found = await page.evaluate(statusMarks);
      expectNarrowMarks(found);
      expect(found.lead.cut).toBe(false);
      expect(found.chips.map((chip) => chip.below)).toEqual([false, false]);
      expect(found.row.height).toBe(found.row.least);
    },
    { column: 390 },
  );
});

// `marks={missing() > 0 && <Chip …/>}` passes `false` while nothing is missing: the row is then the row without chips,
// no empty group, the same lead and figures, so nothing moves when the exception comes or goes (Opus review of #4259).
test("a row of 1024 px with marks={false} is the row without marks: no empty group, the same lead and figures", async () => {
  const measure = async (state?: "none") =>
    withPage(
      async (page) => {
        await page.evaluate((marks) => {
          window.__k2LongLead?.();
          window.__k2ThreeFacts?.();
          if (marks) window.__k2Marks?.(marks);
        }, state);
        await settled(page);
        const found = await page.evaluate(() => {
          const row = document.querySelector('[data-k2-part="StatusRow"]')!;
          const width = (selector: string) => Math.round((row.querySelector(selector)?.getBoundingClientRect().width ?? -1) * 10) / 10;
          return {
            group: row.querySelector(".k2-status-marks") !== null,
            lead: width(".k2-status-lead"),
            facts: width(".k2-status-facts"),
          };
        });
        results.push(found);
      },
      { column: 1024 },
    );
  const results: { group: boolean; lead: number; facts: number }[] = [];
  await measure();
  await measure("none");
  expect(results[1]).toEqual(results[0]!);
  expect(results[1]!.group).toBe(false);
});

// The bar of what can be done with the selected entries (W1b, Files): seven actions need more room than Files' 1117 px
// list beside its sidebar in Chromium's fonts. The actions that do not fit go whole into a "…" menu from the end; the
// count is never cut, no action is cut, the "…" stands right after the last action in sight, the way out stays at the
// end of the bar, and every action stays reachable, in its order.
const allActions = ["Herunterladen", "Teilen", "Verschieben", "Kopieren", "Umbenennen", "Als Favorit markieren", "In den Papierkorb"];

/** Sets the column (the width of the rows) without the window, as `withPage` does, and waits for the bar to settle. */
const setColumn = async (page: Page, column: number) => {
  await page.evaluate((wanted) => {
    const root = document.getElementById("root")!;
    const pane = document.querySelector(".k2-pane")!;
    root.style.width = `${root.getBoundingClientRect().width + wanted - pane.getBoundingClientRect().width}px`;
  }, column);
  await settled(page);
};

/**
 * The selection bar: the count, each action (in sight or not, whole, inside the row), the "…" and the way out, and the
 * room of the actions beside what they need on one line. Self-contained (Playwright sends its source).
 */
const selectionBar = () => {
  const row = document.querySelector('[data-k2-part="StatusRow"]')!;
  const box = row.getBoundingClientRect();
  const inner = box.right - Number.parseFloat(getComputedStyle(row).paddingRight);
  const count = row.querySelector<HTMLElement>(".k2-status-lead")!;
  const buttons = [...row.querySelectorAll<HTMLElement>(":is(.k2-bar-start, .k2-bar-end) .k2-btn")].filter(
    (button) => !button.closest("[data-k2-part=Menu]"),
  );
  const named = (button: HTMLElement) => button.textContent?.trim() || button.getAttribute("aria-label") || "";
  const seen = (button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    if (getComputedStyle(button).visibility === "hidden" || rect.width === 0) return false;
    // in sight: on the bar's one line
    return rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5;
  };
  const more = buttons.find((button) => button.getAttribute("aria-haspopup") === "menu");
  const clear = buttons.find((button) => named(button) === "Auswahl aufheben");
  const actions = buttons.filter((button) => button !== more && button !== clear);
  const lastSeen = actions.filter(seen).at(-1);
  // what the bar needs for every part at its whole width (the bar's fold measures so too: bar-fold.ts) beyond its room
  row.setAttribute("data-k2-measuring", "");
  const end = row.querySelector<HTMLElement>(".k2-bar-end")!;
  // the actions' line is laid out as its contents (v2.css): its actions are the end's parts
  const parts = [...end.children]
    .flatMap((part) => (part.classList.contains("k2-status-acts") ? [...part.children] : [part]))
    .filter((part) => !part.classList.contains("k2-bar-fold"));
  const need =
    row.querySelector(".k2-bar-start")!.getBoundingClientRect().width +
    parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0);
  row.removeAttribute("data-k2-measuring");
  const px = (value: string) => Number.parseFloat(value) || 0;
  const rowStyle = getComputedStyle(row);
  const endStyle = getComputedStyle(end);
  const room = row.clientWidth - px(rowStyle.paddingLeft) - px(rowStyle.paddingRight);
  const spacing =
    px(rowStyle.columnGap) +
    px(endStyle.columnGap) * (parts.length - 1) +
    px(endStyle.paddingLeft) +
    px(endStyle.paddingRight) +
    px(endStyle.marginRight);
  return {
    count: {
      whole: count.scrollWidth <= count.clientWidth + 0.5,
      text: count.textContent?.trim(),
      font: `${getComputedStyle(count).fontWeight} ${getComputedStyle(count).fontSize}`,
    },
    actions: actions.map((button) => ({
      name: named(button),
      seen: seen(button),
      whole: button.scrollWidth <= button.clientWidth + 0.5,
      inside: button.getBoundingClientRect().right <= inner + 0.5,
    })),
    // the gap from the last action in sight to the "…" (or to the count, with every action in the menu)
    moreAfter: more ? more.getBoundingClientRect().left - (lastSeen ?? count).getBoundingClientRect().right : undefined,
    clear: clear && {
      seen: seen(clear),
      whole: clear.scrollWidth <= clear.clientWidth + 0.5,
      endGap: inner - clear.getBoundingClientRect().right,
    },
    // what all the actions need on one line beyond their room (negative: room to spare)
    over: need + spacing - room,
    focused: document.activeElement instanceof HTMLElement ? named(document.activeElement) : "",
  };
};
type SelectionBar = ReturnType<typeof selectionBar>;

/** Every action in sight is whole and inside, they are the first ones, the rest are in the "…" in their order. */
const expectBar = async (page: Page, found: SelectionBar) => {
  expect({ whole: found.count.whole, text: found.count.text }).toEqual({ whole: true, text: "12 ausgewählt" });
  // the way out stays, whole, at the end of the bar
  expect(found.clear).toEqual({ seen: true, whole: true, endGap: found.clear?.endGap ?? 0 });
  expect(Math.abs(found.clear?.endGap ?? 99)).toBeLessThanOrEqual(0.5);
  for (const action of found.actions.filter((action) => action.seen)) expect(action).toEqual({ ...action, whole: true, inside: true });
  const inSight = found.actions.filter((action) => action.seen).map((action) => action.name);
  expect(inSight).toEqual(allActions.slice(0, inSight.length));
  const rest = allActions.slice(inSight.length);
  if (rest.length === 0) expect(found.moreAfter).toBeUndefined();
  else {
    // the "…" stands right after the last action in sight, one gap of 8 px
    expect(Math.abs((found.moreAfter ?? 99) - 8)).toBeLessThanOrEqual(0.5);
    await page.locator('[data-k2-part="StatusRow"]').getByRole("button", { name: "Weitere Aktionen" }).click();
    const items = await page.getByRole("menuitem").allTextContents();
    expect(items.map((item) => item.trim())).toEqual(rest);
    await page.keyboard.press("Escape");
    await settled(page);
  }
  return rest;
};

for (const [width, column] of [
  [1440, 1117],
  [1440, 1024],
  [390, 390],
] as const)
  test(`the selection bar of a row of ${column} px in a window of ${width} px: seven actions, those without room in "…"`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => window.__k2Selection?.());
        await settled(page);
        const found = await page.evaluate(selectionBar);
        // the count reads in the body's size, strong: 14 px, 600
        expect(found.count.font).toBe("600 14px");
        const rest = await expectBar(page, found);
        // the actions are in the menu exactly when they need more than their room
        expect(rest.length > 0).toBe(found.over > 0.01);
      },
      { width, column },
    );
  });

// Whatever the fonts: from the actions' widths measured in the browser, the column a pixel wider than the seven need
// shows all seven and no "…"; a pixel narrower puts the last one into the "…"; back at the wider one all seven stand
// again, as on a fresh load (the same width gives the same bar however it was reached).
test("the selection bar a pixel beyond what its seven actions need: all seven; a pixel short: the last in the menu; back: all seven", async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__k2Selection?.());
      await settled(page);
      const wide = await page.evaluate(selectionBar);
      expect(wide.over).toBeLessThan(0);
      // the column at which the seven fill their room exactly (the room grows with the column, pixel by pixel)
      const need = 1200 + wide.over;
      const beyond = Math.ceil(need) + 1;
      const short = Math.floor(need) - 1;
      await setColumn(page, beyond);
      expect(await expectBar(page, await page.evaluate(selectionBar))).toEqual([]);
      await setColumn(page, short);
      expect(await expectBar(page, await page.evaluate(selectionBar))).toEqual(["In den Papierkorb"]);
      await setColumn(page, beyond);
      expect(await expectBar(page, await page.evaluate(selectionBar))).toEqual([]);
    },
    { width: 1440, column: 1200 },
  );
});

// An action that holds the focus and goes into the menu hands the focus to the "…", so it never falls to the page.
test('the selection bar gives the focus of an action that goes into the menu to the "…"', async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__k2Selection?.());
      await settled(page);
      const row = page.locator('[data-k2-part="StatusRow"]');
      await row.getByRole("button", { name: "Umbenennen" }).focus();
      await settled(page);
      expect((await page.evaluate(selectionBar)).focused).toBe("Umbenennen");
      await setColumn(page, 700);
      const found = await page.evaluate(selectionBar);
      expect(found.actions.find((action) => action.name === "Umbenennen")?.seen).toBe(false);
      expect(found.focused).toBe("Weitere Aktionen");
      await expectBar(page, found);
    },
    { width: 1440, column: 1024 },
  );
});

// The "…" that has just come takes its own room: the bar measures once more at once, so already the first frame after a
// selection shows the "…" right after the last action in sight and no action that wrapped away without being in the
// menu (a first measurement without the "…" drew it up to 123 px too far right for one frame at 640 or 731 px).
test('the selection bar\'s first frame: the "…" right after the last action, no action lost, at 640 to 1017 px', async () => {
  await withPage(
    async (page) => {
      const columns = [640, 731];
      for (let column = 652; column <= 1017; column += 19) columns.push(column);
      const wrong: { column: number; gap: number | null; lost: string[] }[] = [];
      for (const column of columns) {
        await page.evaluate(() => window.__k2Selection?.(false));
        await setColumn(page, column);
        // settled: the first frame after the selection is the subject
        const first = await page.evaluate(
          () =>
            new Promise<{ gap: number | null; lost: string[] }>((done) => {
              window.__k2Selection?.();
              requestAnimationFrame(() => {
                const row = document.querySelector('[data-k2-part="StatusRow"]')!;
                const box = row.getBoundingClientRect();
                const actions = [...row.querySelectorAll<HTMLElement>(".k2-bar-end > .k2-btn, .k2-status-acts > .k2-btn")];
                const inSight = (action: HTMLElement) => {
                  const rect = action.getBoundingClientRect();
                  return rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5;
                };
                const seen = actions.filter((action) => !action.hasAttribute("data-k2-folded") && inSight(action));
                const lost = actions
                  .filter((action) => !action.hasAttribute("data-k2-folded") && !inSight(action))
                  .map((action) => action.textContent?.trim() ?? "");
                const more = row.querySelector(".k2-bar-fold .k2-btn");
                const last = seen.at(-1) ?? row.querySelector(".k2-status-lead")!;
                done({ gap: more ? more.getBoundingClientRect().left - last.getBoundingClientRect().right : null, lost });
              });
            }),
        );
        if (first.lost.length > 0 || (first.gap !== null && Math.abs(first.gap - 8) > 0.5)) wrong.push({ column, ...first });
      }
      expect(wrong).toEqual([]);
    },
    { width: 1440, column: 1024 },
  );
}, 30_000);

// The "…" that held the focus goes when every action has room again: the focus goes to the last action, not to the page.
test('the selection bar gives the focus of a "…" that goes to the last action', async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__k2Selection?.());
      await settled(page);
      const row = page.locator('[data-k2-part="StatusRow"]');
      await row.getByRole("button", { name: "Weitere Aktionen" }).focus();
      await settled(page);
      expect((await page.evaluate(selectionBar)).focused).toBe("Weitere Aktionen");
      await setColumn(page, 1200);
      const found = await page.evaluate(selectionBar);
      expect(await expectBar(page, found)).toEqual([]);
      expect(found.focused).toBe("In den Papierkorb");
    },
    { width: 1440, column: 1024 },
  );
});

// A row with nothing at its end keeps its figures where they fit, as in Mail's list column of 432 px.
test("a status row 432 px wide without filters keeps its figures", async () => {
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__k2NoFilters?.());
      await settled(page);
      const found = await page.evaluate(statusRow);
      expect(found.width).toBe(432);
      expectHeld(found);
      expect(found.shown).toEqual([true, true]);
    },
    { column: 432 },
  );
});

for (const width of [1440, 390])
  test(`at ${width}: the loading mark has its place of 16 px whether it shows or not, and nothing moves`, async () => {
    await withPage(
      async (page) => {
        const place = () => {
          const row = document.querySelector('[data-k2-part="StatusRow"]')!;
          const mark = row.querySelector<HTMLElement>(".k2-status-busy")!;
          const box = mark.getBoundingClientRect();
          return {
            mark: [Math.round(box.width), Math.round(box.height)],
            spinning: mark.querySelector(".k2-icon")?.getClientRects().length ?? 0,
            said: mark.textContent?.trim() ?? "",
            role: mark.getAttribute("role"),
            parts: [...row.querySelectorAll(".k2-status-lead, .k2-status-busy, .k2-fact:not([hidden]), .k2-bar-end")].map((part) =>
              Math.round(part.getBoundingClientRect().left),
            ),
            row: Math.round(row.getBoundingClientRect().height),
          };
        };
        const idle = await page.evaluate(place);
        expect(idle.mark).toEqual([16, 16]);
        expect(idle.spinning).toBe(0);
        expect(idle.said).toBe("");
        expect(idle.role).toBe("status");
        await page.evaluate(() => window.__k2Loading?.(true));
        await settled(page);
        const busy = await page.evaluate(place);
        expect(busy.spinning).toBe(1);
        expect(busy.said).toBe("Wird geladen...");
        expect({ ...busy, spinning: 0, said: "" }).toEqual(idle);
        // the mark follows the lead's words at the gap of the row
        expect(busy.parts[1]! - busy.parts[0]!).toBeGreaterThan(0);
      },
      { width },
    );
  });

for (const column of [1440, 1024, 700])
  test(`a sticky table ${column} px wide starts body, head and group rows on one text edge and ends them on one`, async () => {
    await withPage(
      async (page) => {
        const edges = await page.evaluate(() => {
          const table = document.querySelector<HTMLElement>(".k2-table[data-grid]")!;
          const scroller = table.parentElement!.getBoundingClientRect();
          const textLeft = (cell: Element) => {
            const range = document.createRange();
            range.selectNodeContents(cell.querySelector(".k2-cell-line, .k2-group-row") ?? cell);
            return Math.round(range.getBoundingClientRect().left - scroller.left);
          };
          const textRight = (cell: Element) =>
            Math.round(cell.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(cell).paddingRight) - scroller.left);
          const head = table.querySelectorAll("thead th");
          const body = table.querySelector("tbody tr:not([data-group])")!.children;
          const group = table.querySelector("tbody tr[data-group] > td")!;
          return {
            start: { head: textLeft(head[0]!), body: textLeft(body[0]!), group: textLeft(group) },
            end: { head: textRight(head[head.length - 1]!), body: textRight(body[body.length - 1]!) },
          };
        });
        expect(edges.start).toEqual({ head: textEdge.wide, body: textEdge.wide, group: textEdge.wide });
        expect(edges.end.body).toBe(edges.end.head);
      },
      { column },
    );
  });

// The edge at a sticky column follows the person's own scroll on a scroll timeline: no motion of its own, so it works
// the same under reduced motion, where the shell's sheets stop every timed animation (asked by the system or the host).
for (const motion of ["full motion", "reduced motion", "motion reduced by the host"] as const)
  test(`with ${motion}, the edge at a sticky column shows only while the table is scrolled sideways`, async () => {
    await withPage(
      async (page) => {
        const edge = () =>
          page.evaluate(() => {
            const cell = document.querySelector('.k2-table[data-grid] tbody td[data-sticky="last"]')!;
            return Number(getComputedStyle(cell, "::after").opacity);
          });
        const scroller = await page.evaluate(() => {
          const table = document.querySelector<HTMLElement>(".k2-table[data-grid]")!.parentElement!;
          return { scrolls: table.scrollWidth > table.clientWidth + 40, left: table.scrollLeft };
        });
        expect(scroller).toEqual({ scrolls: true, left: 0 });
        expect(await edge()).toBe(0);
        await page.evaluate(() => {
          document.querySelector<HTMLElement>(".k2-table[data-grid]")!.parentElement!.scrollLeft = 40;
        });
        await settled(page);
        expect(await edge()).toBe(1);
      },
      { column: 700, shell: true, reducedMotion: motion === "reduced motion", hostReduced: motion === "motion reduced by the host" },
    );
  });

test("390 px: the search of the head stays as its symbol, opens over the head, keeps its words open and folds back once empty", async () => {
  await withPage(
    async (page) => {
      const search = page.getByRole("searchbox", { name: "Durchsuchen" });
      const shape = () =>
        page.evaluate(() => {
          const bar = document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect();
          const field = document.querySelector<HTMLElement>('[data-slot="head"] .k2-input[data-search]')!.getBoundingClientRect();
          const more = document.querySelector('[data-slot="head"] .k2-btn[aria-label="Weitere Aktionen"]')!.getBoundingClientRect();
          return {
            size: [Math.round(field.width), Math.round(field.height)],
            left: Math.round(field.left - bar.left),
            right: Math.round(bar.right - field.right),
            middle: Math.abs(Math.round(field.top + field.height / 2 - (bar.top + bar.height / 2))),
            onMore: Math.abs(Math.round(field.top + field.height / 2 - (more.top + more.height / 2))),
            inside: field.top >= bar.top && field.bottom <= bar.bottom,
            beforeMore: field.right <= more.left,
          };
        });
      const folded = await shape();
      // The phone field is 44 px high. Folded beside the tabs it is a symbol of the head's 36 px width on the middle of
      // the "…" beside it (the tabs' words' line, below the head's middle), as tall as the end's band so it stays
      // inside the head.
      expect(folded).toEqual({
        size: [36, 40],
        left: folded.left,
        right: folded.right,
        middle: folded.middle,
        onMore: 0,
        inside: true,
        beforeMore: true,
      });
      // a tap on the symbol is a tap into the field
      await page.mouse.click(folded.left + 18, (await page.locator('[data-slot="head"] > .k2-bar').boundingBox())!.y + 28);
      await settled(page);
      expect(await search.evaluate((input) => document.activeElement === input)).toBe(true);
      const open = await shape();
      expect({ left: open.left, right: open.right, height: open.size[1], middle: open.middle }).toEqual({
        left: textEdge.phone,
        right: textEdge.phone,
        height: 44,
        middle: 0,
      });
      // the open field covers the views and draws no line of its own: the head keeps its one line
      expect((await measureV2Layout(page, { root: '[data-slot="head"] > .k2-bar' })).problems).toEqual([]);
      // its words keep it open over the head (look rule 31); emptied, it folds back to its symbol
      await search.fill("Zeitüberschreitung");
      await search.blur();
      await settled(page);
      expect(await shape()).toEqual(open);
      expect(await search.inputValue()).toBe("Zeitüberschreitung");
      await search.fill("");
      await search.blur();
      await settled(page);
      expect(await shape()).toEqual(folded);
    },
    { width: 390 },
  );
});

test("390 px: Escape leaves the open search of the head, which its words keep open, unless the app takes Escape", async () => {
  await withPage(
    async (page) => {
      const search = page.getByRole("searchbox", { name: "Durchsuchen" });
      const width = () =>
        page.evaluate(() => Math.round(document.querySelector('[data-slot="head"] .k2-input[data-search]')!.getBoundingClientRect().width));
      await search.focus();
      await page.keyboard.type("Zeitüberschreitung");
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await search.evaluate((input) => document.activeElement === input)).toBe(false);
      expect(await search.inputValue()).toBe("Zeitüberschreitung");
      // its words keep it open over the head (look rule 31)
      expect(await width()).toBe(390 - 2 * textEdge.phone);
      // an app that takes Escape itself (onKeyDown with preventDefault) decides alone: the field stays open
      await page.evaluate(() => {
        window.__k2TakeEscape = true;
      });
      await search.focus();
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await search.evaluate((input) => document.activeElement === input)).toBe(true);
      expect(await page.evaluate(() => window.__k2Escapes)).toBe(1);
      expect(await search.inputValue()).toBe("Zeitüberschreitung");
      expect(await width()).toBeGreaterThan(300);
    },
    { width: 390 },
  );
});

// The Cloud shell offers the page's search in its phone bar (as the mockup draws Mail): the head keeps its tabs, and the
// field opens over the head when the host focuses it.
test("390 px in a host's bar: the folded search leaves the head to its tabs, opens over the head on focus, and folds away once empty", async () => {
  await withPage(
    async (page) => {
      const search = page.getByRole("searchbox", { name: "Durchsuchen" });
      const state = () =>
        page.evaluate(() => {
          const bar = document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect();
          const field = document.querySelector('[data-slot="head"] .k2-input[data-search]')!.getBoundingClientRect();
          const tabs = [...document.querySelectorAll<HTMLElement>('[data-slot="head"] .k2-tabs > .k2-tab')]
            .filter((tab) => tab.getClientRects().length > 0 && getComputedStyle(tab).visibility !== "hidden")
            .map((tab) => tab.firstChild?.textContent ?? "");
          const menu = document.querySelector('[data-slot="head"] .k2-tabs-nav > :not(.k2-tabs)')?.textContent?.trim();
          return { tabs, menu, field: [Math.round(field.width), Math.round(field.left - bar.left), Math.round(bar.right - field.right)] };
        });
      const folded = await state();
      // every view keeps its tab beside the menu of further views; none joins that menu for the search's sake
      expect([folded.tabs, folded.menu]).toEqual([["Alle", "Fehler", "Warn"], "Weitere+2"]);
      expect(folded.field[0]).toBeLessThanOrEqual(1);
      // the host focuses the field (the shell's phone bar does it on a tap): it opens over the head
      await search.focus();
      await settled(page);
      expect((await state()).field).toEqual([390 - 2 * textEdge.phone, textEdge.phone, textEdge.phone]);
      await page.keyboard.type("Zeitüberschreitung");
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await search.evaluate((input) => document.activeElement === input)).toBe(false);
      expect(await search.inputValue()).toBe("Zeitüberschreitung");
      // its words keep it open over the head (look rule 31); emptied, it folds away again
      expect((await state()).field).toEqual([390 - 2 * textEdge.phone, textEdge.phone, textEdge.phone]);
      await search.fill("");
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await state()).toEqual(folded);
    },
    { width: 390, host: true },
  );
});

// The host's bar is the one way into the folded search: the Tab key passes it by, the host's focus still reaches it.
test("390 px in a host's bar: the folded search is out of the Tab key's order, and the host still focuses it", async () => {
  await withPage(
    async (page) => {
      const search = page.getByRole("searchbox", { name: "Durchsuchen" });
      expect(await search.evaluate((input) => input.tabIndex)).toBe(-1);
      const reached: string[] = [];
      for (let step = 0; step < 8; step += 1) {
        await page.keyboard.press("Tab");
        reached.push(
          await page.evaluate(
            () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent?.trim() ?? "",
          ),
        );
      }
      expect(reached).not.toContain("Durchsuchen");
      await search.focus();
      expect(await search.evaluate((input) => document.activeElement === input)).toBe(true);
    },
    { width: 390, host: true },
  );
});

test("1440 px in a host's page: the search of the head stays in the Tab key's order", async () => {
  await withPage(
    async (page) => {
      expect(await page.getByRole("searchbox", { name: "Durchsuchen" }).evaluate((input) => input.tabIndex)).toBe(0);
    },
    { host: true },
  );
});

// A head with a path and nothing else but its search gives way on the phone; its search opens over the content's first
// row, so nothing below moves. (A head that also holds a menu "…" keeps its height: phone-head-actions.browser.test.ts.)
test("390 px in a host's bar with a path: the search opens over the status row and nothing below the head moves", async () => {
  await withPage(
    async (page) => {
      const search = page.getByRole("searchbox", { name: "Durchsuchen" });
      const state = () =>
        page.evaluate(() => {
          const head = document.querySelector('[data-slot="head"] > .k2-bar')!.getBoundingClientRect();
          const status = document.querySelector('[data-k2-part="StatusRow"]')!.getBoundingClientRect();
          const field = document.querySelector('[data-slot="head"] .k2-input[data-search]')!.getBoundingClientRect();
          const hit = document.elementFromPoint(field.left + field.width / 2, field.top + field.height / 2);
          return {
            head: Math.round(head.height),
            status: Math.round(status.top),
            field: [Math.round(field.width), Math.round(field.left), Math.round(field.top - status.top)],
            onTop: hit?.closest('[data-k2-part="Input"]') !== null,
          };
        });
      const folded = await state();
      expect({ head: folded.head, status: folded.status }).toEqual({ head: 0, status: 0 });
      await search.focus();
      await settled(page);
      // The 44 px phone field stays centred in the unchanged 52 px status row: 4 px above and below.
      expect(await state()).toEqual({ head: 0, status: 0, field: [390 - 2 * textEdge.phone, textEdge.phone, 4], onTop: true });
      await page.keyboard.press("Escape");
      await settled(page);
      expect({ ...(await state()), field: [], onTop: false }).toEqual({ head: 0, status: 0, field: [], onTop: false });
    },
    { width: 390, host: true, path: true, bare: true },
  );
});

// review r2 of #4537: Escape leaves the head's search on every width and keeps its words, which keep its field in the row
test("1440 px: Escape leaves the search of the head and keeps its words, its field stays in the row", async () => {
  await withPage(async (page) => {
    const search = page.getByRole("searchbox", { name: "Durchsuchen" });
    await search.focus();
    await page.keyboard.type("mail");
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await search.evaluate((input) => document.activeElement === input)).toBe(false);
    expect(await search.inputValue()).toBe("mail");
    expect(await search.evaluate((input) => Math.round(input.parentElement!.getBoundingClientRect().width))).toBe(184);
  });
});

// look rule 31 (Valentin 27.11.): the head's search is its symbol while it is empty, and its field of 184 px when pressed
test("1440 px: the search of the head is its symbol, and its field of 184 px when pressed", async () => {
  await withPage(async (page) => {
    const width = () =>
      page.evaluate(() => Math.round(document.querySelector('[data-slot="head"] .k2-input[data-search]')!.getBoundingClientRect().width));
    expect(await width()).toBe(36);
    await page.locator('[data-slot="head"] .k2-input[data-search] > input').focus();
    await settled(page);
    expect(await width()).toBe(184);
  });
});

test("390 px: a phone row of the table ends in the state of its entry, at the end of its second line", async () => {
  await withPage(
    async (page) => {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-table-phone .k2-row")].map((row) => {
          const box = row.getBoundingClientRect();
          const end = box.right - Number.parseFloat(getComputedStyle(row).paddingRight);
          const chip = row.querySelector(".k2-row-marks .k2-chip")?.getBoundingClientRect();
          const second = row.querySelector(".k2-row-l2")!.getBoundingClientRect();
          const time = row.querySelector(".k2-row-time")!.getBoundingClientRect();
          return {
            state: row.querySelector(".k2-row-marks")?.textContent?.trim(),
            atEnd: chip !== undefined && Math.abs(chip.right - end) < 0.5,
            onSecondLine:
              chip !== undefined &&
              chip.top >= time.bottom - 0.5 &&
              Math.abs((chip.top + chip.bottom) / 2 - (second.top + second.bottom) / 2) < 3,
            besideText: chip !== undefined && chip.left >= second.right,
          };
        }),
      );
      expect(rows.map((row) => row.state)).toEqual(["Fehler", "Fehler", "Warnung", "Warnung"]);
      for (const row of rows) expect(row).toEqual({ state: row.state, atEnd: true, onSecondLine: true, besideText: true });
    },
    { width: 390 },
  );
});
