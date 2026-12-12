import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-small.client";

// Small reports of a consuming app about Row, Steps, RecordHead and Tabs (test/v2-row-small.client.tsx), at 1440 and
// 390 px, in Chromium and WebKit: a finger's area of a row's "…" ends at the row's edge and meets its neighbour's in
// the middle, a link in a row's title keeps its whole focus ring (also in a line cut with "…", in a list and in a
// virtual list of two lines, light and dark), title and time share a baseline, a record's head, its steps and its rows start at one
// edge, and the tabs of a list head are 44 px high on the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// `inset` puts the workspace into a frame with its own inner edge, as a pane embedded in a side panel
const testCss = (inset: number) =>
  `html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 ${inset}px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }`;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-small.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Scene = "record" | "virtual" | "block" | "tabs";
const withScene = async (
  width: number,
  scene: Scene,
  run: (page: Page) => Promise<void>,
  options: { dark?: boolean; inset?: number; rtl?: boolean } = {},
) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    if (options.dark) await page.emulateMedia({ colorScheme: "dark" });
    await page.setContent(
      `<!doctype html><html lang="${options.rtl ? "ar" : "de"}"${options.rtl ? ' dir="rtl"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss(options.inset ?? 0)}</style></head><body class="k2-ui"${options.dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
    );
    await page.evaluate((name) => (window.__k2RowScene = name), scene);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/**
 * The fingers' areas of the symbols at each row's end, along the line as it reads: from the row's start towards its
 * end, mirrored for a row read from right to left. Their box (the insets count from inside the frame) and what a finger
 * hits along the line.
 */
const areas = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-row-end:has(> .k2-btn[data-icon-only])")].map((end) => {
      const rtl = getComputedStyle(end).direction === "rtl";
      const width = document.documentElement.clientWidth;
      // a place along the line as it reads, and back to the window
      const along = (x: number) => (rtl ? width - x : x);
      const round = (value: number) => Math.round(value * 100) / 100;
      const span = (r: { left: number; right: number }) =>
        rtl ? { start: round(width - r.right), end: round(width - r.left) } : { start: round(r.left), end: round(r.right) };
      const row = span(end.closest(".k2-row")!.getBoundingClientRect());
      const buttons = [...end.querySelectorAll(":scope > .k2-btn[data-icon-only]")];
      const middle = buttons[0]!.getBoundingClientRect().top + buttons[0]!.getBoundingClientRect().height / 2;
      // what a finger hits at a place along the line: one of these buttons, or nothing of the row's end
      const hit = (x: number) => {
        const at = document.elementFromPoint(along(x), middle);
        const index = buttons.findIndex((other) => other.contains(at));
        return index === -1 ? "none" : index;
      };
      const frames = buttons.map((button) => span(button.getBoundingClientRect()));
      return {
        row: row.end,
        buttons: buttons.map((button, index) => {
          const r = button.getBoundingClientRect();
          const s = getComputedStyle(button);
          const after = getComputedStyle(button, "::after");
          const area = span({
            left: r.left + parseFloat(s.borderLeftWidth) + parseFloat(after.left),
            right: r.right - parseFloat(s.borderRightWidth) - parseFloat(after.right),
          });
          const top = r.top + parseFloat(s.borderTopWidth) + parseFloat(after.top);
          const bottom = r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(after.bottom);
          const frame = frames[index]!;
          const next = frames[index + 1];
          const gap = next && (frame.end + next.start) / 2;
          return {
            content: after.content,
            frame,
            area,
            height: round(bottom - top),
            width: round(area.end - area.start),
            // a finger on the frame's first and last pixel (Chromium finds nothing at a fraction of the window's last
            // pixel, so the checks read whole pixels)
            own: [hit(frame.start + 1), hit(frame.end - 1)],
            // the middle of the gap to the next one, and a finger 1 px either side of it
            gap: gap === undefined ? undefined : { middle: gap, hits: [hit(gap - 1), hit(gap + 1)] },
            // 9.5 px before the frame, and the row's last pixel and the one past it
            before: hit(frame.start - 9.5),
            edge: [hit(row.end - 1), hit(row.end + 1)],
          };
        }),
      };
    }),
  );

for (const rtl of [false, true])
  for (const inset of [0, 24])
    test(`390 px, touch${rtl ? ", right to left" : ""}${inset ? ", a pane in a frame with an inner edge" : ""}: the finger's area of a row's "…" is 44 px high, ends at the row's edge and meets its neighbours' in the middle`, async () => {
      await withScene(
        390,
        "record",
        async (page) => {
          const ends = await areas(page);
          expect(ends.map((end) => end.buttons.length)).toEqual([1, 1, 1, 2, 3]);
          for (const end of ends) {
            // the row ends at the window's edge, or at the frame's inner edge
            expect(end.row).toBe(390 - inset);
            const count = end.buttons.length;
            const last = end.buttons.at(-1)!;
            expect(last.area.end).toBe(end.row);
            expect(last.edge).toEqual([count - 1, "none"]);
            // alone 44 px; of several, the first 44, one between two 36 and the last 38
            expect(end.buttons.map((button) => button.width)).toEqual(
              count === 1 ? [44] : end.buttons.map((_, index) => (index === 0 ? 44 : index === count - 1 ? 38 : 36)),
            );
            end.buttons.forEach((button, index) => {
              expect([button.content, button.height]).toEqual(['""', 44]);
              expect(button.own).toEqual([index, index]);
              if (index === 0) expect(button.before).toBe(0);
              // the gap of 8 px is split in its middle: no area over the other's frame
              const next = end.buttons[index + 1];
              if (next) {
                expect([button.area.end, next.area.start]).toEqual([button.gap!.middle, button.gap!.middle]);
                expect(button.gap!.hits).toEqual([index, index + 1]);
              }
            });
          }
        },
        { inset, rtl },
      );
    });

test('1440 px, a mouse: a row\'s "…" keeps its own size', async () => {
  await withScene(1440, "record", async (page) => {
    const contents = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-row-end > .k2-btn[data-icon-only]")].map((button) => getComputedStyle(button, "::after").content),
    );
    expect(contents).toEqual(Array(8).fill("none"));
  });
});

/** Tabs to `link` and returns what clips its focus ring, the ring's growth, and whether the link is cut with "…". */
const focusRing = async (page: Page, link: Locator) => {
  for (let tab = 0; tab < 40 && !(await link.evaluate((element) => element === document.activeElement)); tab++)
    await page.keyboard.press("Tab");
  await settled(page);
  expect(await link.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  return link.evaluate((element) => {
    const style = getComputedStyle(element);
    const r = element.getBoundingClientRect();
    const grow = style.outlineStyle === "none" ? 0 : parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset || "0");
    const ring = { l: r.left - grow, r: r.right + grow, t: r.top - grow, b: r.bottom + grow };
    const out: string[] = [];
    for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
      const s = getComputedStyle(at);
      if (s.overflowX === "visible" && s.overflowY === "visible") continue;
      const c = at.getBoundingClientRect();
      if (c.left > ring.l + 0.01 || c.right < ring.r - 0.01 || c.top > ring.t + 0.01 || c.bottom < ring.b - 0.01)
        out.push(
          `${at.className} cuts the ring ${JSON.stringify(ring)} at ${JSON.stringify({ l: c.left, r: c.right, t: c.top, b: c.bottom })}`,
        );
    }
    return { grow, out, color: style.outlineColor };
  });
};
/** Whether an element's words go past its box, cut with "…" (a box of its own that cuts, not an inline run). */
const cut = (link: Locator) =>
  link.evaluate((element) => {
    const style = getComputedStyle(element);
    return style.textOverflow === "ellipsis" && style.overflowX === "hidden" && element.scrollWidth > element.clientWidth;
  });

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} px${dark ? ", dark" : ""}: a link in a row's title keeps its whole focus ring, in rows of one, two and three lines, longer than its line, after words (also with a line break in them) and beside a second link, and nothing moves`, async () => {
      await withScene(
        width,
        "record",
        async (page) => {
          // the long ones: alone in the line, after "Von ", after "Von\nImport ", and two in one line ("Beleg A und Beleg B")
          const longOnes = ["Beleg 2026-122", "Kunde", "Lieferant", "Beleg A", "Beleg B"];
          // in the order of the page, as the focus moves through them with Tab
          const names = ["Beleg 2026-119", "Beleg 2026-120", "Beleg 2026-121", ...longOnes, "Beleg 2026-124", "Herrn Ott"];
          for (const name of names) {
            const link = page.getByRole("link", { name: new RegExp(`^${name}`) });
            // the later rows lie below the pane's fold: bring the row to the middle first, so the focus scrolls nothing
            // and the window's edge cuts no ring
            await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
            const place = () =>
              link.evaluate((element) => {
                const row = element.closest(".k2-row")!.getBoundingClientRect();
                const title = element.getBoundingClientRect();
                return [row.top, row.height, title.left, title.top, title.width];
              });
            const before = await place();
            // a long one is longer than what is left of its line and cut with "…", before and during the focus
            const long = longOnes.includes(name);
            if (long) expect(await cut(link)).toBe(true);
            const ring = await focusRing(page, link);
            expect(await place()).toEqual(before);
            if (long) expect(await cut(link)).toBe(true);
            expect(ring.grow).toBeGreaterThan(0);
            expect(ring.color).not.toBe("rgba(0, 0, 0, 0)");
            expect(ring.out).toEqual([]);
          }
        },
        { dark },
      );
    });

