import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-progress-tray.client";
import { measureV2Layout } from "./testing";

// The ProgressTray (test/v2-progress-tray.client.tsx): a folder that uploads into itself while the person goes on. It
// floats at the end of its pane and moves nothing in the list, stands above the SelectionBar and, on the phone, above
// the floating main action, folds its list on Escape, takes no focus when it comes, and says how far it is in one
// polite sentence. `PROGRESS_TRAY_SHOTS=<dir>` keeps a picture of each state.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
const shots = process.env.PROGRESS_TRAY_SHOTS;
// for the pictures only: the built fonts, so the symbols show as people see them
const dist = resolve(import.meta.dir, "../../dist");
const fonts = shots
  ? readFileSync(join(dist, "onest.css"), "utf8").replaceAll("./fonts/", "http://tray.test/fonts/") +
    readFileSync(join(dist, "tabler.css"), "utf8").replace(/\.\/(tabler-icons-[\w-]+\.woff2)(\?[^)]*)?/, "http://tray.test/$1")
  : "";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-progress-tray.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  run: (page: Page) => Promise<void>,
  search = "",
  before?: (page: Page) => Promise<void>,
  height = width < 1024 ? 844 : 900,
) => {
  const page = await browser.newPage({ viewport: { width, height } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://tray.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/fonts/") || path.startsWith("/tabler-icons"))
      return route.fulfill({ body: readFileSync(join(dist, `.${path}`)) });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}${fonts}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    });
  });
  try {
    await page.goto(`http://tray.test/ordner${search}`);
    await before?.(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settled(page);
  await page.screenshot({ path: join(shots, `${name}-${page.viewportSize()!.width}.png`) });
};

const box = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width };
    });

for (const width of [1440, 390])
  test(`${width}: the tray floats at the end of its pane, moves nothing, and stands above the SelectionBar`, async () => {
    await withPage(width, async (page) => {
      await shoot(page, "tray");
      const pane = await box(page, ".k2-pane");
      const tray = await box(page, ".k2-tray");
      // inside its pane, at the bottom right on a wide screen, across the pane on the phone
      expect(tray.right).toBeLessThanOrEqual(pane.right);
      expect(tray.bottom).toBeLessThanOrEqual(pane.bottom);
      if (width < 1024) {
        expect(Math.round(tray.left - pane.left)).toBe(12);
        expect(Math.round(pane.right - tray.right)).toBe(12);
        // above the floating main action, never on it
        const fab = await box(page, ".k2-fab");
        expect(tray.bottom).toBeLessThanOrEqual(fab.top - 8);
      } else {
        expect(Math.round(pane.right - tray.right)).toBe(16);
        expect(tray.width).toBeLessThanOrEqual(380);
      }
      // it floats: the list is as tall with it as without it
      const list = () =>
        page
          .locator(".k2-scroll")
          .first()
          .evaluate((element) => element.scrollHeight);
      const withTray = await list();
      await page.evaluate(() => window.__tray.shown(false));
      await settled(page);
      expect(await list()).toBe(withTray);
      await page.evaluate(() => window.__tray.shown(true));
      // while rows are chosen it stands above the SelectionBar (and the floating action gives way on the phone)
      await page.evaluate(() => window.__tray.choose(3));
      await page.locator(".k2-selbar[data-on]").waitFor();
      await settled(page);
      await shoot(page, "tray-selection");
      const bar = await box(page, ".k2-selbar");
      const above = await box(page, ".k2-tray");
      expect(above.bottom).toBeLessThanOrEqual(bar.top - 8);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    });
  });

