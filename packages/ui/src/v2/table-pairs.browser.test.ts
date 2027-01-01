import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { hoverInPlace, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-pairs.client";
import type { PairsScene } from "../../test/v2-table-pairs.fixture";

// The two texts of a cell stand beside each other from the width of the table's columns and 80 px more, else under each
// other (#7371). The server's picture is measured before the page comes alive and compared with the live one.

// a test measures many tables at many widths, once from the server and once alive
setDefaultTimeout(15_000);

const css = readFileSync(join(import.meta.dir, "v2.css"), "utf8");
const root = mkdtempSync(join(tmpdir(), "table-pairs-"));
let browser: Browser;
let client: string;
let server: typeof import("../../test/v2-table-pairs.server");
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-pairs.server.tsx", "ssr"));
  server = await import(file);
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-pairs.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

type Way = "server" | "hydrate" | "attach" | "fresh";
const open = async (page: Page, scene: PairsScene, dir = "ltr") => {
  await page.route("http://pairs.test/**", async (route) => {
    const sent = server.render(scene);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" dir="${dir}"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__pairsSnapshot=${JSON.stringify({ scene })}</script></body></html>`,
    });
  });
};
const live = async (page: Page) => {
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__pairsReady === true);
  await settled(page);
};
const withPage = async (scene: PairsScene, way: Way, run: (page: Page) => Promise<void>, dir?: "rtl", height = 700) => {
  const page = await browser.newPage({ viewport: { width: 1112, height } });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await open(page, scene, dir);
    await page.goto(`http://pairs.test/?${way}`);
    await settled(page);
    if (way !== "server") await live(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Gives the tables exactly this much room, whatever stands around them, and returns the width of their pane. */
const place = async (page: Page, px: number) => {
  const read = () =>
    page
      .locator(".k2-table-scroll")
      .first()
      .evaluate((element) => ({ own: element.clientWidth, window: innerWidth, pane: element.closest(".k2-pane")?.clientWidth ?? 0 }));
  let found = await read();
  // what stands around the pane changes with the window, so a second step may be needed
  for (let step = 0; step < 3 && found.own !== px; step += 1) {
    await page.setViewportSize({ width: found.window + px - found.own, height: page.viewportSize()?.height ?? 700 });
    await settled(page);
    found = await read();
  }
  expect(found.own).toBe(px);
  return found.pane;
};

/** What stands of every table: its heads' widths, its rows' heights and how the second texts stand to the first. */
const pictures = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>("table.k2-table")].map((table) => {
        const round = (px: number) => Math.round(px * 100) / 100;
        const shows = (element: Element) => element.getClientRects().length > 0;
        // a table in the details of a row has a picture of its own
        const own = (element: Element) => element.closest("table") === table;
        const rows = [...table.querySelectorAll<HTMLElement>("tbody > tr:not([data-group], [data-detail], .k2-virtual-gap)")].filter(own);
        // a column that left with the width shows neither text
        const seconds = [...table.querySelectorAll<HTMLElement>(".k2-cell-line[data-second]")].filter((second) => {
          const cell = second.closest("td");
          return cell && own(second) && shows(cell);
        });
        return [
          table.getAttribute("aria-label") ?? "",
          {
            heads: [...table.querySelectorAll("thead th")]
              .filter((head) => own(head) && shows(head))
              .map((head) => round(head.getBoundingClientRect().width)),
            rows: [...new Set(rows.filter(shows).map((row) => round(row.getBoundingClientRect().height)))],
            forms: [
              ...new Set(
                seconds.flatMap((second) => {
                  if (!shows(second)) return "hidden";
                  const { top } = second.getBoundingClientRect();
                  // beside a long first text the second one has left the line, out of sight
                  if (top >= (second.parentElement?.getBoundingClientRect().bottom ?? 0) - 1) return [];
                  return top >= (second.previousElementSibling?.getBoundingClientRect().bottom ?? 0) - 1 ? "under" : "beside";
                }),
              ),
            ],
          },
        ];
      }),
    ),
  );

