import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-confirm-island.entry";
import type {} from "../../test/v2-overlays.demo";
import { measureV2Layout } from "./testing";
import { heights, radii } from "./tokens";

// Dialog and Menu of v2 in a real engine, with v2.css: the boxes of the mockup (a dialog of 480 px in the middle, its
// head 56 px, its foot one edge around its buttons, no line between its parts unless content scrolls behind them; on a small touch screen a sheet
// from the bottom; menu entries of 32 px), the layout rules of measureV2Layout while they are open, and the behaviour
// they promise (Escape, focus return).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// Icons take one em without their font, so the layout does not depend on a font file in the test.
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let delayedSheetBundle: string;
let island: string;
let editorClient: string;
beforeAll(async () => {
  // The bundler resolves the entry beside the behaviour harness; ours lives one folder up in test/.
  [bundle, delayedSheetBundle, island, editorClient, browser] = await Promise.all([
    demoBundle("../v2-overlays"),
    demoBundle("../v2-overlays", { delaySheet: true }),
    demoBundle("../v2-confirm-island"),
    bundleV2Entry("v2-dialog-editor.client.tsx", "dom"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  run: (page: Page) => Promise<void>,
  {
    width = 1440,
    scale = 1,
    long = false,
    touch = false,
    two = false,
    opened = false,
    slowSheet = false,
    toEnd = false,
    reducedMotion = false,
    sign = false as boolean | "long",
    wide = false,
    stage = false,
    buttonsOnly = false,
    height = 900,
    /** A thing that the titles name. */
    name = "",
  } = {},
) => {
  // a phone: a touch screen with a coarse pointer
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: scale,
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: reducedMotion ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"${long ? " data-long" : ""}${two ? " data-two" : ""}${opened ? " data-opened" : ""}${toEnd ? " data-to-end" : ""}${wide ? " data-wide" : ""}${stage ? " data-stage" : ""}${buttonsOnly ? " data-buttons-only" : ""}${sign ? ` data-sign="${sign === "long" ? "long" : ""}"` : ""}${name ? ` data-name="${name}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: slowSheet ? delayedSheetBundle : bundle });
    // another island with its own copy of the library and no Workspace of its own
    await page.addScriptTag({ content: island });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

// Core loads its sheet module on its own time (a dynamic import, a chunk of its own in an app). The bundle of a slow
// load waits for the page's `__k2LoadSheet()`, so a test can let it come after everything else of the dialog.
declare global {
  interface Window {
    __k2LoadSheet?: () => void;
  }
}

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("no box");
  return found;
};
const problems = async (page: Page, root: string) => (await measureV2Layout(page, { root })).problems;
const openDialog = async (page: Page) => {
  await page.getByRole("button", { name: "Abbrechen" }).click();
  await page.locator(".k2-dialog").waitFor();
  await settled(page);
};
// The line at the edge of a dialog part: its box-shadow, "none" when it has none.
const edge = (page: Page, slot: "head" | "foot") =>
  page.evaluate((s) => getComputedStyle(document.querySelector(`.k2-dialog > [data-slot="${s}"] > .k2-bar`) as Element).boxShadow, slot);

// A press beside an open overlay: a click, or on a touch screen a tap. Core dismisses after a tap on the click that
// follows it (so a scroll does not dismiss); Safari sends that click, Playwright's WebKit does not, so the test sends
// it in WebKit only; every other engine must send it itself (a page that prevents it would break touch dismissal).
declare global {
  interface Window {
    __k2Clicks?: number;
  }
}
const pressOutside = async (page: Page, touch: boolean) => {
  if (!touch) return page.mouse.click(8, 8);
  const [x, y] = [195, 20];
  await page.evaluate(() => {
    window.__k2Clicks = 0;
    addEventListener("click", () => window.__k2Clicks!++, { capture: true, once: true });
  });
  await page.touchscreen.tap(x, y);
  // the click an engine sends with a tap has arrived once the page settled
  await settled(page);
  if (browserName !== "webkit") {
    expect(await page.evaluate(() => window.__k2Clicks)).toBe(1);
    return;
  }
  await page.evaluate(
    ([x, y]) => {
      if (window.__k2Clicks) return;
      document
        .elementFromPoint(x, y)
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, detail: 1 }));
    },
    [x, y] as const,
  );
};

for (const scale of [1, 2]) {
  test(`dialog at DPR ${scale}: 480 px in the middle, a head of 56 px, one edge around its buttons, one surface without lines`, async () => {
    await withPage(
      async (page) => {
        await openDialog(page);
        const dialog = await box(page.locator(".k2-dialog"));
        expect(dialog.width).toBe(480);
        expect(Math.abs(dialog.x + dialog.width / 2 - 720)).toBeLessThanOrEqual(1);
        expect(Math.abs(dialog.y + dialog.height / 2 - 450)).toBeLessThanOrEqual(1);
        expect((await box(page.locator('.k2-dialog > [data-slot="head"] > .k2-bar'))).height).toBe(heights.head);
        expect((await box(page.locator('.k2-dialog > [data-slot="foot"] > .k2-bar'))).height).toBe(heights.control + 2 * 20);
        expect(await page.locator(".k2-dialog").getAttribute("data-more")).toBeNull();
        expect(await edge(page, "head")).toBe("none");
        expect(await edge(page, "foot")).toBe("none");
        expect(await problems(page, ".k2-dialog")).toEqual([]);
        // the close button stands with its icon on the text edge: 28 px, its right side 10 px past the edge of 20
        const close = await box(page.locator('.k2-dialog > [data-slot="head"] .k2-btn'));
        expect([close.width, close.height, dialog.x + dialog.width - (close.x + close.width)]).toEqual([28, 28, 10]);
        expect((await box(page.locator(".k2-backdrop"))).width).toBe(1440);
      },
      { scale },
    );
  });
}

test("dialog: Escape closes it and focus returns to the button that opened it", async () => {
  await withPage(async (page) => {
    await openDialog(page);
    const inside = () => page.evaluate(() => document.querySelector(".k2-dialog")?.contains(document.activeElement));
    expect(await inside()).toBe(true);
    // Tab and Shift+Tab go round inside the dialog: close, the two buttons of the foot, and back
    for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await inside()).toBe(true);
    }
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Abbrechen");
  });
});

test("dialog with more content than fits: it scrolls, and a line shows only at the edge behind which content lies", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      const dialog = page.locator(".k2-dialog");
      expect((await box(dialog)).height).toBeLessThanOrEqual(900 - 64);
      expect(await dialog.getAttribute("data-more")).toBe("below");
      expect(await edge(page, "head")).toBe("none");
      expect(await edge(page, "foot")).not.toBe("none");
      await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
      await page.waitForFunction(() => document.querySelector(".k2-dialog")?.getAttribute("data-more") === "above");
      expect(await edge(page, "head")).not.toBe("none");
      expect(await edge(page, "foot")).toBe("none");
    },
    { long: true },
  );
});

// A narrow window without touch (a small desktop window) keeps the dialog form, 16 px from the window's edges.
// One line for the phone: where v2 lays out the phone (below 1024 px), the dialog is a sheet, with or without touch (an
// iPad upright, a phone across); from 1024 px on it is the dialog in the middle.
for (const width of [1023, 1024])
  test(`a window of ${width} px without touch: ${width < 1024 ? "the sheet of the phone" : "the dialog in the middle"}`, async () => {
    await withPage(
      async (page) => {
        await openDialog(page);
        const dialog = page.locator(".k2-dialog");
        expect(await dialog.getAttribute("data-presentation")).toBe(width < 1024 ? "sheet" : "dialog");
        const found = await box(dialog);
        expect([found.x, found.width]).toEqual(width < 1024 ? [0, width] : [(width - 480) / 2, 480]);
        expect(await problems(page, ".k2-dialog")).toEqual([]);
      },
      { width },
    );
  });

