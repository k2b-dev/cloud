import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-virtual-row-width.client";

// Rows that take two lines in a narrow page take one in a wide one. The page is shorter then, and near its end the browser
// pulls the offset up before a windowed list knows the new heights (#6808). Each kind of list keeps its rows in place, or
// stands at its end when it became too short for that.

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-virtual-row-width.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Kind = { kind: string; narrow: number; wide: number; page?: boolean; two?: boolean };
type Seen = { at: number; end: number; rows: Record<string, number> };

const open = async ({ kind, wide, page: document, two }: Kind, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: wide, height: 700 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    const frame = document ? "" : "html,body{height:100%}#root{position:fixed;inset:0;display:flex}";
    await page.route("http://width.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><style>${css}</style><style>html,body{margin:0}${frame}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`http://width.test/?kind=${kind}${document ? "&page" : ""}${two ? "&two" : ""}`);
    await page.addScriptTag({ content: client });
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The box that scrolls the list, with its offset set first when a place is given, and the rows that are whole in view. */
const look = async (page: Page, to?: { end: number } | { start: number }): Promise<Seen> => {
  const read = (to?: { end: number } | { start: number }): Seen => {
    const names = [...document.querySelectorAll("#root *")].filter(
      (element) => element.children.length === 0 && /^Entry \d+/.test(element.textContent ?? "") && element.getClientRects().length > 0,
    );
    let view = names[0]?.parentElement ?? null;
    while (view && !(/^(auto|scroll)$/.test(getComputedStyle(view).overflowY) && view.scrollHeight > view.clientHeight + 1))
      view = view.parentElement;
    const box = view ?? document.documentElement;
    if (to) box.scrollTop = "end" in to ? box.scrollHeight - box.clientHeight - to.end : to.start;
    const top = view ? view.getBoundingClientRect().top : 0;
    const rows: Seen["rows"] = {};
    for (const name of names) {
      const row = name.closest("tr, [data-virtual-index], .k2-row")!.getBoundingClientRect();
      // free of the headings that stay at the top
      if (row.top >= top + 90 && row.bottom <= top + box.clientHeight) rows[name.textContent!.match(/^Entry \d+/)![0]] = row.top;
    }
    return { at: box.scrollTop, end: box.scrollHeight - box.clientHeight - box.scrollTop, rows };
  };
  if (to) {
    await page.evaluate(read, to);
    await settled(page);
  }
  return page.evaluate(read, undefined);
};
const resize = async (page: Page, width: number, height = 700) => {
  await page.setViewportSize({ width, height });
  await settled(page);
};
/** How far the rows that are in view both times moved, all alike; `undefined` when none is left. */
const shift = (before: Seen, after: Seen) => {
  const both = Object.keys(before.rows).filter((name) => name in after.rows);
  const by = both.map((name) => after.rows[name]! - before.rows[name]!).sort((a, b) => Math.abs(b) - Math.abs(a));
  return by[0];
};
const near = (distance: number | undefined) => distance !== undefined && Math.abs(distance) <= 1;
const brief = ({ at, end, rows }: Seen) => `${Math.round(at)} (${Math.round(end)} to the end, ${Object.keys(rows)[0]})`;

const kinds: Kind[] = [
  { kind: "table", narrow: 1040, wide: 1500 },
  { kind: "table", narrow: 1040, wide: 1500, page: true },
  { kind: "table-groups", narrow: 1040, wide: 1500 },
  { kind: "table-backwards", narrow: 1040, wide: 1500 },
  { kind: "tree", narrow: 1040, wide: 1500 },
  { kind: "tree", narrow: 1040, wide: 1500, page: true },
  { kind: "phone", narrow: 320, wide: 470 },
  { kind: "phone", narrow: 320, wide: 470, page: true },
  { kind: "phone-groups", narrow: 320, wide: 470 },
  { kind: "list", narrow: 1040, wide: 1500 },
  { kind: "list", narrow: 1040, wide: 1500, page: true },
  { kind: "list-groups", narrow: 1040, wide: 1500 },
  { kind: "list-backwards", narrow: 1040, wide: 1500 },
  { kind: "body", narrow: 1040, wide: 1500 },
  { kind: "body", narrow: 1040, wide: 1500, page: true },
];

for (const scene of kinds) {
  const name = `${scene.kind}${scene.page ? " in a page that scrolls" : ""}`;
  test(`${name}: narrower and wider again, its rows stand where they stood, also when words above it wrap`, async () => {
    const moved: string[] = [];
    const rounds = async (page: Page, more: number | undefined) => {
      if (more !== undefined) await page.evaluate((more) => window.__width.above(44, more), more);
      for (const place of [...[0, 10, 20, 40, 60, 200].map((end) => ({ end })), { start: 2000 }, { start: 0 }]) {
        const before = await look(page, place);
        await resize(page, scene.narrow);
        const between = await look(page);
        await resize(page, scene.wide);
        const after = await look(page);
        const by = shift(before, after);
        const note = `${more} ${JSON.stringify(place)}: by ${by}, ${[before, between, after].map(brief).join(" -> ")}`;
        // two changes of the width, and the browser rounds the offset to a whole pixel in each
        if (by === undefined || Math.abs(by) > 2) moved.push(note);
      }
    };
    // nothing above the list, then a box that is 0, 20 or 60 px higher in the narrow page; a page for each, side by side,
    // because nearly all of the time is waiting for frames
    await Promise.all([undefined, 0, 20, 60].map((more) => open(scene, (page) => rounds(page, more))));
    expect(moved).toEqual([]);
  }, 90_000);

  test(
    `${name}: wider at its end, it stands at the end, also with fewer rows, and a next page moves nothing`,
    () =>
      open(scene, async (page) => {
        const wrong: string[] = [];
        /** From here to the wide page: its rows stay, or it stands at its end because it became too short for that. */
        const widen = async (step: string, height?: number) => {
          const before = await look(page);
          await resize(page, scene.wide, height);
          const after = await look(page);
          const right = near(after.end) || near(shift(before, after));
          const note = `${step}: ${[before, after].map(brief).join(" -> ")}`;
          if (!right) wrong.push(note);
        };
        for (const end of [0, 20]) {
          await resize(page, scene.narrow);
          // rows drawn there for the first time can stand taller than estimated, and the end moves down
          for (let tries = 0; tries < 6; tries++) if (near((await look(page, { end })).end - end)) break;
          // a window that gets higher too leaves less room below the view
          await widen(`${end} px above the end`, end ? 900 : 700);
        }
        // at the end, as the list became too short: the next page comes below the view
        const before = await look(page);
        await page.evaluate(() => window.__width.append(40));
        await settled(page);
        const after = await look(page);
        if (!near(shift(before, after))) wrong.push(`next page: ${[before, after].map(brief).join(" -> ")}`);
        await look(page, { end: 20 });
        await resize(page, scene.narrow);
        await page.evaluate(() => window.__width.drop(60));
        await settled(page);
        await widen("60 rows fewer");
        expect(wrong).toEqual([]);
      }),
    30_000,
  );
}

// The browser holds the box around the rows, so they stay when something above the list changes (#6808). WebKit holds no
// box, so there every list moves.
for (const scene of kinds) {
  const name = `${scene.kind}${scene.page ? " in a page that scrolls" : ""}`;
  test.skipIf(browserName === "webkit")(
    `${name}: what stands above it grows by 100 px and shrinks by 150 px, and its rows stay`,
    () =>
      open(scene, async (page) => {
        const above = async (height: number) => {
          await page.evaluate((height) => window.__width.above(height), height);
          await settled(page);
        };
        const moved: string[] = [];
        for (const place of [{ start: 2000 }, { end: 200 }, { end: 0 }]) {
          await above(200);
          const before = await look(page, place);
          for (const height of [300, 150]) {
            await above(height);
            const after = await look(page);
            const by = shift(before, after);
            if (!near(by)) moved.push(`${JSON.stringify(place)}, ${height} px: by ${by}, ${[before, after].map(brief).join(" -> ")}`);
          }
        }
        expect(moved).toEqual([]);
      }),
    30_000,
  );
}

for (const scene of kinds.filter(({ kind, page }) => !page && /^(table|phone|list|body)$/.test(kind)))
  test.skipIf(browserName === "webkit")(
    `${scene.kind}: a box above it that gets lower in every frame leaves its rows in place`,
    () =>
      open(scene, async (page) => {
        await page.evaluate(() => window.__width.above(250));
        const before = await look(page, { start: 2000 });
        await page.evaluate(async () => {
          for (let height = 240; height >= 60; height -= 10) {
            await new Promise((next) => requestAnimationFrame(next));
            window.__width.above(height);
          }
        });
        await settled(page);
        expect(Math.abs(shift(before, await look(page))!)).toBeLessThanOrEqual(1);
      }),
    30_000,
  );

for (const scene of kinds.filter(({ kind }) => /^(table|phone-groups|list|body)$/.test(kind)))
  test(
    `${scene.kind}${scene.page ? " in a page that scrolls" : ""} below another list: narrower and wider again, its rows stand where they stood`,
    () =>
      open({ ...scene, two: true }, async (page) => {
        const moved: string[] = [];
        for (const place of [{ end: 0 }, { end: 100 }, { start: 3500 }]) {
          // rows drawn for the first time can stand taller than estimated, and the end moves down
          for (let tries = 0; tries < 3; tries++) await look(page, place);
          const before = await look(page);
          await resize(page, scene.narrow);
          await resize(page, scene.wide);
          const after = await look(page);
          const by = shift(before, after);
          if (by === undefined || Math.abs(by) > 2)
            moved.push(`${JSON.stringify(place)}: by ${by}, ${[before, after].map(brief).join(" -> ")}`);
        }
        expect(moved).toEqual([]);
      }),
    30_000,
  );

// `open` fails on any error of the page. A list that observed the size of such a box itself made the browser report
// "ResizeObserver loop completed with undelivered notifications" here.
for (const scene of kinds.filter(({ kind, page }) => !page && /^(table|phone|list)$/.test(kind)))
  test(
    `${scene.kind}: a box above it that another size observer changes and takes away causes no error of the page`,
    () =>
      open(scene, async (page) => {
        await page.evaluate(() => window.__width.above(120));
        await look(page, { start: 600 });
        await page.evaluate(() => {
          const box = document.querySelector<HTMLElement>("[data-above]")!;
          // deeper in the page than the box, as a chart or a field that watches its own size
          let inner = document.body;
          for (let depth = 0; depth < 12; depth++) inner = inner.appendChild(document.createElement("div"));
          inner.id = "watched";
          inner.style.cssText = "position: fixed; width: 1px; height: 20px";
          new ResizeObserver(() => {
            if (inner.offsetHeight === 30) box.style.height = "200px";
            if (inner.offsetHeight === 40) box.remove();
          }).observe(inner);
        });
        for (const height of [30, 40]) {
          await settled(page);
          await page.evaluate((height) => {
            document.getElementById("watched")!.style.height = `${height}px`;
          }, height);
        }
        await settled(page);
        expect(await page.locator("[data-above]").count()).toBe(0);
      }),
    30_000,
  );

test(
  "phone in a page that scrolls: a box that appears above it and grows causes no error of the page",
  () =>
    open({ kind: "phone", narrow: 320, wide: 390, page: true }, async (page) => {
      await look(page, { start: 2000 });
      for (const height of [20, 96]) {
        await page.evaluate((height) => window.__width.above(height), height);
        await settled(page);
      }
    }),
  30_000,
);

// A jump past the list exchanges all of its drawn rows at once. The page is too short for a moment then, and WebKit pulls
// the offset up, here to the start of the page. Rows with a menu of their own are measured in that moment.
test(
  "a jump to a box below a list stays there",
  () =>
    open({ kind: "list-menu", narrow: 390, wide: 390 }, async (page) => {
      for (const height of [700, 900]) {
        await page.evaluate((height) => window.__width.below(height), height);
        await look(page, { start: 0 });
        // in a frame, as a page does that takes someone to a message below the list
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => {
                document.querySelector("[data-below]")!.scrollIntoView({ block: "center" });
                done();
              }),
            ),
        );
        await settled(page);
        const top = await page.locator("[data-below]").evaluate((box) => box.getBoundingClientRect().top);
        expect({ height, top: Math.round(top) }).toEqual({ height, top: (700 - height) / 2 });
      }
    }),
  30_000,
);

