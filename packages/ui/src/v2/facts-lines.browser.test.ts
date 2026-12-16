import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Facts that each hold a list, as what a template makes (mockup grids-v2-templates-board v5): `Facts lines` draws a
// hairline between the rows, unbroken across label and value and never under the last row, 40 px a row; in such a
// value, `Text icon` holds a quiet symbol 6 px before its words and `Inline loose` keeps the pairs 14 px apart.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-facts-lines-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Facts, Inline, Text } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = ".ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const made = (names: readonly string[]) =>
  createComponent(Inline, {
    wrap: true,
    loose: true,
    get children() {
      return names.map((name) =>
        createComponent(Text, {
          icon: "table",
          get children() {
            return name;
          },
        }),
      );
    },
  });

const facts = renderToString(() =>
  createComponent(Facts, {
    lines: true,
    fixedLabels: true,
    items: [
      { label: "Tabellen", value: made(["Kunden", "Rechnungen", "Zahlungen"]) },
      { label: "Ansichten", value: made(["Alle Rechnungen", "Fälligkeiten"]) },
      { label: "Regeln", value: "Brutto ist Netto plus USt." },
    ],
  }),
);

test("Facts lines: a hairline between the rows only, across both columns; a symbol 6 px before its words, pairs 14 px apart", async () => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 600 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div class="k2-dialog-body" style="width: 720px">${facts}</div></body></html>`,
    );
    await settled(page);
    const read = await page.evaluate(() => {
      const pairs = [...document.querySelectorAll(".k2-fact-pair")];
      const line = (element: Element) => getComputedStyle(element).borderTopWidth;
      const box = (element: Element) => element.getBoundingClientRect();
      const first = pairs[0]!;
      const second = pairs[1]!;
      const texts = [...first.querySelectorAll(".k2-text")];
      const icon = texts[0]!.querySelector(".k2-icon")!;
      // the range of the first word's letters, after its symbol
      const words = document.createRange();
      words.selectNodeContents(texts[0]!.lastChild!);
      return {
        lines: pairs.map((pair) => [line(pair.querySelector("dt")!), line(pair.querySelector("dd")!)]),
        // the line runs on from the label into the value: no gap between the two cells
        unbroken: Math.round(box(second.querySelector("dd")!).left - box(second.querySelector("dt")!).right),
        row: Math.round(box(second.querySelector("dt")!).height),
        inside: Math.round(words.getBoundingClientRect().left - box(icon).right),
        between: Math.round(box(texts[1]!).left - box(texts[0]!).right),
      };
    });
    expect(read.lines).toEqual([
      ["0px", "0px"],
      ["1px", "1px"],
      ["1px", "1px"],
    ]);
    expect(read.unbroken).toBe(0);
    expect(read.row).toBe(41);
    expect(read.inside).toBe(6);
    expect(read.between).toBe(14);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("Facts media uses the record width, keeps a 3:2 frame and stacks above the labels below two 320 px columns", async () => {
  const { MapViewFrame } = await import("../content/MapViewFrame");
  const mapCss = readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8");
  const withMedia = renderToString(() =>
    createComponent(Facts, {
      items: [{ label: "Ort", value: "Ulm" }],
      get media() {
        return createComponent(MapViewFrame, {
          height: 307,
          attribution: "Local data",
          footer: "14 km · 22 min",
          markers: [{ id: "stop", mark: "A", point: { lat: 48.4, lon: 10 }, label: "Ulm" }],
        });
      },
    }),
  );
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  try {
    await page.setContent(`<!doctype html><style>${mapCss}
${css}</style><main class="k2-ui k2b-ui" style="--k2-edge:0px">${withMedia}</main>`);
    for (const width of [1120, 660, 659, 390, 300, 800]) {
      await page.locator("main").evaluate((el, width) => {
        el.style.width = width + "px";
      }, width);
      await settled(page);
      const measured = await page.locator(".k2-facts-columns").evaluate((el) => {
        const image = el.querySelector(".k2-facts-picture")!.getBoundingClientRect();
        const facts = el.querySelector("dl")!.getBoundingClientRect();
        return {
          mapHeight: el.querySelector(".k2b-map-view")!.getBoundingClientRect().height,
          footerBottom: el.querySelector(".k2b-map-view__footer")!.getBoundingClientRect().bottom - image.bottom,
          image: image.width,
          height: image.height,
          facts: facts.width,
          right: image.left >= facts.right,
          above: image.bottom <= facts.top,
          overflow: el.scrollWidth - el.clientWidth,
        };
      });
      const column = Math.min(460, width >= 660 ? (width - 20) / 2 : width);
      expect(measured.image).toBe(column);
      expect(Math.abs(measured.footerBottom)).toBeLessThan(2);
      expect(measured.mapHeight).toBeCloseTo(measured.height, 1);
      expect(measured.height).toBeCloseTo((column * 2) / 3, 1);
      expect(measured.facts).toBe(width >= 660 ? width - column - 20 : width);
      expect(measured.right).toBe(width >= 660);
      expect(measured.above).toBe(width < 660);
      expect(measured.overflow).toBe(0);
    }
  } finally {
    await page.close();
  }
});