/** `CLOUD_DIALOG_FOOT_SHOTS=<dir>` also saves a light picture of the dialog's foot at each width. */
const footShots = process.env.CLOUD_DIALOG_FOOT_SHOTS;
// The sheet's foot is the phone's foot, as a Pane's (#5518): its buttons 48 px high, the main one (the last) taking the
// room the others leave, so the buttons fill the foot between its edges. From 1024 px on they stand at the end in
// their own width.
for (const width of [390, 1024])
  test(`a dialog's foot in a window of ${width} px: ${width < 1024 ? "48 px buttons, the main one takes the rest" : "its buttons at the end"}`, async () => {
    await withPage(
      async (page) => {
        await openDialog(page);
        const foot = page.locator('.k2-dialog > [data-slot="foot"] > .k2-bar');
        const bar = await box(foot);
        const other = await box(foot.getByRole("button", { name: "Weiter bearbeiten" }));
        const main = await box(foot.getByRole("button", { name: "Verwerfen" }));
        if (width < 1024) {
          expect([bar.height, other.height, main.height]).toEqual([80, 48, 48]);
          expect(main.width).toBeGreaterThan(other.width);
          expect(Math.abs(other.x - bar.x - (bar.x + bar.width - main.x - main.width))).toBeLessThanOrEqual(1);
        } else {
          expect([other.height, main.height]).toEqual([36, 36]);
          expect(main.width).toBeLessThan(other.width);
        }
        expect(await problems(page, ".k2-dialog")).toEqual([]);
        if (footShots) await page.screenshot({ path: `${footShots}/dialog-foot-light-${width}.png` });
      },
      { width, height: 844 },
    );
  });

// A dialog that holds a list or a table, such as all chats of the assistant mockup, is 720 px wide; the phone's sheet
// stays the whole width.
for (const width of [1440, 1024, 1023])
  test(`a wide dialog in a window of ${width} px: ${width < 1024 ? "the same sheet of the phone" : "720 px in the middle"}`, async () => {
    await withPage(
      async (page) => {
        await openDialog(page);
        const dialog = page.locator(".k2-dialog");
        const found = await box(dialog);
        expect([found.x, found.width]).toEqual(width < 1024 ? [0, width] : [(width - 720) / 2, 720]);
        expect(await problems(page, ".k2-dialog")).toEqual([]);
      },
      { width, wide: true },
    );
  });

// A whole task in columns (choosing files): one fixed size within the window, so a folder that opens moves nothing; the
// columns fill the body and scroll on their own; head and foot carry their clear line over and under the columns; the
// foot's status stands before the buttons and is announced. On the phone the sheet takes the window's height.
for (const [width, height, expected] of [
  [1440, 900, [1120, 720]],
  [1920, 1080, [1120, 720]],
  [1024, 700, [960, 636]],
  [1024, 900, [960, 720]],
  [1023, 900, [1023, 852]],
] as const)
  test(`a stage dialog in a window of ${width} × ${height} px is ${expected.join(" × ")} px`, async () => {
    await withPage(
      async (page) => {
        await openDialog(page);
        const dialog = page.locator(".k2-dialog");
        const found = await box(dialog);
        expect([found.width, found.height]).toEqual([...expected]);
        if (width >= 1024) {
          expect(Math.abs(found.x + found.width / 2 - width / 2)).toBeLessThanOrEqual(1);
          expect(Math.abs(found.y + found.height / 2 - height / 2)).toBeLessThanOrEqual(1);
        } else expect(found.y + found.height).toBe(height);
        // the columns take the whole body; the folder scrolls inside, the dialog does not
        const body = await box(page.locator(".k2-dialog-body"));
        const columns = await box(page.locator("[data-stage-columns]"));
        expect([columns.y, columns.height]).toEqual([body.y, body.height]);
        expect(await page.locator("[data-stage-folder]").evaluate((folder) => folder.scrollHeight > folder.clientHeight)).toBe(true);
        expect(await dialog.getAttribute("data-more")).toBeNull();
        // the clear line under the head and over the foot, from edge to edge of the dialog (also the phone's sheet)
        const line = (slot: "head" | "foot") =>
          page.evaluate((s) => {
            const style = getComputedStyle(document.querySelector(`.k2-dialog > [data-slot="${s}"]`) as Element);
            return s === "head" ? style.borderBottomWidth : style.borderTopWidth;
          }, slot);
        expect([await line("head"), await line("foot")]).toEqual(["1px", "1px"]);
        const status = page.locator('.k2-dialog > [data-slot="foot"] [role="status"]');
        expect(await status.innerText()).toBe("3 Dateien · 1,5 von 25 MB");
        const buttons = await box(page.locator('.k2-dialog > [data-slot="foot"] .k2-bar-end'));
        // beside the buttons; on the phone's sheet on a line of its own above them
        if (width >= 1024) expect((await box(status)).x + (await box(status)).width).toBeLessThanOrEqual(buttons.x);
        else expect((await box(status)).y + (await box(status)).height).toBeLessThanOrEqual(buttons.y);
        expect(await problems(page, ".k2-dialog")).toEqual([]);
        // `Seam after`: the preview's width is the column after the grip; the arrows move the grip the way they point
        if (width >= 1024) {
          const preview = page.getByRole("complementary", { name: "Vorschau" });
          const grip = page.getByRole("separator", { name: "Breite der Vorschau" });
          expect((await box(preview)).width).toBe(340);
          await grip.focus();
          for (const [key, wide] of [
            ["ArrowLeft", 348],
            ["Shift+ArrowLeft", 412],
            ["ArrowRight", 404],
            ["End", 560],
            ["Home", 280],
            ["Enter", 340],
          ] as const) {
            await page.keyboard.press(key);
            // the grip says the width the column has once it is laid out (measured after the resize), so both are awaited
            await page.waitForFunction(
              (px) =>
                document.querySelector('[aria-label="Vorschau"]')?.getBoundingClientRect().width === px &&
                document.querySelector('[role="separator"][aria-label="Breite der Vorschau"]')?.getAttribute("aria-valuenow") ===
                  String(px),
              wide,
            );
          }
          // a drag to the start widens it by the way the pointer went
          const at = await box(grip);
          await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
          await page.mouse.down();
          await page.mouse.move(at.x + at.width / 2 - 60, at.y + at.height / 2, { steps: 4 });
          await page.mouse.up();
          await page.waitForFunction(() => document.querySelector('[aria-label="Vorschau"]')?.getBoundingClientRect().width === 400);
        }
      },
      { width, height, stage: true },
    );
  });

