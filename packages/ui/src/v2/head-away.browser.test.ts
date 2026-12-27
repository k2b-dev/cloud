import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-shrinks.client";
import type { Shrinks } from "../../test/v2-head-shrinks.fixture";

// A record's head over a large table on the phone (pane-head-away.ts; a consuming app's mockup, 06.12.): the head, its
// tabs and the filter bar scroll away with the rows, pixel for pixel, and come back with them; the rows then have the
// whole pane. The server's page and the live page draw the same first frame, and nothing else moves. A drag on the head
// lands on the rows' scroller, what a person presses stays the head's, and the focus that comes to a part that went
// up brings it back. With the phone's list (the column scrolls) and with the table itself (it scrolls), windowed and
// large alike; with less motion too, as the head goes no further than the finger.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";

let browser: Browser;
let client: string;
let render: (props: Shrinks) => { html: string; script: string };
beforeAll(async () => {
  const serverFile = resolve(mkdtempSync(resolve(tmpdir(), "k2-head-away-")), "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-head-shrinks.server.tsx", "ssr"));
  const [server, bundled, launched] = await Promise.all([
    import(serverFile) as Promise<{ render: typeof render }>,
    bundleV2Entry("v2-head-shrinks.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [render, client, browser] = [server.render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Place = { pane: number; head: number; tabs: number; status: number; row: number; away: string | null };

/** Where the pane, the head, its tabs, the filter bar's foot and the 9th row (in the list or the table) stand. */
const place = (page: Page): Promise<Place> =>
  page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".k2-pane")!;
    const box = (selector: string) => pane.querySelector(selector)!.getBoundingClientRect();
    const row = [...pane.querySelectorAll(".k2-table-phone .k2-row, .k2-table tbody tr")].find(
      (element) => element.getBoundingClientRect().height > 0 && element.textContent?.includes("Posten 9 ·"),
    );
    return {
      pane: pane.getBoundingClientRect().top,
      head: box(':scope > [data-slot="head"] > .k2-ohead').top,
      tabs: box(".k2-ohead-tabs").top,
      // the slots are no boxes: what they hold is
      status: pane.querySelector(':scope > [data-slot="status"] > .k2-fbar')?.getBoundingClientRect().bottom ?? Number.NaN,
      row: row ? row.getBoundingClientRect().top : Number.NaN,
      away: pane.getAttribute("data-head-away"),
    };
  });

/** The rows' scroller: the table where it shows and scrolls, else the column with the phone's list. */
const scroller = `(() => {
  const table = document.querySelector(".k2-scroll > .k2-table-scroll");
  const style = table && getComputedStyle(table);
  return style && style.display !== "none" && /^(auto|scroll)$/.test(style.overflowY) ? table : document.querySelector(".k2-pane > .k2-scroll");
})()`;

const scrollTo = async (page: Page, top: number) => {
  await page.evaluate(`${scroller}.scrollTop = ${top}`);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

/** Two frames, then the page settled. */
const frames = async (page: Page) => {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await settled(page);
};

type Open = Shrinks & { motion?: "reduce" | "no-preference"; width?: number };
/** The server's page at 390 px (or `width`), then hydrated; `run` gets where the server's page stood. */
const withPage = async ({ motion = "no-preference", width = 390, ...props }: Open, run: (page: Page, server: Place) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: motion, hasTouch: true });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  const { html, script } = render(props);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    await settled(page);
    const server = await place(page);
    await page.evaluate((props) => {
      window.__headShrinks = props;
    }, props);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    // the phone's page gives its head away, a wide one lets it shrink, a sheet keeps it
    const mark = props.sheet ? undefined : width < 1024 ? "data-head-away" : "data-head-shrinks";
    if (mark) await page.waitForFunction((mark) => document.querySelector(`.k2-pane[${mark}]`) !== null, mark);
    await frames(page);
    const overhang = await page
      .locator(".k2-ohead-tabs .k2-tab[aria-current]")
      .evaluateAll((tabs) =>
        tabs.map((tab) => tab.getBoundingClientRect().bottom - tab.closest(".k2-ohead")!.getBoundingClientRect().bottom),
      );
    for (const pixels of overhang) expect(pixels).toBeLessThanOrEqual(0.5);
    await run(page, server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const table of ["virtual", "grid"] as const)
  for (const phone of [true, false])
    for (const motion of phone ? (["no-preference", "reduce"] as const) : (["no-preference"] as const)) {
      const name = `${table}, ${phone ? "the phone's list" : "the table itself"}${motion === "reduce" ? ", less motion" : ""}`;
      test(`${name}: the head scrolls away with the rows, pixel for pixel, and comes back`, async () => {
        await withPage({ table, phone, motion }, async (page, server) => {
          // the first frame: the live page stands where the server's page stood
          const start = await place(page);
          expect({ ...start, away: null }).toEqual({ ...server, away: null });
          expect(start.away).toBe(phone ? "column" : "table");
          const stack = Math.round(start.status - start.pane);
          for (const by of [1, 40, Math.round(stack / 2), stack - 1, stack]) {
            await scrollTo(page, by);
            const now = await place(page);
            expect({ by, head: now.head, tabs: now.tabs, status: now.status, row: now.row }).toEqual({
              by,
              head: start.head - by,
              tabs: start.tabs - by,
              status: start.status - by,
              row: start.row - by,
            });
          }
          // gone: the filter bar's foot stands on the pane's top; the table's column head sticks there, and rows fill the
          // pane under it (a windowed table whose rows wrap places the rows it draws anew by its estimate: not this
          // module's, so its 9th row is not compared there)
          await scrollTo(page, stack + 300);
          const gone = await place(page);
          expect(gone.status).toBe(start.pane);
          if (table === "grid" || phone) expect(gone.row).toBe(start.row - stack - 300);
          const top = await page.evaluate((y) => {
            const th = document.querySelector(".k2-table th")!.getBoundingClientRect();
            const under = th.height > 0 ? th.bottom : y;
            return {
              th: th.height > 0 ? th.top : y,
              row: document.elementFromPoint(200, under + 2)?.closest(".k2-table-phone .k2-row, .k2-table tbody tr") != null,
            };
          }, start.pane);
          expect(top).toEqual({ th: start.pane, row: true });
          // back at the top: the page as it started
          await scrollTo(page, 0);
          expect(await place(page)).toEqual(start);
        });
      }, 30_000);
    }

for (const phone of [true, false])
  test(`${phone ? "the phone's list" : "the table itself"}: a drag on the head lands on the rows' scroller; its deeds and links stay the head's`, async () => {
    await withPage({ table: "virtual", phone }, async (page) => {
      const hits = (await page.evaluate(`(() => {
        const rows = ${scroller};
        const at = (element) => {
          const box = element.getBoundingClientRect();
          return document.elementFromPoint(box.left + 4, box.top + box.height / 2);
        };
        const head = document.querySelector(".k2-ohead");
        const deed = [...head.querySelectorAll("button")].find((button) => button.textContent.includes("Darf weg"));
        const link = head.querySelector(".k2-ohead-facts a");
        const tab = head.querySelector(".k2-ohead-tabs a");
        return {
          label: rows.contains(at(head.querySelector(".k2-ohead-facts dt"))),
          deed: deed.contains(at(deed)),
          link: link.contains(at(link)),
          tab: tab.contains(at(tab)),
        };
      })()`)) as Record<string, boolean>;
      expect(hits).toEqual({ label: true, deed: true, link: true, tab: true });
      // and so it goes: a wheel and (where the engine can send one) a finger on the head's label move the rows
      const label = await page.locator(".k2-ohead-facts dt").first().boundingBox();
      if (!label) throw new Error("no label");
      const [x, y] = [label.x + 4, label.y + label.height / 2];
      const moved = async () => {
        await frames(page);
        const by = (await page.evaluate(`${scroller}.scrollTop`)) as number;
        await scrollTo(page, 0);
        return by > 0;
      };
      await page.mouse.move(x, y);
      await page.mouse.wheel(0, 120);
      expect(await moved()).toBe(true);
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        // The finger leaves while it moves, so the rows roll on: `scrollend` says when they stand, and only then are
        // they set back. Set back while they still roll, they roll on and take the head along.
        // (inside a function: a promise as the expression's value would be awaited here, before the finger moved)
        await page.evaluate(`(() => {
          const rows = ${scroller};
          window.rowsStand = new Promise((done) => rows.addEventListener("scrollend", () => rows.scrollTop > 0 && done()));
        })()`);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let step = 1; step <= 10; step++)
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - step * 15 }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.evaluate("window.rowsStand");
        expect(await moved()).toBe(true);
      }
      // a tap on the fact's link follows it
      await page.locator(".k2-ohead-facts a").tap();
      await page.waitForFunction(() => location.hash === "#vertrag");
    });
  }, 30_000);

