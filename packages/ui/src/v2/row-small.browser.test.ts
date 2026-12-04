import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-small.client";

// Small reports of the Warenfluss team about Row, Steps, RecordHead and Tabs (test/v2-row-small.client.tsx), at 1440 and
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
  options: { dark?: boolean; inset?: number } = {},
) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    if (options.dark) await page.emulateMedia({ colorScheme: "dark" });
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss(options.inset ?? 0)}</style></head><body class="k2-ui"${options.dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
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

/** The fingers' areas of the symbols at each row's end: their box (the insets count from inside the frame) and hits. */
const areas = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-row-end:has(> .k2-btn[data-icon-only])")].map((end) => {
      const row = end.closest(".k2-row")!.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 100) / 100;
      const buttons = [...end.querySelectorAll(":scope > .k2-btn[data-icon-only]")];
      return {
        row: round(row.right),
        buttons: buttons.map((button) => {
          const r = button.getBoundingClientRect();
          const s = getComputedStyle(button);
          const after = getComputedStyle(button, "::after");
          const left = r.left + parseFloat(s.borderLeftWidth) + parseFloat(after.left);
          const right = r.right - parseFloat(s.borderRightWidth) - parseFloat(after.right);
          const top = r.top + parseFloat(s.borderTopWidth) + parseFloat(after.top);
          const bottom = r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(after.bottom);
          const middle = r.top + r.height / 2;
          // what a finger hits at x: this button, another one, or nothing of the row's end
          const hit = (x: number) => {
            const at = document.elementFromPoint(x, middle);
            const index = buttons.findIndex((other) => other.contains(at));
            return index === -1 ? "none" : index;
          };
          return {
            content: after.content,
            frame: { left: round(r.left), right: round(r.right) },
            area: { left: round(left), right: round(right) },
            height: round(bottom - top),
            // a finger on the frame's first and last pixel, 9.5 px left of it, and on the row's last pixel and just past
            // it (Chromium finds nothing at a fraction of the last pixel, so the checks read whole pixels)
            hits: [hit(r.left + 1), hit(r.right - 1), hit(r.left - 9.5), hit(row.right - 1), hit(row.right + 1)],
          };
        }),
      };
    }),
  );

for (const inset of [0, 24])
  test(`390 px, touch${inset ? ", a pane in a frame with an inner edge" : ""}: the finger's area of a row's "…" is 44 px high, ends at the row's edge and meets its neighbour's in the middle`, async () => {
    await withScene(
      390,
      "record",
      async (page) => {
        const ends = await areas(page);
        expect(ends.map((end) => end.buttons.length)).toEqual([1, 1, 1, 2]);
        for (const end of ends) {
          // the row ends at the window's edge, or at the frame's inner edge
          expect(end.row).toBe(390 - inset);
          const last = end.buttons.at(-1)!;
          expect(last.area.right).toBe(end.row);
          for (const button of end.buttons) expect([button.content, button.height]).toEqual(['""', 44]);
          if (end.buttons.length === 1) {
            expect(last.area.right - last.area.left).toBe(44);
            expect(last.hits).toEqual([0, 0, 0, 0, "none"]);
          } else {
            // the 8 px between them split in half: 44 px for the first, 38 px for the last, no area over the other's frame
            const [first] = end.buttons;
            const middle = (first!.frame.right + last.frame.left) / 2;
            expect([first!.area.right, last.area.left]).toEqual([middle, middle]);
            expect([first!.area.right - first!.area.left, last.area.right - last.area.left]).toEqual([44, 38]);
            expect(first!.hits.slice(0, 3)).toEqual([0, 0, 0]);
            expect(last.hits).toEqual([1, 1, 0, 1, "none"]);
            const sides = await page.evaluate((x) => {
              const end = [...document.querySelectorAll(".k2-row-end")].filter(
                (end) => end.querySelectorAll(":scope > .k2-btn").length === 2,
              )[0]!;
              const [a, b] = [...end.querySelectorAll(":scope > .k2-btn")];
              const y = a!.getBoundingClientRect().top + a!.getBoundingClientRect().height / 2;
              const at = (px: number) => {
                const hit = document.elementFromPoint(px, y);
                return a!.contains(hit) ? 0 : b!.contains(hit) ? 1 : "none";
              };
              return [at(x - 1), at(x + 1)];
            }, middle);
            expect(sides).toEqual([0, 1]);
          }
        }
      },
      { inset },
    );
  });

test('1440 px, a mouse: a row\'s "…" keeps its own size', async () => {
  await withScene(1440, "record", async (page) => {
    const contents = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-row-end > .k2-btn[data-icon-only]")].map((button) => getComputedStyle(button, "::after").content),
    );
    expect(contents).toEqual(["none", "none", "none", "none", "none"]);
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
    test(`${width} px${dark ? ", dark" : ""}: a link in a row's title keeps its whole focus ring, in rows of one, two and three lines and longer than its line, and nothing moves`, async () => {
      await withScene(
        width,
        "record",
        async (page) => {
          for (const name of ["Beleg 2026-119", "Beleg 2026-121", "Beleg 2026-120", "Beleg 2026-122"]) {
            const link = page.getByRole("link", { name: new RegExp(`^${name}`) });
            const place = () =>
              link.evaluate((element) => {
                const row = element.closest(".k2-row")!.getBoundingClientRect();
                const title = element.getBoundingClientRect();
                return [row.top, row.height, title.left, title.top, title.width];
              });
            const before = await place();
            // the long one is longer than its line and cut with "…", before and during the focus
            const long = name === "Beleg 2026-122";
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
      // row v1 is the first long one: its title and its second line
      for (const name of [/^Beleg v0$/, /^Beleg v1 /, /^Kasse v1 /]) {
        const link = page.getByRole("link", { name });
        const long = name.source !== "^Beleg v0$";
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
  test(`${width} px: title and time share a baseline, and a record's head, its steps and its rows start at one edge`, async () => {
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
        const off = [...document.querySelectorAll(".k2-row")]
          .filter((row) => row.querySelector(".k2-row-time"))
          .map((row) => base(row.querySelector(".k2-row-title")!) - base(row.querySelector(".k2-row-time")!));
        const left = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left;
        return {
          rows: off.length,
          off: off.filter((value) => Math.abs(value) > 0.01),
          edges: [left('[data-k2-part="RecordHead"] .k2-mk'), left(".k2-step > :first-child"), left(".k2-row-lead > *")],
        };
      });
      expect(measured.rows).toBe(11);
      expect(measured.off).toEqual([]);
      const edge = width < 768 ? 16 : 21;
      expect(measured.edges).toEqual([edge, edge, edge]);
    });
  });

test("390 px: the tabs of a list head are 44 px high; as one block with its filters, the line takes the filters' height", async () => {
  const height = (page: Page, selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((element) => element.getBoundingClientRect().height);
  await withScene(390, "tabs", async (page) => {
    expect(await height(page, ".k2-tab")).toBe(44);
  });
  await withScene(390, "block", async (page) => {
    expect(await page.locator('[data-slot="head"]').getAttribute("data-block")).toBe("line");
    const [tab, filters] = [await height(page, ".k2-tab"), await height(page, ".k2-fbar")];
    // the filters' row and the head's line under it
    expect(tab).toBe(filters + 1);
    expect(tab).toBeLessThan(56);
  });
});
