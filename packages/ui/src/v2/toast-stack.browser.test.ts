import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-toast-stack.client";

// The toasts stand on what stands at the bottom of a column, also on a wide screen (Warenfluss 17): a pane's foot, a
// SelectionBar with entries chosen and an UnsavedBar lift them, 8 px above its top, and they stand 16 px above the
// window's bottom without one (test/v2-toast-stack.client.tsx). Read from the boxes on the page, never from numbers of
// this test.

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

const open = async (width: number, mode: string, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((mode) => (window.location.hash = mode), mode);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Shows a toast and reads its box and the box of the line under it, every column scrolled to its end. */
const read = async (page: Page, line: string) => {
  await page.evaluate(() => {
    for (const column of document.querySelectorAll<HTMLElement>(".k2-pane > .k2-scroll")) column.scrollTop = column.scrollHeight;
  });
  await page.evaluate(() => window.__k2StackToast());
  await page.locator(".k2-toast").first().waitFor();
  await settled(page);
  return page.evaluate((line) => {
    // the region ends with the lowest toast
    const toast = document.querySelector(".k2-toasts")?.getBoundingClientRect();
    const under = line ? document.querySelector(line)?.getBoundingClientRect() : undefined;
    return {
      top: toast ? Math.round(toast.top) : null,
      bottom: toast ? Math.round(toast.bottom) : null,
      lineTop: under ? Math.round(under.top) : null,
      lineBottom: under ? Math.round(under.bottom) : null,
      window: window.innerHeight,
    };
  }, line);
};

/** Hides the page's bottom line and reads the toasts once it is gone. */
const withoutLine = async (page: Page, line: string) => {
  await page.evaluate(() => window.__k2Bottom(false));
  await page.waitForFunction((line) => !document.querySelector(line), line);
  await settled(page);
  return read(page, "");
};

const foot = ".k2-pane > .k2-scroll > [data-slot='foot']";
const lines = [
  ["foot", foot],
  ["select", ".k2-selbar[data-on]"],
  ["unsaved", ".k2-scroll > .k2-unsaved"],
] as const;

for (const width of [1440, 1024])
  for (const [mode, line] of lines)
    test(`${width} px: a toast stands 8 px above the ${mode} line at the bottom of the column, and 16 px up without it`, async () => {
      await open(width, mode, async (page) => {
        const on = await read(page, line);
        expect({ mode, gap: on.lineTop === null || on.bottom === null ? null : on.lineTop - on.bottom }).toEqual({ mode, gap: 8 });
        const off = await withoutLine(page, line);
        expect({ mode, above: off.bottom === null ? null : off.window - off.bottom }).toEqual({ mode, above: 16 });
      });
    }, 20_000);

test("1440 px: a shell's room under the workspace adds to the stack, so the toast still stands 8 px above the bar", async () => {
  await open(1440, "select", async (page) => {
    // a shell that insets its card, as Cloud's does on a wide screen
    await page.addStyleTag({ content: "#root { bottom: 8px; }" });
    await settled(page);
    const on = await read(page, ".k2-selbar[data-on]");
    expect(on.lineTop === null || on.bottom === null ? null : on.lineTop - on.bottom).toBe(8);
  });
}, 20_000);

test("1440 px: the foot of a short form stands higher; the toast stands lifted as for a long one and never covers it", async () => {
  await open(1440, "short", async (page) => {
    const on = await read(page, foot);
    const bare = await withoutLine(page, foot);
    expect({
      clear:
        on.top !== null &&
        on.bottom !== null &&
        on.lineTop !== null &&
        on.lineBottom !== null &&
        (on.top >= on.lineBottom || on.bottom <= on.lineTop),
      lifted: on.bottom !== null && bare.bottom !== null && on.bottom < bare.bottom,
    }).toEqual({ clear: true, lifted: true });
  });
}, 20_000);

test("1440 px: a page with nothing at the bottom of its columns keeps its toasts 16 px above the window's bottom", async () => {
  await open(1440, "plain", async (page) => {
    const found = await read(page, "");
    expect(found.bottom === null ? null : found.window - found.bottom).toBe(16);
  });
}, 20_000);

// the phone keeps its own stack (pane-foot, selection-bar and unsaved-bar tests): the same lines lift the toasts there
for (const [mode, line] of lines)
  test(`390 px: a toast stands above the ${mode} line, never on it`, async () => {
    await open(390, mode, async (page) => {
      const on = await read(page, line);
      expect({ mode, clear: on.lineTop !== null && on.bottom !== null && on.bottom <= on.lineTop - 8 }).toEqual({ mode, clear: true });
    });
  }, 20_000);
