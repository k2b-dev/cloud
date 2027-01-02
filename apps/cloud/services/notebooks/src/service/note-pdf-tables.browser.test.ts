import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { buildNotePdfHtml } from "./note-pdf";
import { NOTE_PDF_PAGE_BOX_MM } from "./note-pdf-images";

// How much of the page a table takes comes from the text, the lines and the room in every cell, which only an engine adds up.
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const COLUMNS = [2, 4, 6, 8, 9, 10, 11, 12, 13, 14, 16, 24];
/** Short words and numbers, as in a plan of the months, and one row that needs several lines. */
const tableOf = (columns: number) => {
  const row = (cell: (column: number) => string) => `| ${Array.from({ length: columns }, (_, column) => cell(column)).join(" | ")} |`;
  return [
    row((column) => (column ? `Mai ${column}` : "Posten")),
    row((column) => (column % 2 ? "--:" : "---")),
    row((column) => (column ? `${column * 111}` : "Druck")),
    row((column) => (column ? "ja" : "**Versand** nach Hause")),
    row((column) => (column ? "10,5" : "`code`")),
  ].join("\n");
};

test.each(["document", "report", "compact"] as const)(
  "in the preset %s the look of a table takes no more of the page than the preset gives its tables",
  async (templateId) => {
    const { html } = buildNotePdfHtml({
      markdown: COLUMNS.map(tableOf).join("\n\nText\n\n"),
      notebookShortId: "ABC123",
      publicOrigin: "https://cloud.example.test",
      locale: "de",
      templateId,
    });
    const { width, height } = NOTE_PDF_PAGE_BOX_MM[templateId];
    const px = (mm: number) => Math.floor((mm / 25.4) * 96);
    const page = await browser.newPage({ viewport: { width: px(width), height: px(height) } });
    try {
      await page.emulateMedia({ media: "print" });
      await page.setContent(html);
      await settled(page);
      const measure = () =>
        page.evaluate(() =>
          [...document.querySelectorAll<HTMLTableElement>("table.md-table")].map((table) => {
            const over = table.getBoundingClientRect().right - document.documentElement.clientWidth;
            const tall = table.getBoundingClientRect().height;
            const line = getComputedStyle(table.rows[1]!.cells[1]!).borderRightWidth;
            // the least width in which its words stay whole, also where the page has more
            table.style.width = "min-content";
            const least = table.getBoundingClientRect().width;
            table.style.width = "";
            return { over, tall, least, line };
          }),
        );
      const now = await measure();
      const rules = await page.evaluate(() => {
        let found = 0;
        for (const sheet of document.styleSheets)
          for (let at = sheet.cssRules.length - 1; at >= 0; at--)
            if ((sheet.cssRules[at] as CSSStyleRule).selectorText?.includes(":where(.md-table")) {
              sheet.deleteRule(at);
              found++;
            }
        return found;
      });
      expect(rules).toBe(3);
      const preset = await measure();
      expect(now.map(({ line }) => line)).toEqual(COLUMNS.map(() => "1px"));
      for (const [index, columns] of COLUMNS.entries()) {
        const [own, given] = [now[index]!, preset[index]!];
        const more = { over: own.over - Math.max(0, given.over), tall: own.tall - given.tall, least: own.least - given.least };
        expect({ columns, ...more, fits: Math.max(...Object.values(more)) <= 0.5 }).toEqual({ columns, ...more, fits: true });
      }
      // The pages of this test reach from tables that fit to one that does not.
      expect(preset[0]!.over).toBeLessThanOrEqual(0.5);
      expect(preset.at(-1)!.over).toBeGreaterThan(0);
    } finally {
      await page.close();
    }
  },
);
