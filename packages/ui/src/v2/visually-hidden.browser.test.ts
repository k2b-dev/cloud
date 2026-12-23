import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `VisuallyHidden` holds words for assistive technology only: a screen reader reads them where they stand, and the
// screen neither shows them nor gives them room. Each case stands beside the same markup without the words, so a
// change of the stylesheet that lets the words take room (a size, a gap in a column, a line) fails here.

const root = mkdtempSync(resolve(tmpdir(), "k2-v2-visually-hidden-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Band, Text, VisuallyHidden } = await import("./index");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

const hidden = (words: string) => createComponent(VisuallyHidden, { children: words });
/** A band with a title and a count, the count's unit for assistive technology only when `words` is set. */
const band = (id: string, words: boolean) =>
  renderToString(() =>
    createComponent(Band, {
      get children(): JSX.Element {
        return [
          createComponent(Text, { type: "body", children: "Lieferungen" }),
          // the words straight in the band's flow, where a gap or a line between its parts would give them room
          words ? hidden("Offene Belege dieser Woche:") : undefined,
          createComponent(Text, {
            type: "row",
            get children() {
              return ["12", words ? hidden(" Belege offen") : undefined];
            },
          }),
        ];
      },
    }),
  ).replace("<section", `<section id="${id}"`);
const columnHead = renderToString(() => hidden("Mehr"));

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the words are in the accessibility tree, not on screen, and take no room", async () => {
  expect(columnHead).toContain('data-k2-part="VisuallyHidden"');
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui">` +
        `${band("with", true)}${band("without", false)}` +
        `<table><thead><tr><th scope="col">Seite</th><th scope="col">${columnHead}</th></tr></thead>` +
        "<tbody><tr><td>Start</td><td><button>Öffnen</button></td></tr></tbody></table></body></html>",
    );
    await settled(page);
    // a screen reader reads the words where they stand: in the band's flow, as the end of the count, as a column's name
    const read = (await page.locator("#with").ariaSnapshot()).replace(/\s+/g, " ");
    expect(read).toContain("Offene Belege dieser Woche:");
    expect(read).toContain("12 Belege offen");
    expect(await page.getByRole("columnheader", { name: "Mehr", exact: true }).count()).toBe(1);

    const measured = await page.evaluate(() => {
      const box = (element: Element | null) => {
        if (!element) throw new Error("visually-hidden: an element is missing");
        const rect = element.getBoundingClientRect();
        return { width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 };
      };
      const words = [...document.querySelectorAll('[data-k2-part="VisuallyHidden"]')];
      const ink = words.map((element) => {
        const rect = element.getBoundingClientRect();
        // the point at the words' middle shows something else: they paint nothing a person could see or hit
        const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return { width: rect.width, height: rect.height, shown: top === element || element.contains(top) };
      });
      const counts = [...document.querySelectorAll("section > .k2-text:last-child")];
      return {
        ink,
        bands: [box(document.getElementById("with")), box(document.getElementById("without"))],
        counts: counts.map(box),
      };
    });
    expect(measured.ink).toHaveLength(3);
    for (const each of measured.ink) {
      expect(each.width).toBeLessThanOrEqual(1);
      expect(each.height).toBeLessThanOrEqual(1);
      expect(each.shown).toBe(false);
    }
    // no room: the band and the count with the words have exactly the size of the same markup without them
    expect(measured.bands[0]).toEqual(measured.bands[1]!);
    expect(measured.counts[0]).toEqual(measured.counts[1]!);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("a page named by its navigation can provide a heading for keyboard navigation", () => {
  const title = renderToString(() => createComponent(VisuallyHidden, { as: "h1", children: "Freigaben" }));
  expect(title).toMatch(/<h1 [^>]*class="k2-hidden-text"[^>]*>Freigaben<\/h1>/);
});
