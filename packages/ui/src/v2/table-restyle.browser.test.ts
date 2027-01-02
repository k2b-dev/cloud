import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";
import { type BuiltTable, buildTable, withTable } from "../../test/table-scroll.browser-harness";
import type { TableScene } from "../../test/v2-table-scroll.client";

// A change in a long table styles what changed and never the other rows (#7612). A rule can break that without a word of
// the table in it: a `:has()` that names every button, or a place counted among the rows, makes Chromium style the same
// part of every row again. Nothing looks wrong then, and a scroll step takes longer. So this counts the elements that
// the browser styles, with v2.css as it ships. Only Chromium tells the number.

/** One frame passes, so the browser styles what `act` changed. */
const frame = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** How many elements the browser styles while `act` runs and until its last change is drawn. */
const styled = async (page: Page, act: () => Promise<unknown>): Promise<number> => {
  const cdp = await page.context().newCDPSession(page);
  let count = 0;
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value as { name?: string; ph?: string; args?: { elementCount?: number } }[])
      if (event.name === "UpdateLayoutTree" && event.ph === "X") count += event.args?.elementCount ?? 0;
  });
  await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReportEvents" });
  await act();
  await frame(page);
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await complete;
  await cdp.detach();
  return count;
};

/** The middle of each row in view. */
const rowsInView = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("tbody tr[data-row-key], tbody tr:not([data-group], .k2-virtual-gap)")]
      .map((row) => row.getBoundingClientRect())
      .filter((box) => box.top > 100 && box.bottom < innerHeight)
      .map((box) => ({ x: box.left + 80, y: box.top + box.height / 2 })),
  );

const MOVES = 30;
/** Moves the pointer from row to row, down and up again. */
const overRows = async (page: Page) => {
  const rows = await rowsInView(page);
  expect(rows.length).toBeGreaterThan(10);
  await page.mouse.move(rows[0]!.x, rows[0]!.y);
  await settled(page);
  return styled(page, async () => {
    for (let move = 1; move <= MOVES; move++) {
      const turn = move % (2 * rows.length - 2);
      const at = rows[turn < rows.length ? turn : 2 * rows.length - 2 - turn]!;
      await page.mouse.move(at.x, at.y);
      await frame(page);
    }
  });
};

/**
 * Scrolls ten steps of five rows. `came` is the number of elements that came into the page. The browser styles those for the
 * first time and does not count them, so `count` is what it styled again.
 */
const overSteps = async (page: Page) => {
  let came = 0;
  const count = await styled(page, async () => {
    came = await page.evaluate(async () => {
      const view = [...document.querySelectorAll(".k2-table-scroll, .k2-pane > .k2-scroll")].find(
        (box) => box.scrollHeight > box.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(box).overflowY),
      )!;
      let came = 0;
      const observer = new MutationObserver((changes) => {
        for (const { addedNodes } of changes)
          for (const node of addedNodes) if (node instanceof Element) came += 1 + node.querySelectorAll("*").length;
      });
      observer.observe(document.querySelector("tbody")!, { childList: true, subtree: true });
      for (let step = 1; step <= 10; step++) {
        view.scrollTop += 5 * 40;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }
      observer.disconnect();
      return came;
    });
  });
  return { count, came };
};

describe.skipIf(browserName !== "chromium")("a change in a long table styles no row that did not change", () => {
  let browser: Browser;
  let table: BuiltTable;
  beforeAll(async () => {
    browser = await launchBrowser();
    table = await buildTable(resolve(import.meta.dir, "../../../.."));
  }, launchHookMs);
  afterAll(async () => {
    await browser?.close();
  });
  /** What `count` tells in a table of 100 and of 400 rows, which all stand in the page. */
  const inBoth = async (kind: TableScene["kind"], count: (page: Page) => Promise<number>) => {
    const counts: number[] = [];
    for (const rows of [100, 400]) await withTable(browser, table, { kind, rows }, async (page) => void counts.push(await count(page)));
    console.log(`table restyle: ${kind}, ${counts.join(" and ")} elements with 100 and 400 rows`);
    return { few: counts[0]!, many: counts[1]! };
  };

  const kinds: TableScene["kind"][] = ["plain", "groups", "menu", "actions"];
  test.each(kinds)("the pointer goes over 30 rows: %s", async (kind) => {
    const { few, many } = await inBoth(kind, overRows);
    expect(many).toBeLessThanOrEqual(few);
    // the row it left and the row it entered
    expect(many / MOVES).toBeLessThan(40);
  });

  test("the '…' of a row opens its menu", async () => {
    const { few, many } = await inBoth("menu", async (page) => {
      const button = page.locator("tbody [data-row-deeds]").nth(8);
      await button.hover();
      await settled(page);
      return styled(page, async () => {
        await button.click();
        await page.getByRole("menu").waitFor();
      });
    });
    expect(many).toBeLessThanOrEqual(few);
    expect(many).toBeLessThan(60);
  });

  test("one action runs", async () => {
    const { few, many } = await inBoth("actions", async (page) => {
      const button = page.locator("tbody .k2-act").nth(16);
      await button.hover();
      await settled(page);
      return styled(page, async () => {
        await button.click();
        await page.getByText("Approving…").first().waitFor();
      });
    });
    expect(many).toBeLessThanOrEqual(few);
    expect(many).toBeLessThan(40);
  });

  test.each(kinds)("rows come and go at each step of a scroll: %s", async (kind) => {
    await withTable(browser, table, { kind, rows: 5000 }, async (page) => {
      await overSteps(page);
      await settled(page);
      const { count, came } = await overSteps(page);
      console.log(`table restyle: ${kind}, ${count} elements styled again in 10 steps, in which ${came} came`);
      expect(came).toBeGreaterThan(50);
      // a few boxes around the rows and the head of a group, never a row that stays
      expect(count).toBeLessThan(20);
    });
  });
});