/** Widths of the table: each limit and one pixel less, the steps of a column that comes, and usual places. */
const widths = (part: number, parts: number) => {
  const { forms, steps } = server;
  const limits = [...Object.values(forms).map((form) => form.from), steps.below, steps.above].flatMap((px) => [px - 1, px]);
  return [...new Set([358, ...limits, 590, 640, 1112, 1352])].sort((a, b) => a - b).filter((_, index) => index % parts === part);
};

/** The height of the rows of every table at this width, by the rule of the issue. */
const wanted = (own: number, pane: number) => {
  const { forms, kept, steps } = server;
  const high = (beside: boolean, low = 40) => (beside ? low : 52);
  const step = (width: number) => own >= (width >= steps.at ? steps.above : steps.below);
  return {
    ...Object.fromEntries(Object.entries(forms).map(([label, form]) => [label, high(own >= form.from, form.high)])),
    leaves: high(step(pane)),
    personal: high(step(own)),
    ...Object.fromEntries(Object.entries(kept).map(([label, form]) => [label, form.high])),
  };
};

const judge = (found: Awaited<ReturnType<typeof pictures>>, wanted: Record<string, number | undefined>) => {
  expect(Object.keys(found).sort()).toEqual(Object.keys(wanted).sort());
  const heights = Object.entries(found).filter(([label]) => wanted[label]);
  expect(Object.fromEntries(heights.map(([label, { rows }]) => [label, rows]))).toEqual(
    Object.fromEntries(heights.map(([label]) => [label, [wanted[label] ?? 0]])),
  );
  // the texts stand as the height says; without a text of its own a loading row hides the second bar
  for (const [label, { forms }] of Object.entries(found)) {
    const texts = label === "one text" ? "" : (wanted[label] ?? 52) >= 52 ? "under" : label === "loading" ? "hidden" : "beside";
    expect({ label, texts: forms.join() }).toEqual({ label, texts });
  }
};

// in parts, so each stays short
for (const part of [0, 1, 2, 3])
  test(`every table turns at its own width and not a pixel before; the server's picture is the live one (${part + 1} of 4)`, () =>
    withPage("forms", "server", async (page) => {
      const measure = async () => {
        const out = [];
        for (const px of widths(part, 4)) {
          const pane = await place(page, px);
          const found = await pictures(page);
          judge(found, wanted(px, pane));
          out.push({ px, found });
        }
        return out;
      };
      const sent = await measure();
      await live(page);
      expect(await measure()).toEqual(sent);
    }));

for (const way of ["attach", "fresh"] as const)
  test(`${way === "attach" ? "markup that is attached" : "a table drawn in the browser"} turns at the same widths`, () =>
    withPage("forms", way, async (page) => {
      for (const px of [519, 520, 679, 680, 799, 800]) {
        const pane = await place(page, px);
        const found = await pictures(page);
        judge(found, wanted(px, pane));
      }
    }));

/** What one column of the table `room` or `texts` shows, row by row. */
const texts = (page: Page, table: string, column: number) =>
  page.locator(`table[aria-label="${table}"] tbody > tr > td:nth-child(${column})`).evaluateAll((cells) =>
    cells.map((cell) => {
      const box = (element: Element | Range) => {
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return { left, right, top, bottom, width: right - left };
      };
      /** Where the words of this text stand, after its symbol or face: an empty box on the baseline tells it. */
      const line = (element: Element) => {
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let parent = element;
        while (texts.nextNode()) if (texts.currentNode.textContent?.trim()) parent = texts.currentNode.parentElement ?? parent;
        const probe = document.createElement("span");
        probe.style.cssText = "display:inline-block;width:0;height:0";
        parent.prepend(probe);
        const { bottom } = probe.getBoundingClientRect();
        probe.remove();
        return bottom;
      };
      const [first, second] = cell.querySelectorAll<HTMLElement>(".k2-cell-lines[data-pair] > .k2-cell-line");
      const range = document.createRange();
      range.selectNodeContents(cell);
      const style = second && getComputedStyle(second);
      const own = box(cell.querySelector(".k2-cell-lines") ?? cell);
      // what the texts show: their words, labels, symbols and faces
      const shown = [...cell.querySelectorAll(".k2-cell-lines[data-pair] > .k2-cell-line *")].map(box);
      return {
        cell: box(cell),
        own,
        /** The least room between what the texts show and the edge that cuts it, above and below. */
        spare: Math.min(...shown.map(({ top, bottom }) => Math.min(top - own.top, own.bottom - bottom))),
        first: first ? { ...box(first), base: line(first), cut: first.scrollWidth > first.clientWidth + 1 } : undefined,
        second: second ? { ...box(second), base: line(second), cut: second.scrollWidth > second.clientWidth + 1 } : undefined,
        type: style ? `${style.fontSize}/${style.lineHeight} ${style.color}` : undefined,
        /** The words of a cell with one text. */
        words: box(range),
        base: line(cell),
      };
    }),
  );

