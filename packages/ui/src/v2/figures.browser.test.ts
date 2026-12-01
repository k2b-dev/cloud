import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figures.client";
import { measureV2Layout } from "./testing";

// The head of a page that answers with a number (Figures, test/v2-figures.client.tsx): a large main figure with its
// label and a quiet line under it, its history as bars of 56 px beside it with what they count between their first
// and last time, and up to three figures at the end with a line between them; in a narrower pane and on the phone a
// wide figure leaves, on the phone the others stand under it in equal columns, and the bars keep only their times.

// `CLOUD_FIGURES_V2_SHOTS=<dir>` also saves a screenshot per width and theme of the page with both heads and the port.
const shots = process.env.CLOUD_FIGURES_V2_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-figures.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The parts of one figures head: where they stand and how they look. */
const read = (page: Page, name: string) =>
  page.getByRole("region", { name }).evaluate((head) => {
    const box = (element: Element | null) => {
      const rect = element?.getBoundingClientRect();
      return rect ? { x: Math.round(rect.x), y: Math.round(rect.y), right: Math.round(rect.right), bottom: Math.round(rect.bottom) } : null;
    };
    const value = head.querySelector(".k2-figures-value")!;
    const figures = [...head.querySelectorAll<HTMLElement>(".k2-figure")].filter((figure) => figure.checkVisibility());
    return {
      size: Number.parseFloat(getComputedStyle(value).fontSize),
      value: box(value),
      label: box(head.querySelector(".k2-figures-label")),
      trend: box(head.querySelector(".k2-spark")),
      bars: Math.round(head.querySelector(".k2-spark")?.getBoundingClientRect().height ?? 0),
      span: [...(head.querySelector(".k2-figures-span")?.children ?? [])]
        .filter((part) => (part as HTMLElement).checkVisibility())
        .map((part) => part.textContent),
      meta: box(head.querySelector(".k2-figures-meta")),
      figures: figures.map((figure) => ({
        box: box(figure),
        line: getComputedStyle(figure).borderInlineStartWidth,
        unit: (() => {
          const unit = figure.querySelector<HTMLElement>(".k2-figure-unit");
          return unit ? unit.checkVisibility() : null;
        })(),
        colour: getComputedStyle(figure.querySelector("dd > b")!).color,
        room: getComputedStyle(figure).paddingInlineEnd,
        valueSize: getComputedStyle(figure.querySelector("dd > b")!).fontSize,
        labelLine: getComputedStyle(figure.querySelector("dt")!).lineHeight,
      })),
      text: getComputedStyle(head).color,
    };
  });

