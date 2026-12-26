import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Place } from "../../test/v2-part-edges.client";

const css = ["../styles/index.css", "../styles/segmented-tokens.css", "v2.css"]
  .map((file) => readFileSync(resolve(import.meta.dir, file), "utf8"))
  .join("\n");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-part-edges.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// Every part keeps the edge of a Field in the same place. These are the ones that do not stand on it, each with its reason.

/** Lines, bands, lists of rows and pictures that run from edge to edge on purpose; their words keep the edge. */
const fromEdgeToEdge: Record<string, string> = {
  Band: "a tinted band across its column",
  Bar: "a line of a head or a foot",
  Board: "an overview on its own ground",
  Calendar: "a month grid",
  Canvas: "a free drawing, whose words are the app's",
  Cells: "cells parted by lines",
  Cover: "a picture",
  Figures: "a head over a line",
  FilterBar: "the line above a list",
  ListGroup: "a group line of a list",
  Notice: "a tinted band",
  Pending: "a section, whose line runs across a form and a popover",
  RecordHead: "the head of a record",
  Row: "a row of a list",
  Section: "a section, whose line runs across a form and a popover",
  StatusRow: "a row of a list",
  Table: "a table",
};

/** Parts whose first mark stands further in than their box: centred ones, a symbol in its button, a frame of its own. */
const furtherIn: Record<string, string> = {
  "Button:text": "a stretched button centres its words",
  CodeFigure: "centred",
  ColumnMenu: "a symbol in its button",
  Done: "centred",
  Empty: "centred",
  Failed: "centred",
  Group: "a frame 20 px from the sides at every width from 1024 px",
  Picker: "a stretched button centres its words",
  SectionSearch: "a symbol in its button",
  Slider: "room for the knob at both ends",
};

/** Parts that bring another room of their own: the least room of their box at the left and right. */
const ownRoom = (name: string, place: Place, width: number): [number, number] | null => {
  // a month of days 8 px from the sides, which puts the days' numbers on the edge of its own panel
  if (name === "DatePicker") return [6, 6];
  // a list of choices keeps its rows' 12 px in a panel
  if (name === "Lookup" && place === "popover") return [12, 12];
  // parts that are wider than the 248 px inside a popover from 1024 px; how wide a popover is stays its own matter
  if (place !== "popover" || width < 1024) return null;
  if (name === "Setting") return [16, -100];
  if (name === "Rating") return [16, 0];
  return null;
};

/** The parts whose box ends one edge before the right side, as it starts one after the left. */
const filling = /^(Field|TileButton|Select|IconInput|Input|CodeField|ImageButton|Button$|Chip)/;

type Room = { box: [number, number] | null; text: [number, number] | null };

const wrong = (name: string, at: Room, edge: number, place: Place, width: number): string[] => {
  const part = name.split(":")[0]!;
  const said = (rule: string) => [`${name}: ${rule}, edge ${edge}, box ${at.box}, words ${at.text}`];
  if (!at.box) return said("shows nothing");
  const own = ownRoom(part, place, width);
  if (own) return at.box[0] >= own[0] && at.box[1] >= own[1] ? [] : said(`less than its own ${own}`);
  if (part in fromEdgeToEdge) {
    if (part === "Canvas" || !at.text) return [];
    return at.text[0] >= edge - 0.5 && at.text[1] >= edge - 0.5 ? [] : said("its words leave the edge");
  }
  if (name in furtherIn) return at.box[0] >= edge - 0.5 && at.box[1] >= edge - 0.5 ? [] : said("nearer than the edge");
  if (Math.abs(at.box[0] - edge) > 0.5) return said("does not start on the edge");
  if (filling.test(name) ? Math.abs(at.box[1] - edge) > 0.5 : at.box[1] < edge - 0.5) return said("does not end on the edge");
  return [];
};