// The phone's sheet stands on the bottom of the window: when its content gets shorter or taller its top is at its new
// place in the very next frame, never a frame at its old one (a tap there would hit the backdrop and close it, #4141;
// content that grows would stand below the window, #4167). With a slow sheet module, core's own observer of the sheet
// is made after everything of v2: the sheet holds anyway.
for (const [change, touch, slowSheet] of [
  ["shorter", false, false],
  ["shorter", true, false],
  ["shorter", false, true],
  ["taller", false, false],
  ["taller", true, false],
  ["taller", false, true],
] as const)
  test(`sheet${touch ? " on a touch screen" : ""}${slowSheet ? " whose module loads late" : ""}: content that gets ${change} moves its top in the same frame`, async () => {
    await withPage(
      async (page) => {
        if (slowSheet) {
          await page.getByRole("button", { name: "Abbrechen" }).click();
          await page.locator(".k2-dialog").waitFor({ state: "attached" });
          // two frames with the dialog in the page, then the module comes
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          expect(await page.evaluate(() => typeof window.__k2LoadSheet)).toBe("function");
          await page.evaluate(() => window.__k2LoadSheet?.());
          await page.locator(".k2-dialog").waitFor();
          await settled(page);
        } else await openDialog(page);
        const before = await box(page.locator(".k2-dialog"));
        expect(before.y + before.height).toBe(900);
        const frames = await page.evaluate(async (taller) => {
          const dialog = document.querySelector(".k2-dialog") as HTMLElement;
          // the place each frame is drawn at: read after the frame (a task after its animation frame)
          const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          (taller ? window.__k2Lengthen : window.__k2Shorten)?.();
          const tops: number[] = [];
          for (let index = 0; index < 4; index++) {
            await drawn();
            const { top, bottom } = dialog.getBoundingClientRect();
            tops.push(Math.round(top), Math.round(bottom));
          }
          return tops;
        }, change === "taller");
        await settled(page);
        const after = await box(page.locator(".k2-dialog"));
        if (change === "taller") expect(after.height).toBeGreaterThan(before.height);
        else expect(after.height).toBeLessThan(before.height);
        expect(frames).toEqual([after.y, 900, after.y, 900, after.y, 900, after.y, 900].map(Math.round));
      },
      { width: 390, long: change === "shorter", touch, slowSheet },
    );
  });

// A sheet whose content changes as it closes is gone at once, so the next press reaches what stood under it: the page, or
// the sheet below. While a sheet slides out it still covers them, and a press there is lost (#7405).
for (const touch of [false, true])
  for (const below of ["page", "sheet"] as const)
    test(`sheet${touch ? " on a touch screen" : ""}: a press right after it closes with a change reaches the ${below} under it`, async () => {
      await withPage(
        async (page) => {
          if (below === "sheet") await page.locator(".k2-dialog").waitFor();
          await settled(page);
          // from a script: the sheet that is open already covers the page
          await page.getByRole("button", { name: "Abbrechen", includeHidden: true }).evaluate((button: HTMLElement) => button.click());
          const closing = page.getByRole("dialog", { name: "Auftrag verwerfen?" });
          await closing.waitFor();
          await settled(page);
          const next = await box(
            page.getByRole("button", { name: below === "page" ? "Abbrechen" : "Anlegen", exact: true, includeHidden: true }),
          );
          await closing.getByRole("button", { name: "Verwerfen" }).evaluate(async (button: HTMLElement) => {
            button.click();
            window.__k2Shorten?.();
            for (let frame = 0; frame < 4; frame++) await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          });
          const [x, y] = [next.x + next.width / 2, next.y + next.height / 2];
          await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
          // open again, not still on its way out
          if (below === "page") await page.locator(".k2-dialog[data-open]").waitFor();
          else await page.getByRole("button", { name: "Fertig" }).waitFor();
        },
        { width: 390, long: true, touch, opened: below === "sheet" },
      );
    });

// A script that scrolls something in a resting sheet into view (a day of a calendar) never moves or closes the sheet,
// also where the sheet's host scrolls on a touch screen (#4167). Only a person's touch moves it.
for (const touch of [false, true])
  for (const long of [false, true])
    for (const block of ["end", "center"] as const)
      test(`sheet${touch ? " on a touch screen" : ""}${long ? " that scrolls" : ""}: scrollIntoView(${block}) of a line keeps it open on the bottom`, async () => {
        await withPage(
          async (page) => {
            await openDialog(page);
            const before = await box(page.locator(".k2-dialog"));
            await page.evaluate((where) => {
              const lines = document.querySelectorAll(".k2-dialog-body > *");
              lines[0]?.scrollIntoView({ block: where });
            }, block);
            // the host's scroll has ended (where it scrolls at all), and whatever core does after it has happened
            await page.evaluate(() => {
              const host = document.querySelector(".k2-dialog")?.parentElement;
              return new Promise((done) => {
                if (!host) return done(undefined);
                host.addEventListener("scrollend", () => done(undefined), { once: true });
                // a host that did not scroll sends no scrollend: two frames are enough to know
                requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => done(undefined), 50)));
              });
            });
            await settled(page);
            expect(await page.locator(".k2-dialog").count()).toBe(1);
            const after = await box(page.locator(".k2-dialog"));
            expect([after.y, after.height]).toEqual([before.y, before.height]);
          },
          { width: 390, long, touch },
        );
      });

// A tap on a button in the sheet whose press scrolls something into view (a calendar's step, #4167): the tap is a touch,
// but it moved nothing; the scroll that follows it is the script's and is put back, so the sheet stays open.
test("sheet on a touch screen: a tap whose press scrolls a line into view keeps it open on the bottom", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      const before = await box(page.locator(".k2-dialog"));
      await page.getByRole("button", { name: "Zur ersten Zeile" }).tap();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await settled(page);
      expect(await page.locator(".k2-dialog").count()).toBe(1);
      const after = await box(page.locator(".k2-dialog"));
      expect([after.y, after.height]).toEqual([before.y, before.height]);
    },
    { width: 390, touch: true, toEnd: true },
  );
});

// While core slides the sheet's host itself (above an on-screen keyboard: an animation of the host), a scroll of the
// host is core's: nothing is put back.
test("sheet on a touch screen: a scroll of its host while core animates the host stays as it is", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      // what v2 writes to the host's scroll while core's slide runs (the snap's own moves write nothing)
      const written = await page.evaluate(async () => {
        const host = document.querySelector(".k2-dialog")!.parentElement!;
        const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        // core's slide above a keyboard: the host stands 120 px lower and glides up; its scroll is core's relayout
        const slide = host.animate([{ translate: "0 120px" }, { translate: "0 0" }], { duration: 400 });
        const real = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
        const writes: number[] = [];
        Object.defineProperty(host, "scrollTop", {
          configurable: true,
          get: () => real.get!.call(host),
          set: (value: number) => {
            writes.push(value);
            real.set!.call(host, value);
          },
        });
        await frame();
        // the scroll that core's relayout caused, seen while the host still slides
        host.dispatchEvent(new Event("scroll"));
        await frame();
        slide.cancel();
        Reflect.deleteProperty(host, "scrollTop");
        return writes;
      });
      expect(written).toEqual([]);
    },
    { width: 390, long: true, touch: true },
  );
});

// A swipe down still closes it: the host's scroll that a touch began is the person's.
test("sheet on a touch screen: a scroll of its host that a touch began closes it", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      expect(await page.locator(".k2-dialog").getAttribute("data-driver")).toBe("scroll-snap");
      await page.evaluate(async () => {
        const host = document.querySelector(".k2-dialog")!.parentElement!;
        const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        host.dispatchEvent(new Event("touchstart", { bubbles: true }));
        host.scrollTop = 0;
        await frame();
        host.dispatchEvent(new Event("touchend", { bubbles: true }));
      });
      await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    },
    { width: 390, touch: true },
  );
});

