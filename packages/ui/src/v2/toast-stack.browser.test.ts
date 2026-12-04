import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-stack.client";

// The toasts stand on what stands at the bottom of a column, also on a wide screen: a pane's foot, a SelectionBar
// with entries chosen and an UnsavedBar under them that reach into their place lift them 8 px above the bar's top, and
// then above the next one that reaches them there; otherwise they stand 16 px above the window's bottom
// (test/v2-toast-stack.client.tsx). Read from the boxes as they are drawn: form lengths, window heights, several
// toasts, a narrow column under them or beside them, two columns, a bar that comes later, a moved or unseen bar, a
// shell around the workspace and a page that scrolls.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-toast-stack.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (
  width: number,
  hash: string,
  run: (page: Page) => Promise<void>,
  { height = 700, more = "" }: { height?: number; more?: string } = {},
) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${more}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((hash) => (window.location.hash = hash), hash);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Settles, then lets two frames pass: the region measures once per frame. */
const drawn = async (page: Page) => {
  await settled(page);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};

/** Scrolls every column to its end. */
const toEnd = (page: Page) =>
  page.evaluate(() => {
    for (const column of document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")) column.scrollTop = column.scrollHeight;
  });

/** Shows `count` more toasts and waits until they stand. */
const show = async (page: Page, count = 1) => {
  const before = await page.locator(".k2-toast").count();
  for (let index = 0; index < count; index++) await page.evaluate(() => window.__k2StackToast());
  await page.waitForFunction((want) => document.querySelectorAll(".k2-toast").length >= want, before + count);
  await drawn(page);
};

const foot = ".k2-pane > .k2-scroll > [data-slot='foot']";
const lines = [
  ["foot", foot],
  ["select", ".k2-selbar[data-on]"],
  ["unsaved", ".k2-scroll > .k2-unsaved"],
] as const;

/**
 * Where the toasts stand against the line under them: `rest` 16 px above the window's bottom, `above` 8 px above the
 * line's top, else the numbers; and whether they keep clear of it.
 */
const place = (page: Page, line: string) =>
  page.evaluate((line) => {
    // the region ends with the lowest toast and starts with the highest
    const toasts = document.querySelector(".k2-toasts")!.getBoundingClientRect();
    const under = line ? document.querySelector(line)?.getBoundingClientRect() : undefined;
    const bottom = Math.round(toasts.bottom);
    const top = Math.round(toasts.top);
    const where =
      window.innerHeight - bottom === 16
        ? "rest"
        : under && Math.round(under.top) - bottom === 8
          ? "above"
          : `bottom ${bottom}, line ${under ? Math.round(under.top) : "-"}, window ${window.innerHeight}`;
    const clear =
      !under ||
      under.height === 0 ||
      bottom <= Math.round(under.top) - 8 ||
      top >= Math.round(under.bottom) ||
      toasts.right <= under.left ||
      toasts.left >= under.right;
    return { where, clear };
  }, line);

/**
 * Where the toasts stand against every bar at the bottom of a column: `rest`, `above` (8 px above one of them) or the
 * numbers, and the bars under them that they do not keep clear of.
 */
const among = (page: Page) =>
  page.evaluate(() => {
    const toasts = document.querySelector(".k2-toasts")!.getBoundingClientRect();
    const bars = [...document.querySelectorAll(".k2-pane > .k2-scroll > [data-slot='foot'], .k2-selbar[data-on], .k2-scroll > .k2-unsaved")]
      .map((bar) => bar.getBoundingClientRect())
      .filter((box) => box.height > 0 && box.right > toasts.left && box.left < toasts.right);
    const bottom = Math.round(toasts.bottom);
    const top = Math.round(toasts.top);
    const where =
      window.innerHeight - bottom === 16
        ? "rest"
        : bars.some((box) => Math.round(box.top) - bottom === 8)
          ? "above"
          : `bottom ${bottom}, bars ${bars.map((box) => Math.round(box.top)).join(" ")}`;
    const covered = bars
      .filter((box) => bottom > Math.round(box.top) - 8 && top < Math.round(box.bottom))
      .map((box) => `${Math.round(box.top)}–${Math.round(box.bottom)} under ${top}–${bottom}`);
    return { where, covered };
  });

for (const width of [1440, 1024])
  for (const [mode, line] of lines)
    test(`${width} px: a toast stands 8 px above the ${mode} line at the bottom of the column, and 16 px up without it`, async () => {
      await open(width, mode, async (page) => {
        await toEnd(page);
        await show(page);
        expect({ mode, ...(await place(page, line)) }).toEqual({ mode, where: "above", clear: true });
        await page.evaluate(() => window.__k2Bottom(false));
        await page.waitForFunction((line) => !document.querySelector(line), line);
        await drawn(page);
        expect({ mode, ...(await place(page, "")) }).toEqual({ mode, where: "rest", clear: true });
      });
    }, 20_000);

test("1440 px: forms of any length in windows of any height, with one toast or three: the toasts never cover the foot and rise only when it reaches them", async () => {
  const found: string[] = [];
  for (const height of [480, 700, 960])
    for (const fields of [2, 5, 8, 14])
      await open(
        1440,
        `foot&fields=${fields}`,
        async (page) => {
          await toEnd(page);
          for (const count of [1, 2]) {
            await show(page, count);
            const at = await place(page, foot);
            if (!at.clear || (at.where !== "rest" && at.where !== "above"))
              found.push(`${height} px high, ${fields} fields, ${count === 1 ? 1 : 3} toasts: ${at.where}, clear ${at.clear}`);
          }
        },
        { height },
      );
  expect(found).toEqual([]);
}, 60_000);

test("1440 px: a form whose foot ends far above the window's bottom keeps its toasts at rest", async () => {
  await open(1440, "foot&fields=2", async (page) => {
    await show(page, 3);
    expect(await place(page, foot)).toEqual({ where: "rest", clear: true });
  });
}, 20_000);

test("1440 px: in a 340 px column under the toasts the UnsavedBar takes its narrow form, and the toast stands 8 px above it", async () => {
  await open(
    1440,
    "unsaved",
    async (page) => {
      await toEnd(page);
      await show(page);
      expect(await place(page, ".k2-scroll > .k2-unsaved")).toEqual({ where: "above", clear: true });
    },
    { more: "#root { left: 550px; right: auto; width: 340px; }" },
  );
}, 20_000);

test("1440 px: a 340 px column beside the toasts leaves them 16 px above the window's bottom", async () => {
  await open(
    1440,
    "unsaved",
    async (page) => {
      await toEnd(page);
      await show(page);
      expect(await place(page, ".k2-scroll > .k2-unsaved")).toEqual({ where: "rest", clear: true });
    },
    { more: "#root { right: auto; width: 340px; }" },
  );
}, 20_000);

test("1440 px: two columns with their buttons at different heights: three toasts keep clear of both, wherever the second one stands", async () => {
  await open(1440, "two", async (page) => {
    await toEnd(page);
    await show(page, 3);
    const found: string[] = [];
    // the first column's buttons lift the toasts; the second form grows above its buttons, 12 px at a time, until
    // they stand at the window's bottom, so on the way they reach the lifted toasts though not their place at rest
    for (let room = 0; room <= 480; room += 12) {
      await page.evaluate((room) => {
        const second = document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll > [data-slot='foot']")[1]!;
        if (second.previousElementSibling?.matches("[data-room]")) second.previousElementSibling.remove();
        const space = document.createElement("div");
        space.dataset.room = "";
        space.style.height = `${room}px`;
        second.before(space);
      }, room);
      await drawn(page);
      const at = await among(page);
      if (at.covered.length > 0 || (at.where !== "rest" && at.where !== "above"))
        found.push(`${room} px more: ${at.where}, covers ${at.covered.join(", ")}`);
    }
    expect(found).toEqual([]);
  });
}, 60_000);

test("1440 px: a bar moved by a transform counts where it is drawn, and one that is not seen does not count", async () => {
  await open(
    1440,
    "select",
    async (page) => {
      await show(page);
      expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
    },
    { more: ".k2-ui .k2-selbar[data-on] { transform: translateY(-40px); }" },
  );
  await open(
    1440,
    "select",
    async (page) => {
      await show(page);
      expect(await place(page, "")).toEqual({ where: "rest", clear: true });
    },
    { more: ".k2-ui .k2-selbar[data-on] { visibility: hidden; }" },
  );
}, 20_000);

test("1440 px: a bar that shows while a toast stands lifts it", async () => {
  await open(1440, "select&late", async (page) => {
    await show(page);
    expect(await place(page, "")).toEqual({ where: "rest", clear: true });
    await page.evaluate(() => window.__k2Bottom(true));
    await page.locator(".k2-selbar[data-on]").waitFor();
    await drawn(page);
    expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
  });
}, 20_000);

test("1440 px: a shell's room under the workspace counts, so the toast still stands 8 px above the bar", async () => {
  await open(1440, "select", async (page) => {
    // a shell that insets its card, as Cloud's does on a wide screen
    await page.addStyleTag({ content: "#root { bottom: 8px; }" });
    await show(page);
    expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
  });
}, 20_000);

test("1440 px: a page that scrolls a workspace of its own moves only its place, and the toast follows the bar", async () => {
  await open(
    1440,
    "select",
    async (page) => {
      await page.evaluate(() => window.scrollTo(0, 180));
      await show(page);
      expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
      // only the position changes: no size, no tree; the bar stands 50 px higher
      await page.evaluate(() => window.scrollTo(0, 230));
      await drawn(page);
      expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
    },
    { more: "html, body { height: auto; } body { min-height: 1600px; } #root { position: absolute; inset: 200px 0 auto; height: 700px; }" },
  );
}, 20_000);

test("1440 px: a page with nothing at the bottom of its columns keeps its toasts 16 px above the window's bottom", async () => {
  await open(1440, "plain", async (page) => {
    await show(page);
    expect(await place(page, "")).toEqual({ where: "rest", clear: true });
  });
}, 20_000);

// the phone keeps its own stack (pane-foot, selection-bar and unsaved-bar tests): the same lines lift the toasts there
for (const [mode, line] of lines)
  test(`390 px: a toast stands above the ${mode} line, never on it`, async () => {
    await open(390, mode, async (page) => {
      await toEnd(page);
      await show(page);
      expect({ mode, clear: (await place(page, line)).clear }).toEqual({ mode, clear: true });
    });
  }, 20_000);