for (const width of [1440, 390])
  test(`${width} px: in a virtual list each row is its slot, its lines are cut with "…", and a link in them keeps its whole focus ring while nothing moves`, async () => {
    await withScene(width, "virtual", async (page) => {
      const slots = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-virtual-item")].slice(0, 6).map((slot) => {
            const box = slot.getBoundingClientRect();
            const row = slot.querySelector(".k2-row")!.getBoundingClientRect();
            return [box.top, box.height, row.height];
          }),
        );
      const before = await slots();
      expect(before.length).toBe(6);
      // one slot height, each row as high as its slot, each slot right under the one before
      const height = before[0]![1]!;
      for (const [index, [top, slot, row]] of before.entries()) {
        expect([slot, row]).toEqual([height, height]);
        if (index > 0) expect(top).toBe(before[index - 1]![0]! + height);
      }
      // the words before the link of a second line ("Von ", in the long rows "Von\nImport " with a line break) stay on one
      // line, and each second line is as high as the first row's: nothing runs out of its slot
      const seconds = await page.evaluate(() =>
        [...document.querySelectorAll(".k2-virtual-item")].slice(0, 6).map((slot) => {
          const line = slot.querySelector(".k2-row-l2")!;
          let text = line.querySelector("a")!.previousSibling;
          while (text && text.nodeType !== Node.TEXT_NODE) text = text.previousSibling;
          const words = document.createRange();
          words.setStart(text!, 0);
          words.setEnd(text!, text!.textContent!.trimEnd().length);
          return {
            height: line.getBoundingClientRect().height,
            lines: new Set([...words.getClientRects()].map((rect) => Math.round(rect.top))).size,
          };
        }),
      );
      for (const second of seconds) expect(second).toEqual({ height: seconds[0]!.height, lines: 1 });
      // row v1 is the first long one: its title, and its second line, where the link follows "Von "
      for (const name of [/^Beleg v0$/, /^Kasse v0$/, /^Beleg v1 /, /^Kasse v1 /]) {
        const link = page.getByRole("link", { name });
        const long = name.source.endsWith(" ");
        expect(await cut(link)).toBe(long);
        const ring = await focusRing(page, link);
        expect(await cut(link)).toBe(long);
        expect(await slots()).toEqual(before);
        expect(ring.grow).toBeGreaterThan(0);
        expect(ring.out).toEqual([]);
      }
    });
  });