// The finger's own scroll has to reach the host: a box in between that keeps its scroll to itself ended the swipe.
test.if(browserName === "chromium")("sheet on a touch screen: a finger that swipes down closes it", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      await settled(page);
      const top = (await page.locator(".k2-dialog").boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      const at = (y: number) => [{ x: 120, y: top.y + 12 + y }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(0) });
      for (let step = 1; step <= 8; step++)
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at((step * top.height * 0.7) / 8) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    },
    { width: 390, touch: true },
  );
});

// The open list of a selection (Bausteine 09): exactly as wide as its field, an option per row of 32 px (44 px on the
// phone, for a finger), a check at the chosen option; the keyboard and the form work.
for (const width of [1440, 390]) {
  test(`select at ${width}: the list is as wide as its field, the chosen option has the check, the choice reaches the form`, async () => {
    await withPage(
      async (page) => {
        const trigger = page.locator('[data-k2-part="Select"]').first();
        // Phone fields are 44 px; the list must still match its field's width.
        expect((await box(trigger)).height).toBe(width < 1024 ? 44 : heights.control);
        // the field's label names the selection (the behaviour layer owns the trigger's id, so it is aria-labelledby)
        expect(await page.getByRole("combobox", { name: "Art" }).count()).toBe(1);
        expect(await page.locator('.k2-field-label[for]:has-text("Art")').count()).toBe(0);
        await trigger.click();
        const list = page.locator(".k2-menu[data-listbox]");
        await list.waitFor();
        await settled(page);
        const [field, popup] = [await box(trigger), await box(list)];
        expect([popup.x, popup.width]).toEqual([field.x, field.width]);
        const row = width < 1024 ? 44 : heights.dense;
        expect(await list.locator(".k2-mi").evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height))).toEqual([
          row,
          row,
          row,
        ]);
        // the check stands only at the chosen option, at the end of its row
        const checks = await list.locator(".k2-mi").evaluateAll((items) =>
          items.map((item) => {
            const mark = item.querySelector(".k2-mi-meta");
            return !!mark && mark.getClientRects().length > 0;
          }),
        );
        expect(checks).toEqual([true, false, false]);
        expect(await problems(page, "body")).toEqual([]);
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await list.waitFor({ state: "hidden" });
        expect(await trigger.textContent()).toContain("Reparatur");
        expect(await page.locator('input[name="kind"]').inputValue()).toBe("Reparatur");
      },
      { width },
    );
  });
}

// The value of a selection lives in core's form input: a required selection blocks a submit while empty, a choice
// fires `change`, and the form's reset puts every selection back to the value it started with.
test("select in a form: required blocks an empty submit, a choice fires change, reset puts it back", async () => {
  await withPage(async (page) => {
    // the page in a form, as an app's form holds its fields
    await page.evaluate(() => {
      const form = document.createElement("form");
      const root = document.getElementById("root")!;
      root.replaceWith(form);
      form.append(root);
      (window as unknown as { __changes: string[] }).__changes = [];
      form.addEventListener("change", (event) =>
        (window as unknown as { __changes: string[] }).__changes.push((event.target as HTMLInputElement).name),
      );
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        document.body.dataset.sent = "";
      });
    });
    const submit = () => page.evaluate(() => document.querySelector("form")!.requestSubmit());
    const valid = () => page.evaluate(() => document.querySelector("form")!.checkValidity());
    expect(await valid()).toBe(false);
    await submit();
    expect(await page.evaluate(() => "sent" in document.body.dataset)).toBe(false);
    const choose = async (field: string, option: string) => {
      await page.getByRole("combobox", { name: field }).click();
      await page.locator(`.k2-menu[data-listbox]:visible .k2-mi:has-text("${option}")`).click();
      await page
        .locator(".k2-menu[data-listbox]:visible")
        .waitFor({ state: "detached" })
        .catch(() => undefined);
      await settled(page);
    };
    await choose("Material", "Buche");
    await choose("Art", "Montage");
    await choose("Zahler", "Stadtwerke Auental");
    expect(await page.locator('input[name="material"]').inputValue()).toBe("Buche");
    expect(await page.evaluate(() => (window as unknown as { __changes: string[] }).__changes)).toEqual(["material", "kind", "payer"]);
    expect(await valid()).toBe(true);
    await submit();
    expect(await page.evaluate(() => "sent" in document.body.dataset)).toBe(true);
    // a selection that holds its own choice goes back; one whose caller holds the value (`onChange`) keeps it, as a
    // controlled field does
    await page.evaluate(() => document.querySelector("form")!.reset());
    await settled(page);
    expect(await page.locator('input[name="material"]').inputValue()).toBe("");
    expect(await page.getByRole("combobox", { name: "Material" }).textContent()).toContain("Wählen");
    // with a start value it goes back to that value
    expect(await page.locator('input[name="payer"]').inputValue()).toBe("Familie Oswald");
    expect(await page.getByRole("combobox", { name: "Zahler" }).textContent()).toContain("Familie Oswald");
    // the controlled one keeps the value its caller holds
    expect(await page.locator('input[name="kind"]').inputValue()).toBe("Montage");
    expect(await page.getByRole("combobox", { name: "Art" }).textContent()).toContain("Montage");
    expect(await valid()).toBe(false);
  });
});

// Dialog.confirm always answers with a real question: the first Workspace on the page answers, also for another island
// with its own copy of the library; the next one takes over when it leaves; without any Workspace the question brings
// its own dialog; a question whose dialog leaves while it asks is answered no.
const askFrom = async (page: Page, from: "page" | "island", title: string) => {
  await page.evaluate((which) => {
    delete document.body.dataset.answer;
    delete document.body.dataset.other;
    if (which === "page") window.__k2Ask?.();
    else window.__k2AskOther?.();
  }, from);
  const dialog = page.getByRole("alertdialog", { name: title });
  await dialog.waitFor();
  await settled(page);
  expect(await page.locator(".k2-dialog").count()).toBe(1);
  return dialog;
};
/** The hosts a question without a Workspace brings to the end of the page. */
const ownHosts = (page: Page) => page.evaluate(() => document.querySelectorAll("body > .k2-ui[style]").length);
const answerOf = async (page: Page, from: "page" | "island") => {
  await page.waitForFunction((which) => document.body.dataset[which === "page" ? "answer" : "other"] !== undefined, from);
  return page.evaluate((which) => document.body.dataset[which === "page" ? "answer" : "other"], from);
};

/** Collects every news node the polite regions of the page take, in order, as a screen reader would hear them. */
const listen = (page: Page) =>
  page.evaluate(() => {
    const said: string[] = [];
    Reflect.set(window, "__k2Said", said);
    new MutationObserver((changes) => {
      for (const change of changes)
        for (const node of change.addedNodes)
          if (node.parentElement?.getAttribute("data-k2-news") === "polite") said.push(node.textContent ?? "");
    }).observe(document.body, { childList: true, subtree: true });
  });
const heard = (page: Page) => page.evaluate(() => [...(Reflect.get(window, "__k2Said") as string[])]);
const say = (page: Page, ...texts: string[]) =>
  page.evaluate((all) => {
    for (const text of all) window.__k2Announce?.(text);
  }, texts);