test("every part of @k2b/ui/v2 has its entry here", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><body class="k2-ui"><div id="root"></div></body>');
    await page.addScriptTag({ content: client });
    const [exported, entries] = await page.evaluate(() => [window.__k2Exports!, [...window.__k2Parts!, ...window.__k2Elsewhere!]]);
    expect(
      exported.filter((name) => !entries.includes(name)),
      "A new part: render it in `parts` of test/v2-part-edges.client.tsx, so its edge is measured, or say in `elsewhere` why it never stands in a dialog or a popover.",
    ).toEqual([]);
  } finally {
    await page.close();
  }
});

const measure = (page: Page, surface: string) =>
  page.evaluate((selector) => {
    const box = document.querySelector<HTMLElement>(selector)!;
    const frame = box.getBoundingClientRect();
    const left = frame.left + box.clientLeft;
    const right = left + box.clientWidth;
    const found: Record<string, { box: [number, number] | null; text: [number, number] | null }> = {};
    const round = (value: number) => Math.round(value * 10) / 10;
    const clear = (color: string) => color === "transparent" || /[,/] ?0\)$/.test(color);
    for (const start of box.querySelectorAll("template[data-part]")) {
      const ink: DOMRect[] = [];
      const text: DOMRect[] = [];
      const visit = (element: Element, clip: [number, number]) => {
        const style = getComputedStyle(element);
        if (style.display === "none" || style.opacity === "0") return;
        const rect = element.getBoundingClientRect();
        // the words only a screen reader gets
        if (rect.width <= 1 && rect.height <= 1 && style.overflow !== "visible") return;
        const cut = (r: DOMRect) => {
          const x = Math.max(r.left, clip[0]);
          const end = Math.min(r.right, clip[1]);
          return end - x > 0.5 && r.height > 0.5 ? new DOMRect(x, r.top, end - x, r.height) : null;
        };
        const seen = style.visibility === "visible";
        const painted =
          !clear(style.backgroundColor) ||
          style.backgroundImage !== "none" ||
          style.boxShadow !== "none" ||
          (["Top", "Right", "Bottom", "Left"] as const).some(
            (side) => Number.parseFloat(style[`border${side}Width`]) > 0 && !clear(style[`border${side}Color`]),
          ) ||
          element.matches("img, svg, canvas, video, hr, input:is([type=checkbox], [type=radio], [type=range]), i.ti");
        const drawn = seen && painted ? cut(rect) : null;
        if (drawn) ink.push(drawn);
        const inner: [number, number] =
          style.overflowX === "visible" ? clip : [Math.max(clip[0], rect.left), Math.min(clip[1], rect.right)];
        if (element instanceof SVGElement) return;
        for (const node of element.childNodes) {
          if (node instanceof Element) visit(node, inner);
          else if (seen && node.textContent?.trim()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of range.getClientRects()) {
              const x = Math.max(r.left, inner[0]);
              const end = Math.min(r.right, inner[1]);
              if (end - x > 0.5) text.push(new DOMRect(x, r.top, end - x, r.height));
            }
          }
        }
      };
      for (let next = start.nextElementSibling; next && !next.matches("[data-part-end]"); next = next.nextElementSibling)
        visit(next, [-1e4, 1e4]);
      const span = (rects: DOMRect[]): [number, number] | null =>
        rects.length ? [round(Math.min(...rects.map((r) => r.left)) - left), round(right - Math.max(...rects.map((r) => r.right)))] : null;
      found[start.getAttribute("data-part")!] = { box: span([...ink, ...text]), text: span(text) };
    }
    return found;
  }, surface);

for (const width of [1440, 390]) {
  for (const place of ["dialog", "form", "popover"] satisfies Place[])
    test(`at ${width} every part in a ${place} keeps the edge`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width < 1024, reducedMotion: "reduce" });
      try {
        const errors = pageErrors(page);
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui k2b-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await page.evaluate((place) => window.__k2Show!(place), place);
        const surface = place === "popover" ? ".k2-pop" : ".k2-dialog";
        await page.locator(surface).waitFor();
        await settled(page);
        const found = await measure(page, surface);
        const edge = found.Field!.box![0];
        expect(edge).toBe(place === "popover" || width < 1024 ? 16 : 20);
        expect(Object.entries(found).flatMap(([name, at]) => wrong(name, at, edge, place, width))).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
}
