import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-behavior/virtual-table.demo";

const v2Css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// an app's own table, laid out fixed and without spacing between rows: its cells draw 44 px rows and 34 px group heads,
// 58 px rows on the phone, and cut what does not fit
const appCss = `html,body{margin:0}.vt-scroll{height:600px;overflow:auto}.vt{border-collapse:collapse;width:100%;table-layout:fixed}
.vt th,.vt td{height:44px;padding:0 8px;border-bottom:1px solid #ddd;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vt th:last-child{width:200px}.vt-group td{height:34px}@media (max-width:600px){.vt td{height:58px}.vt-group td{height:34px}}`;
const RECORDS = 10_000;
// the first view before the body knows its view (VIRTUAL_FIRST_VIEW_PX in behavior/virtual.ts)
const FIRST_VIEW_PX = 1_600;
// 600 px of view over rows of 44 px (58 on the phone): 14 rows, four on either side, a partial row, a group head and a
// focused row kept outside the window
const BOUND = 26;
let browser: Browser;
let markup: string;
let client: string;
beforeAll(async () => {
  [browser, markup, client] = await Promise.all([launchBrowser(), serverMarkup("virtual-table"), demoBundle("virtual-table")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/**
 * The page as the server drew it, then mounted; `widths` are its head cells' widths in the server's page. `place` is a
 * place stored under the demo's `restoreKey` before it mounts, as a reload finds it; the page has an origin of its own
 * for session storage.
 */
const open = async (
  width: number,
  css = appCss,
  place?: { offset: number; count: number },
  beforeMount?: (page: Page) => Promise<void>,
) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "warning" && message.text().startsWith("VirtualTableBody:")) warnings.push(message.text());
  });
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${v2Css}${css}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`;
  await page.route("http://virtual-table.test/", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://virtual-table.test/");
  if (place)
    await page.evaluate((stored) => {
      sessionStorage.setItem("k2-virtual:virtual-table-demo", JSON.stringify(stored));
      sessionStorage.setItem("k2-virtual", JSON.stringify(["virtual-table-demo"]));
    }, place);
  await settled(page);
  await beforeMount?.(page);
  const widths = await headWidths(page);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__mounted === true);
  await settled(page);
  return Object.assign(page, { warnings, widths });
};
const headWidths = (page: Page) => page.locator(".vt th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
/** The rows of the table's body in the page, spacers left out. */
const rows = (page: Page) => page.locator('[data-k2-part="VirtualTableBody"] > tr:not(.k2-virtual-gap)');
const scrollTo = async (page: Page, top: number) => {
  await page.locator(".vt-scroll").evaluate((element, offset) => {
    element.scrollTop = offset;
  }, top);
  await settled(page);
};

test("a scroll restored immediately after the table updates survives its queued row moves", async () => {
  const page = await open(1440);
  try {
    await page.locator(".vt-scroll").evaluate((scroller) => {
      window.__append(200);
      scroller.scrollTop = 1700;
    });
    await settled(page);
    expect(await offset(page)).toBe(1700);
    expect(Number(await rows(page).first().getAttribute("data-virtual-index"))).toBeGreaterThan(0);
  } finally {
    await page.close();
  }
});

test("the server draws the rows of a first view and one spacer for the rest of its page, each row with its key and without its place", () => {
  // the page: the group head before the first thousand (34 px) and 100 records (44 px). The first view holds the rows
  // that start within FIRST_VIEW_PX, and hydration draws the same (#4942: a page drew each of
  // its 100 rows before it knew its view).
  const starts = [0, ...Array.from({ length: 100 }, (_, n) => 34 + 44 * n)];
  const first = starts.filter((start) => start < FIRST_VIEW_PX).length;
  expect(first).toBeLessThan(101);
  const body = markup.slice(markup.indexOf('data-k2-part="VirtualTableBody"'));
  expect(body.slice(0, body.indexOf("</tbody>")).match(/<tr/g)?.length).toBe(first + 1);
  expect(markup).toContain(`href="#r${first - 2}"`);
  expect(markup).not.toContain(`href="#r${first - 1}"`);
  // the spacer keeps the page's whole scroll height: the estimated rows after the first view
  expect(markup).toContain(`height:${34 + 44 * 100 - starts[first]!}px`);
  // what a page keeps from the server's picture finds its row by the key; the window gives the places
  expect(body.match(/<tr data-virtual-key="/g)?.length).toBe(first);
  expect(body).toContain('<tr data-virtual-key="g0" class="vt-group">');
  expect(body).toContain('<tr data-virtual-key="r7 &quot;&amp;<$&amp;"');
  expect(markup).not.toContain("data-virtual-index");
});

test("a fresh browser render does not build two screens of rows before measuring the table", async () => {
  const page = await open(1440, appCss, undefined, async (tab) => {
    await tab.evaluate(() => {
      // The demo mounts a new table. Count rows the first measurement throws away as well as the ones left in view.
      const root = document.getElementById("root")!;
      root.replaceChildren();
      const drawn = new Set<Element>();
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.removedNodes) {
            if (node instanceof HTMLTableRowElement && node.querySelector("a")) drawn.add(node);
          }
        }
        for (const row of root.querySelectorAll(".vt tr:has(a)")) drawn.add(row);
        root.dataset.drawn = String(drawn.size);
      }).observe(root, { childList: true, subtree: true });
    });
  });
  try {
    const records = Number(await page.locator("#root").getAttribute("data-drawn"));
    // The viewport is 800 px tall, with a 34 px group head followed by 44 px records.
    expect(records).toBe(Math.ceil((800 - 34) / 44));
    expect(await page.locator(".vt-scroll").evaluate((el) => el.scrollHeight)).toBeGreaterThan(4400);
  } finally {
    await page.close();
  }
});

test("a column that the app hides on a narrow page leaves its room to the others, with spacers above and below", async () => {
  // the demo's last row spans both columns itself, so it stays out
  const page = await open(390, `${appCss}.vt :is(th,td):nth-child(2),.vt>tbody:last-child{display:none}`);
  try {
    await scrollTo(page, 2_000);
    expect(await page.locator(".k2-virtual-gap").count()).toBe(2);
    const table = await page.locator(".vt").evaluate((element) => element.getBoundingClientRect().width);
    expect(await headWidths(page)).toEqual([table, 0]);
  } finally {
    await page.close();
  }
});

for (const width of [1440, 390])
  test(`${width}: 10,000 rows keep a bounded body, a true scroll height and reach the end`, async () => {
    const page = await open(width);
    const errors = pageErrors(page);
    try {
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      await page.evaluate((to) => window.__append(to), RECORDS);
      await settled(page);
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      // every row is measured once drawn: the scroll height follows the rows as drawn, also where they are taller
      const geometry = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".vt-scroll")!;
        const row = document.querySelector<HTMLElement>('[data-virtual-key="r1"]')!;
        const head = document.querySelector<HTMLElement>('[data-virtual-key="g0"]')!;
        const more = document.querySelector<HTMLElement>(".vt > tbody:last-child")!;
        const thead = document.querySelector<HTMLElement>(".vt > thead")!;
        return {
          scrollHeight: scroller.scrollHeight,
          row: row.getBoundingClientRect().height,
          head: head.getBoundingClientRect().height,
          rest: more.getBoundingClientRect().height + thead.getBoundingClientRect().height,
        };
      });
      // the phone's rows stand taller than their estimate of 44 px
      if (width === 390) expect(geometry.row).toBeGreaterThanOrEqual(58);
      else expect(geometry.row).toBeLessThan(50);
      const expected = 10_000 * geometry.row + 10 * geometry.head + geometry.rest;
      expect(Math.abs(geometry.scrollHeight - expected) / expected).toBeLessThan(0.01);
      // the middle and the end: each window bounded, contiguous, and the last record with its place in the table
      await scrollTo(page, Math.round(geometry.scrollHeight / 2));
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      await scrollTo(page, geometry.scrollHeight);
      await page.getByRole("link", { name: "Row 9999", exact: true }).waitFor();
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      const indices = await rows(page).evaluateAll((all) => all.map((row) => Number(row.dataset.virtualIndex)));
      expect(indices.every((index, at) => at === 0 || index === indices[at - 1]! + 1)).toBe(true);
      // 10,000 records and 10 group heads after the table's head row
      expect(await page.locator('[data-virtual-key="r9999"]').getAttribute("aria-rowindex")).toBe(String(1 + 10_010));
      // the app's own row after the body stays at the end
      await page.getByRole("button", { name: "More", exact: true }).waitFor();
      expect(errors).toEqual([]);
      expect(page.warnings).toEqual([]);
    } finally {
      await page.close();
    }
  });

// Only the first view is measured when a reload comes back to its place: the rows after it stand at their estimates.
// Records from the 40th on are drawn 88 px high against an estimate of 44. At 1440 px the place lies beyond the end as
// estimated; on the phone the rows drawn at the place change the estimates of the rows above it. Either way the list
// stands at the stored offset once the rows on the way are measured, instead of at the estimated end or moved by them.
for (const width of [1440, 390])
  test(`${width}: a stored place among rows taller than their estimate is reached after a reload`, async () => {
    const page = await open(width, `${appCss}.vt tr[data-late] td{height:88px}`, { offset: 5200, count: 101 });
    const errors = pageErrors(page);
    try {
      await settled(page);
      const place = await page.locator(".vt-scroll").evaluate((element) => ({
        top: element.scrollTop,
        drawn: [...element.querySelectorAll<HTMLElement>("tr[data-virtual-key]")].some((row) => {
          const box = row.getBoundingClientRect();
          const view = element.getBoundingClientRect();
          return box.bottom > view.top && box.top < view.bottom;
        }),
      }));
      expect(place).toEqual({ top: 5200, drawn: true });
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

// A person who scrolls while the list goes to its stored place takes over: the restore is over where they are, and its
// step waiting for its frame is cancelled as the wheel turns, so it never writes the place again. Here the wheel turns
// right after the list's first step, which leaves the place still ahead.
for (const width of [1440, 390])
  test(`${width}: a person who scrolls while a stored place is restored stays where they scrolled to`, async () => {
    const page = await open(width, `${appCss}.vt tr[data-late] td{height:88px}`, { offset: 5200, count: 101 }, (page) =>
      page.evaluate(() => {
        // the frames cancelled while the wheel turns, on the body for the test to read
        const cancel = window.cancelAnimationFrame.bind(window);
        let turning = false;
        let cancelled = 0;
        window.cancelAnimationFrame = (id) => {
          if (turning) cancelled++;
          cancel(id);
        };
        // on the document: the island draws its scroller anew when it mounts
        const turn = (event: Event) => {
          const element = event.target;
          if (!(element instanceof HTMLElement) || !element.matches(".vt-scroll") || element.scrollTop < 1000) return;
          document.removeEventListener("scroll", turn, true);
          turning = true;
          element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
          turning = false;
          document.body.dataset.cancelled = String(cancelled);
          element.scrollTop = 900;
        };
        document.addEventListener("scroll", turn, true);
      }),
    );
    const errors = pageErrors(page);
    try {
      await settled(page);
      expect(await page.evaluate(() => document.body.dataset.cancelled)).toBe("1");
      // the rows in view stay in place as the rows around them are measured, which may move the offset by a part of a row
      const top = await page.locator(".vt-scroll").evaluate((element) => element.scrollTop);
      expect(Math.abs(top - 900)).toBeLessThan(44);
      expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("the keys walk the rows across the window, and a focused row stays while the view scrolls away", async () => {
  const page = await open(1440);
  const errors = pageErrors(page);
  try {
    await page.evaluate((to) => window.__append(to), RECORDS);
    await settled(page);
    await page.getByRole("link", { name: "Row 0", exact: true }).focus();
    // 25 presses go past the first window (14 rows in view, four after them): each next row is there, and the window follows the focus
    for (let press = 1; press <= 25; press++) {
      await page.keyboard.press("Tab");
      await settled(page);
    }
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Row 25");
    expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
    await page.keyboard.press("Shift+Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Row 24");
    // far away, the focused row stays in the page and keeps its focus; back near it, it is the same element
    const before = await page.evaluateHandle(() => document.activeElement);
    await scrollTo(page, 200_000);
    expect(await page.locator('[data-virtual-key="r24"]').count()).toBe(1);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Row 24");
    expect(await rows(page).count()).toBeLessThanOrEqual(BOUND);
    await scrollTo(page, 0);
    expect(await page.evaluate((element) => element === document.activeElement, before)).toBe(true);
    // forwards past the inert control after the link, to the next row's link (past its control out of the sequence)
    await page.keyboard.press("Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Row 25");
    // backwards from a row the view left: past its control out of the sequence, to the row before it, mounted first
    await scrollTo(page, 30 * 44);
    await page.getByRole("link", { name: "Row 40", exact: true }).focus();
    await scrollTo(page, 0);
    expect(await page.locator('[data-virtual-key="r39"]').count()).toBe(0);
    await page.keyboard.press("Shift+Tab");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Row 39");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("columns keep their widths from the server's page through every window, beside values far wider than them", async () => {
  const page = await open(1440);
  const errors = pageErrors(page);
  try {
    // a value far wider than its column stands in the server's page (row 50) and after it (row 5000), out of view
    expect(await headWidths(page)).toEqual(page.widths);
    await page.evaluate((to) => window.__append(to), RECORDS);
    await settled(page);
    expect(await headWidths(page)).toEqual(page.widths);
    await page.locator('[data-virtual-key="r5000"]').waitFor({ state: "detached" });
    // row 5000 stands after 5,000 rows and five group heads, as drawn
    const row = await page.locator('[data-virtual-key="r1"]').evaluate((element) => element.getBoundingClientRect().height);
    await scrollTo(page, 5000 * row + 5 * 34);
    await page.locator('[data-virtual-key="r5000"]').waitFor();
    expect(await headWidths(page)).toEqual(page.widths);
    expect(errors).toEqual([]);
    expect(page.warnings).toEqual([]);
  } finally {
    await page.close();
  }
});

/**
 * The page at an address of its own, so it has session storage: a reload left the list at `offset` after `count` rows,
 * and the app still reads them again (`loading`) when the body mounts.
 */
const openWaiting = async (offset: number, count: number) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(2000);
  const place = JSON.stringify({ offset, count });
  await page.route("https://table.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${v2Css}${appCss}</style></head><body class="k2-ui"><div id="root">${markup}</div><script>sessionStorage.setItem("k2-virtual:virtual-table-demo", ${JSON.stringify(place)});window.__loading=true;</script><script>${client.replaceAll("</script", "<\\/script")}</script></body></html>`,
    }),
  );
  await page.goto("https://table.test/");
  await page.waitForFunction(() => window.__mounted === true);
  await page.evaluate((to) => window.__append(to), 1000);
  await settled(page);
  return page;
};
const offset = (page: Page) => page.locator(".vt-scroll").evaluate((element) => element.scrollTop);
/** Waits until the scroller stands still: the same offset in three reads 100 ms apart, at most 5 s. */
const still = async (page: Page) => {
  let last = await offset(page);
  for (let same = 0, tries = 0; same < 2 && tries < 50; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const now = await offset(page);
    same = now === last ? same + 1 : 0;
    last = now;
  }
};
/** A record's row drawn now (the window may stand anywhere while a place waits), not a group's head. */
const ROW = '[data-k2-part="VirtualTableBody"] > tr[data-virtual-key^="r"]';
/** Focuses the element without scrolling to it, as a person who clicked it where it stands. */
const focusStill = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
/**
 * Focuses a row's control without scrolling to it and waits until the focus holds there: a window drawn anew while the
 * scroller moves replaces the row, and a focus given to the row it replaced stays where it was.
 */