test("the second text stands 8 px after the first on its baseline, whatever the first one holds", () =>
  withPage("texts", "hydrate", async (page) => {
    await place(page, 1000);
    const kinds = await texts(page, "texts", 1);
    for (const column of [2, 3, 4])
      for (const [row, { spare, first, second, type }] of (await texts(page, "texts", column)).entries()) {
        const where = `column ${column}, row ${row}`;
        if (!first || !second) throw new Error(`${where}: no two texts`);
        expect({ where, gap: Math.round((second.left - first.right) * 10) / 10 }).toEqual({ where, gap: 8 });
        expect({ where, off: Math.abs(second.base - first.base) <= 0.5 }).toEqual({ where, off: true });
        expect(type).toBe("12px/16px rgb(98, 102, 111)");
        // labels, symbols and faces are whole, with room for the ring of the focus
        expect({ where, whole: spare >= 4, spare }).toEqual({ where, whole: true, spare });
        // the cells beside it stand on the same baseline
        expect({ where, level: Math.abs(first.base - (kinds[row]?.base ?? 0)) <= 0.5 }).toEqual({ where, level: true });
      }
    await page.evaluate(() => document.body.setAttribute("data-theme", "dark"));
    expect((await texts(page, "texts", 2))[0]?.type).toBe("12px/16px rgb(141, 141, 152)");
  }));

test("a mark and words inside the link of the row keep the height of the row and one baseline in all cells", () =>
  withPage("texts", "hydrate", async (page) => {
    await place(page, 1000);
    const table = "a mark in the link of the row";
    const rows = page.locator(`table[aria-label="${table}"] tbody > tr`);
    expect(await rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height))).toEqual([40, 40, 40]);
    const [names, people] = [await texts(page, table, 1), await texts(page, table, 2)];
    for (const [row, { first, second }] of names.entries())
      for (const text of [second, people[row]?.first])
        expect({ row, level: Math.abs((text?.base ?? 0) - (first?.base ?? -1)) <= 0.5 }).toEqual({ row, level: true });
  }));

test("a cell whose words stand lower, as with another font, leaves the height of the row", () =>
  withPage("texts", "hydrate", async (page) => {
    await place(page, 1000);
    const table = 'table[aria-label="a mark in the link of the row"]';
    await page.addStyleTag({ content: `${table} td:nth-child(2) .k2-cell-lines { padding-top: 12px !important }` });
    await settled(page);
    const rows = page.locator(`${table} tbody > tr`);
    expect(await rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height))).toEqual([40, 40, 40]);
  }));

test("rows without words are as high as the others", () =>
  withPage("empty", "hydrate", async (page) => {
    for (const [px, ...high] of [
      [340, 52, 52, 52],
      [519, 52, 44, 40],
      [900, 40, 44, 40],
    ] as const) {
      await place(page, px);
      const found = await pictures(page);
      expect([px, ...["empty", "empty with a mark", "empty with a person"].map((label) => found[label]?.rows.join())]).toEqual([
        px,
        ...high.map(String),
      ]);
    }
  }));