for (const width of [1440, 1024, 390])
  test(`${width} px: a large figure with its label under it, its bars beside it, and the figures at the end or under it`, async () => {
    await withPage(width, async (page) => {
      const errors = await read(page, "Serverfehler");
      // the main figure is large, its label and the quiet line stand under it, on its edge
      expect(errors.size).toBeGreaterThanOrEqual(28);
      expect(errors.label!.x).toBe(errors.value!.x);
      expect(errors.label!.y).toBeGreaterThanOrEqual(errors.value!.bottom);
      // its history beside it: bars of 56 px ending with the words, what they count between the first and last time
      expect(errors.bars).toBe(56);
      expect(errors.trend!.x).toBeGreaterThan(errors.label!.right);
      expect(errors.span).toEqual(width === 390 ? ["Fr. 15:00", "jetzt"] : ["Fr. 15:00", "Serverfehler je Stunde", "jetzt"]);
      // the figures side by side with a line between them: three in a wide pane, without the wide one in a narrower
      // pane (1180 px) and on the phone; 24 px on each side of a line, 16 in a narrower pane, 10 on the phone
      const tops = new Set(errors.figures.map((figure) => figure.box!.y));
      expect(tops.size).toBe(1);
      expect(errors.figures.map((figure) => figure.line)).toEqual(width === 1440 ? ["0px", "1px", "1px"] : ["0px", "1px"]);
      expect(errors.figures[0]!.room).toBe(width === 1440 ? "24px" : width === 1024 ? "16px" : "10px");
      // the label on the line of a row (12/20), the value 18 px also on the phone (a type role); the quiet units stay
      expect(errors.figures.map((figure) => figure.labelLine)).toEqual(errors.figures.map(() => "20px"));
      expect(errors.figures[0]!.valueSize).toBe("18px");
      expect(errors.figures.map((figure) => figure.unit)).toEqual(errors.figures.map(() => true));
      if (width === 1440) {
        // one row: the figures stand beside the main figure and its bars
        expect(errors.figures[0]!.box!.x).toBeGreaterThan(errors.trend!.right);
        expect(errors.figures[0]!.box!.y).toBeLessThan(errors.meta!.bottom);
      }
      if (width === 390) {
        // the figures under the main figure and its quiet line, in two equal columns
        expect(errors.figures[0]!.box!.y).toBeGreaterThanOrEqual(errors.meta!.bottom);
        const [first, second] = errors.figures;
        expect(Math.abs(first!.box!.right - first!.box!.x - (second!.box!.right - second!.box!.x))).toBeLessThanOrEqual(1);
      }
      // a figure with a state takes its colour, a way to what it counts follows it
      const accounts = await read(page, "Konten");
      expect(accounts.figures[0]!.colour).not.toBe(accounts.text);
      expect(accounts.figures[1]!.colour).not.toBe(accounts.figures[0]!.colour);
      expect(await page.getByRole("link", { name: "prüfen" }).getAttribute("href")).toBe("#anfragen");
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

// A statement a ported screen draws itself (its own figure in a Canvas) with only its figures from Figures.List at the
// end of its row: the same list, label and value in the tokens of the theme, light and dark.
for (const width of [1440, 1024, 390])
  for (const theme of ["light", "dark"] as const)
    test(`${width} px, ${theme}: Figures.List stands at the end of a ported statement with the figures' look`, async () => {
      await withPage(width, async (page) => {
        if (theme === "dark") await page.evaluate(() => document.body.setAttribute("data-theme", "dark"));
        if (shots) await page.screenshot({ path: join(shots, `figures-${width}-${theme}.png`), fullPage: true });
        const list = await page.evaluate(() => {
          const dl = document.querySelector<HTMLElement>('dl[aria-label="Kennzahlen der Routen"]')!;
          const row = dl.parentElement!;
          const figures = [...dl.querySelectorAll<HTMLElement>(".k2-figure")].filter((figure) => figure.checkVisibility());
          const probe = (token: string) => {
            const span = document.createElement("span");
            span.style.color = `var(${token})`;
            dl.append(span);
            const colour = getComputedStyle(span).color;
            span.remove();
            return colour;
          };
          return {
            listRight: Math.round(dl.getBoundingClientRect().right),
            rowRight: Math.round(row.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(row).paddingRight)),
            lines: figures.map((figure) => getComputedStyle(figure).borderInlineStartWidth),
            firstRoom: getComputedStyle(figures[0]!).paddingInlineStart,
            names: figures.map((figure) => figure.querySelector("dt")!.textContent),
            label: getComputedStyle(figures[0]!.querySelector("dt")!).color,
            value: getComputedStyle(figures[0]!.querySelector("dd > b")!).color,
            unit: getComputedStyle(figures[0]!.querySelector(".k2-figure-unit")!).color,
            subtle: probe("--k2-subtle"),
            text: probe("--k2-text"),
          };
        });
        // at the end of its row on the desktop; the label and unit quiet, the value in the ink of the text
        if (width === 1440) expect(list.listRight).toBe(list.rowRight);
        // a leading wide figure leaves in a narrower pane; the lines stay between the figures shown, the first shown has
        // none and no room before it
        expect(list.names).toEqual(width === 1440 ? ["Anfragen", "Präfixe", "Router"] : ["Präfixe", "Router"]);
        expect(list.lines).toEqual(width === 1440 ? ["0px", "1px", "1px"] : ["0px", "1px"]);
        expect(list.firstRoom).toBe("0px");
        expect(list.label).toBe(list.subtle);
        expect(list.unit).toBe(list.subtle);
        expect(list.value).toBe(list.text);
        // the theme's own ink: light on dark, dark on light
        const lightness = (colour: string) =>
          colour
            .match(/\d+/g)!
            .slice(0, 3)
            .reduce((sum, part) => sum + Number(part), 0);
        if (theme === "dark") expect(lightness(list.value)).toBeGreaterThan(500);
        else expect(lightness(list.value)).toBeLessThan(200);
      });
    }, 20_000);

// The figures follow the width of their column, not of the window: in a window of 800 px whose column is only 551 px
// wide (a sidebar beside it), they stand under the main figure in equal columns, without the wide one.
test("a column of 551 px in a window of 800 px: the figures stand under the main figure, as on the phone", async () => {
  await withPage(800, async (page) => {
    await page.evaluate(() => {
      document.getElementById("root")!.style.right = "249px";
    });
    await settled(page);
    const errors = await read(page, "Serverfehler");
    expect(errors.figures.map((figure) => figure.line)).toEqual(["0px", "1px"]);
    expect(errors.figures[0]!.room).toBe("10px");
    expect(errors.figures[0]!.box!.y).toBeGreaterThanOrEqual(errors.meta!.bottom);
    expect(errors.span).toEqual(["Fr. 15:00", "jetzt"]);
  });
}, 20_000);