// The page shows the rows where the box above them moved them to. From then on that is their place.
for (const scene of kinds.filter(({ kind, page }) => !page && /^(table|phone|list)(-backwards)?$/.test(kind)))
  test(
    `${scene.kind}: rows that moved with the box above them stay there when rows come or go or the page is resized`,
    () =>
      open(scene, async (page) => {
        const moved: string[] = [];
        const steps: Record<string, () => Promise<void>> = {
          "older rows": () => page.evaluate(() => window.__width.prepend(10)),
          "newer rows": () => page.evaluate(() => window.__width.append(10)),
          "a row fewer": () => page.evaluate(() => window.__width.drop(1)),
          "a lower page": () => page.setViewportSize({ width: scene.wide, height: 680 }),
          "a narrower page": () => page.setViewportSize({ width: scene.wide - 20, height: 700 }),
        };
        // only a list that loads at its start keeps its rows there when older ones come
        const places = [...(scene.kind.endsWith("backwards") ? [{ start: 0 }] : []), { start: 2000 }, { end: 100 }];
        for (const place of places)
          for (const [step, run] of Object.entries(steps)) {
            await page.evaluate(() => window.__width.above(20));
            await look(page, place);
            await page.evaluate(() => window.__width.above(96));
            await settled(page);
            const before = await look(page);
            await run();
            await settled(page);
            const after = await look(page);
            const by = shift(before, after);
            if (!near(by)) moved.push(`${JSON.stringify(place)}, ${step}: by ${by}, ${[before, after].map(brief).join(" -> ")}`);
            await resize(page, scene.wide);
          }
        expect(moved).toEqual([]);
      }),
    30_000,
  );

test(
  "a list that loads at its start keeps its rows in place when older ones come while it is narrow",
  () =>
    open({ kind: "list-backwards", narrow: 1040, wide: 1500 }, async (page) => {
      const before = await look(page, { end: 20 });
      await resize(page, 1040);
      await page.evaluate(() => window.__width.prepend(50));
      await settled(page);
      await resize(page, 1500);
      const after = await look(page);
      expect(near(shift(before, after))).toBe(true);
    }),
  30_000,
);