// 400 px: the outer table stands its texts under each other; from 520 px on beside each other
for (const px of [400, 700, 1112])
  test(`tables in the details of a row keep their own form in a table of ${px} px`, () =>
    withPage("inside", "hydrate", async (page) => {
      await place(page, px);
      const found = await pictures(page);
      expect(found.around).toMatchObject(px >= 520 ? { rows: [40], forms: ["beside"] } : { rows: [52], forms: ["under"] });
      const widths = await page
        .locator(".k2-row-detail .k2-table-scroll")
        .evaluateAll((all) => all.map((each) => [each.querySelector("table")?.getAttribute("aria-label"), each.clientWidth] as const));
      expect(widths.map(([label]) => label)).toEqual(Object.keys(server.inner));
      const seen: string[] = [];
      for (const [label, own] of widths) {
        const form = server.inner[label ?? ""];
        const picture = found[label ?? ""];
        if (!form || !picture) throw new Error(`${label}: no table`);
        const beside = form.from !== undefined && own >= form.from;
        if (form.from) seen.push(`${label} ${beside ? "beside" : "under"}`);
        expect({ label, forms: picture.forms.join() }).toEqual({ label, forms: beside ? "beside" : "under" });
        // cells that wrap in a table without widths give its rows no height to compare
        const high = form.from ? (beside ? 40 : 52) : form.high;
        if (high) expect({ label, rows: picture.rows }).toEqual({ label, rows: [high] });
      }
      // each form stands inside the other
      expect(seen).toEqual([`wide ${px === 1112 ? "beside" : "under"}`, "small beside"]);
    }));

for (const dir of ["ltr", "rtl"] as const)
  test(`${dir}: numbers end on one edge, with the second text before them`, () =>
    withPage(
      "room",
      "hydrate",
      async (page) => {
        await place(page, 1112);
        const cells = await texts(page, "room", 5);
        // numbers stand at the right in both directions
        const rest = cells.map((cell) => cell.cell.right - (cell.first ?? cell.words).right);
        expect(cells.map((cell) => cell.second !== undefined)).toEqual([true, false, true]);
        for (const px of rest) expect(Math.abs(px - (rest[0] ?? 0))).toBeLessThanOrEqual(0.5);
        expect(rest[0]).toBeLessThanOrEqual(20);
        for (const { first, second } of cells) if (first && second) expect(Math.round(first.left - second.right)).toBe(8);
      },
      dir === "rtl" ? dir : undefined,
    ));

test("columns with two texts share the free room, up to 160 px each; the others keep their widths", () =>
  withPage("room", "hydrate", async (page) => {
    // Person, Team and Price share it with the first column, which has the free width; Note holds one text
    for (const px of [649, 650, 800, 1112, 1352, 1900]) {
      await place(page, px);
      const more = px < 650 ? 0 : Math.min(160, (px - 570) / 4);
      const heads = (await pictures(page)).room?.heads ?? [];
      const wide = [px - (120 + 120 + 100 + 100) - 3 * more, 120 + more, 120 + more, 100, 100 + more];
      expect(heads.length).toBe(5);
      heads.forEach((found, index) => expect(Math.abs(found - (wide[index] ?? 0))).toBeLessThanOrEqual(1));
    }
  }));

test("the second text is cut first and then leaves, the hint shows both in full only while something is cut", () =>
  withPage("room", "hydrate", async (page) => {
    await place(page, 1112);
    const cell = page.locator('table[aria-label="room"] tbody tr:nth-child(3) td:nth-child(2)');
    const pair = cell.locator(".k2-cell-lines");
    /** The pointer comes, and the tip has these words, or none. */
    const hint = async (words: string) => {
      await page.mouse.move(2, 690);
      await hoverInPlace(pair, { x: 20, y: 14 });
      await cell.locator(`.k2-cell-lines[data-k2-tip="${words}"]`).waitFor();
    };
    const words = "Alexandra Countess of Hohenstein-Wittelsbach";
    const set = (first: string, second: string) =>
      pair.evaluate(
        (element, [a, b]) => {
          const [one, two] = element.children;
          if (one && two) [one.textContent, two.textContent] = [a ?? "", b ?? ""];
        },
        [first, second],
      );
    const look = async () => (await texts(page, "room", 2))[2]!;
    // the first stays whole while the second gives way
    await set("Mia Muster", "People, training and development of the whole company");
    await settled(page);
    let now = await look();
    expect([now.first?.cut, now.second?.cut]).toEqual([false, true]);
    await hint("Mia Muster · People, training and development of the whole company");
    await set("Mia", "Sales");
    await hint("");
    // nothing of the second is left before the first is cut
    await set(words, "Sales");
    await settled(page);
    now = await look();
    expect(now.first?.cut).toBe(true);
    expect((now.second?.top ?? 0) >= now.own.bottom).toBe(true);
    await hint(`${words} · Sales`);
    // never a single letter with "…": what stays of the second text is at least 48 px, or all of it
    await settled(page);
    const narrow = await pair.evaluate((element) => {
      const [one, two] = element.children;
      if (!(one instanceof HTMLElement) || !two) return [];
      two.textContent = "People and training";
      const left: number[] = [];
      for (let letters = 1; letters < 60; letters += 1) {
        one.textContent = "i".repeat(letters);
        const box = two.getBoundingClientRect();
        if (box.top < element.getBoundingClientRect().bottom) left.push(Math.round(box.width * 10) / 10);
      }
      return left;
    });
    expect(narrow.length).toBeGreaterThan(3);
    expect(narrow.length).toBeLessThan(59);
    expect(Math.min(...narrow)).toBeGreaterThanOrEqual(47.9);
    // the tip itself opens
    await set(words, "Sales");
    await hint(`${words} · Sales`);
    await page.locator(".k2-tip").getByText(`${words} · Sales`).waitFor();
  }));

