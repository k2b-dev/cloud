import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { MarkedScene } from "../../test/v2-marked-rows.client";
import { measureV2Layout } from "./testing";

// A marked row (open or chosen) of a list parts by its tint alone (test/v2-marked-rows.client.tsx): neither its own quiet
// line nor the one of the row before it shows, and no row moves. A table, in columns and in its phone form, keeps every
// line, on a tint too (#7367). The clear lines are no row's: the line under the column heads, the one over a list's group
// and the one of a section stay, also beside a marked first or last row and with every row chosen.
// The test reads the lines off a picture: in a long list the marked row covers the line above it instead of asking its
// neighbour to drop it (#6715), so the neighbour's own style still names a line that nobody sees.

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

/** The painted ink of each row's quiet line ("none" without one), every row's box, and the clear lines around the rows. */
const measure = async (page: Page) => {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(async (png) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${png}`;
    await picture.decode();
    const canvas = document.createElement("canvas");
    canvas.width = picture.width;
    canvas.height = picture.height;
    const pixels = canvas.getContext("2d", { willReadFrequently: true })!;
    pixels.drawImage(picture, 0, 0);
    const paint = (x: number, y: number) => pixels.getImageData(Math.round(x), y, 1, 1).data.join(" ");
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
    // the last pixel of a row against the ground two pixels above it, in the middle and at the end of each of its cells
    const line = (row: HTMLElement) => {
      // a list group's head may lie over the row's last pixel: the clear line there is its own (`clear`)
      const next = row.nextElementSibling;
      if (next && shown(next) && next.getBoundingClientRect().top < row.getBoundingClientRect().bottom) return "none";
      const inks = (row instanceof HTMLTableRowElement ? [...row.cells] : [row]).flatMap((cell) => {
        const { left, right, bottom } = cell.getBoundingClientRect();
        const last = Math.round(bottom) - 1;
        return [(left + right) / 2, right - 3].map((x) => {
          const ink = paint(x, last);
          return ink === paint(x, last - 2) ? "none" : ink;
        });
      });
      return [...new Set(inks)].join(" and ");
    };
    const detail = [...document.querySelectorAll<HTMLElement>(".k2-row-detail-item, tr[data-detail]")].find(shown);
    return {
      lines: rows.map(line),
      boxes: rows.map(box),
      detail: detail ? line(detail) : undefined,
      clear: [
        ...[...document.querySelectorAll("thead th")].filter(shown).map((head) => ink(getComputedStyle(head))),
        ...[...document.querySelectorAll(".k2-list-group")].filter(shown).map((head) => ink(getComputedStyle(head), "Top")),
        ...[...document.querySelectorAll(".k2-sec")].filter(shown).map((section) => ink(getComputedStyle(section))),
      ],
    };
  }, png);
};

const keys = ["a", "b", "c", "d", "e"];
/** Rows 3 and 4 stand in different groups, so no row's line lies between them; in `details` row 2 is open. */
const parted: Partial<Record<MarkedScene, number[]>> = {
  "list-groups": [2],
  "virtual-groups": [2],
  "table-groups": [2],
  "grid-groups": [2],
  "virtual-table-groups": [2],
  details: [1],
  "virtual-details": [1],
};
/** The small table chooses no rows. */
const opensOnly: MarkedScene[] = ["table", "table-groups", "details", "virtual-details"];
/** Rows of a section and of a table's section part with no line of their own on the phone. */
const withoutLines = (scene: MarkedScene, width: number) => scene === "table" && width === 390;

/** The rows of a Table, in columns or in its phone form. */
const inTable = (scene: MarkedScene) => /table|grid|details/.test(scene);
/** A table's line takes the ink of the tint under it, so only whether it is drawn counts. */
const drawn = (lines: string[], table: boolean) => (table ? lines.map((line) => (line === "none" ? line : "drawn")) : lines);

const scenes: MarkedScene[] = [
  "list",
  "list-groups",
  "nav",
  "virtual",
  "virtual-full",
  "virtual-groups",
  "virtual-nav",
  "table",
  "table-groups",
  "grid",
  "grid-groups",
  "virtual-table",
  "virtual-table-groups",
  "details",
  "virtual-details",
];

const open = async (scene: MarkedScene, width: number, css: string, theme: string) => {
  const page = await browser.newPage({ viewport: { width, height: 560 }, reducedMotion: "reduce" });
  const errors = pageErrors(page);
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
  return { page, errors, mark };
};

for (const { name, css, theme } of [
  { name: "source, light", css: plain, theme: "light" },
  { name: "shipped, dark", css: shippedV2Css(plain), theme: "dark" },
])
  for (const width of [1440, 390])
    test(`${name}, ${width} px: a marked row parts by its tint, the clear lines stay and nothing moves`, async () => {
      const check = async (scene: MarkedScene) => {
        const { page, errors, mark } = await open(scene, width, css, theme);
        try {
          const before = await measure(page);
          expect(before.lines, scene).toHaveLength(keys.length);
          if (!withoutLines(scene, width)) expect(before.lines[0], scene).not.toBe("none");
          expect(before.lines.at(-1), scene).toBe("none");
          const apart = parted[scene] ?? [];
          const table = inTable(scene);
          const without = (gone: (at: number) => boolean) =>
            drawn(
              before.lines.map((line, at) => (!table && gone(at) ? "none" : line)),
              table,
            );
          // the first, a middle and the last row; the one after a group's head only where groups or details part the rows
          for (const index of apart.length ? [0, 2, 3, 4] : [0, 2, 4])
            for (const kind of opensOnly.includes(scene) ? (["current"] as const) : (["current", "selected"] as const)) {
              const key = keys[index]!;
              const marked = await mark(kind === "current" ? { current: key } : { selected: [key] });
              const lines = without((at) => at === index || (at === index - 1 && !apart.includes(at)));
              const label = `${scene}, ${kind} ${key}`;
              expect({ label, lines: drawn(marked.lines, table) }).toEqual({ label, lines });
              expect({ label, boxes: marked.boxes }).toEqual({ label, boxes: before.boxes });
              expect({ label, clear: marked.clear }).toEqual({ label, clear: before.clear });
              // the details of an open row end with the row's line, also over a marked row
              expect({ label, detail: marked.detail }).toEqual({ label, detail: before.detail });
            }
          if (!opensOnly.includes(scene)) {
            // a marked row beside a marked one: the line between them goes once, the tint of the upper one stays whole
            const two = await mark({ current: "c", selected: ["b"] });
            const between = without((at) => at === 1 || at === 2 || (at === 0 && !apart.includes(0)));
            expect({ scene, lines: drawn(two.lines, table) }).toEqual({ scene, lines: between });
            const all = await mark({ selected: keys });
            expect({ scene, lines: drawn(all.lines, table) }).toEqual({ scene, lines: without(() => true) });
            expect({ scene, clear: all.clear }).toEqual({ scene, clear: before.clear });
            expect({ scene, boxes: all.boxes }).toEqual({ scene, boxes: before.boxes });
          }
          expect((await mark({})).lines).toEqual(before.lines);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      };
      // each scene has a page of its own: a few at a time
      for (let at = 0; at < scenes.length; at += 5) await Promise.all(scenes.slice(at, at + 5).map(check));
    }, 60_000);

// On a touch workspace the row under a finger and the row under the pointer part by their tint as a marked one does.
for (const width of [1440, 390])
  test(`touch, ${width} px: a pressed row and one under the pointer part by their tint and nothing moves`, async () => {
    const check = async (scene: MarkedScene) => {
      const { page, errors, mark } = await open(scene, width, plain, "light");
      try {
        await page.evaluate(() => document.querySelector(".k2-ws")!.setAttribute("data-k2-touch", ""));
        // below the rows, so none is under the pointer yet
        await page.mouse.move(200, 550);
        const before = await mark({});
        expect(before.lines[0], scene).not.toBe("none");
        const row = page.locator(".k2-row:visible, .k2-table > tbody > tr:visible").nth(2);
        const table = inTable(scene);
        const without = (...gone: number[]) =>
          drawn(
            before.lines.map((line, at) => (!table && gone.includes(at) ? "none" : line)),
            table,
          );
        const press = (on: boolean) => row.evaluate((row, on) => row.toggleAttribute("data-touch-press", on), on);
        await press(true);
        const pressed = await mark({});
        expect({ scene, lines: drawn(pressed.lines, table) }).toEqual({ scene, lines: without(1, 2) });
        expect({ scene, boxes: pressed.boxes }).toEqual({ scene, boxes: before.boxes });
        expect({ scene, lines: drawn((await mark({ selected: ["b"] })).lines, table) }).toEqual({ scene, lines: without(0, 1, 2) });
        await press(false);
        await settled(page);
        const { x, y, width: wide, height } = (await row.boundingBox())!;
        await page.mouse.move(x + wide / 2, y + height / 2);
        const under = await mark({});
        expect({ scene, lines: drawn(under.lines, table) }).toEqual({ scene, lines: without(1, 2) });
        expect({ scene, boxes: under.boxes }).toEqual({ scene, boxes: before.boxes });
        expect({ scene, lines: drawn((await mark({ selected: ["b"] })).lines, table) }).toEqual({ scene, lines: without(0, 1, 2) });
        expect({ scene, lines: drawn((await mark({ selected: ["d"] })).lines, table) }).toEqual({ scene, lines: without(1, 2, 3) });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    };
    await Promise.all((["list", "virtual", "grid-rows", "virtual-table-rows"] as const).map(check));
  }, 60_000);

// The line of a row with a lead starts half a pixel above the row's end. A browser that rounds to whole pixels shows no
// rest of it above a marked row, a screen of double density does: the layout measurement reads the places themselves.
test("the cover of a marked row hides the whole line above it, and the ring of a focused row above stays whole", async () => {
  const check = async (scene: MarkedScene) => {
    const { page, errors, mark } = await open(scene, 1440, plain, "light");
    try {
      await mark({ current: "c" });
      expect({ scene, double: (await measureV2Layout(page, { root: ".k2-ws" })).double }).toEqual({ scene, double: [] });
      await page.keyboard.press("Tab");
      await page.locator(".k2-row > .k2-row-open").nth(1).focus();
      await settled(page);
      const { x, y, width, height } = (await page.locator(".k2-row").nth(1).boundingBox())!;
      const png = (await page.screenshot({ clip: { x: x + width / 2, y, width: 1, height } })).toString("base64");
      const column = await page.evaluate(async (png) => {
        const picture = new Image();
        picture.src = `data:image/png;base64,${png}`;
        await picture.decode();
        const canvas = document.createElement("canvas");
        canvas.height = picture.height;
        const pixels = canvas.getContext("2d")!;
        pixels.drawImage(picture, 0, 0);
        return [0, 1, picture.height - 2, picture.height - 1].map((y) => pixels.getImageData(0, y, 1, 1).data.join(" "));
      }, png);
      expect({ scene, ring: column }).toEqual({ scene, ring: Array.from({ length: 4 }, () => "37 99 235 255") });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  };
  // the lists whose rows part from their words on
  await Promise.all((["virtual", "virtual-nav"] as const).map(check));
}, 60_000);
