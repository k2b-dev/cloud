import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-headings.client";
import type { HeadingsScene } from "../../test/v2-table-headings.fixture";

// The headings of a table stay in view wherever the table stands in its column (#7554). Each scene is the server's page
// brought alive, scrolled over the table, past its end and back. `HEADINGS_SHOTS=<dir>` keeps pictures.

// a scene is a page of its own with two pictures and up to a dozen places of the scroll
setDefaultTimeout(20_000);

const css = shippedV2Sheet(join(import.meta.dir, "../.."));
const shots = process.env.HEADINGS_SHOTS;
const root = mkdtempSync(join(tmpdir(), "table-headings-"));
let browser: Browser;
/** An empty page that compares pictures. */
let judge: Page;
let client: string;
let render: typeof import("../../test/v2-table-headings.server").render;
beforeAll(async () => {
  const file = join(root, "render.js");
  await Bun.write(file, await bundleV2Entry("v2-table-headings.server.tsx", "ssr"));
  ({ render } = await import(file));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-headings.client.tsx", "dom")]);
  judge = await browser.newPage();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

type Options = { width: number; height?: number; live?: "island" | "attach" | "no script"; dir?: "rtl"; timelines?: false };
const name = (scene: HeadingsScene) =>
  [scene.wide && "wide", scene.kind ?? "plain", scene.open && `of ${scene.open}`, scene.inner, scene.two && "two", "in", scene.place]
    .filter(Boolean)
    .join(" ");

const withPage = async (scene: HeadingsScene, options: Options, run: (page: Page) => Promise<void>) => {
  // a phone and a window at 200 % have two pixels where a wide window has one
  const page = await browser.newPage({
    viewport: { width: options.width, height: options.height ?? 700 },
    deviceScaleFactor: options.width < 1024 ? 2 : 1,
  });
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  const live = options.live ?? "island";
  try {
    const sent = render(scene);
    await page.setContent(
      `<!doctype html><html lang="en" dir="${options.dir ?? "ltr"}"><head>${sent.script}<style>${options.timelines === false ? css.replaceAll("(animation-timeline: --k2-table)", "(animation-timeline: unknown())") : css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__headings=${JSON.stringify({ ...scene, attach: live === "attach" })}</script></body></html>`,
    );
    await settled(page);
    if (live !== "no script") {
      const first = await page.screenshot();
      const sentCells = await cells(page);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__headingsReady === true);
      await page.waitForFunction(() => document.querySelector(".k2-table-scroll")?.isConnected);
      await settled(page);
      // the server's first picture is the live one, but for the edge of a letter on another layer; a dialog opens only in
      // the browser
      if (scene.place !== "dialog") {
        const second = await page.screenshot();
        const difference = await changed(first, second);
        if (difference && shots) {
          mkdirSync(shots, { recursive: true });
          await Bun.write(join(shots, `${options.width}-${name(scene).replaceAll(" ", "-")}-server.png`), first);
          await Bun.write(join(shots, `${options.width}-${name(scene).replaceAll(" ", "-")}-live.png`), second);
        }
        // a page of nested tables shows twice the rows with such letters
        expect(difference).toBeLessThan(scene.kind?.includes("nested") ? 40 : 20);
        expect(await cells(page)).toEqual(sentCells);
      }
    }
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where each cell in view stands. */
const cells = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("table.k2-table :is(th, td)")].flatMap((cell) => {
      const box = cell.getBoundingClientRect();
      return box.top < innerHeight ? [[box.left, box.top, box.width, box.height].map((px) => Math.round(px * 10) / 10).join(" ")] : [];
    }),
  );

/** How many pixels are lighter or darker in one of two pictures: the edges of a letter may take a tint on another layer. */
const changed = async (before: Buffer, after: Buffer) => {
  if (before.equals(after)) return 0;
  return await judge.evaluate(
    async (pictures) => {
      const [a, b] = await Promise.all(
        pictures.map(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          [canvas.width, canvas.height] = [image.width, image.height];
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      const light = (data: Uint8ClampedArray, at: number) => (data[at]! + data[at + 1]! + data[at + 2]!) / 3;
      let count = 0;
      for (let at = 0; at < a!.length; at += 4) if (Math.abs(light(a!, at) - light(b!, at)) > 48) count++;
      return count;
    },
    [before.toString("base64"), after.toString("base64")],
  );
};

type Heads = { label: string; off: number; group: number | undefined; words: number | undefined; seen: boolean; aligned: boolean };
declare global {
  interface Window {
    /** What scrolls the rows of the table. */
    __scroller: (table: HTMLElement) => HTMLElement;
    __scroll: (label: string, by: number, from: "top" | "end") => Promise<void>;
    /**
     * For each table in view: how far its headings stand from their place (`offset` px below the top of what scrolls, less at
     * the table's own start and end), how far the current group's heading stands from the headings, how far
     * its words stand from their place in it, from where the next group's heading pushes them out, whether a person sees the
     * headings there, and whether each stands over its column.
     */
    __headingsAt: (offset: number) => Heads[];
  }
}
const helpers = (page: Page) =>
  page.evaluate(() => {
    window.__scroller = (table) => {
      let at: HTMLElement | null = table.closest<HTMLElement>(".k2-table-scroll");
      // a table's own area counts only where it scrolls the rows
      if (at && table.offsetHeight <= at.clientHeight + 1) at = at.parentElement;
      while (at && !(/^(auto|scroll)$/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight + 1))
        at = at.parentElement;
      return at ?? document.documentElement;
    };
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    window.__scroll = async (label, by, from) => {
      const table = document.querySelector<HTMLElement>(`table[aria-label="${label}"]`)!;
      const area = window.__scroller(table);
      const box = table.getBoundingClientRect();
      area.scrollTop += (from === "top" ? box.top : box.bottom) - area.getBoundingClientRect().top + by;
      // a long list draws its rows for the new place in the next frame
      for (let count = 0; count < 4; count++) await frame();
    };
    window.__headingsAt = (offset) =>
      [...document.querySelectorAll<HTMLTableElement>("table.k2-table")].flatMap((table) => {
        const round = (px: number) => Math.round(px * 100) / 100;
        const place = table.closest<HTMLElement>(".k2-table-scroll")!;
        const around = table.parentElement?.closest("tr[data-detail]") ? 36 : 0;
        if (!place.clientWidth) return [];
        const area = window.__scroller(table).getBoundingClientRect();
        const box = table.getBoundingClientRect();
        const view = area.top + offset + around;
        if (box.bottom <= view + 1 || box.top >= Math.min(area.bottom, innerHeight) - 60) return [];
        const head = table.tHead!.getBoundingClientRect();
        const top = Math.min(Math.max(box.top, view), box.bottom - head.height);
        const bands = [...table.querySelectorAll<HTMLElement>("tbody > tr[data-group]")];
        const band = bands.findLast((row) => row.getBoundingClientRect().top <= top + head.height + 0.5);
        const groupTop = band && Math.min(top + head.height, box.bottom - band.offsetHeight);
        const words = (row: HTMLElement) =>
          row.querySelector(".k2-group-row")!.getBoundingClientRect().top - row.children[0]!.getBoundingClientRect().top;
        const next = band && bands[bands.indexOf(band) + 1];
        const push = next ? Math.min(0, next.getBoundingClientRect().top - band.children[0]!.getBoundingClientRect().bottom) : 0;
        const x = Math.max(place.getBoundingClientRect().left, 0) + 30;
        const hit = (y: number) => document.elementFromPoint(x, y);
        const row = table.querySelector("tbody > tr:not([data-group], .k2-virtual-gap, [data-detail])");
        const cells = [...(row?.children ?? [])];
        return [
          {
            label: table.getAttribute("aria-label") ?? "",
            off: round(head.top - top),
            group: band && groupTop !== undefined ? round(band.children[0]!.getBoundingClientRect().top - groupTop) : undefined,
            // nothing pushes the words of the last group
            words: band && round(words(band) - words(bands.at(-1)!) - push),
            seen:
              top + 2 < view ||
              (hit(top + head.height / 2)?.closest("thead") === table.tHead && hit(top + 2)?.closest("thead") === table.tHead),
            aligned: [...table.tHead!.rows[0]!.cells].every(
              (cell, index) => Math.abs(cell.getBoundingClientRect().left - (cells[index]?.getBoundingClientRect().left ?? 0)) < 0.02,
            ),
          },
        ];
      });
  });

const scroll = async (page: Page, by: number) => {
  await page.evaluate((by) => window.__scroll("Orders", by, "top"), by);
  await settled(page);
};

const right = (found: Heads[]) => {
  expect(found.length).toBeGreaterThan(0);
  for (const { label, seen, aligned, ...px } of found) {
    const away = [px.off, px.group, px.words].map((off) => (Math.abs(off ?? 0) <= 0.13 ? 0 : off));
    expect({ label, away, seen, aligned }).toEqual({ label, away: [0, 0, 0], seen: true, aligned: true });
  }
};
const now = (page: Page) => page.evaluate(() => window.__headingsAt(0));

/** At the start, a little and far down the table, at its last rows, and back; `again` after another change, in fewer steps. */
const through = async (page: Page, offset = 0, label = "Orders", again = false) => {
  const steps = await page.evaluate(
    async ([offset, label, again]) => {
      const found = [window.__headingsAt(offset)];
      const steps = [
        [5, "top"],
        [333, "top"],
        [1200, "top"],
        [-offset - 90, "end"],
        [-offset - 20, "end"],
        [200, "top"],
        [-60, "top"],
      ] as const;
      for (const [by, from] of again ? steps.slice(2, 5) : steps) {
        await window.__scroll(label, by, from);
        found.push(window.__headingsAt(offset));
      }
      return found;
    },
    [offset, label, again] as const,
  );
  expect(steps.length).toBe(again ? 4 : 8);
  for (const [step, found] of steps.entries()) {
    // the table can begin below the first view
    if (!step && found.length === 0) continue;
    if (step) expect(found.map((one) => one.label)).toContain(label);
    right(found);
  }
};

const scenes: HeadingsScene[] = [
  { place: "column" },
  { place: "wrapper" },
  { place: "wrappers" },
  { place: "contents" },
  { place: "section" },
  { place: "sections" },
  { place: "below" },
  { place: "island" },
  { place: "canvas" },
  { place: "split" },
  { place: "split wrapper" },
  { place: "head" },
  { place: "head wrapper" },
  { place: "wrapper", kind: "long" },
  { place: "wrapper", kind: "groups" },
  { place: "section", kind: "long groups" },
  { place: "section", kind: "tree" },
  { place: "wrapper", kind: "sticky" },
  { place: "wrapper", kind: "details" },
  { place: "head wrapper", kind: "details", open: "A-100" },
  { place: "wrapper", kind: "details", open: "A-100", inner: "wide" },
  { place: "away", kind: "details", open: "A-100", inner: "wide" },
  { place: "padded area", kind: "details", open: "A-100" },
  { place: "padded area", kind: "details", open: "A-100", inner: "wide" },
  { place: "center", kind: "details", open: "A-100", inner: "wide" },
  { place: "center area", kind: "details", open: "A-100", inner: "wide" },
  { place: "wrapper", two: true, rows: 40 },
  { place: "area" },
  { place: "padded area" },
  { place: "center" },
  { place: "away" },
  { place: "away detail" },
];
const wide: HeadingsScene[] = [
  { place: "column" },
  { place: "wrapper" },
  { place: "wrappers" },
  { place: "section" },
  { place: "below" },
  { place: "island" },
  { place: "canvas" },
  { place: "split" },
  { place: "split wrapper" },
  { place: "split", kind: "sticky" },
  { place: "head wrapper" },
  { place: "wrapper", kind: "long" },
  { place: "section", kind: "groups" },
  { place: "wrapper", kind: "long groups" },
  { place: "section", kind: "tree" },
  { place: "wrapper", kind: "sticky" },
  { place: "wrapper", two: true, rows: 40 },
  { place: "padded area" },
  { place: "center" },
  { place: "away" },
  { place: "away detail" },
];
/** What sticks at the top of the column: the record's line and its tabs; and its padding. On a phone the head scrolls away whole. */
const offsetOf = async (page: Page, scene: HeadingsScene, width: number) => {
  if (scene.place === "padded area") return 12;
  if (scene.place === "center") return width >= 1024 ? 20 : 16;
  // on a wide screen the column reaches up under this head
  if (scene.place.startsWith("away") && width >= 1024)
    return await page.evaluate(() => {
      const pane = document.querySelector("[data-head-shrinks]")!;
      return (
        pane.querySelector(".k2-ohead")!.getBoundingClientRect().bottom - pane.querySelector(".k2-scroll")!.getBoundingClientRect().top
      );
    });
  return scene.place.startsWith("head") && width >= 1024 ? 56 + 36 : 0;
};

for (const width of [1440, 390]) {
  for (const scene of scenes)
    test(`${width} px: ${name(scene)}`, () =>
      withPage(scene, { width }, async (page) => {
        await helpers(page);
        await through(page, await offsetOf(page, scene, width));
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await scroll(page, 333);
          await page.screenshot({ path: join(shots, `${width}-${name(scene).replaceAll(" ", "-")}.png`) });
        }
        if (scene.two) await through(page, 0, "Returns", true);
      }));

  for (const scene of wide)
    test(`${width} px, sideways too: ${name({ ...scene, wide: true })}`, () =>
      withPage({ ...scene, wide: true }, { width }, async (page) => {
        await helpers(page);
        const offset = await offsetOf(page, scene, width);
        await through(page, offset);
        await scroll(page, 333);
        const end = await page.evaluate(() => {
          const table = document.querySelector<HTMLTableElement>('table[aria-label="Orders"]')!;
          const place = table.closest<HTMLElement>(".k2-table-scroll")!;
          const area =
            place.scrollWidth > place.clientWidth && getComputedStyle(place).overflowX === "auto" ? place : window.__scroller(table);
          area.scrollLeft = 100_000;
          return { last: table.tHead!.rows[0]!.lastElementChild!.getBoundingClientRect().right, area: area.getBoundingClientRect().right };
        });
        await settled(page);
        // the last column comes into view, and nothing sticks out of the page
        expect(Math.abs(end.last - end.area)).toBeLessThanOrEqual(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        await through(page, offset, "Orders", true);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          await scroll(page, 333);
          await page.screenshot({ path: join(shots, `${width}-${name({ ...scene, wide: true }).replaceAll(" ", "-")}.png`) });
        }
      }));
}

/** Turns the wheel over the table by one notch, and waits until the page is still. */
const notch = async (page: Page, by: number) => {
  const top = () => page.evaluate(() => window.__scroller(document.querySelector<HTMLElement>('table[aria-label="Orders"]')!).scrollTop);
  const before = await top();
  await page.mouse.wheel(0, by);
  await page.waitForFunction((want) => {
    const area = window.__scroller(document.querySelector<HTMLElement>('table[aria-label="Orders"]')!);
    return Math.abs(area.scrollTop - want) < 1;
  }, before + by);
  await settled(page);
};

for (const kind of ["groups", "long groups"] as const)
  for (const wide of [true, false])
    test(`the words of a group stay in its heading after each notch of the wheel: ${wide ? "wide " : ""}${kind}`, () =>
      withPage({ place: "wrapper", kind, wide }, { width: 1440 }, async (page) => {
        await helpers(page);
        await page.mouse.move(700, 400);
        // up over the start of a group, where its heading pushes the one before, and down again
        await scroll(page, 790);
        for (const by of [-40, ...Array<number>(16).fill(-30), ...Array<number>(16).fill(30), 100, -100]) {
          await notch(page, by);
          right(await now(page));
        }
      }));

for (const scene of [
  { place: "column" },
  { place: "column", kind: "groups", wide: true },
  { place: "wrapper", kind: "groups" },
  { place: "wrapper", wide: true },
  { place: "section" },
  { place: "section", kind: "groups", wide: true },
  { place: "wrapper", kind: "details" },
  { place: "head wrapper", wide: true },
  { place: "center" },
  { place: "center", kind: "groups", wide: true },
  { place: "padded area" },
  { place: "padded area", kind: "groups", wide: true },
  { place: "padded area", kind: "details", open: "A-100", inner: "wide" },
  { place: "away", kind: "groups" },
] satisfies HeadingsScene[])
  test(`the Tab key keeps the focused row below the headings: ${name(scene)}`, () =>
    withPage(scene, { width: 1440 }, async (page) => {
      await helpers(page);
      const label = scene.kind === "details" ? "Parts" : "Orders";
      await page.evaluate((label) => window.__scroll(label, 500, "top"), label);
      await settled(page);
      await page.evaluate((label) => {
        const table = document.querySelector<HTMLTableElement>(`table[aria-label="${label}"]`)!;
        const head = table.tHead!.getBoundingClientRect();
        const links = [...table.querySelectorAll<HTMLElement>("a.k2-row-open")];
        links[links.findIndex((link) => link.getBoundingClientRect().top > head.bottom + 80)]!.focus();
      }, label);
      const seen: string[] = [];
      // the rows of the details are the most to draw, and have no groups to pass
      const steps = scene.kind === "details" ? 6 : 9;
      for (const key of [...Array<string>(steps).fill("Shift+Tab"), ...Array<string>(4).fill("Tab")]) {
        await page.keyboard.press(key);
        await settled(page);
        const found = await page.evaluate((label) => {
          const table = document.querySelector<HTMLTableElement>(`table[aria-label="${label}"]`)!;
          const link = document.activeElement!;
          // the button that folds a group stands in its heading
          if (link.matches(".k2-group-toggle")) {
            const box = link.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { text: link.textContent ?? "", covered: !link.contains(hit) };
          }
          const row = link.closest("tr")!.getBoundingClientRect();
          const head = table.tHead!.getBoundingClientRect();
          const covers = [head, ...[...table.querySelectorAll("tr[data-group] > td")].map((cell) => cell.getBoundingClientRect())];
          return {
            text: link.textContent ?? "",
            // the headings and the group's heading each end above the row or stand below its start
            covered: covers.some((box) => box.top < row.top + 0.5 && box.bottom > row.top + 0.5),
          };
        }, label);
        expect(found).toEqual({ text: found.text, covered: false });
        seen.push(found.text);
        right(await page.evaluate((offset) => window.__headingsAt(offset), await offsetOf(page, scene, 1440)));
      }
      expect(new Set(seen).size).toBe(steps);
    }));

// A table in the details of a row, in every combination: the table around it fits its place or is wider, it fits or is wider
// itself (the four tables of one page), with and without groups, below what sticks in the column or not, with and without a
// padding of what scrolls. Its headings begin where the headings around it end. Where the wide table around it has its own
// scroll area, they go with their table (a known limit), start it and cover none of its rows.
const nested: HeadingsScene[] = [
  { place: "column" },
  { place: "wrapper" },
  { place: "center" },
  { place: "head" },
  { place: "head wrapper" },
  { place: "away" },
  { place: "split wrapper" },
  ...(["area", "center area", "head area"] as const).flatMap((place) => [
    { place, pad: 0 },
    { place, pad: 24 },
  ]),
];
for (const [width, kind] of [
  [1440, "nested"],
  [1440, "nested groups"],
  [390, "nested"],
  [390, "nested groups"],
  [390, "phone nested"],
  [390, "phone nested groups"],
] as const)
  for (const scene of nested)
    test(`${width} px: headings begin where those around them end: ${name({ ...scene, kind })}, padding ${scene.pad ?? "of the column"}`, () =>
      withPage({ ...scene, kind }, { width }, async (page) => {
        await helpers(page);
        const found = await page.evaluate(async (away) => {
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          const found = [];
          for (const inner of document.querySelectorAll<HTMLTableElement>('table[aria-label="Parts"]')) {
            const around = inner.parentElement!.parentElement!.closest<HTMLElement>(".k2-table-scroll, .k2-table-phone");
            if (!around || !inner.offsetWidth) continue;
            const phone = around.matches(".k2-table-phone");
            const outer = around.querySelector<HTMLElement>(phone ? ".k2-list" : "table")!;
            const area = window.__scroller(inner);
            const holds = !phone && getComputedStyle(around).overflowY === "auto";
            for (const by of [-200, 120, 300, "end"] as const) {
              // before and past the start of the inner table, and as it leaves
              const box = inner.getBoundingClientRect();
              area.scrollTop += (by === "end" ? box.bottom - 90 : box.top + by) - area.getBoundingClientRect().top;
              for (let count = 0; count < 3; count++) await frame();
              const table = inner.getBoundingClientRect();
              const head = inner.tHead!.getBoundingClientRect();
              const band = outer.querySelector(phone ? ":scope > .k2-bar[data-group]" : ":scope > tbody > tr[data-group] > td");
              const last = band ?? (phone ? undefined : outer.querySelector(":scope > thead"));
              const end = last?.getBoundingClientRect() ?? {
                left: table.left,
                // the rows of a phone have no headings; under a head that scrolls away its room goes too
                bottom: area.getBoundingClientRect().top + (away ? 0 : Number.parseFloat(getComputedStyle(area).paddingTop)),
              };
              const place = holds ? table.top : Math.min(Math.max(end.bottom, table.top), table.bottom - head.height);
              found.push({
                table: outer.getAttribute("aria-label"),
                by,
                holds,
                off: Math.abs(head.top - place) < 0.2 ? 0 : head.top - place,
                // the headings around it are never covered, also while the inner ones leave
                seen: holds || !last || last.contains(document.elementFromPoint(Math.max(end.left, 0) + 30, end.bottom - 5)),
                sizes: `${around.dataset.k2Fits} around ${inner.parentElement!.dataset.k2Fits}`,
              });
            }
          }
          return found;
        }, scene.place === "away");
        expect(found.length).toBe(4 * 4);
        expect(found.filter((one) => one.off !== 0 || !one.seen)).toEqual([]);
        // on the wide page each table is what its name says, and only the wide ones around another hold it
        if (width === 1440)
          for (const { table, holds, sizes } of found) {
            const [around, inner] = table!.split(" around ");
            expect({ table, sizes }).toEqual({ table, sizes: `${around === "fits"} around ${inner === "fits"}` });
            expect({ table, holds }).toEqual({ table, holds: around === "wide" && !/^(column|head)$/.test(scene.place) });
          }
      }));

const styleOf = (page: Page, selector: string, property: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), property);

test("a table goes from one way to the other as its place gets narrower and wider", () =>
  withPage({ place: "section", kind: "groups", wide: true }, { width: 390 }, async (page) => {
    await helpers(page);
    expect(await styleOf(page, ".k2-table-scroll", "overflow-x")).toBe("auto");
    // without it Chromium shows the headings a frame late while a person scrolls
    expect(await styleOf(page, ".k2-pane > .k2-scroll", "will-change")).toBe("scroll-position");
    await page.setViewportSize({ width: 3000, height: 700 });
    await settled(page);
    expect(await styleOf(page, ".k2-table-scroll", "overflow-x")).toBe("clip");
    await through(page);
    await page.setViewportSize({ width: 390, height: 700 });
    await settled(page);
    expect(await styleOf(page, ".k2-table-scroll", "overflow-x")).toBe("auto");
    await through(page);
  }));

for (const live of ["attach", "no script"] as const)
  for (const scene of [{ place: "section" }, { place: "split wrapper", wide: true }] satisfies HeadingsScene[])
    test(`${live}: ${name(scene)}`, () =>
      withPage(scene, { width: 1440, live }, async (page) => {
        await helpers(page);
        if (live === "attach" && !scene.wide) await page.waitForFunction(() => document.querySelector('[data-k2-fits="true"]'));
        await through(page);
      }));

test("a browser without scroll timelines keeps the headings of a table that fits, and lets those of a wide one go with it", async () => {
  await withPage({ place: "section", kind: "groups" }, { width: 1440, timelines: false }, async (page) => {
    await helpers(page);
    await through(page);
  });
  await withPage({ place: "section", kind: "groups", wide: true }, { width: 1440, timelines: false }, async (page) => {
    await helpers(page);
    right(await now(page));
    await scroll(page, 333);
    const down = await page.evaluate(() => {
      const table = document.querySelector<HTMLTableElement>('table[aria-label="Orders"]')!;
      return table.tHead!.getBoundingClientRect().top - table.getBoundingClientRect().top;
    });
    expect(down).toBe(0);
  });
});

test("the headings stand below a bar while it stays, also when it gets a second line, and at the top once it scrolls away", () =>
  withPage({ place: "bar" }, { width: 1440 }, async (page) => {
    await helpers(page);
    const bar = (height: number | undefined) =>
      page.evaluate((height) => {
        const bar = document.querySelector<HTMLElement>("[data-test-bar]")!;
        const column = bar.closest<HTMLElement>(".k2-scroll")!;
        bar.style.height = `${height ?? 48}px`;
        bar.style.position = height ? "sticky" : "static";
        bar.style.top = "0px";
        if (height) column.style.setProperty("--k2-table-offset", `${height}px`);
        else column.style.removeProperty("--k2-table-offset");
      }, height);
    for (const height of [undefined, 48, 88, undefined, 48]) {
      await bar(height);
      await settled(page);
      await through(page, height ?? 0, "Orders", true);
      await scroll(page, 400);
    }
  }));

for (const place of ["dialog", "card"] as const)
  test(`a table in a ${place} keeps its own scroll area`, () =>
    withPage({ place }, { width: 1440 }, async (page) => {
      const table = page.locator('table[aria-label="Orders"]');
      await table.waitFor();
      await settled(page);
      const look = () =>
        table.evaluate((element) => {
          const place = element.closest(".k2-table-scroll")!;
          const head = element.querySelector("thead")!;
          return {
            overflow: getComputedStyle(place).overflow,
            animation: getComputedStyle(head).animationName,
            down: head.getBoundingClientRect().top - element.getBoundingClientRect().top,
          };
        });
      const before = await look();
      expect(before).toEqual({ overflow: "auto", animation: "none", down: 0 });
      await page.evaluate((place) => {
        document.querySelector(place === "dialog" ? ".k2-dialog-body" : ".k2-pane > .k2-scroll")!.scrollTop = 500;
      }, place);
      await settled(page);
      expect(await look()).toEqual(before);
    }));

test("in an application's own area the headings stay at its top, not below what sticks in the column", () =>
  withPage({ place: "head area" }, { width: 1440 }, async (page) => {
    await helpers(page);
    await through(page);
  }));

for (const width of [1440, 390])
  test(`${width} px: groups in the phone's rows`, () =>
    withPage({ place: "section", kind: "phone groups" }, { width }, async (page) => {
      await helpers(page);
      if (width === 1440) return through(page);
      await page.evaluate(() => {
        document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 900;
      });
      await settled(page);
      const off = await page.evaluate(() => {
        const top = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect().top;
        return [...document.querySelectorAll(".k2-table-phone .k2-bar[data-group]")].filter(
          (bar) => Math.abs(bar.getBoundingClientRect().top - top) < 0.5,
        ).length;
      });
      expect(off).toBeGreaterThan(0);
    }));

test("the Tab key keeps the focused row of the phone's list below the group's heading", () =>
  withPage({ place: "section", kind: "phone groups" }, { width: 390 }, async (page) => {
    await page.evaluate(() => {
      document.querySelector(".k2-pane > .k2-scroll")!.scrollTop = 1500;
    });
    await settled(page);
    await page.evaluate(() => {
      const links = [...document.querySelectorAll<HTMLElement>(".k2-table-phone a.k2-row-open")];
      links[links.findIndex((link) => link.getBoundingClientRect().top > 250)]!.focus();
    });
    let rows = 0;
    for (let step = 0; step < 12; step++) {
      await page.keyboard.press("Shift+Tab");
      await settled(page);
      const covered = await page.evaluate(() => {
        const link = document.activeElement!;
        if (!link.matches(".k2-row-open")) return undefined;
        const row = link.getBoundingClientRect();
        return [...document.querySelectorAll(".k2-table-phone .k2-bar[data-group]")].some((bar) => {
          const box = bar.getBoundingClientRect();
          return box.top < row.top + 0.5 && box.bottom > row.top + 0.5;
        });
      });
      if (covered === undefined) continue;
      expect(covered).toBe(false);
      rows++;
    }
    expect(rows).toBeGreaterThan(8);
  }));

for (const options of [
  { width: 1440, dir: "rtl" },
  // a window of 1440 px at 200 %
  { width: 720, height: 450 },
] satisfies Options[])
  test(`${options.dir ?? "200 %"}: a wide table with a held column, and the focus in a cell out of sight`, () =>
    withPage({ place: "section", kind: "sticky", wide: true }, options, async (page) => {
      await helpers(page);
      await through(page);
      await scroll(page, 500);
      const place = page.locator(".k2-table-scroll");
      await place.evaluate((element, rtl) => {
        element.scrollLeft = rtl ? -100_000 : 100_000;
      }, options.dir === "rtl");
      await settled(page);
      right(await now(page));
      // the link of a row opens it from its first cell, which is out of sight now
      await page.locator("a.k2-row-open").nth(20).focus();
      await settled(page);
      right(await now(page));
      const seen = await page.evaluate(() => {
        const link = document.activeElement!.getBoundingClientRect();
        const head = document.querySelector(".k2-table thead")!.getBoundingClientRect();
        return link.top >= head.bottom - 1 && link.left >= 0 && link.right <= innerWidth;
      });
      expect(seen).toBe(true);
    }));