for (const [form, px] of [
  ["under", 340],
  ["beside", 600],
] as const)
  test(`the hint of texts ${form} each other says the words that a person reads, whatever part cuts them`, () =>
    withPage("cut", "hydrate", async (page) => {
      await place(page, px);
      const pairs = page.locator('table[aria-label="cut"] .k2-cell-lines[data-pair]');
      const kinds = Object.entries(server.cuts);
      expect(await pairs.count()).toBe(kinds.length);
      for (const [row, [kind, { words }]] of kinds.entries()) {
        const pair = pairs.nth(row);
        // what stood here before has to go, also where nothing is cut
        await pair.evaluate((element) => element.setAttribute("data-k2-tip", "before"));
        await hoverInPlace(pair, { x: 40, y: 14 });
        await page.waitForFunction((element) => element?.getAttribute("data-k2-tip") !== "before", await pair.elementHandle());
        expect({ kind, words: await pair.getAttribute("data-k2-tip") }).toEqual({ kind, words });
        if (words) await page.locator(".k2-tip").getByText(words, { exact: true }).waitFor();
      }
      // from a row straight to the next with the same words, then out of the table
      const shown = page.locator(".k2-tip:not([hidden])");
      await hoverInPlace(pairs.nth(0), { x: 40, y: 14 });
      await shown.waitFor();
      await hoverInPlace(pairs.nth(1), { x: 40, y: 14 });
      await shown.waitFor({ state: "detached" });
      await shown.waitFor();
      await page.mouse.move(2, 2);
      await shown.waitFor({ state: "detached" });
    }));

test("a screen reader reads both texts apart, in both forms", () =>
  withPage("room", "hydrate", async (page) => {
    for (const px of [600, 1112]) {
      await place(page, px);
      const name = await page.locator('table[aria-label="room"] tbody tr:first-child td:nth-child(2)').ariaSnapshot();
      expect(name).toContain("Mia Muster Sales");
    }
  }));

test("a drag changes neither the form nor another column", () =>
  withPage("room", "hydrate", async (page) => {
    for (const px of [649, 650, 1112]) {
      await place(page, px);
      const before = (await pictures(page)).room;
      const grip = await page.locator('.k2-cgrip[aria-label="Person"]').boundingBox();
      if (!grip) throw new Error("no line behind Person");
      const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 30, at.y, { steps: 5 });
      await settled(page);
      const during = (await pictures(page)).room;
      await page.mouse.up();
      await settled(page);
      const after = (await pictures(page)).room;
      for (const now of [during, after]) {
        expect([now?.rows, now?.forms]).toEqual([before?.rows, before?.forms]);
        // a line stands on whole pixels, the shares of the free room do not
        [0, 30, -30, 0, 0].forEach((by, index) =>
          expect(Math.abs((now?.heads[index] ?? 0) - (before?.heads[index] ?? 0) - by)).toBeLessThanOrEqual(1),
        );
      }
      // back to the widths of the application for the next place
      await page.locator('.k2-cgrip[aria-label="Person"]').dblclick();
      await settled(page);
      expect((await pictures(page)).room?.heads).toEqual(before?.heads);
    }
  }));

