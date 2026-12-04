import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-small.client";

// Small reports of the Warenfluss team about Row, Steps, RecordHead and Tabs (test/v2-row-small.client.tsx), at 1440 and
// 390 px, in Chromium and WebKit: a finger's area of a row's "…" ends at the window's edge, a link in a row's title
// keeps its whole focus ring (also in a line cut with "…"), title and time share a baseline, a record's head, its
// steps and its rows start at one edge, and the tabs of a list head are 44 px high on the phone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-small.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withScene = async (width: number, scene: "record" | "block" | "tabs", run: (page: Page) => Promise<void>) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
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

test("390 px, touch: the finger's area of a row's \"…\" is 44 px and ends at the window's edge", async () => {
  await withScene(390, "record", async (page) => {
    const areas = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-row-end > .k2-btn[data-icon-only]")].map((button) => {
        const r = button.getBoundingClientRect();
        const s = getComputedStyle(button);
        const after = getComputedStyle(button, "::after");
        // the area's insets count from inside the button's frame
        const left = r.left + parseFloat(s.borderLeftWidth) + parseFloat(after.left);
        const right = r.right - parseFloat(s.borderRightWidth) - parseFloat(after.right);
        const top = r.top + parseFloat(s.borderTopWidth) + parseFloat(after.top);
        const bottom = r.bottom - parseFloat(s.borderBottomWidth) - parseFloat(after.bottom);
        const middle = r.top + r.height / 2;
        const at = (x: number) => button.contains(document.elementFromPoint(x, middle));
        return {
          content: after.content,
          size: [Math.round((right - left) * 100) / 100, Math.round((bottom - top) * 100) / 100],
          right: Math.round(right * 100) / 100,
          // a finger at the window's last pixel and 10 px left of the button still hits it (Chromium finds nothing at a
          // fraction of the last pixel, so the check reads its left edge)
          edge: at(window.innerWidth - 1),
          before: at(r.left - 9.5),
        };
      }),
    );
    expect(areas.length).toBe(3);
    for (const area of areas) expect(area).toEqual({ content: '""', size: [44, 44], right: 390, edge: true, before: true });
  });
});

test('1440 px, a mouse: a row\'s "…" keeps its own size', async () => {
  await withScene(1440, "record", async (page) => {
    const contents = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-row-end > .k2-btn[data-icon-only]")].map((button) => getComputedStyle(button, "::after").content),
    );
    expect(contents).toEqual(["none", "none", "none"]);
  });
});

for (const width of [1440, 390])
  test(`${width} px: a link in a row's title keeps its whole focus ring, in rows of one, two and three lines, and nothing moves`, async () => {
    await withScene(width, "record", async (page) => {
      for (const name of ["Beleg 2026-119", "Beleg 2026-121", "Beleg 2026-120"]) {
        const link = page.getByRole("link", { name, exact: true });
        const place = () =>
          link.evaluate((element) => {
            const row = element.closest(".k2-row")!.getBoundingClientRect();
            const title = element.getBoundingClientRect();
            return [row.top, row.height, title.left, title.top, title.width];
          });
        const before = await place();
        for (let tab = 0; tab < 40 && !(await link.evaluate((element) => element === document.activeElement)); tab++)
          await page.keyboard.press("Tab");
        await settled(page);
        expect(await link.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
        expect(await place()).toEqual(before);
        const cuts = await link.evaluate((element) => {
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
          return { grow, out };
        });
        expect(cuts.grow).toBeGreaterThan(0);
        expect(cuts.out).toEqual([]);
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
      expect(measured.rows).toBe(9);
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
