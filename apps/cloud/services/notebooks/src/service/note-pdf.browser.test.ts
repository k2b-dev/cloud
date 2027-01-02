/** The PDF of a note prints the sizes of the note's text, and a person's own CSS replaces them. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { buildNotePdfHtml } from "./note-pdf";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 60_000);
afterAll(() => browser?.close());

const NOTE = "# Title\n\n# Large\n\n## Middle\n\n### Small\n\n> Quoted\n\n- [ ] Open\n- [x] Done\n\n1. [ ] Numbered\n   - [ ] Inside";
const look = async (options: Partial<Parameters<typeof buildNotePdfHtml>[0]>) => {
  const page = await browser.newPage({ viewport: { width: 794, height: 1100 } });
  try {
    await page.emulateMedia({ media: "print" });
    const { html } = buildNotePdfHtml({
      markdown: NOTE,
      notebookShortId: "ABC123",
      publicOrigin: "https://cloud.example.test",
      locale: "en",
      ...options,
    });
    await page.setContent(html);
    await settled(page);
    return await page.evaluate(() => {
      const all = (selector: string) => [...document.querySelectorAll(selector)];
      const style = (element: Element) => getComputedStyle(element);
      const root = Number.parseFloat(style(document.documentElement).fontSize);
      const box = (element: Element) => element.getBoundingClientRect();
      const words = (entry: Element) => {
        const range = new Range();
        range.selectNode([...entry.childNodes].find((node) => node.nodeType === 3 && node.textContent!.trim())!);
        return [...range.getClientRects()].find(({ width }) => width > 5)!;
      };
      const rem = (value: number) => Math.round((value / root) * 100) / 100;
      return {
        sizes: all("h1, h2, h3").map((heading) => rem(Number.parseFloat(style(heading).fontSize))),
        weights: all("h1, h2, h3").map((heading) => style(heading).fontWeight),
        quote: [style(all("blockquote")[0]!).borderLeftWidth, style(all("blockquote p")[0]!).marginBottom],
        boxes: all("li > input").map((input) => rem(box(input).width)),
        beside: all("li > input").map((input) => rem(words(input.parentElement!).left - box(input).right)),
        left: all("li").map((entry) => style(entry).paddingTop),
        done: style(all(".notebook-book-task-done")[0]!).color,
      };
    });
  } finally {
    await page.close();
  }
};

test("headings, quotes and tasks are printed in the sizes of the note, over every preset", async () => {
  for (const templateId of ["document", "report", "compact"] as const) {
    const printed = await look({ templateId });
    expect(printed.sizes.slice(1), templateId).toEqual([1.56, 1.19, 1.03]);
    expect(printed.weights.slice(1), templateId).toEqual(["600", "600", "600"]);
    expect(printed.quote, templateId).toEqual(["3px", "0px"]);
    expect(printed.boxes, templateId).toHaveLength(4);
    for (const size of printed.boxes) expect(size, templateId).toBeCloseTo(1.125, 1);
    for (const gap of printed.beside) expect(gap, templateId).toBeCloseTo(0.625, 1);
  }
}, 30_000);

test("a plain rule of a person's own CSS wins over each of them", async () => {
  const customCss = `h1, h2, h3 { font-size: 3rem; font-weight: 400; } blockquote { border-left: 7px solid red; } p { margin-bottom: 9px; }
li { padding-top: 11px; color: rgb(1, 2, 3); } input { width: 2rem; }`;
  for (const templateId of ["document", undefined] as const) {
    const own = await look({ templateId, customCss });
    expect(own.sizes, templateId).toEqual([3, 3, 3, 3]);
    expect(own.weights, templateId).toEqual(["400", "400", "400", "400"]);
    expect(own.quote, templateId).toEqual(["7px", "9px"]);
    expect(own.boxes, templateId).toEqual([2, 2, 2, 2]);
    expect(own.left, templateId).toEqual(["11px", "11px", "11px", "11px"]);
    expect(own.done, templateId).toBe("rgb(1, 2, 3)");
  }
}, 30_000);