test("announce: the region is in the page before any news, takes no room, and the outline and the measure see no problem in it", async () => {
  await withPage(async (page) => {
    // a status for news said when the reader is idle, an alert for news now
    const region = page.locator('[data-k2-part="Announcer"]');
    expect(await region.count()).toBe(1);
    expect(await region.locator('[role="status"][aria-live="polite"]').count()).toBe(1);
    expect(await region.locator('[role="alert"][aria-live="assertive"]').count()).toBe(1);
    await page.evaluate(() => window.__k2Announce?.("Lauf 5 ist fehlgeschlagen.", true));
    await page.waitForFunction(() => document.querySelector('[data-k2-news="assertive"]')?.textContent === "Lauf 5 ist fehlgeschlagen.");
    await settled(page);
    expect(await region.evaluate((element) => [element.getBoundingClientRect().width, element.getBoundingClientRect().height])).toEqual([
      1, 1,
    ]);
    expect(await problems(page, "[data-k2-workspace]")).toEqual([]);
  });
});

test("announce: two islands share one burst per priority, including when a workspace leaves", async () => {
  await withPage(
    async (page) => {
      await page.clock.install({ time: new Date("2026-12-01T10:00:00Z") });
      await listen(page);
      await page.evaluate(() => {
        window.__k2Announce?.("Import läuft.");
        window.__k2AnnounceOther?.("Import abgeschlossen.");
        window.__k2Announce?.("Speichern fehlgeschlagen.", true);
        window.__k2Drop?.(1);
      });
      await page.clock.runFor(300);
      expect(await heard(page)).toEqual(["Import abgeschlossen."]);
      expect(await page.locator('[data-k2-news="assertive"]').textContent()).toBe("Speichern fehlgeschlagen.");
    },
    { two: true },
  );
});

test("announce: a page using both entries shares a single pair and retains each individual outcome", async () => {
  await withPage(async (page) => {
    await page.clock.install({ time: new Date("2026-12-01T10:00:00Z") });
    await listen(page);
    await page.evaluate(() => {
      window.__k2Outcome?.("Link kopiert.");
      window.__k2Outcome?.("Link kopiert.");
      window.__k2Announce?.("2 neue Artikel.");
    });
    await page.clock.runFor(300);
    await page.evaluate(() => window.__k2AnnounceOther?.("3 neue Artikel."));
    await page.clock.runFor(300);
    const regions = page.locator("[data-k2-part=Announcer], [data-k2b-live]");
    expect(await regions.count()).toBe(1);
    expect(await heard(page)).toEqual(["Link kopiert.", "Link kopiert.", "2 neue Artikel.", "3 neue Artikel."]);
    expect(await regions.locator('[role="status"] > div').allTextContents()).toEqual(["Link kopiert.", "Link kopiert.", "3 neue Artikel."]);
    expect(await regions.locator('[aria-atomic="false"]').count()).toBe(2);
    await page.clock.runFor(7_000);
    expect(await regions.textContent()).toBe("");
  });
});

for (const first of ["outcome", "update"] as const)
  test(`announce: without a Workspace the first ${first} prepares a shared empty pair before delivery`, async () => {
    await withPage(async (page) => {
      await page.clock.install({ time: new Date("2026-12-01T10:00:00Z") });
      await listen(page);
      const empty = await page.evaluate((first) => {
        window.__k2Drop?.(1);
        const outcome = () => window.__k2Outcome?.("Link kopiert.");
        const update = () => window.__k2Announce?.("2 neue Artikel.");
        if (first === "outcome") {
          outcome();
          update();
        } else {
          update();
          outcome();
        }
        return [...document.querySelectorAll("body > [data-k2b-live] [aria-live]")].map((region) => region.textContent);
      }, first);
      expect(empty).toEqual(["", ""]);
      await page.clock.runFor(300);
      expect(await heard(page)).toEqual(["Link kopiert.", "2 neue Artikel."]);
      expect(await page.locator("[data-k2b-live]").count()).toBe(1);
      expect(await page.locator('[data-k2-news="polite"] > div').allTextContents()).toEqual(["Link kopiert.", "2 neue Artikel."]);
    });
  });

test("announce: the same news twice is said twice, a burst as its last, a steady stream at least once a second, and spoken news leaves the region", async () => {
  await withPage(async (page) => {
    await page.clock.install();
    await listen(page);
    await say(page, "Lauf 3 läuft.");
    await page.clock.runFor(300);
    await say(page, "Lauf 3 läuft.");
    await page.clock.runFor(300);
    // a burst is said as the state it reached
    await say(page, "Lauf 4 wartet.", "Lauf 4 läuft.", "Lauf 4 ist fertig.");
    await page.clock.runFor(300);
    expect(await heard(page)).toEqual(["Lauf 3 läuft.", "Lauf 3 läuft.", "Lauf 4 ist fertig."]);
    // news every 100 ms for 2.5 s: never quiet for long, yet the latest state is said at least once a second
    for (let tick = 1; tick <= 25; tick++) {
      await say(page, `${tick * 4} % kopiert.`);
      await page.clock.runFor(100);
    }
    const stream = (await heard(page)).slice(3);
    expect(stream.length).toBeGreaterThanOrEqual(2);
    expect(stream.length).toBeLessThanOrEqual(3);
    // what was said leaves the region after a while, so a reader browsing the page later finds no old news
    await page.clock.runFor(10_000);
    expect(await page.evaluate(() => document.querySelector('[data-k2-news="polite"]')?.textContent)).toBe("");
  });
});

test("announce: with two Workspaces the first one shown takes the news, and news whose region leaves within its burst finds another", async () => {
  await withPage(
    async (page) => {
      await page.clock.install();
      await listen(page);
      const regions = page.locator('[data-k2-news="polite"]');
      expect(await regions.count()).toBe(2);
      // the first Workspace is hidden: the second one, which shows, takes the news
      await page.evaluate(() => document.querySelector("[data-k2-workspace]")?.setAttribute("hidden", ""));
      await say(page, "Lauf 6 läuft.");
      await page.clock.runFor(300);
      expect(await regions.nth(1).textContent()).toBe("Lauf 6 läuft.");
      expect(await regions.nth(0).textContent()).toBe("");
      // the region leaves before the news is said: the news goes where a region is when it is said
      await say(page, "Lauf 7 läuft.");
      await page.evaluate(() => window.__k2Drop?.(2));
      await page.clock.runFor(300);
      expect(await heard(page)).toEqual(["Lauf 6 läuft.", "Lauf 7 läuft."]);
      expect(await page.locator('body > [data-k2b-live] [data-k2-news="polite"]').textContent()).toBe("Lauf 7 läuft.");
    },
    { two: true },
  );
});

test("Dialog.confirm with two Workspaces: the first answers, the other takes over, without one it brings its own", async () => {
  await withPage(
    async (page) => {
      await (await askFrom(page, "page", "Weiter?")).getByRole("button", { name: "Ja" }).click();
      expect(await answerOf(page, "page")).toBe("true");
      // the second one leaves: the first still answers
      await page.evaluate(() => window.__k2Drop?.(2));
      await askFrom(page, "page", "Weiter?");
      await page.keyboard.press("Escape");
      expect(await answerOf(page, "page")).toBe("false");
      // the first one leaves too: the question brings its own dialog, and it leaves with the answer
      await page.evaluate(() => window.__k2Drop?.(1));
      await (await askFrom(page, "page", "Weiter?")).getByRole("button", { name: "Ja" }).click();
      expect(await answerOf(page, "page")).toBe("true");
      await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    },
    { two: true },
  );
  // the first one leaves first: the second takes over
  await withPage(
    async (page) => {
      await page.evaluate(() => window.__k2Drop?.(1));
      await (await askFrom(page, "page", "Weiter?")).getByRole("button", { name: "Ja" }).click();
      expect(await answerOf(page, "page")).toBe("true");
    },
    { two: true },
  );
});