for (const width of [1440, 390])
  test(`${width} px: title, the words of each link in it (whatever their type role) and time share a baseline, words before a link stay on one line a space's width before it (also with a line break in them), and a record's head, its steps and its rows start at one edge`, async () => {
    await withScene(width, "record", async (page) => {
      const measured = await page.evaluate(() => {
        const base = (element: Element) => {
          const probe = document.createElement("span");
          probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
          element.append(probe);
          const y = probe.getBoundingClientRect().bottom;
          probe.remove();
          return y;
        };
        const rows = [...document.querySelectorAll(".k2-row")].filter((row) => row.querySelector(".k2-row-time"));
        const off = rows.flatMap((row) => {
          const time = base(row.querySelector(".k2-row-time")!);
          const title = row.querySelector(".k2-row-title")!;
          return [title, ...title.querySelectorAll("a")].map((part) => ({
            part: part.textContent?.slice(0, 16),
            off: Math.round((base(part) - time) * 100) / 100,
          }));
        });
        // the words before a link ("Von ", and "Von\nImport " with a line break in them): one line, a space's width in
        // the line's own type before the link, and the row as high as without the break
        const space = (line: Element) => {
          const probe = document.createElement("span");
          probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
          line.append(probe);
          probe.textContent = "a a";
          const wide = probe.getBoundingClientRect().width;
          probe.textContent = "aa";
          const narrow = probe.getBoundingClientRect().width;
          probe.remove();
          return wide - narrow;
        };
        const before = (href: string) => {
          const link = document.querySelector(`a[href="${href}"]`)!;
          const text = link.previousSibling!;
          const words = document.createRange();
          words.setStart(text, 0);
          words.setEnd(text, text.textContent!.trimEnd().length);
          const gap = link.getBoundingClientRect().left - words.getBoundingClientRect().right;
          return {
            lines: new Set([...words.getClientRects()].map((rect) => Math.round(rect.top))).size,
            gap: Math.round((gap - space(link.parentElement!)) * 100) / 100,
            row: link.closest(".k2-row")!.getBoundingClientRect().height,
          };
        };
        const left = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left;
        return {
          rows: rows.length,
          links: off.length - rows.length,
          off: off.filter((entry) => Math.abs(entry.off) > 0.01),
          prefixes: [before("#von"), before("#import")],
          edges: [left('[data-k2-part="RecordHead"] .k2-mk'), left(".k2-step > :first-child"), left(".k2-row-lead > *")],
        };
      });
      expect(measured.rows).toBe(17);
      expect(measured.links).toBe(10);
      expect(measured.off).toEqual([]);
      const [von, imported] = measured.prefixes;
      // `gap` is the gap less a space: within a pixel of none
      for (const prefix of measured.prefixes) {
        expect(prefix.lines).toBe(1);
        expect(Math.abs(prefix.gap)).toBeLessThanOrEqual(1);
      }
      expect(imported!.row).toBe(von!.row);
      const edge = width < 1024 ? 16 : 21;
      expect(measured.edges).toEqual([edge, edge, edge]);
    });
  });

test("390 px: the tabs of a list head are 44 px high; as one block with its filters, the line takes the filters' row", async () => {
  const box = (page: Page, selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const { height, bottom } = element.getBoundingClientRect();
        return { height, bottom };
      });
  await withScene(390, "tabs", async (page) => {
    expect((await box(page, ".k2-tab")).height).toBe(44);
  });
  await withScene(390, "block", async (page) => {
    expect(await page.locator('[data-slot="head"]').getAttribute("data-block")).toBe("line");
    const [bar, tab, filters] = [await box(page, '[data-slot="head"] > .k2-bar'), await box(page, ".k2-tab"), await box(page, ".k2-fbar")];
    // the tabs take the row and the head's line under it; the quiet filters stand in the row's band of 40 px at its
    // bottom, on the tabs' words (tab-line.browser.test.ts), over that line
    expect([tab.height, filters.height, tab.bottom - filters.bottom]).toEqual([bar.height, 40, 1]);
    expect(tab.height).toBeLessThan(56);
  });
});