test("the way back goes with the head, and a group's head sticks under the column head", async () => {
  await withPage({ table: "virtual", back: true, group: true }, async (page) => {
    const back = () => page.evaluate(() => document.querySelector(".k2-pane-back")!.getBoundingClientRect().top);
    const start = await place(page);
    const from = await back();
    expect(from).toBe(start.pane);
    await scrollTo(page, 40);
    expect(await back()).toBe(from - 40);
    const stack = Math.round(start.status - start.pane);
    await scrollTo(page, stack + 300);
    const stuck = await page.evaluate(() => {
      const th = document.querySelector(".k2-table th")!.getBoundingClientRect();
      const group = [...document.querySelectorAll(".k2-table tr[data-group] > td")]
        .map((td) => td.getBoundingClientRect())
        .find((box) => box.height > 0 && box.bottom > th.bottom);
      return { th: th.top, under: group ? group.top - th.bottom : Number.NaN };
    });
    expect(stuck).toEqual({ th: start.pane, under: 0 });
  });
}, 30_000);

for (const table of ["grid", "virtual"] as const) {
  for (const width of [860, 1440]) {
    test(`${table} at ${width}: the record, all column titles and the stuck group meet on both scroll paths`, async () => {
      await withPage({ table, width, group: true, back: true }, async (page) => {
        for (const top of [0, 17, 697, 5250, 697, 0]) {
          await scrollTo(page, top);
          const result = await page.evaluate(() => {
            const edge = document.querySelector(".k2-pane > [data-slot='status'] > .k2-fbar")!.getBoundingClientRect().bottom;
            const head = document.querySelector(".k2-table thead")!;
            const box = head.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + 40, box.bottom + 5)?.closest("tr[data-group] > td");
            return {
              background: box.top - edge,
              cells: [...head.querySelectorAll("th")].map((cell) => cell.getBoundingClientRect().top - edge),
              group: hit && hit.getBoundingClientRect().top - box.bottom,
            };
          });
          expect({ top, ...result }).toEqual({ top, background: 0, cells: [0, 0, 0], group: 0 });
        }
      });
    }, 30_000);
  }
}