for (const width of [1440, 390])
  test(`${width}: with changes unsaved the tray stands above the UnsavedBar, and the layout check finds a tray on a bar`, async () => {
    await withPage(width, async (page) => {
      await page.evaluate(() => window.__tray.unsaved(true));
      await page.locator(".k2-unsaved").waitFor();
      await settled(page);
      await shoot(page, "tray-unsaved");
      const bar = await box(page, ".k2-unsaved");
      expect((await box(page, ".k2-tray")).bottom).toBeLessThanOrEqual(bar.top - 8);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      // a tray put on the bar is found: the check compares the floating layers with each other
      await page.addStyleTag({ content: ".k2-ui .k2-tray { bottom: 22px !important; left: 30% !important; right: auto !important; }" });
      await settled(page);
      const problems = (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems;
      expect(problems.some((problem) => /k2-tray.*k2-unsaved.*lie over each other/.test(problem))).toBe(true);
    });
  });

test("390: the floating layers stand on one stack: the UnsavedBar, the action, the tray, a toast, each above the one under it", async () => {
  await withPage(390, async (page) => {
    await page.evaluate(() => window.__tray.unsaved(true));
    await page.locator(".k2-unsaved").waitFor();
    await page.evaluate(() => window.__tray.toast());
    await page.locator(".k2-toast").waitFor();
    await settled(page);
    await shoot(page, "tray-stack");
    const bar = await box(page, ".k2-unsaved");
    const fab = await box(page, ".k2-fab");
    const tray = await box(page, ".k2-tray");
    const toast = await box(page, ".k2-toast");
    expect(fab.bottom).toBeLessThanOrEqual(bar.top - 8);
    expect(tray.bottom).toBeLessThanOrEqual(fab.top - 8);
    expect(toast.bottom).toBeLessThanOrEqual(tray.top - 8);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

/**
 * The visible part of the window as a phone's keyboard of `covered` px leaves it, before the tray comes; `panned` px of
 * the page stand above it, as when iOS pans the page down to a field.
 */
const keyboard =
  (height: number, covered: number, width = 390, panned = 0) =>
  (page: Page) =>
    page.evaluate(
      ([height, covered, width, panned]) => {
        const visible = Object.assign(new EventTarget(), {
          height: height - covered - panned,
          offsetTop: panned,
          width,
          offsetLeft: 0,
          scale: 1,
        });
        Object.defineProperty(window, "visualViewport", { value: visible, configurable: true });
      },
      [height, covered, width, panned] as const,
    );

/** An open keyboard of `covered` px as core writes it on the toasts' region, with the height of the part on screen. */
const keyboardOnToasts = (page: Page, covered: number, visible: number) =>
  page.locator(".k2-toasts").evaluate(
    (region: HTMLElement, [covered, visible]) => {
      region.style.setProperty("--keyboard-inset", `${covered}px`);
      region.style.setProperty("--visual-viewport-height", `${visible}px`);
    },
    [covered, visible] as const,
  );

test("390 × 667: while iOS pans the page down to a field, the tray's head and a toast stay in the part on screen", async () => {
  await withPage(
    390,
    async (page) => {
      await page.evaluate(() => window.__tray.toast());
      await page.locator(".k2-toast").waitFor();
      // on screen: 200 to 367 px of the page, the keyboard covers the 300 px below
      await keyboardOnToasts(page, 300, 167);
      await settled(page);
      await shoot(page, "tray-panned");
      const head = await box(page, ".k2-tray-head");
      const tray = await box(page, ".k2-tray");
      const toast = await box(page, ".k2-toast");
      expect(tray.bottom).toBeLessThanOrEqual(667 - 300 - 16);
      expect(head.top).toBeGreaterThanOrEqual(200);
      expect(toast.top).toBeGreaterThanOrEqual(200 + 8);
      expect(toast.bottom).toBeLessThanOrEqual(tray.top - 8);
    },
    "?unsaved&many",
    keyboard(667, 300, 390, 200),
    667,
  );
});

test("320 × 480: while iOS pans the page down, a toast over a tray stays in the part on screen", async () => {
  await withPage(
    320,
    async (page) => {
      await page.evaluate(() => window.__tray.toast("Die Freigabe „Fotos Baustelle Küche“ wurde an Petra Lindqvist gesendet"));
      await page.locator(".k2-toast").waitFor();
      // on screen: 50 to 180 px of the page
      await keyboardOnToasts(page, 300, 130);
      await settled(page);
      const head = await box(page, ".k2-tray-head");
      const toast = await box(page, ".k2-toast");
      expect(head.top).toBeGreaterThanOrEqual(50);
      expect(head.bottom).toBeLessThanOrEqual(180);
      expect(toast.top).toBeGreaterThanOrEqual(50 + 8);
      expect(toast.bottom).toBeLessThanOrEqual(180);
    },
    "?unsaved&many",
    keyboard(480, 300, 320, 50),
    480,
  );
});

test("390 × 667: with the keyboard open, the UnsavedBar, the action and many files, the tray's head and a toast stay in sight", async () => {
  await withPage(
    390,
    async (page) => {
      await page.evaluate(() => window.__tray.toast());
      await page.locator(".k2-toast").waitFor();
      // an open keyboard: core writes its height on the toasts' region (as menus.browser.test.ts does)
      await page.locator(".k2-toasts").evaluate((region: HTMLElement) => region.style.setProperty("--keyboard-inset", "300px"));
      await settled(page);
      await shoot(page, "tray-stack-keyboard");
      const pane = await box(page, ".k2-pane");
      const head = await box(page, ".k2-tray-head");
      const tray = await box(page, ".k2-tray");
      const toast = await box(page, ".k2-toast");
      // the tray stands above the keyboard, its head whole within the pane, the toast above it and within the window
      expect(tray.bottom).toBeLessThanOrEqual(667 - 300 - 16);
      expect(head.top).toBeGreaterThanOrEqual(pane.top);
      expect(toast.bottom).toBeLessThanOrEqual(tray.top - 8);
      expect(toast.top).toBeGreaterThanOrEqual(0);
    },
    "?unsaved&many",
    keyboard(667, 300),
    667,
  );
});

test("320 × 480: with the keyboard open and the stack under it, the tray's head stays whole and the list gives way", async () => {
  await withPage(
    320,
    async (page) => {
      await page.evaluate(() => window.__tray.toast());
      await page.locator(".k2-toast").waitFor();
      await page.locator(".k2-toasts").evaluate((region: HTMLElement) => region.style.setProperty("--keyboard-inset", "300px"));
      await settled(page);
      await shoot(page, "tray-small-keyboard");
      const head = await box(page, ".k2-tray-head");
      const tray = await box(page, ".k2-tray");
      const toast = await box(page, ".k2-toast");
      // the head with its controls stands whole above the keyboard, within the window
      expect(head.bottom - head.top).toBe(56);
      expect(head.top).toBeGreaterThanOrEqual(tray.top);
      expect(head.top).toBeGreaterThanOrEqual(0);
      expect(tray.bottom).toBeLessThanOrEqual(480 - 300 - 16);
      await page.locator(".k2-tray-head > .k2-btn").first().waitFor({ state: "visible" });
      // the toast within the window, above the tray
      expect(toast.top).toBeGreaterThanOrEqual(0);
      expect(toast.bottom).toBeLessThanOrEqual(tray.top - 8);
    },
    "?unsaved&many",
    keyboard(480, 300, 320),
    480,
  );
});

test("390 × 667: a toast of three lines over a full tray stays within the window, above the tray", async () => {
  await withPage(
    390,
    async (page) => {
      await page.evaluate(() =>
        window.__tray.toast(
          "Die Freigabe „Fotos Baustelle Küche Lindqvist“ wurde an Petra Lindqvist, Felix Thal und Jonas Kern gesendet und läuft am 05.12. ab",
        ),
      );
      await page.locator(".k2-toast").waitFor();
      await page.locator(".k2-toasts").evaluate((region: HTMLElement) => region.style.setProperty("--keyboard-inset", "300px"));
      await settled(page);
      await shoot(page, "tray-toast-lines");
      const tray = await box(page, ".k2-tray");
      const toast = await box(page, ".k2-toast");
      expect(toast.bottom - toast.top).toBeGreaterThan(60);
      expect(toast.top).toBeGreaterThanOrEqual(0);
      expect(toast.bottom).toBeLessThanOrEqual(tray.top - 8);
      expect((await box(page, ".k2-tray-head")).top).toBeGreaterThanOrEqual(0);
    },
    "?unsaved&many",
    keyboard(667, 300),
    667,
  );
});

test("390: a second tray that hides or leaves takes back only its own room, never the first one's", async () => {
  await withPage(390, async (page) => {
    await page.evaluate(() => window.__tray.toast());
    await page.locator(".k2-toast").waitFor();
    const above = async () => {
      await settled(page);
      expect((await box(page, ".k2-toast")).bottom).toBeLessThanOrEqual((await box(page, ".k2-tray")).top - 8);
    };
    await above();
    // a hidden tray measures nothing: its room is none, the first one's stays
    await page.evaluate(() => window.__tray.other(true));
    await above();
    await page.evaluate(() => window.__tray.other(false));
    await above();
    // the first one leaving takes its room with it
    await page.evaluate(() => window.__tray.shown(false));
    await settled(page);
    expect(await page.locator(".k2-ws").evaluate((workspace: HTMLElement) => workspace.style.getPropertyValue("--k2-stack-tray"))).toBe("");
  });
});

test("390: a tray in the server's markup, outside an island, takes its place on the stack once the page attaches it", async () => {
  await withPage(
    390,
    async (page) => {
      await page.waitForFunction(
        () => (document.querySelector<HTMLElement>(".k2-ws")?.style.getPropertyValue("--k2-stack-tray") ?? "") !== "",
      );
      const tray = await box(page, ".k2-tray");
      const room = await page.locator(".k2-ws").evaluate((workspace: HTMLElement) => workspace.style.getPropertyValue("--k2-stack-tray"));
      expect(room).toBe(`${Math.ceil(tray.bottom - tray.top) + 8}px`);
      // and above the keyboard as well: the visible part of the window places it
      expect(tray.bottom).toBeLessThanOrEqual(844 - 300 - 16);
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    },
    "?static&unsaved",
    keyboard(844, 300),
  );
});

test("390: an open on-screen keyboard lifts the tray above it, within what stays in sight", async () => {
  await withPage(
    390,
    async (page) => {
      await settled(page);
      await shoot(page, "tray-keyboard");
      const tray = await box(page, ".k2-tray");
      // the keyboard covers the lowest 300 px of the 844 px window
      expect(tray.bottom).toBeLessThanOrEqual(844 - 300 - 8);
      expect(tray.top).toBeGreaterThanOrEqual(0);
    },
    "",
    // the visible part of the window as a phone's keyboard leaves it, before the tray comes
    (page) =>
      page.evaluate(() => {
        const visible = Object.assign(new EventTarget(), { height: 844 - 300, offsetTop: 0, width: 390, offsetLeft: 0, scale: 1 });
        Object.defineProperty(window, "visualViewport", { value: visible, configurable: true });
      }),
  );
});

test("it takes no focus when it comes, Escape folds its list, and it says how far it is in one polite sentence", async () => {
  await withPage(1440, async (page) => {
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const status = page.locator('.k2-tray [role="status"]');
    expect(await status.getAttribute("aria-live")).toBe("polite");
    expect(await status.textContent()).toBe("14 von 23 Dateien hochgeladen, 1 Fehler");
    // one progress line for the whole work
    expect(await page.locator('.k2-tray [role="progressbar"]').getAttribute("aria-valuenow")).toBe("61");
    // a failed piece says why and offers "Erneut", named after the piece
    const retry = page.getByRole("button", { name: "IMG_4471.jpg erneut versuchen" });
    expect(await retry.textContent()).toBe("Erneut");
    await retry.click();
    expect(await page.evaluate(() => window.__tray.retried)).toEqual(["IMG_4471.jpg"]);
    await page.getByRole("button", { name: "Alle abbrechen" }).click();
    expect(await page.evaluate(() => window.__tray.cancelled)).toBe(1);
    // Escape inside the tray folds its list; the head stays, and the focus goes to its button, which opens it again
    await retry.focus();
    await page.keyboard.press("Escape");
    await page.locator(".k2-tray:not([data-open])").waitFor();
    expect(await page.locator(".k2-tray-rows").count()).toBe(0);
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Liste einblenden");
    await page.getByRole("button", { name: "Liste einblenden" }).click();
    await page.locator(".k2-tray[data-open]").waitFor();
  });
});

for (const width of [1440, 390])
  test(`${width}: many files keep the list short, a row in one line, and a failure's reason whole under its name`, async () => {
    await withPage(
      width,
      async (page) => {
        await shoot(page, "tray-many");
        const tray = await box(page, ".k2-tray");
        const pane = await box(page, ".k2-pane");
        // the card stays within its pane and the list scrolls inside it
        expect(tray.bottom - (await box(page, ".k2-tray-head")).top).toBeLessThanOrEqual(pane.bottom - pane.top);
        const rows = await page.locator(".k2-tray-row").evaluateAll((all) =>
          all.map((row) => {
            const reason = row.querySelector<HTMLElement>(".k2-tray-error");
            const name = row.querySelector<HTMLElement>(".k2-tray-name")!;
            return {
              failed: row.getAttribute("data-state") === "failed",
              height: row.getBoundingClientRect().height,
              wide: row.scrollWidth <= row.clientWidth + 1,
              // the reason stands whole, or fills its two lines before "…" (the whole of it is its title); the name has its
              // own line
              reason: reason
                ? (reason.scrollHeight <= reason.clientHeight + 1 ||
                    reason.clientHeight >= 2 * Number.parseFloat(getComputedStyle(reason).lineHeight) - 1) &&
                  reason.title === reason.textContent
                : null,
              nameAboveReason: reason ? name.getBoundingClientRect().bottom <= reason.getBoundingClientRect().top + 1 : null,
            };
          }),
        );
        expect(rows.length).toBe(12);
        // a row without a failure keeps one line of 40 px
        expect(rows.filter((row) => !row.failed).every((row) => row.height === 40 && row.wide)).toBe(true);
        // a failed one says its reason under the name, whole, never cut to one line
        const failed = rows.filter((row) => row.failed);
        expect(failed.length).toBe(4);
        expect(failed.every((row) => row.reason === true && row.nameAboveReason === true && row.wide && row.height > 40)).toBe(true);
        expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      },
      "?many",
    );
  });
