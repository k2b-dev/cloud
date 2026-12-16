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
  { height = 700, more = "", still = false }: { height?: number; more?: string; still?: boolean } = {},
) => {
  // Place the column beneath the right-aligned stack for the overlap cases. A centred bar
  // on a wide page has no overlap, as checked separately below.
  const column = width >= 1024 && (hash.startsWith("select") || hash.startsWith("unsaved")) ? "#root { left: auto; width: 340px; }" : "";
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${column}${more}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((hash) => (window.location.hash = hash), hash);
    if (still) {
      // playwright clock: the toasts' five seconds stand still (installed, its time still flows; paused, it stands),
      // so a slow runner loses none of them during a long sweep; the page gets the browser's real animation frames
      // back, in which the region measures
      await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
      await page.clock.pauseAt(new Date("2026-03-02T09:00:01Z"));
      await page.evaluate(() => {
        const builtins: unknown = Reflect.get(globalThis, "__pwClock")?.builtins;
        if (!builtins || typeof builtins !== "object") throw new Error("toast-stack: Playwright's clock keeps no builtins");
        window.requestAnimationFrame = Reflect.get(builtins, "requestAnimationFrame");
        window.cancelAnimationFrame = Reflect.get(builtins, "cancelAnimationFrame");
      });
    }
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
 * line's top, else the numbers; and whether they keep clear of it, whole in the window.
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
    const inside = top >= 0 && bottom <= window.innerHeight;
    const clear =
      inside &&
      (!under ||
        under.height === 0 ||
        bottom <= Math.round(under.top) - 8 ||
        top >= Math.round(under.bottom) ||
        toasts.right <= under.left ||
        toasts.left >= under.right);
    return { where, clear };
  }, line);

/**
 * Where the toasts stand against every bar at the bottom of a column: `rest`, `above` (8 px above one of them) or the
 * numbers, whether they stand whole in the window, how many toasts show, and the bars under them that they do not keep
 * clear of.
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
    return { where, inside: top >= 0 && bottom <= window.innerHeight, shown: document.querySelectorAll(".k2-toast").length, covered };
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
    { more: "#root { left: auto; width: 340px; }" },
  );
}, 20_000);

test("1440 px: a centred bar beside the toasts leaves them 16 px above the window's bottom", async () => {
  await open(
    1440,
    "unsaved",
    async (page) => {
      await toEnd(page);
      await show(page);
      expect(await place(page, ".k2-scroll > .k2-unsaved")).toEqual({ where: "rest", clear: true });
    },
    { more: "#root { left: 0; width: auto; }" },
  );
}, 20_000);

for (const height of [700, 400])
  test(`1440 px, ${height} px high: two columns with their buttons at different heights: three toasts keep clear of both, wherever the second one stands, and never leave the window`, async () => {
    await open(
      1440,
      "two",
      async (page) => {
        await toEnd(page);
        await show(page, 3);
        const found: string[] = [];
        let over = 0;
        // the first column's buttons lift the toasts; the second form grows above its buttons, 12 px at a time, until
        // they stand at the window's bottom, so on the way they reach the lifted toasts though not their place at rest;
        // the three toasts stand the whole way (the clock stands still)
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
          const covers = at.covered.length > 0;
          if (
            at.shown !== 3 ||
            !at.inside ||
            (at.where !== "rest" && at.where !== "above") ||
            (covers && (at.where === "above" || height === 700))
          )
            found.push(`${room} px more: ${at.shown} toasts, ${at.where}, inside ${at.inside}, covers ${at.covered.join(", ")}`);
          if (covers && at.where === "rest") over++;
        }
        expect(found).toEqual([]);
        // in the low window the toasts, lifted by one foot and then by the other, would leave it on the way: there they
        // stay at rest over the bar; in the high one they always find room
        expect({ height, over: over > 0 }).toEqual({ height, over: height === 400 });
      },
      // Position the split under the stack, with the sentences wrapping as in a narrow layout.
      { height, still: true, more: "#root { left: 630px; right: -630px; } .k2-ui .k2-toast[data-compact] { width: 140px; }" },
    );
  }, 60_000);

test("1440 px: a bar moved by a transform counts where it is drawn, and one that is not seen does not count", async () => {
  await open(
    1440,
    "select",
    async (page) => {
      await show(page);
      expect(await place(page, ".k2-selbar[data-on]")).toEqual({ where: "above", clear: true });
    },
    { more: ".k2-ui .k2-selbar[data-on] { transform: translateY(-30px); }" },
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

test("1440 px: a bar that hides, shows or moves itself while a toast stands moves the toast with it", async () => {
  await open(1440, "select", async (page) => {
    await show(page);
    const bar = ".k2-selbar[data-on]";
    expect(await place(page, bar)).toEqual({ where: "above", clear: true });
    // only the bar's own style changes: no size, no tree, no scroll
    const style = (property: string, value: string) =>
      page.evaluate(
        ([property, value]) => document.querySelector<HTMLElement>(".k2-selbar[data-on]")!.style.setProperty(property!, value!),
        [property, value],
      );
    await style("visibility", "hidden");
    await drawn(page);
    expect(await place(page, "")).toEqual({ where: "rest", clear: true });
    await style("visibility", "visible");
    await drawn(page);
    expect(await place(page, bar)).toEqual({ where: "above", clear: true });
    await style("transform", "translateY(-30px)");
    await drawn(page);
    expect(await place(page, bar)).toEqual({ where: "above", clear: true });
  });
}, 20_000);

test("1440 px: toasts never leave the window: under a bar as high as the column, and three of them in a low window, they stay at rest over the bar", async () => {
  await open(
    1440,
    "foot",
    async (page) => {
      await toEnd(page);
      await show(page);
      const at = await among(page);
      expect({ where: at.where, inside: at.inside, covers: at.covered.length > 0 }).toEqual({ where: "rest", inside: true, covers: true });
    },
    { more: ".k2-ui .k2-pane > .k2-scroll > [data-slot='foot'] { height: 680px; }" },
  );
  await open(
    1440,
    "foot",
    async (page) => {
      await toEnd(page);
      await show(page, 3);
      const at = await among(page);
      expect({ where: at.where, inside: at.inside, covers: at.covered.length > 0 }).toEqual({ where: "rest", inside: true, covers: true });
    },
    { height: 195 },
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
    {
      more: "html, body { height: auto; } body { min-height: 1600px; } #root { position: absolute; inset: 200px 0 auto auto; height: 700px; }",
    },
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

for (const width of [390, 1440]) {
  test(`mixed page keeps both toast stacks reachable at ${width} px`, async () => {
    await open(width, "plain", async (page) => {
      await page.addStyleTag({ content: readFileSync(resolve(import.meta.dir, "../../dist/styles.css"), "utf8") });
      await page.evaluate(() => document.body.classList.add("k2b-ui"));
      await show(page);
      const modern = page.locator(".k2-toast").first();
      const rest = await modern.boundingBox();
      await page.evaluate(() => window.__k2ClassicFeedback());
      const legacy = page.locator(".k2b-toast[data-open]");
      await legacy.waitFor();
      await drawn(page);
      const above = await modern.boundingBox();
      const below = await legacy.boundingBox();
      expect(above!.y + above!.height).toBeLessThanOrEqual(below!.y - 7);
      await legacy.locator(".k2b-toast__close").click();
      await legacy.waitFor({ state: "detached" });
      await drawn(page);
      expect((await modern.boundingBox())!.y).toBeCloseTo(rest!.y, 0);
    });
  }, 20_000);
}
