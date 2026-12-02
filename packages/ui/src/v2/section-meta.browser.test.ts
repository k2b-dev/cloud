import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-section-meta.client";
import { measureV2Layout } from "./testing";

// A quiet note after a section's count (Section meta, test/v2-section-meta.client.tsx): "Today 5 Mon 30 Nov" on one
// line, the note in the meta type and the quiet ink; a note longer than its room is cut with "…" before the deeds,
// which keep their place.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-section-meta.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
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

for (const width of [1440, 1024, 390])
  test(`${width} px: the note follows the count on the title's line, quiet; a long one is cut before the deeds`, async () => {
    await withPage(width, async (page) => {
      const heads = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-sh")].map((head) => {
          const count = head.querySelector(".k2-sh-count")!.getBoundingClientRect();
          const metaElement = head.querySelector<HTMLElement>(".k2-sh-meta")!;
          const meta = metaElement.getBoundingClientRect();
          const end = head.querySelector(".k2-sh-end")?.getBoundingClientRect();
          const style = getComputedStyle(metaElement);
          return {
            text: metaElement.textContent,
            afterCount: Math.round(meta.left - count.right),
            oneLine: Math.abs((meta.top + meta.bottom) / 2 - (count.top + count.bottom) / 2) <= 2,
            type: `${style.fontSize} ${style.fontWeight}`,
            quiet: style.color !== getComputedStyle(head.querySelector("h2")!).color,
            beforeEnd: end ? meta.right <= end.left : true,
            cut: metaElement.scrollWidth > metaElement.clientWidth,
            titleOneLine: head.querySelector("h2")!.getBoundingClientRect().height <= 21,
          };
        }),
      );
      expect(heads[0]).toEqual({
        text: "Mon 30 Nov",
        afterCount: 8,
        oneLine: true,
        type: "12px 400",
        quiet: true,
        beforeEnd: true,
        cut: false,
        titleOneLine: true,
      });
      expect({ ...heads[1], cut: undefined }).toEqual({
        text: "Tue 1 Dec to Sun 6 Dec, with the trade fair setup and the partner day",
        afterCount: 8,
        oneLine: true,
        type: "12px 400",
        quiet: true,
        beforeEnd: true,
        cut: undefined,
        titleOneLine: true,
      });
      // on the phone the long note does not fit: it is cut with "…", the deed keeps its place
      if (width === 390) expect(heads[1]!.cut).toBe(true);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
