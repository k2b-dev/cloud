import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-now-line.client";
import { measureV2Layout } from "./testing";

// "Now" in a day (test/v2-now-line.client.tsx): the line stands between the last row before now and the first after
// it, in the app's colour, with the time at its start; it takes no height, so no row moves when it comes, goes or
// moves on; it lies over the rows' boundary, not beside a second line; assistive technology hears "Jetzt, 10:40".

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-now-line.client.tsx", "dom"), launchBrowser()]);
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

/** The rows' tops, and per line the rows it stands between and its own box. */
const day = (page: Page) =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => row.getBoundingClientRect().top);
    const lines = [...document.querySelectorAll<HTMLElement>(".k2-now")].map((line) => {
      const box = line.getBoundingClientRect();
      const before = line.previousElementSibling?.querySelector(".k2-row-title")?.textContent ?? null;
      const after = line.nextElementSibling?.querySelector(".k2-row-title")?.textContent ?? null;
      const end = line.previousElementSibling?.getBoundingClientRect().bottom ?? box.top;
      const time = line.querySelector<HTMLElement>(".k2-now-time")!;
      return {
        before,
        after,
        // the line's middle against the boundary of the rows around it
        offset: Math.round((box.top + box.height / 2 - end) * 4) / 4,
        flow: box.height + Number.parseFloat(getComputedStyle(line).marginTop) + Number.parseFloat(getComputedStyle(line).marginBottom),
        colour: getComputedStyle(line).boxShadow,
        time: time.textContent,
        timeLeft: Math.round(time.getBoundingClientRect().left - line.getBoundingClientRect().left),
      };
    });
    return { rows: rows.map(Math.round), lines };
  });

for (const width of [1440, 1024, 390])
  test(`${width} px: now stands between the rows before and after it and moves on without moving a row`, async () => {
    await withPage(width, async (page) => {
      const first = await day(page);
      expect(first.lines.map(({ before, after, time, timeLeft, flow }) => ({ before, after, time, timeLeft, flow }))).toEqual([
        { before: "Dem Standbauer antworten", after: "Agenda für den Partnertag entwerfen", time: "10:40", timeLeft: 0, flow: 0 },
        { before: "Dem Standbauer antworten", after: "Agenda für den Partnertag entwerfen", time: "10:40", timeLeft: 0, flow: 0 },
      ]);
      // on the boundary, within a pixel, so it covers the rows' quiet line instead of standing beside it
      for (const line of first.lines) expect(Math.abs(line.offset)).toBeLessThanOrEqual(1);
      // the blue of v2 without an app colour
      expect(first.lines[0]!.colour).toBe("rgb(37, 99, 235) 0px 0px 0px 0.75px");
      expect((await measureV2Layout(page)).problems).toEqual([]);

      await page.evaluate(() => window.__k2SetNow?.("15:05"));
      await settled(page);
      const later = await day(page);
      expect(later.lines.map(({ before, after }) => [before, after])).toEqual([
        ["Telefonat mit dem Veranstaltungsort", "Namensschilder bestellen"],
        ["Telefonat mit dem Veranstaltungsort", "Namensschilder bestellen"],
      ]);
      expect(later.rows).toEqual(first.rows);

      // after the last row of the day the line ends the list
      await page.evaluate(() => window.__k2SetNow?.("18:30"));
      await settled(page);
      const evening = await day(page);
      expect(evening.lines[0]).toMatchObject({ before: "Namensschilder bestellen", after: null, time: "18:30" });
      expect(evening.rows).toEqual(first.rows);
    });
  }, 20_000);

test("assistive technology hears now as an entry of the list with its time", async () => {
  await withPage(1440, async (page) => {
    const list = page.getByRole("list", { name: "Heute" });
    await expect(list.getByRole("listitem", { name: "Jetzt, 10:40" }).count()).resolves.toBe(1);
    await expect(page.locator(".k2-now time").first().getAttribute("datetime")).resolves.toBe("2026-11-30T10:40");
  });
});
