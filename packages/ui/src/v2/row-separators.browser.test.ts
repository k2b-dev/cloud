import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { MarkedScene } from "../../test/v2-marked-rows.client";

// A marked row (open or chosen) parts by its tint alone (test/v2-marked-rows.client.tsx): neither its own quiet line nor
// the one of the row before it shows, and no row moves. The clear lines are no row's: the line under the column heads,
// the one over a group and the one of a section stay, also beside a marked first or last row and with every row chosen.

const plain = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-marked-rows.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** The ink of each row's quiet line ("none" without one), every row's box, and the clear lines around the rows. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const shown = (element: Element) => element.getClientRects().length > 0;
    const ink = (style: CSSStyleDeclaration, side: "Top" | "Bottom" = "Bottom") => {
      const clear = Number.parseFloat(style[`border${side}Width`]) === 0 || style[`border${side}Color`] === "rgba(0, 0, 0, 0)";
      return clear ? "none" : style[`border${side}Color`];
    };
    const rows = [...document.querySelectorAll<HTMLElement>(".k2-row, .k2-table > tbody > tr:not([data-group], [data-detail])")].filter(
      shown,
    );
    const box = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const line = (row: HTMLElement) => {
      if (row instanceof HTMLTableRowElement) return ink(getComputedStyle(row.cells[0]!));
      const after = getComputedStyle(row, "::after");
      const drawn = after.content !== "none" && after.display !== "none" ? ink(after) : "none";
      return drawn === "none" ? ink(getComputedStyle(row)) : drawn;
    };
    const detail = [...document.querySelectorAll(".k2-row-detail-item, tr[data-detail] > td")].find(shown);
    return {
      lines: rows.map(line),
      boxes: rows.map(box),
      detail: detail ? ink(getComputedStyle(detail)) : undefined,
      clear: [
        ...[...document.querySelectorAll("thead th")].filter(shown).map((head) => ink(getComputedStyle(head))),
        ...[...document.querySelectorAll(".k2-list-group, .k2-table-phone .k2-bar")]
          .filter(shown)
          .map((head) => ink(getComputedStyle(head), "Top")),
        ...[...document.querySelectorAll("tr[data-group] > td")]
          .filter(shown)
          .map((head) => getComputedStyle(head, "::before").backgroundColor),
        ...[...document.querySelectorAll(".k2-sec")].filter(shown).map((section) => ink(getComputedStyle(section))),
      ],
    };
  });

const keys = ["a", "b", "c", "d", "e"];
/** Rows 3 and 4 stand in different groups, so no row's line lies between them; in `details` row 2 is open. */
const parted: Partial<Record<MarkedScene, number[]>> = { "list-groups": [2], "table-groups": [2], "grid-groups": [2], details: [1] };
/** The small table chooses no rows. */
const opensOnly: MarkedScene[] = ["table", "table-groups", "details"];
/** Rows of a section and of a table's section part with no line of their own on the phone. */
const withoutLines = (scene: MarkedScene, width: number) => scene === "table" && width === 390;

const scenes: MarkedScene[] = [
  "list",
  "list-groups",
  "nav",
  "virtual",
  "table",
  "table-groups",
  "grid",
  "grid-groups",
  "virtual-table",
  "details",
];

for (const { name, css, theme } of [
  { name: "source, light", css: plain, theme: "light" },
  { name: "shipped, dark", css: shippedV2Css(plain), theme: "dark" },
])
  for (const width of [1440, 390])
    test(`${name}, ${width} px: a marked row parts by its tint, the clear lines stay and nothing moves`, async () => {
      for (const scene of scenes) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        const errors = pageErrors(page);
        try {
          await page.setContent(
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-theme="${theme}"><div id="root"></div></body></html>`,
          );
          await page.evaluate((scene) => {
            window.__markedScene = scene;
          }, scene);
          await page.addScriptTag({ content: client });
          await page.waitForFunction(() => window.__k2Mounted === true);
          await settled(page);
          const mark = async (marks: { current?: string; selected?: string[] }) => {
            await page.evaluate((marks) => window.__mark(marks), marks);
            await settled(page);
            return measure(page);
          };
          const before = await measure(page);
          expect(before.lines, scene).toHaveLength(keys.length);
          if (!withoutLines(scene, width)) expect(before.lines[0], scene).not.toBe("none");
          expect(before.lines.at(-1), scene).toBe("none");
          const apart = parted[scene] ?? [];
          // the first, a middle and the last row; the one after a group's head only where groups or details part the rows
          for (const index of apart.length ? [0, 2, 3, 4] : [0, 2, 4])
            for (const kind of opensOnly.includes(scene) ? (["current"] as const) : (["current", "selected"] as const)) {
              const key = keys[index]!;
              const marked = await mark(kind === "current" ? { current: key } : { selected: [key] });
              const lines = before.lines.map((line, at) => (at === index || (at === index - 1 && !apart.includes(at)) ? "none" : line));
              const label = `${scene}, ${kind} ${key}`;
              expect({ label, lines: marked.lines }).toEqual({ label, lines });
              expect({ label, boxes: marked.boxes }).toEqual({ label, boxes: before.boxes });
              expect({ label, clear: marked.clear }).toEqual({ label, clear: before.clear });
              // the details of an open row end with the row's line, unless the next row is marked
              expect({ label, detail: marked.detail }).toEqual({
                label,
                detail: index === 2 && scene === "details" ? "none" : before.detail,
              });
            }
          if (!opensOnly.includes(scene)) {
            const all = await mark({ selected: keys });
            expect({ scene, lines: all.lines }).toEqual({ scene, lines: keys.map(() => "none") });
            expect({ scene, clear: all.clear }).toEqual({ scene, clear: before.clear });
            expect({ scene, boxes: all.boxes }).toEqual({ scene, boxes: before.boxes });
          }
          expect((await mark({})).lines).toEqual(before.lines);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }
    }, 60_000);