const last = (page: Page) => page.getByRole("row", { name: /Booking 5000\b/ });
const rowsHigh = (page: Page) => page.locator("tbody").evaluate((body) => body.getBoundingClientRect().height);
// the boxes 44 px, the columns 560 px and 80 px more
const LONG = 44 + 560 + 80;

test("5,000 rows count with the height of the form, and End shows the last one in both", () =>
  withPage("long", "hydrate", async (page) => {
    for (const [px, high] of [
      [LONG - 1, 52],
      [LONG, 40],
    ] as const) {
      await place(page, px);
      expect(Math.abs((await rowsHigh(page)) - 5000 * high)).toBeLessThan(high);
      await page.locator("tbody tr[data-virtual-index] a").first().focus();
      await page.keyboard.press("End");
      await last(page).waitFor();
      await settled(page);
      const { bottom, end } = await last(page).evaluate((row) => ({
        bottom: row.getBoundingClientRect().bottom,
        end: row.closest(".k2-pane")?.getBoundingClientRect().bottom ?? 0,
      }));
      expect(bottom).toBeLessThanOrEqual(end + 1);
      await page.keyboard.press("Home");
      await settled(page);
    }
  }));

test("the window changes 20 times over 5,000 rows: the row in view and the chosen row stay", () =>
  withPage("long", "hydrate", async (page) => {
    const height = 700;
    await place(page, LONG - 1);
    const narrow = page.viewportSize()?.width ?? 0;
    await place(page, LONG);
    const wide = page.viewportSize()?.width ?? 0;
    // the page starts at its middle, with the chosen row in view
    await page.evaluate(() => {
      let place = document.querySelector("tbody")?.parentElement;
      while (place && place.scrollHeight <= place.clientHeight + 1) place = place.parentElement;
      place?.scrollTo({ top: place.scrollHeight / 2 - 200 });
    });
    const chosen = page.getByRole("row", { name: /Booking 2501\b/ });
    await chosen.waitFor();
    await settled(page);
    const now = () =>
      page.evaluate(() => {
        const head = document.querySelector("thead th")?.getBoundingClientRect().bottom ?? 0;
        const rows = [...document.querySelectorAll<HTMLElement>("tbody tr[data-virtual-index]")];
        const first = rows.find((row) => row.getBoundingClientRect().bottom > head + 1);
        return { first: Number(first?.dataset.virtualIndex), high: first?.getBoundingClientRect().height };
      });
    const { first } = await now();
    for (let round = 1; round <= 20; round += 1) {
      const beside = round % 2 === 0;
      await page.setViewportSize({ width: beside ? wide : narrow, height });
      await settled(page);
      const { first: at, high } = await now();
      expect({ round, high, near: Math.abs(at - first) <= 1 }).toEqual({ round, high: beside ? 40 : 52, near: true });
    }
    expect(await chosen.getByRole("checkbox").isChecked()).toBe(true);
  }));

test("a scroll bar that takes room never makes the form jump to and fro", () =>
  withPage("forms", "hydrate", async (page) => {
    await page.addStyleTag({ content: "::-webkit-scrollbar{width:15px}" });
    for (const px of [519, 520, 521, 530, 535, 536]) {
      await page.setViewportSize({ width: px + 40, height: 700 });
      await settled(page);
      const first = await pictures(page);
      for (let frame = 0; frame < 5; frame += 1) {
        await page.evaluate(() => new Promise(requestAnimationFrame));
        expect(await pictures(page)).toEqual(first);
      }
    }
  }));

test("on paper the table's own width decides too", () =>
  withPage("room", "hydrate", async (page) => {
    await page.emulateMedia({ media: "print" });
    for (const [px, high] of [
      [649, 52],
      [650, 40],
    ] as const) {
      await place(page, px);
      expect((await pictures(page)).room?.rows).toEqual([high]);
    }
  }));