test("Dialog.confirm from another island (its own copy of the library): the page's Workspace answers", async () => {
  await withPage(async (page) => {
    const dialog = await askFrom(page, "island", "Aus der Insel?");
    // the page's Workspace answers: the island's copy brings no dialog of its own
    expect(await ownHosts(page)).toBe(0);
    await dialog.getByRole("button", { name: "Ja" }).click();
    expect(await answerOf(page, "island")).toBe("true");
    // without a Workspace the island's copy brings its own dialog, and takes it away with the answer
    await page.evaluate(() => window.__k2Drop?.(1));
    await askFrom(page, "island", "Aus der Insel?");
    expect(await ownHosts(page)).toBe(1);
    await page.getByRole("button", { name: "Ja" }).click();
    expect(await answerOf(page, "island")).toBe("true");
    await page.waitForFunction(() => document.querySelectorAll("body > .k2-ui[style]").length === 0);
  });
});

test("Dialog.confirm: a question whose Workspace leaves while it asks is answered no", async () => {
  await withPage(async (page) => {
    await askFrom(page, "page", "Weiter?");
    await page.evaluate(() => window.__k2Drop?.(1));
    expect(await answerOf(page, "page")).toBe("false");
    await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
  });
});

test("Dialog.confirm with a signal: the question goes with what it is about, and the page can still answer it", async () => {
  await withPage(async (page) => {
    const nothingLeft = () =>
      page.waitForFunction(() => !document.querySelector(".k2-dialog") && document.querySelectorAll("body > .k2-ui[style]").length === 0);
    await page.evaluate(() => window.__k2AskWithSignal?.());
    await page.getByRole("alertdialog", { name: "Weiter?" }).waitFor();
    await page.evaluate(() => window.__k2Abort?.());
    expect(await answerOf(page, "page")).toBe("false");
    await nothingLeft();
    await page.evaluate(() => {
      delete document.body.dataset.answer;
      window.__k2AskWithSignal?.();
    });
    await page.getByRole("button", { name: "Ja" }).click();
    expect(await answerOf(page, "page")).toBe("true");
    await nothingLeft();
    // After the answer the signal has nothing left to take away.
    await page.evaluate(() => window.__k2Abort?.());
    expect(await answerOf(page, "page")).toBe("true");
  });
});

// The value of a selection is set like the value of an input (the mockup's `.k-input` holds both): the same type, and
// its line at the same height in the same 36 px box.
test("select: its value has the type and the place of an input's value", async () => {
  await withPage(async (page) => {
    const [input, select] = await page.evaluate(() => {
      const field = (name: string) => [...document.querySelectorAll(".k2-field")].find((found) => found.textContent?.startsWith(name))!;
      const input = field("Kunde").querySelector("input")!;
      const value = field("Zahler").querySelector(".k2-input-value")!;
      const line = (element: Element, top: number) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        // an input centres its one line in its box; the selection's line box is its own box
        const offset = element instanceof HTMLInputElement ? (box.height - Number.parseFloat(style.lineHeight)) / 2 : 0;
        return { font: [style.fontSize, style.lineHeight, style.fontWeight, style.fontFamily].join(" "), top: box.top + offset - top };
      };
      return [line(input, input.parentElement!.getBoundingClientRect().top), line(value, value.parentElement!.getBoundingClientRect().top)];
    });
    expect(select).toEqual(input);
  });
});

// Typeahead: with the list open, typing the start of an option highlights it, Enter chooses it.
test("select: typing the start of an option chooses it with Enter", async () => {
  await withPage(async (page) => {
    const art = page.getByRole("combobox", { name: "Art" });
    const list = page.locator(".k2-menu[data-listbox]");
    await art.click();
    // the list takes keys once it highlights an option (the chosen one), not as soon as it is visible
    await list.locator("[data-highlighted]").waitFor();
    await page.keyboard.type("Mo");
    // Enter chooses what is highlighted: wait until the typing has moved the highlight. (Core resets its typeahead after
    // 500 ms; "M" alone already reaches "Montage" and "o" alone matches nothing, so a slow runner cannot change the result.)
    await list.locator("[data-highlighted]", { hasText: "Montage" }).waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".k2-menu[data-listbox]").waitFor({ state: "hidden" });
    expect(await art.textContent()).toContain("Montage");
  });
});

// A press on a selection's label focuses the selection, as a label does for its control.
test("select: its label focuses it", async () => {
  await withPage(async (page) => {
    await page.locator('.k2-field-label:has-text("Material")').click();
    await page.locator('[role="combobox"]:focus', { hasText: "Wählen" }).waitFor();
  });
});

// A person who asks for less motion sees the dialog's sheet where it rests: from the first frame it shows in, its top
// stays put (it never slides up), with a mouse and on a touch screen (core moves a touch screen's sheet another way).
for (const touch of [false, true])
  test(`reduced motion: the dialog's sheet${touch ? " on a touch screen" : ""} stands where it rests from its first frame`, async () => {
    await withPage(
      async (page) => {
        await page.evaluate(() => {
          const tops: number[] = [];
          Object.assign(window, { __k2Tops: tops });
          const take = () => {
            const sheet = document.querySelector<HTMLElement>(".k2-dialog");
            const box = sheet?.getBoundingClientRect();
            if (sheet && box && box.height > 0 && getComputedStyle(sheet).visibility !== "hidden") tops.push(Math.round(box.top));
            if (tops.length < 90) requestAnimationFrame(take);
          };
          requestAnimationFrame(take);
        });
        const trigger = page.getByRole("button", { name: "Abbrechen" });
        await (touch ? trigger.tap() : trigger.click());
        await page.waitForFunction(() => (window as unknown as { __k2Tops: number[] }).__k2Tops.length >= 90, undefined, {
          timeout: 5000,
        });
        const tops = await page.evaluate(() => (window as unknown as { __k2Tops: number[] }).__k2Tops);
        expect(await page.locator(".k2-dialog").getAttribute("data-presentation")).toBe("sheet");
        // one top only: the place it rests at
        expect([...new Set(tops)]).toEqual([tops.at(-1)!]);
      },
      { width: 390, touch, reducedMotion: true },
    );
  });

// The mockup: "a dialog, on the phone a sheet". On a small touch screen core presents it as a sheet from the bottom:
// the whole width, its top corners round, at the bottom of the window; Escape still closes it.
test("dialog on a phone: a sheet from the bottom, the whole width, its top corners round", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      const dialog = page.locator(".k2-dialog");
      expect(await dialog.getAttribute("data-presentation")).toBe("sheet");
      const sheet = await box(dialog);
      expect([sheet.x, sheet.width, Math.round(sheet.y + sheet.height)]).toEqual([0, 390, 900]);
      const radius = await dialog.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
      });
      expect(radius).toEqual([`${radii.overlay}px`, `${radii.overlay}px`, "0px", "0px"]);
      expect((await box(page.locator('.k2-dialog > [data-slot="head"] > .k2-bar'))).height).toBe(heights.head);
      expect(await problems(page, ".k2-dialog")).toEqual([]);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    },
    { width: 390, touch: true },
  );
});

