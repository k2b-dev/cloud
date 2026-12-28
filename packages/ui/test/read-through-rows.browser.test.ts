import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, readThroughRows } from "../test/browser";

const ROWS = 60;
const HEIGHT = 30;
const NOTES = Array.from({ length: ROWS }, (_, at) => `Note ${at + 1}`);

type Table = {
  /** `late`: on a timer long after the scroll. `frame`: in a frame that its scroll listener asks for, as `Table` does. */
  draws?: "late" | "frame";
  /** Every frame the page asks for comes this many ms late, as on a busy engine. */
  slow?: number;
  /** Rows drawn before and after the ones in view. */
  overscan?: number;
  /** A row that left the view above takes this height at the next draw, so everything below it moves up meanwhile. */
  passed?: number;
  /** The number of a note that no place names: an empty row stands where it belongs, so no spacer shows either. */
  leftOut?: number;
  /** The table's `aria-rowcount`; `null` for none. */
  count?: number | null;
  /** Whether its rows say their place with `aria-rowindex`. */
  named?: boolean;
};

/** A table that draws only the rows in and near its view. */
const table = ({
  draws = "frame",
  slow = 0,
  overscan = 0,
  passed = HEIGHT,
  leftOut = 0,
  count = ROWS + 1,
  named = true,
}: Table) => `<style>.view{height:240px;overflow:auto}
table{border-collapse:collapse;width:100%}thead{position:sticky;top:0}
tr{height:var(--h,${HEIGHT}px)}td,th{padding:0;background:white;line-height:5px;font-size:5px}</style>
<div class="view"><table ${count === null ? "" : `aria-rowcount="${count}"`}><thead><tr><th>Row</th></tr></thead><tbody></tbody></table></div>
<script>
  if (${slow}) {
    const frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (done) => setTimeout(() => frame(done), ${slow});
  }
  const view = document.querySelector(".view");
  const heights = Array(${ROWS}).fill(${HEIGHT});
  const sum = (from, to) => heights.slice(from, to).reduce((all, height) => all + height, 0);
  const gap = (height) => '<tr class="k2-virtual-gap" aria-hidden="true" style="--h:' + height + 'px"><td></td></tr>';
  let above = 0;
  const draw = () => {
    for (let at = 0; at < above; at++) heights[at] = ${passed};
    let inView = 0;
    while (inView < ${ROWS} - 1 && sum(0, inView + 1) <= view.scrollTop) inView++;
    above = inView;
    let end = inView;
    while (end < ${ROWS} && sum(0, end) < view.scrollTop + view.clientHeight) end++;
    const first = Math.max(0, inView - ${overscan});
    const last = Math.min(${ROWS}, end + ${overscan});
    let rows = gap(sum(0, first));
    for (let at = first; at < last; at++) {
      const place = !${named} || at + 1 === ${leftOut} ? "" : ' aria-rowindex="' + (at + 2) + '"';
      rows += "<tr" + place + ' style="--h:' + heights[at] + 'px"><td>Note ' + (at + 1) + "</td></tr>";
    }
    view.querySelector("tbody").innerHTML = rows + gap(sum(last, ${ROWS}));
  };
  view.addEventListener("scroll", () => ${draws === "late" ? "setTimeout(draw, 200)" : "requestAnimationFrame(draw)"});
  draw();
</script>`;

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (options: Table, run: (view: Locator, tab: Page) => Promise<void>) => {
  const tab = await browser.newPage();
  try {
    await tab.setContent(table(options));
    await run(tab.locator(".view"), tab);
  } finally {
    await tab.close();
  }
};

/** The drawn rows, found first and read two frames later, as the two round trips of `allInnerTexts` can be. */
const readLater = (view: Locator) =>
  view.evaluate(async (view) => {
    const rows = [...view.querySelectorAll<HTMLElement>("tbody tr[aria-rowindex]")];
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return rows.map((row) => ({ text: row.textContent ?? "", drawn: row.isConnected }));
  });

test(`${browserName}: reading through a table waits for the rows of each place, up to the last one`, async () => {
  await open({ draws: "late" }, async (view) => {
    await view.evaluate((element) => {
      element.scrollTop = 90;
    });
    const found = new Set<string>();
    await readThroughRows(view, async () => {
      for (const text of await view.locator("tbody tr[aria-rowindex]").allTextContents()) found.add(text);
    });
    expect([...found]).toEqual(NOTES);
    expect(await view.evaluate((element) => element.scrollTop)).toBe(90);
  });
}, 30_000);

