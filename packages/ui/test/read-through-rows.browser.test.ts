import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, readThroughRows } from "../test/browser";

const ROWS = 60;
const HEIGHT = 30;
const NOTES = Array.from({ length: ROWS }, (_, at) => `Note ${at + 1}`);

type Table = {
  /** `late`: on a timer long after the scroll. `frame`: in a frame that its scroll listener asks for, as `Table` does. */
  draws?: "late" | "frame";
  /**
   * After the first scroll away from the start, the table goes back to it in each of this many frames, as a list does
   * that still settles on the place it was last seen at.
   */
  back?: number;
  /** After going back, the table draws nothing but a spacer until it is scrolled away from the start again. */
  blank?: boolean;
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
  back = 0,
  blank = false,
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
  let blank = false;
  const draw = () => {
    if (blank) {
      view.querySelector("tbody").innerHTML = gap(sum(0, ${ROWS}));
      return;
    }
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
  view.addEventListener("scroll", () => {
    if (view.scrollTop) blank = false;
    ${draws === "late" ? "setTimeout(draw, 200)" : "requestAnimationFrame(draw)"};
  });
  draw();
  let back = ${back};
  const goBack = () => {
    view.scrollTop = 0;
    if (--back > 0) requestAnimationFrame(goBack);
    else blank = ${blank};
  };
  const leave = () => {
    if (!view.scrollTop) return;
    view.removeEventListener("scroll", leave);
    requestAnimationFrame(goBack);
  };
  if (back) view.addEventListener("scroll", leave);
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

/** What the reading makes of the table's rows: the words of each, in their order. */
const notes = async (view: Locator) => [...(await readThroughRows(view, (row) => row.textContent)).values()];

/** Why the reading failed; caught by hand, since `expect().rejects` holds up every message of Playwright for seconds. */
const failure = (reading: Promise<unknown>) =>
  reading.then(
    () => "no failure",
    (error: Error) => error.message,
  );

/**
 * Changes what a script's scroll of the view does. `refused`: every offset is taken back at once. Else the view takes it,
 * and after the second one away from the start the page brings no more frames.
 */
const onScrollTo = (view: Locator, refused: boolean) =>
  view.evaluate((view, refused) => {
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    let away = 0;
    Object.defineProperty(view, "scrollTop", {
      get: () => scrollTop.get!.call(view),
      set: (top: number) => {
        scrollTop.set!.call(view, refused ? 0 : top);
        if (!refused && top && ++away === 2) window.requestAnimationFrame = () => 0;
      },
    });
  }, refused);

/** Lets the page draw some frames, in which a reading that could go on would do so. */
const frames = (view: Locator) =>
  view.evaluate(async () => {
    for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
  });

declare global {
  interface Window {
    /** Puts the rows that `takeOut` took out back. */
    putBack?: () => void;
  }
}

/** Takes the rows that match out of the table until `window.putBack()`, which scrolls back to the same offset. */
const takeOut = (view: Locator, selector: string) =>
  view.evaluate((view, selector) => {
    const top = view.scrollTop;
    const body = view.querySelector("tbody")!;
    const rows = [...body.children];
    for (const row of body.querySelectorAll(selector)) row.remove();
    window.putBack = () => {
      body.replaceChildren(...rows);
      view.scrollTop = top;
    };
  }, selector);

test(`${browserName}: reading through a table waits for the rows of each place, up to the last one`, async () => {
  await open({ draws: "late" }, async (view) => {
    await view.evaluate((element) => {
      element.scrollTop = 90;
    });
    expect(await notes(view)).toEqual(NOTES);
    expect(await view.evaluate((element) => element.scrollTop)).toBe(90);
  });
}, 30_000);

test(`${browserName}: reading through a table waits for the frame the table draws a place in, however late`, async () => {
  // so many rows beside the view that no spacer shows right after a short scroll
  await open({ overscan: 8, slow: 100 }, async (view) => {
    expect(await notes(view)).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table misses no row when the heights change while it scrolls`, async () => {
  await open({ passed: 6 }, async (view) => {
    expect(await notes(view)).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table waits for rows that are out before it looks`, async () => {
  for (const [selector, count] of [
    ["tr[aria-rowindex]", ROWS + 1],
    ["tr", ROWS + 1],
    ["tr", -1],
    ['tr[aria-rowindex="2"]', ROWS + 1],
  ] as const) {
    await open({ overscan: 3, count }, async (view) => {
      await takeOut(view, selector);
      const reading = notes(view);
      await frames(view);
      await view.evaluate(() => window.putBack!());
      expect({ selector, count, found: await reading }).toEqual({ selector, count, found: NOTES });
    });
  }
}, 30_000);

test(`${browserName}: reading through a table waits for rows that go out between two places`, async () => {
  await open({ overscan: 3 }, async (view, tab) => {
    // reading the last row of the first window takes all rows out right after that step
    const reading = readThroughRows(view, (row) => {
      if (row.getAttribute("aria-rowindex") === "12" && !window.putBack) {
        const body = row.parentElement!;
        window.putBack = () => {};
        queueMicrotask(() => {
          const rows = [...body.children];
          window.putBack = () => body.replaceChildren(...rows);
          body.replaceChildren();
        });
      }
      return row.textContent;
    });
    await tab.waitForFunction(() => document.querySelector("tbody")!.childElementCount === 0);
    await frames(view);
    await view.evaluate(() => window.putBack!());
    expect([...(await reading).values()]).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table that goes back to its start for some frames reads every row`, async () => {
  await open({ back: 30 }, async (view) => {
    expect(await notes(view)).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table sends it on again when it went back to a spacer`, async () => {
  await open({ back: 1, blank: true }, async (view) => {
    expect(await notes(view)).toEqual(NOTES);
  });
}, 30_000);

test(`${browserName}: reading through a table that always goes back fails after the page's time limit`, async () => {
  await open({}, async (view, tab) => {
    tab.setDefaultTimeout(1000);
    await onScrollTo(view, true);
    const error = await notes(view).then(
      () => new Error("no failure"),
      (error: Error) => error,
    );
    expect(error.message).toMatch(
      /^readThroughRows: row \d+ of the table was not seen: it was sent to offset [1-9]\d* and stands at offset 0$/,
    );
    // the page's time limit ended the wait, no other one
    expect(String(error.cause)).toContain("Timeout 1000ms exceeded");
  });
}, 30_000);

test(`${browserName}: reading through a table that stays after a return says so, when no frame follows`, async () => {
  await open({ back: 1 }, async (view, tab) => {
    tab.setDefaultTimeout(1000);
    // the table goes back once, takes the second scroll to the same place and stays, and no frame comes after it
    await onScrollTo(view, false);
    expect(await failure(notes(view))).toMatch(
      /^readThroughRows: row \d+ of the table was not seen: it was sent to offset ([1-9]\d*) and stands at offset \1$/,
    );
  });
}, 30_000);

test(`${browserName}: reading through a table names a row that the rows in view leave out`, async () => {
  await open({ leftOut: 31 }, async (view) => {
    expect(await failure(notes(view))).toBe("readThroughRows: row 32 of the table was not seen");
  });
}, 30_000);

// Each page waits its whole second in vain, so each is a test with a time limit of its own (#7158).
for (const count of [ROWS + 1, -1, null]) {
  test(`${browserName}: reading through a table names the row it waited for in vain, with a count of ${count}`, async () => {
    await open({ overscan: 3, count }, async (view, tab) => {
      tab.setDefaultTimeout(1000);
      await takeOut(view, "tr");
      expect(await failure(notes(view))).toStartWith("readThroughRows: row 2 of the table was not seen");
    });
  }, 30_000);
}

test(`${browserName}: reading through a table names the row it waited for in vain, with a count of rows it does not have`, async () => {
  await open({ overscan: 3, count: 71 }, async (view, tab) => {
    tab.setDefaultTimeout(1000);
    expect(await failure(notes(view))).toStartWith("readThroughRows: row 62 of the table was not seen");
  });
}, 30_000);

test(`${browserName}: reading through a table names the row it waited for in vain, on a page that brings no frame`, async () => {
  await open({}, async (view, tab) => {
    tab.setDefaultTimeout(1000);
    await tab.evaluate(() => {
      window.requestAnimationFrame = () => 0;
    });
    expect(await failure(notes(view))).toContain("of the table was not seen");
  });
}, 30_000);

test(`${browserName}: reading through a table fails on a row beyond its count and on rows without a number`, async () => {
  for (const overscan of [0, 3]) {
    await open({ overscan, count: 41 }, async (view) => {
      expect(await failure(notes(view))).toBe("readThroughRows: row 42 of the table lies beyond its aria-rowcount of 41");
    });
  }
  await open({ named: false }, async (view) => {
    expect(await failure(notes(view))).toBe("readThroughRows: the table's rows have no aria-rowindex");
  });
}, 30_000);

test(`${browserName}: reading through a table without a count ends at its end`, async () => {
  for (const count of [-1, null]) {
    await open({ overscan: 3, count }, async (view) => {
      expect(await notes(view)).toEqual(NOTES);
    });
  }
}, 30_000);

test(`${browserName}: reading through a table that names no rows by its count gives none`, async () => {
  await open({ count: 1 }, async (view) => {
    await takeOut(view, "tr");
    expect(await notes(view)).toEqual([]);
  });
}, 30_000);