test("dialog on a phone: the sheet shows a grip to swipe it down and keeps its close button, which closes it (Spaces W3)", async () => {
  await withPage(
    async (page) => {
      await openDialog(page);
      const dialog = page.locator(".k2-dialog");
      // the grip: a short bar in the middle of the sheet's top edge, for the eye only (the swipe is core's)
      const grip = await dialog.locator(".k2-dialog-grip").evaluate((element) => {
        const box = element.getBoundingClientRect();
        const sheet = element.closest(".k2-dialog")!.getBoundingClientRect();
        return {
          hidden: element.getAttribute("aria-hidden"),
          width: Math.round(box.width),
          middle: Math.round(box.left + box.width / 2 - (sheet.left + sheet.width / 2)),
          top: Math.round(box.top - sheet.top),
        };
      });
      expect(grip).toEqual({ hidden: "true", width: 36, middle: 0, top: 8 });
      const close = dialog.getByRole("button", { name: "Schließen" });
      expect(await close.isVisible()).toBe(true);
      expect(await problems(page, ".k2-dialog")).toEqual([]);
      await close.tap();
      await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    },
    { width: 390, touch: true },
  );
});

test("dialog in the middle of a wide window has no grip", async () => {
  await withPage(async (page) => {
    await openDialog(page);
    expect(await page.locator(".k2-dialog .k2-dialog-grip").isVisible()).toBe(false);
  });
});

// Dialog.confirm (the concept's question before something that cannot be taken back): an alert dialog in the shape of
// Dialog, rendered by Workspace. No close button; focus starts on the other button, Escape and that button answer no,
// a press outside does nothing, the agreeing button answers yes, and it is never a sheet.
for (const touch of [false, true])
  test(`Dialog.confirm${touch ? " on a phone" : ""}: an alert dialog that answers yes or no`, async () => {
    await withPage(
      async (page) => {
        const ask = async () => {
          await page.getByRole("button", { name: "Löschen", exact: true }).click();
          await page.getByRole("alertdialog", { name: "Auftrag löschen?" }).waitFor();
          await settled(page);
        };
        const answer = () => page.getByText(/^Antwort: /).textContent();
        await ask();
        const dialog = page.locator(".k2-dialog[data-alert]");
        expect(await dialog.getAttribute("data-presentation")).not.toBe("sheet");
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Abbrechen");
        expect(await page.locator('.k2-dialog[data-alert] > [data-slot="head"] .k2-btn').count()).toBe(0);
        // A destructive confirmation keeps the solid red action with white text in both themes.
        const agree = await page
          .getByRole("alertdialog")
          .getByRole("button", { name: "Löschen", exact: true })
          .evaluate((button) => {
            const style = getComputedStyle(button);
            return { background: style.backgroundColor, words: style.color };
          });
        expect(agree).toEqual({ background: "rgb(205, 17, 40)", words: "rgb(255, 255, 255)" });
        expect(await problems(page, ".k2-dialog")).toEqual([]);
        // a press outside does not answer
        await page.mouse.click(4, 4);
        await settled(page);
        expect(await dialog.count()).toBe(1);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
        expect(await answer()).toBe("Antwort: nein");
        await ask();
        await page.getByRole("button", { name: "Löschen", exact: true }).last().click();
        await page.waitForFunction(() => document.body.textContent?.includes("Antwort: ja"));
        expect(await answer()).toBe("Antwort: ja");
      },
      touch ? { width: 390, touch } : {},
    );
  });

// The first field of a dialog takes the focus, not the close button of its head; without a field the first action of
// its foot does. Title and foot follow their props while it is open (a key that was just made).
test("dialog: the first field takes the focus, title and foot follow their props; without a field the first action of the foot", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Zugang anlegen" }).click();
    await page.locator('.k2-dialog:has-text("Neuer Zugang")').waitFor();
    await settled(page);
    expect(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.value)).toBe("k2b_live_7Q4mX9");
    // title and foot follow their props while the dialog is open, and the dialog keeps its name
    await page.getByRole("button", { name: "Anlegen", exact: true }).click();
    await page.getByRole("dialog", { name: "Zugang erstellt" }).waitFor();
    expect(await page.locator(".k2-dialog-title").textContent()).toBe("Zugang erstellt");
    expect(await page.getByRole("button", { name: "Anlegen", exact: true }).count()).toBe(0);
    await page.getByRole("button", { name: "Fertig" }).click();
    await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
    await openDialog(page);
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Weiter bearbeiten");
  });
});

// A dialog about one thing (Grids: "Werkstatt exportieren"): its sign of 32 px before the title and one quiet line of
// facts under it; the head grows with them, the title still names the dialog, and the close button keeps its place.
for (const touch of [false, true])
  test(`dialog with a sign and a line of facts${touch ? " on a phone" : ""}: sign, title and line stand in the head`, async () => {
    await withPage(
      async (page) => {
        await page.getByRole("button", { name: "Zugang anlegen" }).click();
        await page.getByRole("dialog", { name: "Neuer Zugang" }).waitFor();
        await settled(page);
        const head = '.k2-dialog > [data-slot="head"] > .k2-bar';
        const mark = await box(page.locator(`${head} .k2-mk`));
        const title = await box(page.locator(`${head} .k2-dialog-title`));
        const meta = await box(page.locator(`${head} .k2-dialog-meta`));
        const close = await box(page.locator(`${head} .k2-btn`));
        expect([mark.width, mark.height]).toEqual([32, 32]);
        // the sign leads, the title and its line stand beside it, the line under the title
        expect(title.x - (mark.x + mark.width)).toBe(12);
        expect(meta.x).toBe(title.x);
        expect(meta.y).toBeGreaterThanOrEqual(title.y + title.height);
        // the head grows with its line and keeps the room of a head at least; the close button at the top right
        expect((await box(page.locator(head))).height).toBeGreaterThanOrEqual(heights.head);
        expect(close.y).toBeLessThan(meta.y);
        expect(await page.locator(`${head} .k2-dialog-meta`).textContent()).toBe("Werkstatt · Dienstkonto Code von Werkstatt");
        expect(await problems(page, ".k2-dialog")).toEqual([]);
      },
      { sign: true, touch, width: touch ? 390 : 1440 },
    );
  });

test("dialog with a sign and a long name on a phone: the name wraps beside its sign and stays clear of the close button", async () => {
  await withPage(
    async (page) => {
      await page.getByRole("button", { name: "Zugang anlegen" }).click();
      await page.locator(".k2-dialog").waitFor();
      await settled(page);
      const head = '.k2-dialog > [data-slot="head"] > .k2-bar';
      const title = await box(page.locator(`${head} .k2-dialog-title`));
      const close = await box(page.locator(`${head} .k2-btn`));
      expect(title.height).toBeGreaterThan(20);
      expect(title.x + title.width).toBeLessThanOrEqual(close.x);
      expect(await problems(page, ".k2-dialog")).toEqual([]);
    },
    { sign: "long", touch: true, width: 390 },
  );
});