test(`${browserName}: reading through a table reads a place only once its window stands`, async () => {
  // so many rows beside the view that no spacer shows right after a short scroll
  await open({ overscan: 8, slow: 100 }, async (view) => {
    const found = new Set<string>();
    const removed: string[] = [];
    await readThroughRows(view, async () => {
      for (const row of await readLater(view)) {
        found.add(row.text);
        if (!row.drawn) removed.push(row.text);
      }
    });
    expect(removed).toEqual([]);
    expect([...found]).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table misses no row when the heights change while it scrolls`, async () => {
  await open({ passed: 6 }, async (view) => {
    const found = new Set<string>();
    await readThroughRows(view, async () => {
      for (const text of await view.locator("tbody tr[aria-rowindex]").allTextContents()) found.add(text);
    });
    expect([...found]).toEqual(NOTES);
  });
}, 30_000);

/** Why the reading failed; caught by hand, since `expect().rejects` holds up every message of Playwright for seconds. */
const failure = (reading: Promise<void>) =>
  reading.then(
    () => "no failure",
    (error: Error) => error.message,
  );

test(`${browserName}: reading through a table names a row that the table never draws`, async () => {
  await open({ leftOut: 31 }, async (view) => {
    expect(await failure(readThroughRows(view, async () => {}))).toBe("readThroughRows: row 32 of the table was not seen");
  });
}, 30_000);

test(`${browserName}: reading through a table counts no row that is gone before it is read`, async () => {
  await open({ overscan: 3 }, async (view) => {
    const reading = readThroughRows(view, () => view.evaluate((view) => view.querySelector('tr[aria-rowindex="32"]')?.remove()));
    expect(await failure(reading)).toBe("readThroughRows: row 32 of the table was not seen");
  });
}, 30_000);

test(`${browserName}: reading through a table reads a place again when its rows go and come back during a read`, async () => {
  for (const call of [1, 4]) {
    await open({ overscan: 3 }, async (view) => {
      const found = new Set<string>();
      let calls = 0;
      await readThroughRows(view, async () => {
        // all rows go out, and come back 50 ms later at the same offset: this read gets none of them
        if (++calls === call)
          await view.evaluate((view) => {
            const top = view.scrollTop;
            const body = view.querySelector("tbody")!;
            const rows = [...body.children];
            body.replaceChildren();
            setTimeout(() => {
              body.replaceChildren(...rows);
              view.scrollTop = top;
            }, 50);
          });
        for (const text of await view.locator("tbody tr[aria-rowindex]").allTextContents()) found.add(text);
      });
      expect([...found].sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))).toEqual(NOTES);
    });
  }
}, 30_000);

test(`${browserName}: reading through a table fails on a row beyond its count`, async () => {
  for (const overscan of [0, 3]) {
    await open({ overscan, count: 41 }, async (view) => {
      expect(await failure(readThroughRows(view, async () => {}))).toBe(
        "readThroughRows: row 42 of the table lies beyond its aria-rowcount of 41",
      );
    });
  }
}, 30_000);

test(`${browserName}: reading through a table fails when its count names rows it does not have`, async () => {
  await open({ overscan: 3, count: 71 }, async (view) => {
    expect(await failure(readThroughRows(view, async () => {}))).toBe("readThroughRows: row 62 of the table was not seen");
  });
}, 30_000);

test(`${browserName}: reading through a table without a count ends at its end`, async () => {
  for (const count of [-1, null]) {
    await open({ overscan: 3, count }, async (view) => {
      const found = new Set<string>();
      await readThroughRows(view, async () => {
        for (const text of await view.locator("tbody tr[aria-rowindex]").allTextContents()) found.add(text);
      });
      expect([...found]).toEqual(NOTES);
    });
  }
}, 30_000);

test(`${browserName}: reading through a table ends with a message when no window comes or no row says its place`, async () => {
  await open({ named: false }, async (view) => {
    expect(await failure(readThroughRows(view, async () => {}))).toBe("readThroughRows: the table's rows have no aria-rowindex");
  });
  await open({}, async (view, tab) => {
    tab.setDefaultTimeout(1000);
    await tab.evaluate(() => {
      window.requestAnimationFrame = () => 0;
    });
    expect(await failure(readThroughRows(view, async () => {}))).toContain("of the table was not seen: no window stood");
  });
}, 30_000);
