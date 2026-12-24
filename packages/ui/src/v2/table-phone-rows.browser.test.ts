import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-phone-rows.client";
import type { PhoneRows } from "../../test/v2-table-phone-rows.fixture";
import { visibleCount } from "./testing";

// The phone form of a long windowed table (`Table virtual phone`) stood every row at 56 px, and a row that needs more was
// cut off (#6642). `virtual.phoneRowHeight` takes a number, the exact height of every row, or "auto": each row is as high
// as its lines. 1000 rows of different height scroll without a jump, and the place a reload or Back comes back to, the
// loading rows and the groups' sticky heads go by the same heights.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
const address = "http://table-phone-rows.test/";
const directory = mkdtempSync(join(tmpdir(), "k2-table-phone-rows-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

let browser: Browser;
let client: string;
let render: (props: PhoneRows) => { html: string; script: string };
beforeAll(async () => {
  const file = join(directory, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-table-phone-rows.server.tsx", "ssr"));
  const [server, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: typeof render }>,
    bundleV2Entry("v2-table-phone-rows.client.tsx", "dom"),
    launchBrowser(),
  ]);
  [render, client, browser] = [server.render, bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const frames = (page: Page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const awake = async (page: Page) => {
  await page.waitForFunction(() => window.__k2Hydrated === true);
  await settled(page);
  await frames(page);
  await settled(page);
};
/** The server's page of the table at 390 px, awake; `extra` are styles of the app, `held` keeps its next pages waiting. */
const withPage = async (props: PhoneRows, run: (page: Page) => Promise<void>, { extra = "", held = false } = {}) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    const { html, script } = render(props);
    const boot = `<script>window.__phoneRowsProps=${JSON.stringify(props)};window.__phoneRowsHeld=${held}</script>`;
    const body = `<!doctype html><html lang="de"><head><meta charset="utf-8">${script}<style>${css}</style><style>${testCss}${extra}</style></head><body class="k2-ui"><div id="root">${html}</div>${boot}<script>${client.replaceAll("</script", "<\\/script")}</script></body></html>`;
    await page.route(address, (route) => route.fulfill({ contentType: "text/html", body }));
    await page.route(`${address}other`, (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Auftrag</title>" }),
    );
    await page.goto(address);
    await awake(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Slot = { name: string; top: number; height: number; cut: boolean };
/** The slots drawn now, in their order, by the row's number; a row is cut where its words reach past its box. */
const slots = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-table-phone > .k2-list > .k2-virtual-item")].map((slot): Slot => {
      const box = slot.getBoundingClientRect();
      const row = slot.querySelector<HTMLElement>(":scope > .k2-row")!;
      const lines = [...row.querySelectorAll<HTMLElement>(".k2-row-title, .k2-row-l2")];
      const cut = lines.some((line) => {
        const words = line.getBoundingClientRect();
        return line.scrollWidth > line.clientWidth + 1 || words.top < box.top || words.bottom > box.bottom + 0.5;
      });
      return { name: row.textContent?.match(/^\d+ ·/)?.[0] ?? "", top: box.top, height: box.height, cut };
    }),
  );
const scroller = ".k2-pane > .k2-scroll";
const at = (page: Page) => page.evaluate((selector) => document.querySelector(selector)!.scrollTop, scroller);
/** Scrolls by `by`, as a person does, and says which rows in view before and after moved by anything else. */
const step = async (page: Page, by: number) => {
  const before = await slots(page);
  const asked = await page.evaluate(
    ({ selector, by }) => {
      const view = document.querySelector(selector)!;
      const from = view.scrollTop;
      const to = Math.max(0, Math.min(from + by, view.scrollHeight - view.clientHeight));
      view.scrollTop = to;
      return to - from;
    },
    { selector: scroller, by },
  );
  await frames(page);
  const after = await slots(page);
  const jumps: string[] = [];
  for (const row of after) {
    const was = before.find((each) => each.name === row.name);
    if (!was || row.top + row.height < 0 || row.top > 800) continue;
    if (Math.abs(was.top - asked - row.top) > 1) jumps.push(`${row.name} by ${by}: ${was.top - asked} -> ${row.top}`);
  }
  return jumps;
};
/** The first row whose top is in view, under a sticky head, and where it stands. */
const top = async (page: Page) => {
  const edge = await page.evaluate((selector) => document.querySelector(selector)!.getBoundingClientRect().top, scroller);
  const first = (await slots(page)).find((slot) => slot.top >= edge + 36)!;
  return { name: first.name, top: first.top };
};
const same = (after: { name: string; top: number }, before: { name: string; top: number }) =>
  expect({ name: after.name, near: Math.abs(after.top - before.top) <= 1 }).toEqual({ name: before.name, near: true });

const forms: [string, PhoneRows][] = [
  ["rows", { height: "auto" }],
  ["rows in groups", { height: "auto", group: true }],
  ["rows a press selects", { height: "auto", select: true }],
];
for (const [name, props] of forms)
  test(`"auto", ${name}: no line is cut, and 1000 rows of different height scroll without a jump, down, to the end and back up`, async () => {
    await withPage(props, async (page) => {
      const least = props.select ? 68 : 56;
      const jumps: string[] = [];
      const heights = new Set<number>();
      const look = async () => {
        const drawn = await slots(page);
        expect(drawn.length).toBeLessThan(40);
        expect(drawn.filter((slot) => slot.cut)).toEqual([]);
        for (const slot of drawn) heights.add(Math.round(slot.height));
      };
      await look();
      for (const by of [120, 300, 700, 700, 650, 400, -350, -700, -500, 900, 900]) jumps.push(...(await step(page, by)));
      await look();
      // from far away: the rows between are not measured, so the estimates of the rows above correct themselves
      await page.evaluate((selector) => {
        const view = document.querySelector(selector)!;
        view.scrollTop = view.scrollHeight;
      }, scroller);
      await frames(page);
      await settled(page);
      await frames(page);
      const last = (await slots(page)).at(-1)!;
      expect({ name: last.name, foot: Math.abs(last.top + last.height - 800) <= 1 }).toEqual({ name: "1000 ·", foot: true });
      await look();
      for (const by of [-150, -400, -700, -700, -700, 300, -650]) jumps.push(...(await step(page, by)));
      await look();
      expect(jumps).toEqual([]);
      expect(Math.min(...heights)).toBe(least);
      expect(heights.size).toBeGreaterThan(2);
    });
  }, 60_000);

for (const [name, props] of forms.slice(0, 2))
  test(`"auto", ${name}: a reload and Back come back to the row that stood at the view's top`, async () => {
    await withPage(props, async (page) => {
      for (let steps = 0; steps < 12; steps++) await step(page, 640);
      await page.evaluate((selector) => {
        document.querySelector(selector)!.scrollTop += 21;
      }, scroller);
      await frames(page);
      const before = await top(page);
      expect(before.name).not.toBe("1 ·");
      await page.reload();
      await awake(page);
      same(await top(page), before);
      await page.goto(`${address}other`);
      await page.goBack();
      await awake(page);
      same(await top(page), before);
    });
  }, 60_000);

// The rows of a page that comes again after a reload are fewer than the place needs, and their heights are no whole
// pixels: the place waits for its pages and stands still then (#6637).
test(`"auto" with heights of a fraction of a pixel: a reload with one page of rows loads the others and comes back to its row`, async () => {
  await withPage(
    { height: "auto", pages: true },
    async (page) => {
      for (let steps = 0; steps < 26; steps++) await step(page, 700);
      const before = await top(page);
      expect(Number.parseInt(before.name, 10)).toBeGreaterThan(200);
      expect((await slots(page)).some((slot) => !Number.isInteger(slot.height))).toBe(true);
      await page.reload();
      await awake(page);
      await page.waitForFunction((name) => document.querySelector(".k2-table-phone")!.textContent!.includes(name), before.name);
      await settled(page);
      await frames(page);
      await frames(page);
      same(await top(page), before);
      const rest = await at(page);
      await frames(page);
      expect(await at(page)).toBe(rest);
    },
    { extra: ".k2-ui .k2-table-phone .k2-row[data-lines] > .k2-row-l2{line-height:16.37px}" },
  );
}, 60_000);

test(`"auto": placeholders keep the height of the rows they stand for, and nothing moves when the rows come back`, async () => {
  await withPage({ height: "auto", group: true }, async (page) => {
    for (const by of [600, 600, 600]) await step(page, by);
    const boxes = async () => (await slots(page)).map((slot) => [slot.top, slot.height]);
    const before = await boxes();
    const place = await at(page);
    await page.evaluate(() => window.__phoneRows!.loading(true));
    await settled(page);
    await frames(page);
    expect(await visibleCount(page.locator(".k2-table-phone .k2-virtual-item .k2-skel"))).toBeGreaterThan(0);
    // the placeholder fills its slot, so the line under it stays where it was
    const filled = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-table-phone .k2-virtual-item")].every(
        (slot) => slot.getBoundingClientRect().height === slot.firstElementChild!.getBoundingClientRect().height,
      ),
    );
    expect(filled).toBe(true);
    expect(await boxes()).toEqual(before);
    await page.evaluate(() => window.__phoneRows!.loading(false));
    await settled(page);
    await frames(page);
    expect(await boxes()).toEqual(before);
    expect(await at(page)).toBe(place);
  });
}, 30_000);

test(`"auto": rows that go above the view leave the view where it is`, async () => {
  await withPage({ height: "auto" }, async (page) => {
    for (const by of [700, 700, 700, 700]) await step(page, by);
    const before = await top(page);
    await page.evaluate(() => window.__phoneRows!.without(10));
    await settled(page);
    await frames(page);
    same(await top(page), before);
  });
}, 30_000);

test(`"auto": a row far away is revealed whole, and a list hidden behind an open page keeps its place`, async () => {
  await withPage({ height: "auto", group: true }, async (page) => {
    await page.evaluate(() => window.__phoneRows!.reveal("A-900"));
    await settled(page);
    await frames(page);
    const row = (await slots(page)).find((slot) => slot.name === "900 ·")!;
    const edge = await page.evaluate((selector) => document.querySelector(selector)!.getBoundingClientRect().top, scroller);
    expect(row.top).toBeGreaterThanOrEqual(edge + 36 - 1);
    expect(row.top + row.height).toBeLessThanOrEqual(801);
    expect(await page.evaluate(() => document.activeElement?.closest(".k2-virtual-item")?.textContent ?? "")).toContain("900 ·");
    await step(page, 200);
    const before = await top(page);
    const pane = page.locator(".k2-pane");
    await pane.evaluate((element) => {
      element.style.display = "none";
    });
    await frames(page);
    // rows after the view go while the list is out of sight: it keeps the heights it was last seen with
    await page.evaluate(() => window.__phoneRows!.until(950));
    await frames(page);
    await pane.evaluate((element) => {
      element.style.display = "";
    });
    await settled(page);
    await frames(page);
    same(await top(page), before);
  });
}, 30_000);

test(`"auto": the head of the group in view sticks above its rows`, async () => {
  await withPage({ height: "auto", group: true }, async (page) => {
    for (let steps = 0; steps < 9; steps++) {
      await step(page, 690);
      const found = await page.evaluate((selector) => {
        const edge = document.querySelector(selector)!.getBoundingClientRect().top;
        const at = document.elementFromPoint(100, edge + 10)?.closest("[data-group]");
        const row = document.elementFromPoint(100, edge + 60)?.closest<HTMLElement>(".k2-virtual-item, [data-group]");
        return {
          head: at?.querySelector(".k2-group-label")?.textContent,
          height: at?.getBoundingClientRect().height,
          row: Number(row?.querySelector(".k2-row")?.textContent?.match(/^\d+/)?.[0] ?? 0),
        };
      }, scroller);
      expect(found.height).toBe(36);
      if (found.row) expect(found.head).toBe(`${28 - Math.floor((found.row - 1) / 40)}. November`);
    }
  });
}, 30_000);

test("a number is the height of every row, of the loading rows and of the place", async () => {
  await withPage(
    { height: 76, pages: true },
    async (page) => {
      expect([...new Set((await slots(page)).map((slot) => slot.height))]).toEqual([76]);
      const drawn = () =>
        page.evaluate((selector) => {
          const end = document.querySelector<HTMLElement>(".k2-table-phone .k2-virtual-end");
          return {
            list: document.querySelector(".k2-table-phone > .k2-list")!.getBoundingClientRect().height,
            end: end?.getBoundingClientRect().height,
            rows: [...(end?.querySelectorAll(".k2-row") ?? [])].map((row) => row.getBoundingClientRect().height),
            jumps: document.querySelector(selector)!.scrollTop,
          };
        }, scroller);
      expect(await drawn()).toMatchObject({ list: 103 * 76, end: 3 * 76, rows: [76, 76, 76] });
      const jumps: string[] = [];
      for (const by of [700, 700, 500, -300]) jumps.push(...(await step(page, by)));
      expect(jumps).toEqual([]);
      const before = await top(page);
      expect(before.top).toBe((Math.ceil((1600 + 36) / 76) * 76 - 1600) as number);
      await page.reload();
      await awake(page);
      expect(await top(page)).toEqual(before);
    },
    { held: true },
  );
}, 30_000);

for (const [props, height] of [
  [{}, 56],
  [{ select: true }, 68],
] as [PhoneRows, number][])
  test(`without the choice every row stays at ${height} px, one line each`, async () => {
    await withPage(props, async (page) => {
      expect(await page.locator(".k2-table-phone").getAttribute("style")).not.toContain("--k2-phone-row");
      const found = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-table-phone .k2-virtual-item")].map((slot) => ({
          slot: slot.style.height,
          row: slot.firstElementChild!.getBoundingClientRect().height,
          lines: [...slot.querySelectorAll(".k2-row-title, .k2-row-l2")].map((line) => getComputedStyle(line).whiteSpace),
        })),
      );
      expect(found.length).toBeGreaterThan(10);
      for (const slot of found) expect(slot).toEqual({ slot: `${height}px`, row: height, lines: ["nowrap", "nowrap"] });
    });
  }, 30_000);