// A title that names a thing ("… ist bereit", "„…“ löschen?"): a long name without a space wraps, the close button stays
// free, and the first line stays where the title of one line stands.
for (const touch of [false, true])
  for (const length of [8, 40, 60, 120])
    test(`dialog and Dialog.confirm${touch ? " on a phone" : ""} with a name of ${length} characters in the title: whole and clear of the close button`, async () => {
      const name = "Donaudampfschifffahrt".repeat(6).slice(0, length);
      await withPage(
        async (page) => {
          const frame = await openTitle(page, "Zugang anlegen");
          const close = await box(page.locator('.k2-dialog > [data-slot="head"] .k2-btn'));
          expect(frame.text.right).toBeLessThanOrEqual(close.x);
          // The button stands beside the first line, whatever follows.
          expect(Math.abs(close.y + close.height / 2 - (frame.title.top + frame.line / 2))).toBeLessThanOrEqual(1);
          await page.keyboard.press("Escape");
          await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
          const question = await openTitle(page, "Löschen");
          for (const { text, line, head, dialog, edge } of [frame, question]) {
            expect(text.left).toBeGreaterThanOrEqual(dialog.left + edge);
            expect(text.right).toBeLessThanOrEqual(dialog.right - edge);
            expect(text.top).toBeGreaterThanOrEqual(head.top);
            expect(text.bottom).toBeLessThanOrEqual(head.bottom);
            if (length === 8) expect(head.bottom - head.top).toBe(heights.head);
            if (length === 120) expect(text.bottom - text.top).toBeGreaterThan(line * 1.5);
          }
          expect(await problems(page, ".k2-dialog")).toEqual([]);
        },
        touch ? { touch, width: 390, name } : { name },
      );
    });
/** Opens the dialog behind a button, and says where the words of its title, its head and its frame are. */
const openTitle = async (page: Page, button: string) => {
  await page.getByRole("button", { name: button }).click();
  await page.locator(".k2-dialog").waitFor();
  await settled(page);
  return page.evaluate(() => {
    const part = (selector: string) => {
      const found = document.querySelector<HTMLElement>(selector);
      if (!found) throw new Error(`no ${selector}`);
      return found;
    };
    const edges = ({ left, right, top, bottom }: DOMRect) => ({ left, right, top, bottom });
    const title = part(".k2-dialog .k2-dialog-title");
    const words = document.createRange();
    words.selectNodeContents(title);
    return {
      text: edges(words.getBoundingClientRect()),
      title: edges(title.getBoundingClientRect()),
      line: Number.parseFloat(getComputedStyle(title).lineHeight),
      head: edges(part('.k2-dialog > [data-slot="head"] > .k2-bar').getBoundingClientRect()),
      dialog: edges(part(".k2-dialog").getBoundingClientRect()),
      edge: Number.parseFloat(getComputedStyle(part('.k2-dialog > [data-slot="head"] > .k2-bar')).paddingRight),
    };
  });
};

// `dismissible={false}` (a secret shown once): a press outside, on the phone a tap on the backdrop, does not close it;
// Escape and its own buttons do, and the focus returns.
for (const touch of [false, true])
  test(`dialog that is not dismissible${touch ? " on a phone" : ""}: an outside press keeps it, Escape closes it`, async () => {
    await withPage(
      async (page) => {
        const open = async () => {
          await page.getByRole("button", { name: "Zugang anlegen" }).click();
          await page.locator('.k2-dialog:has-text("Neuer Zugang")').waitFor();
          await settled(page);
        };
        await open();
        expect(await page.locator(".k2-dialog").getAttribute("data-presentation")).toBe(touch ? "sheet" : "dialog");
        // on the sheet the text field does not take the focus (the keyboard would cover the sheet): the action does
        expect(
          await page.evaluate(
            () => document.activeElement?.textContent?.trim() || (document.activeElement as HTMLInputElement | null)?.value,
          ),
        ).toBe(touch ? "Anlegen" : "k2b_live_7Q4mX9");
        await pressOutside(page, touch);
        await settled(page);
        expect(await page.locator(".k2-dialog").count()).toBe(1);
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Zugang anlegen");
        // the default dialog still closes on a press outside
        await openDialog(page);
        await pressOutside(page, touch);
        await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
      },
      touch ? { width: 390, touch } : {},
    );
  });

// `dismissible="buttons"` (a form whose typed words must not go with a stray key): neither a press outside nor Escape
// closes it; the close button of its head and its own buttons do, and the focus returns.
for (const touch of [false, true])
  test(`dialog that only its buttons close${touch ? " on a phone" : ""}: an outside press and Escape keep it, the close button closes it`, async () => {
    await withPage(
      async (page) => {
        await page.getByRole("button", { name: "Zugang anlegen" }).click();
        const dialog = page.locator('.k2-dialog:has-text("Neuer Zugang")');
        await dialog.waitFor();
        await settled(page);
        await pressOutside(page, touch);
        await page.keyboard.press("Escape");
        await settled(page);
        expect(await dialog.count()).toBe(1);
        await dialog.locator('[data-slot="head"] .k2-btn').click();
        await page.waitForFunction(() => !document.querySelector(".k2-dialog"));
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Zugang anlegen");
      },
      touch ? { width: 390, touch, buttonsOnly: true } : { buttonsOnly: true },
    );
  });

// A rich text editor is no input, but a person types into it: on the phone it must not take the focus as its dialog
// opens, or the keyboard comes up over the sheet. In a window it takes it, as a text field does. Text that cannot be
// changed brings no keyboard.
for (const [editor, phone] of [
  ["role", "Speichern"],
  ["editable", "Speichern"],
  ["fixed", "Fassung reinigen"],
] as const)
  test(`dialog whose first control is an editor (${editor}): on the phone "${phone}" has the focus, in a window the editor`, async () => {
    for (const [width, focus] of [
      [390, phone],
      [1440, "Fassung reinigen"],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390 });
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de" data-editor="${editor}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: editorClient });
        await page.locator(".k2-dialog").waitFor();
        await settled(page);
        expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(focus);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }
  });

// The first control of a dialog takes the focus when it opens, but shows the focus ring only when the dialog was
// opened with the keyboard: a tap on the phone or a click opens it without a ring, as a click on a button shows none.
for (const [how, options] of [
  ["a tap on the phone", { width: 390, touch: true }],
  ["a click", {}],
  ["the keyboard", {}],
  ["its address on the phone", { width: 390, touch: true, opened: true }],
  ["its address", { opened: true }],
] as const)
  test(`dialog opened with ${how}: its first control has the focus, with a ring only from the keyboard`, async () => {
    await withPage(async (page) => {
      const opener = page.getByRole("button", { name: "Zugang anlegen" });
      if ("opened" in options) {
        // the page came with the dialog open: nothing was pressed
      } else if (how === "the keyboard") {
        await opener.focus();
        await page.keyboard.press("Enter");
      } else if (how === "a tap on the phone") await opener.tap();
      else await opener.click();
      await page.locator('.k2-dialog:has-text("Neuer Zugang")').waitFor();
      await settled(page);
      const focus = await page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return {
          inside: !!active?.closest(".k2-dialog"),
          name: active?.textContent?.trim() || (active as HTMLInputElement | null)?.value,
          ring: !!active?.matches(":focus-visible"),
        };
      });
      expect(focus).toEqual({
        inside: true,
        name: "touch" in options ? "Anlegen" : "k2b_live_7Q4mX9",
        // a text field shows its caret ring whatever opened it; any other control only from the keyboard
        ring: how === "the keyboard" || !("touch" in options),
      });
      // the next key shows where the focus stands
      await page.keyboard.press("Tab");
      await settled(page);
      expect(await page.evaluate(() => !!document.activeElement?.matches(":focus-visible"))).toBe(true);
    }, options);
  });