test("a phone's sheet keeps its head with its grip", async () => {
  await withPage({ table: "virtual", phone: true, sheet: true }, async (page) => {
    await frames(page);
    expect(await page.evaluate(() => document.querySelector(".k2-pane")!.hasAttribute("data-head-away"))).toBe(false);
  });
}, 30_000);

test("a status that comes after the head was measured goes away with it", async () => {
  await withPage({ table: "virtual", late: true }, async (page) => {
    await page.evaluate(() => window.__headShrinksStatus?.(true));
    await frames(page);
    await frames(page);
    const start = await place(page);
    await scrollTo(page, Math.round(start.status - start.pane) + 300);
    const gone = await place(page);
    expect(gone.status).toBe(start.pane);
    expect(await page.evaluate(() => document.querySelector(".k2-table th")!.getBoundingClientRect().top)).toBe(start.pane);
  });
}, 30_000);

// past the phone's width each module takes back what it set before the other measures: the page measured after a turn
// is the one a fresh page of that width measures
for (const [from, to] of [
  [390, 1440],
  [1440, 390],
] as const)
  test(`scrolled at ${from} px, then ${to} px: the head is measured as a fresh page measures it`, async () => {
    const read = (page: Page) =>
      page.evaluate(() => {
        const style = document.querySelector<HTMLElement>(".k2-pane")!.style;
        return ["--k2-shrink-stack", "--k2-shrink-full", "--k2-away-stack"].map((name) => style.getPropertyValue(name));
      });
    let fresh: string[] = [];
    await withPage({ table: "virtual", width: to }, async (page) => {
      fresh = await read(page);
    });
    await withPage({ table: "virtual", width: from }, async (page) => {
      await scrollTo(page, 100);
      await page.setViewportSize({ width: to, height: 800 });
      await frames(page);
      await frames(page);
      expect(await read(page)).toEqual(fresh);
    });
  }, 30_000);

test("the focus that comes to a deed that went up brings it back into sight", async () => {
  await withPage({ table: "virtual", phone: true }, async (page) => {
    const start = await place(page);
    const stack = Math.round(start.status - start.pane);
    await scrollTo(page, stack + 300);
    await page.getByRole("button", { name: "Darf weg (214)" }).focus();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await settled(page);
    const seen = await page.evaluate(() => {
      const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
      const deed = document.activeElement!.getBoundingClientRect();
      return deed.top >= pane.top && deed.bottom <= pane.bottom;
    });
    expect(seen).toBe(true);
  });
}, 30_000);
