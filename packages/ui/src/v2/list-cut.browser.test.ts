import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// #6120: in a row of one or two lines the title wraps, so a list of names that differ in length has rows of different
// heights. `List cut` keeps every line of its rows on one line, cut with "…", as a `VirtualList` does: the rows keep
// one height, the full title still names the row and a link in a cut title keeps its whole focus ring. Without `cut`
// the title still wraps. `LIST_CUT_SHOTS=<dir>` keeps a light picture per width, with and without `cut`.

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { ListCutFixture } = await import("../../test/v2-list-cut.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const shots = process.env.LIST_CUT_SHOTS;
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, cut: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 }, colorScheme: "light" });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const markup = renderToString(() => createComponent(ListCutFixture, { cut, column: width === 1440 ? 480 : undefined }));
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await settled(page);
    if (shots) {
      const directory = join(shots, browserName);
      mkdirSync(directory, { recursive: true });
      await page.locator("#column").screenshot({ path: join(directory, `list-${cut ? "cut" : "wrap"}-light-${width}.png`) });
    }
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each row: its height, how many lines its title and its second line take, and whether the title is cut. */
const rows = (page: Page) =>
  page.locator(".k2-list > .k2-row").evaluateAll((found) =>
    found.map((row) => {
      const lines = (element: HTMLElement) =>
        Math.round(element.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(element).lineHeight));
      const title = row.querySelector<HTMLElement>(".k2-row-title")!;
      const link = title.querySelector<HTMLElement>("a") ?? title;
      return {
        // without its line: the last row of a list draws none
        height: row.clientHeight,
        titleLines: lines(title),
        secondLines: lines(row.querySelector<HTMLElement>(".k2-row-l2")!),
        cut: link.scrollWidth > link.clientWidth + 0.5,
        ellipsis: getComputedStyle(link).textOverflow,
        inside: title.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5,
        name: title.textContent,
      };
    }),
  );

for (const width of [1440, 390])
  test(`${width}: a list with cut keeps every row on its lines, the long titles cut with … and named in full`, async () => {
    await withPage(width, true, async (page) => {
      const found = await rows(page);
      expect(found).toHaveLength(3);
      // one height for every row of two lines
      expect(new Set(found.map((row) => row.height)).size).toBe(1);
      for (const row of found)
        expect({ title: row.titleLines, second: row.secondLines, inside: row.inside }).toEqual({ title: 1, second: 1, inside: true });
      expect(found.map((row) => row.cut)).toEqual([true, false, true]);
      expect(found[0]!.ellipsis).toBe("ellipsis");
      expect(found[0]!.name).toContain("signed cover letter");
    });
  });

for (const width of [1440, 390])
  test(`${width}: without cut the long title still wraps, as before`, async () => {
    await withPage(width, false, async (page) => {
      const found = await rows(page);
      expect(found[0]!.titleLines).toBeGreaterThan(1);
      expect(found[1]!.titleLines).toBe(1);
    });
  });

test("1440: the focus on a cut title's link keeps its whole ring", async () => {
  await withPage(1440, true, async (page) => {
    // the two rows that open a page, then the third row's own link in its title
    for (let step = 0; step < 3; step++) await page.keyboard.press("Tab");
    await settled(page);
    const ring = await page.evaluate(() => {
      const link = document.activeElement as HTMLElement;
      const title = link.closest<HTMLElement>(".k2-row-title");
      if (!title) return { link: link.outerHTML.slice(0, 160), padding: "", margin: "" };
      const style = getComputedStyle(title);
      return { link: link.tagName, padding: style.paddingTop, margin: style.marginTop };
    });
    expect(ring).toEqual({ link: "A", padding: "3px", margin: "-3px" });
  });
});
