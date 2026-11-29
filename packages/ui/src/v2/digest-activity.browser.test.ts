import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-digest-activity.client";
import { measureV2Layout } from "./testing";

// A log of what people did (test/v2-digest-activity.client.tsx): wide, the time stands at the end of the sentence's
// line and an entry without a place takes one line; narrow, the time stands on the quiet line under the sentence,
// after the place. A note stands in a soft box under the sentence, before the quiet line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-digest-activity.client.tsx", "dom"), launchBrowser()]);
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

/** Per entry: its height, where its time stands against its sentence, its quiet line's words and its note's place. */
const entries = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-digest > .k2-row[data-activity]")].map((row) => {
      const sentence = row.querySelector<HTMLElement>(".k2-row-l1")!.getBoundingClientRect();
      const time = row.querySelector<HTMLElement>(".k2-digest-time")!.getBoundingClientRect();
      const note = row.querySelector<HTMLElement>(".k2-digest-note")?.getBoundingClientRect();
      const line = row.querySelector<HTMLElement>(".k2-row-l2")!;
      return {
        height: Math.round(row.getBoundingClientRect().height),
        timeBeside: Math.abs(time.top - sentence.top) <= 2 && time.left >= sentence.right - 1,
        timeUnder: time.top >= sentence.bottom - 1,
        // the quiet line as read: the place, the "·" the stylesheet draws before the time, the time
        line: [...line.children]
          .map((part) => {
            const before = getComputedStyle(part, "::before").content;
            return (before.startsWith('"') ? before.slice(1, -1) : "") + (part as HTMLElement).innerText;
          })
          .join("")
          .replace(/\s+/g, " ")
          .trim(),
        noteUnder: note ? note.top >= sentence.bottom - 1 && note.bottom <= time.top + (time.top >= sentence.bottom ? 1 : 1000) : null,
      };
    }),
  );

test("1440 px: the time stands at the end of the sentence's line, and an entry without a place takes one line", async () => {
  await withPage(1440, async (page) => {
    const [plain, placed, noted] = await entries(page);
    expect(plain).toMatchObject({ timeBeside: true, timeUnder: false });
    expect(placed).toMatchObject({ timeBeside: true, timeUnder: false });
    expect(noted).toMatchObject({ timeBeside: true, noteUnder: true });
    // one line of the row's height and its line, below the two lines of an entry with a place
    expect(plain!.height).toBeLessThan(placed!.height);
    expect(plain!.height).toBeLessThanOrEqual(41);
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);

test("390 px: the time stands on the quiet line under the sentence, after the place, and a note before it", async () => {
  await withPage(390, async (page) => {
    const [plain, placed, noted] = await entries(page);
    expect(plain).toMatchObject({ timeBeside: false, timeUnder: true, line: "09:42" });
    expect(placed).toMatchObject({ timeBeside: false, timeUnder: true });
    expect(placed!.line.replace(/\s/g, "")).toBe("Kunden·gestern,16:40");
    expect(noted).toMatchObject({ timeUnder: true, noteUnder: true });
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