const focusRow = (page: Page, selector: string) =>
  page.waitForFunction(
    (wanted) => {
      const element = document.querySelector<HTMLElement>(wanted);
      element?.focus({ preventScroll: true });
      return element !== null && document.activeElement === element;
    },
    selector,
    { polling: 100, timeout: 5_000 },
  );

// While the app reads the rows of a reload again, the body waits with its place: typing in a field and Space on a
// button in the scroller leave it, an arrow on a row gives it up, and the view stays where the arrow took it.
test("a place waiting for its rows stays while someone types in the scroller, and gives way to an arrow on a row", async () => {
  const page = await openWaiting(3000, 1000);
  const errors = pageErrors(page);
  try {
    await focusStill(page, "input[aria-label=Note]");
    await page.keyboard.type("a b");
    for (const key of ["Home", "End", "ArrowDown", "PageDown", "Space"]) await page.keyboard.press(key);
    // WebKit reveals the field typed into (it stands after the 1,000 rows) with a scroll of its own; the place waits
    // through it. The row's button is pressed once the scroller stands still and the focus holds on it, and the rows
    // arrive only then, so a late reveal can neither take the press nor land after them
    await still(page);
    await focusRow(page, ROW + " button");
    await page.keyboard.press("Space");
    expect(await page.locator("input[aria-label=Note]").inputValue()).toBe("a b ");
    await still(page);
    await page.evaluate(() => window.__setLoading(false));
    // the place comes back (WebKit may round it by a pixel)
    await page
      .waitForFunction(() => Math.abs((document.querySelector(".vt-scroll")?.scrollTop ?? 0) - 3000) <= 1, undefined, {
        polling: 100,
        timeout: 10_000,
      })
      .catch(async (error: unknown) => {
        throw new Error(`the place did not come back: the scroller stands at ${await offset(page)}`, { cause: error });
      });
    await page.close();

    const again = await openWaiting(3000, 1000);
    const failures = pageErrors(again);
    await focusRow(again, ROW + " a");
    const focused = await again.evaluate(() => document.activeElement?.textContent);
    await again.keyboard.press("ArrowDown");
    await settled(again);
    await again.evaluate(() => window.__setLoading(false));
    await settled(again);
    expect(Math.abs((await offset(again)) - 3000)).toBeGreaterThan(1000);
    expect(await again.evaluate(() => document.activeElement?.textContent)).toBe(focused);
    expect(failures).toEqual([]);
    await again.close();
    expect(errors).toEqual([]);
  } finally {
    if (!page.isClosed()) await page.close();
  }
});

test("a table that sizes its columns by their content or spaces its rows is warned about while developing", async () => {
  const page = await open(1440, `${appCss}.vt{table-layout:auto;border-collapse:separate;border-spacing:0 2px}`);
  try {
    expect(page.warnings).toEqual([
      "VirtualTableBody: its table needs `table-layout: fixed`, so the columns keep their widths as rows come and go.",
      "VirtualTableBody: its table needs no vertical `border-spacing`; the rows' heights are measured without it.",
    ]);
  } finally {
    await page.close();
  }
});
