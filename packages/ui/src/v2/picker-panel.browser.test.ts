import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-picker-panel.client";

// In a panel, or its sheet on the phone, the picker of a colour or an icon takes the place of the content, and no second
// window opens (test/v2-picker-panel.client.tsx). Anywhere else it opens in a panel of its own at its field.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "body { margin: 0; height: 100vh; } .ti { display: inline-block; width: 1em; height: 1em; }";
/** The letters of the page itself, for a test that asks whether words fit. */
const font = () => {
  const file = readFileSync(resolve(import.meta.dir, "../../node_modules/@fontsource/onest/files/onest-latin-400-normal.woff2"));
  return `@font-face { font-family: "Onest"; font-weight: 400; src: url(data:font/woff2;base64,${file.toString("base64")}) format("woff2"); }`;
};
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-picker-panel.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Setup = { width?: number; height?: number; still?: boolean; userAgent?: string; before?: () => void; styles?: string };
const withPage = async (
  { width = 1440, height = 800, still, userAgent, before, styles = "" }: Setup,
  run: (page: Page) => Promise<void>,
) => {
  const phone = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    reducedMotion: still ? "reduce" : "no-preference",
    ...(userAgent && { userAgent }),
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.setContent(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}${styles}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (before) await page.evaluate(before);
    await page.addScriptTag({ content: bundle });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) =>
  page.locator(".k2-field", { has: page.locator(".k2-field-name", { hasText: new RegExp(`^${name}$`) }) });
const colour = (page: Page, name: string) => field(page, name).locator(".k2-color-swatch");
const icon = (page: Page, name: string) => field(page, name).locator('[data-k2-part="IconInput"]');
/** The windows a person sees, without the page's tip. */
const windows = (page: Page) => page.locator(".k2-pop:visible, .k2-dialog:visible");
const stepOf = (page: Page) => page.locator(".k2-pop-step");
/** The picker where it opens in a panel of its own, or as a sheet on the phone. */
const ownPicker = (page: Page) => page.locator(".k2-pop.k2-icons:visible, .k2-pop.k2-color-pop:visible");
const focused = (target: Locator) => target.evaluate((element) => element === document.activeElement);
const inFocus = (target: Locator) => target.evaluate((element) => element.contains(document.activeElement));
const box = async (target: Locator) => (await target.boundingBox())!;
const wholeInSight = async (target: Locator, around: Locator) => {
  const [control, frame] = [await box(target), await box(around)];
  expect(control.y).toBeGreaterThanOrEqual(frame.y - 1);
  expect(control.y + control.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
};
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
const press = async (page: Page, target: Locator) => ((page.viewportSize()?.width ?? 0) < 1024 ? target.tap() : target.click());

for (const width of [1440, 390])
  test(`${width}: in a panel both pickers take the place of the content and lead back to it`, async () => {
    await withPage({ width }, async (page) => {
      const panel = windows(page);
      const step = stepOf(page);
      await press(page, button(page, "Look"));
      await panel.waitFor();
      await field(page, "Title").getByRole("textbox").fill("Half a title");
      await page.getByRole("checkbox", { name: "For every box" }).check();
      await settled(page);
      const before = await box(panel);
      for (const [target, name] of [
        [colour(page, "Fill"), "Fill"],
        [icon(page, "Icon"), "Icon"],
      ] as const) {
        for (const way of ["Escape", "arrow"]) {
          await press(page, target);
          await step.waitFor();
          await settled(page);
          expect(await panel.count()).toBe(1);
          expect(await step.getAttribute("aria-label")).toBe(name);
          expect(await inFocus(step)).toBe(true);
          await page.getByText("For every box").waitFor({ state: "hidden" });
          const during = await box(panel);
          near(during.x, before.x);
          near(during.width, before.width);
          // its top stays, unless the window has no room for the picker under it
          if (width === 1440) near(during.y, Math.min(before.y, 792 - during.height));
          else near(during.y + during.height, 800);
          if (way === "Escape") await page.keyboard.press("Escape");
          else await press(page, page.getByRole("button", { name: `Back to ${name}` }));
          await step.waitFor({ state: "detached" });
          await settled(page);
          expect(await focused(target)).toBe(true);
          expect(await panel.boundingBox()).toEqual(before);
        }
      }
      expect(await field(page, "Title").getByRole("textbox").inputValue()).toBe("Half a title");
      expect(await page.getByRole("checkbox", { name: "For every box" }).isChecked()).toBe(true);
      expect(await page.evaluate(() => window.__k2Built)).toBe(1);

      // a choice leads back too
      await press(page, icon(page, "Icon"));
      await press(page, page.getByRole("gridcell").first());
      await step.waitFor({ state: "detached" });
      await settled(page);
      expect(await focused(icon(page, "Icon"))).toBe(true);
      expect(await panel.count()).toBe(1);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      expect(await focused(button(page, "Look"))).toBe(true);
    });
  }, 60_000);

for (const width of [1440, 390])
  test(`${width}: in a dialog both pickers open in a window of their own, and the control in use stays in sight`, async () => {
    const height = 640;
    await withPage({ width, height }, async (page) => {
      const dialog = page.locator(".k2-dialog:visible");
      const picker = ownPicker(page);
      await press(page, button(page, "New label"));
      await dialog.waitFor();
      await settled(page);
      for (const [target, sheet] of [
        [colour(page, "Colour"), width === 390],
        [icon(page, "Label icon"), width === 390],
      ] as const)
        for (const above of ["as it was", "fields came", "fields went"]) {
          await press(page, target);
          await picker.waitFor();
          await settled(page);
          expect(await stepOf(page).count()).toBe(0);
          expect(await windows(page).count()).toBe(2);
          expect(await picker.getAttribute("data-presentation")).toBe(sheet ? "sheet" : "popover");
          if (above !== "as it was") await page.evaluate((more) => window.__k2Above?.(more), above === "fields came");
          await settled(page);
          expect(await inFocus(picker)).toBe(true);
          const use = await box(page.locator(":focus"));
          expect(use.y).toBeGreaterThanOrEqual(0);
          expect(use.y + use.height).toBeLessThanOrEqual(height);
          await page.keyboard.press("Escape");
          await picker.waitFor({ state: "hidden" });
          await settled(page);
          expect(await dialog.count()).toBe(1);
          expect(await focused(target)).toBe(true);
          // fields that changed over a picker above its button can leave the button itself out of sight (#6802)
          if (above === "as it was") await wholeInSight(target, dialog.locator(".k2-dialog-body"));
        }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await focused(button(page, "New label"))).toBe(true);
    });
  }, 60_000);

/** The height a person sees of the panel and the edge it stands on, on every frame until `run` has ended. */
const watched = async (page: Page, run: () => Promise<void>) => {
  await page.evaluate(() => {
    const frames: { top: number; bottom: number }[] = [];
    // a press or a key between a frame and its reading has changed what is not drawn yet
    let drawn = true;
    for (const name of ["click", "keydown"])
      addEventListener(
        name,
        () => {
          drawn = false;
        },
        true,
      );
    const read = () => {
      const panel = [...document.querySelectorAll<HTMLElement>(".k2-pop")].find((element) => element.checkVisibility());
      if (panel && drawn) {
        const { top, bottom } = panel.getBoundingClientRect();
        frames.push({ top, bottom });
      }
      watching = requestAnimationFrame(() => {
        drawn = true;
        setTimeout(read);
      });
    };
    let watching = 0;
    read();
    Object.assign(window, {
      __k2Frames: () => {
        cancelAnimationFrame(watching);
        return frames;
      },
    });
  });
  await run();
  return page.evaluate(() => (window as unknown as { __k2Frames: () => { top: number; bottom: number }[] }).__k2Frames());
};

for (const width of [1440, 390])
  test(`${width}: the height glides without a jump, also when a person turns back at once`, async () => {
    await withPage({ width }, async (page) => {
      await press(page, button(page, "Look"));
      await windows(page).waitFor();
      await settled(page);
      const before = await box(windows(page));
      const target = icon(page, "Icon");
      const frames = await watched(page, async () => {
        for (let round = 0; round < 5; round++) {
          await press(page, target);
          await stepOf(page).waitFor();
          await page.keyboard.press("Escape");
          await stepOf(page).waitFor({ state: "detached" });
        }
        await press(page, target);
        await settled(page);
        await page.keyboard.press("Escape");
        await settled(page);
      });
      expect(await windows(page).boundingBox()).toEqual(before);
      const heights = frames.map(({ top, bottom }) => Math.round(Math.min(bottom, 800) - top));
      const low = Math.round(before.height);
      const high = Math.max(...heights);
      expect(high - low).toBeGreaterThan(80);
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(low - 1);
      // the edge it stands on stays on every frame
      for (const { top, bottom } of frames) {
        if (width === 1440) near(top, Math.min(before.y, 792 - (bottom - top)));
        else expect(bottom).toBeGreaterThanOrEqual(799);
      }
      // a glide passes between the two heights. It is stopped on the way, so a slow machine that draws few frames sees it too
      const half = await target.evaluate(async (element: HTMLElement) => {
        element.click();
        const panel = element.closest(".k2-pop");
        const glide = panel?.getAnimations().find((move) => move.timeline === document.timeline && move.id === "k2-step");
        if (!panel || !glide) return;
        glide.pause();
        glide.currentTime = 50;
        // core places a sheet of a new height with the next frame
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const { top, bottom } = panel.getBoundingClientRect();
        glide.play();
        return Math.min(bottom, innerHeight) - top;
      });
      expect(half).toBeGreaterThan(low + 8);
      expect(half).toBeLessThan(high - 8);
    });
  }, 60_000);

for (const still of [false, true])
  test(`a panel keeps its edge on every frame, above its button and under it${still ? ", also without motion" : ""}`, async () => {
    for (const height of [900, 800, 700, 480])
      await withPage({ height, still }, async (page) => {
        const panel = windows(page);
        for (const name of ["Corner", "Middle"]) {
          await button(page, name).click();
          await panel.waitFor();
          await settled(page);
          const stood = await box(panel);
          const above = stood.y < (await box(button(page, name))).y;
          if (name === "Corner") expect(above).toBe(true);
          for (const target of [colour(page, "Fill"), icon(page, "Icon")]) {
            const frames = await watched(page, async () => {
              await target.click();
              await stepOf(page).waitFor();
              await settled(page);
              // the list keeps its height: the panel moves for it and is not squeezed into the room beside its button
              const list = stepOf(page).locator(".k2-icons-grid");
              if (await list.count()) near((await box(list)).height, Math.min(320, height * 0.44));
              await page.keyboard.press("Escape");
              await stepOf(page).waitFor({ state: "detached" });
              await settled(page);
            });
            expect(frames.length).toBeGreaterThan(4);
            const off = frames.filter(({ top, bottom }) => {
              const tall = bottom - top;
              return above
                ? Math.abs(bottom - Math.max(8 + tall, stood.y + stood.height)) > 1
                : Math.abs(top - Math.max(8, Math.min(stood.y, height - 8 - tall))) > 1;
            });
            expect({ height, name, off }).toEqual({ height, name, off: [] });
            expect(await panel.boundingBox()).toEqual(stood);
          }
          await page.keyboard.press("Escape");
          await panel.waitFor({ state: "hidden" });
        }
      });
  }, 120_000);

test("a panel above its button keeps its edge as its height grows by less than a pixel", async () => {
  await withPage({ height: 900 }, async (page) => {
    const panel = windows(page);
    await button(page, "Corner").click();
    await panel.waitFor();
    await settled(page);
    const stood = await box(panel);
    // the glide is stopped at two heights that are the same in whole pixels; at the first one the top is half a pixel
    const edges = await colour(page, "Fill").evaluate(async (element: HTMLElement) => {
      const panel = element.closest<HTMLElement>(".k2-pop")!;
      element.click();
      const glide = panel.getAnimations().find((move) => move.id === "k2-step");
      if (!glide) throw new Error("the height does not glide");
      glide.pause();
      const height = () => panel.getBoundingClientRect().height;
      const [start, end] = [0, 199].map((time) => {
        glide.currentTime = time;
        return height();
      }) as [number, number];
      const drawn = async (wanted: number) => {
        let [low, high] = [0, 199];
        for (let step = 0; step < 40 && height() !== wanted; step++) {
          const time = (low + high) / 2;
          glide.currentTime = time;
          if (height() < wanted === start < end) low = time;
          else high = time;
        }
        // core places the panel in a frame
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
        return { height: height(), bottom: panel.getBoundingClientRect().bottom };
      };
      const whole = Math.round((start + end) / 2);
      return [await drawn(whole - 0.5), await drawn(whole + 0.375)];
    });
    expect(edges.map(({ height }) => height % 1)).toEqual([0.5, 0.375]);
    for (const { bottom } of edges) expect(Math.abs(bottom - (stood.y + stood.height))).toBeLessThanOrEqual(0.5);
  });
}, 60_000);

/** A press in the middle of what moves: nothing waits for it. */
const pressNow = (target: Locator) => target.evaluate((element: HTMLElement) => element.click());
const frames = (page: Page, count: number) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame++) await new Promise(requestAnimationFrame);
  }, count);
/** Where the content stands once nothing scrolls it any more: a turn of the wheel may glide. */
const rested = (page: Page) =>
  page.locator(".k2-pop:popover-open").evaluate(async (scroller) => {
    let place = scroller.scrollTop;
    for (let still = 0; still < 12; still++) {
      await new Promise(requestAnimationFrame);
      if (scroller.scrollTop !== place) still = 0;
      place = scroller.scrollTop;
    }
    return place;
  });
for (const name of ["Middle", "Long"])
  test(`${name}: the button stays in sight when fields above it come or go while its picker shows`, async () => {
    await withPage({ height: 420 }, async (page) => {
      const panel = windows(page);
      await button(page, name).click();
      await panel.waitFor();
      await settled(page);
      // the panel itself scrolls, or with buttons under it only its content
      const scroller = name === "Long" ? panel.locator(".k2-pop-body") : panel;
      for (const target of [colour(page, "Fill"), icon(page, "Icon")])
        for (const comes of [true, false]) {
          await target.click();
          await stepOf(page).waitFor();
          await page.evaluate((more) => window.__k2Above?.(more), comes);
          await settled(page);
          await page.keyboard.press("Escape");
          await stepOf(page).waitFor({ state: "detached" });
          await settled(page);
          expect(await focused(target)).toBe(true);
          await wholeInSight(target, scroller);
        }
    });
  }, 60_000);

test("a person who scrolls as a panel comes back from a step is not held back", async () => {
  await withPage({ height: 400 }, async (page) => {
    await button(page, "Middle").click();
    const panel = windows(page);
    await panel.waitFor();
    await settled(page);
    const bottom = await panel.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    // a field gone to meanwhile is in sight, also where the content comes back to another place
    const title = field(page, "Title").getByRole("textbox");
    await pressNow(icon(page, "Icon"));
    await stepOf(page).waitFor();
    await settled(page);
    // the way back and the focus in one go, so the panel still glides
    await stepOf(page)
      .locator(".k2-panel-back")
      .evaluate(async (way: HTMLElement) => {
        way.click();
        await new Promise(requestAnimationFrame);
        const [name] = [...document.querySelectorAll(".k2-pop .k2-field-name")].filter((line) => line.textContent === "Title");
        name?.closest(".k2-field")?.querySelector("input")?.focus();
      });
    expect(await focused(title)).toBe(true);
    await settled(page);
    expect((await box(title)).y).toBeGreaterThanOrEqual((await box(panel)).y);

    const { x, y } = await box(panel);
    await page.mouse.move(x + 4, y + 40);
    for (const wait of [0, 4, 8]) {
      await panel.evaluate((element, place) => {
        element.scrollTop = place;
      }, bottom);
      await pressNow(icon(page, "Icon"));
      await stepOf(page).waitFor();
      await settled(page);
      await page.keyboard.press("Escape");
      await frames(page, wait);
      await page.mouse.wheel(0, -40);
      await settled(page);
      expect({ wait, place: await rested(page) }).toEqual({ wait, place: bottom - 40 });
    }
  });
}, 60_000);

for (const width of [1440, 390])
  test(`${width}: in a panel the icons stand in as many columns as it has room for, and no name breaks`, async () => {
    await withPage({ width, height: 900, styles: font() }, async (page) => {
      await page.evaluate(() => document.fonts.load("12px Onest"));
      const open = async (target: Locator, picker: Locator) => {
        await press(page, target);
        await picker.waitFor();
        await settled(page);
        const found = await picker.evaluate((element) => {
          const rows = [...element.querySelectorAll('[role="row"]')];
          const names = [...element.querySelectorAll<HTMLElement>(".k2-icons-cell > span")].filter(
            (name) => !name.textContent?.includes(" "),
          );
          return {
            columns: rows[0]?.children.length ?? 0,
            broken: names.filter((name) => name.offsetHeight > 24).map((name) => name.textContent),
          };
        });
        expect(found.broken).toEqual([]);
        // a key goes to the same place in the next row
        const cells = picker.getByRole("gridcell");
        await cells.first().focus();
        await page.keyboard.press("ArrowDown");
        expect(await focused(cells.nth(found.columns))).toBe(true);
        await page.keyboard.press("End");
        expect(await focused(cells.nth(2 * found.columns - 1))).toBe(true);
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "hidden" });
        await settled(page);
        return found.columns;
      };
      const columns: Record<string, number> = {};
      columns.page = await open(icon(page, "Page icon"), windows(page));
      for (const name of ["Look", "Narrow"]) {
        await press(page, button(page, name));
        await windows(page).waitFor();
        columns[name] = await open(icon(page, "Icon"), stepOf(page));
        await page.keyboard.press("Escape");
        await windows(page).waitFor({ state: "hidden" });
      }
      expect(columns).toEqual(width === 390 ? { page: 4, Look: 4, Narrow: 4 } : { page: 5, Look: 3, Narrow: 2 });
    });
  }, 60_000);

const steps = (page: Page) =>
  page.evaluate(() => document.getAnimations().filter((move) => move.timeline === document.timeline && move.id === "k2-step").length);

test("a person who prefers less motion sees the picker at once", async () => {
  await withPage({ still: true }, async (page) => {
    await button(page, "Look").click();
    await settled(page);
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    expect(await steps(page)).toBe(0);
    await page.keyboard.press("Escape");
    expect(await steps(page)).toBe(0);
  });
}, 60_000);

test("one Escape does one thing: a half-typed colour, the picker, the panel, the dialog", async () => {
  await withPage({}, async (page) => {
    await button(page, "New label").click();
    const dialog = page.locator(".k2-dialog:visible");
    await dialog.waitFor();
    await button(page, "More").click();
    const panel = page.locator(".k2-pop:visible");
    await panel.waitFor();
    await colour(page, "Fill").click();
    const code = stepOf(page).getByRole("textbox", { name: "Colour code" });
    await code.fill("#12");
    await page.keyboard.press("Escape");
    expect(await code.inputValue()).toBe("#2563eb");
    expect(await stepOf(page).count()).toBe(1);
    await page.keyboard.press("Escape");
    await stepOf(page).waitFor({ state: "detached" });
    await panel.waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    await dialog.waitFor();
    expect(await focused(button(page, "More"))).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2PanelPicked)).toEqual([]);
  });
}, 60_000);

test("a typed colour is kept as the arrow leads back", async () => {
  await withPage({}, async (page) => {
    await button(page, "Look").click();
    await colour(page, "Fill").click();
    await stepOf(page).getByRole("textbox", { name: "Colour code" }).fill("#123456");
    await page.keyboard.press("Enter");
    await stepOf(page).getByRole("textbox", { name: "Colour code" }).fill("teal");
    await button(page, "Back to Fill").click();
    await stepOf(page).waitFor({ state: "detached" });
    expect(await page.evaluate(() => window.__k2PanelPicked)).toEqual(["#123456", "#008080"]);
  });
}, 60_000);

test("an open tip on a colour takes no Escape", async () => {
  await withPage({}, async (page) => {
    const panel = page.locator(".k2-pop:visible");
    // long enough for the tip to stand still: half a second later it took the first Escape in WebKit
    const point = async () => {
      await page.mouse.move(0, 0);
      await field(page, "Fill").getByRole("option", { name: "Signal" }).hover();
      await page.locator(".k2-tip:visible", { hasText: "Signal" }).waitFor();
      await page.waitForTimeout(600);
    };
    await button(page, "Look").click();
    await panel.waitFor();
    await point();
    await colour(page, "Fill").press("Enter");
    await stepOf(page).waitFor();
    await page.keyboard.press("Escape");
    await stepOf(page).waitFor({ state: "detached" });
    await panel.waitFor();
    await point();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  });
}, 60_000);

test("the covered content is out of reach and keeps its scroll place", async () => {
  await withPage({}, async (page) => {
    await button(page, "Long").click();
    const panel = page.locator(".k2-pop:visible");
    await panel.waitFor();
    await settled(page);
    const body = panel.locator(".k2-pop-body");
    await body.evaluate((element) => {
      element.scrollTop = 60;
    });
    const before = await box(panel);
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await settled(page);
    // no part of the picker stands past the edge of the panel, and no name breaks inside a word
    const wide = await stepOf(page).evaluate((step) => {
      const edge = step.getBoundingClientRect().right - 16;
      const parts = [...step.querySelectorAll(".k2-icons-head, .k2-icons-groups, .k2-icons-grid")];
      const names = [...step.querySelectorAll<HTMLElement>(".k2-icons-cell > span")].filter((name) => !name.textContent?.includes(" "));
      return {
        parts: parts.filter((part) => part.getBoundingClientRect().right > edge + 1).length,
        names: names.filter((name) => name.offsetHeight > 24).map((name) => name.textContent),
      };
    });
    expect(wide).toEqual({ parts: 0, names: [] });
    await button(page, "Back to Icon").click();
    await stepOf(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await body.evaluate((element) => element.scrollTop)).toBe(60);
    expect(await panel.boundingBox()).toEqual(before);

    // Tab goes through the picker, never into what it covers
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    const reached = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        if (active?.closest(".k2-pop-step")) return "picker";
        return active?.closest(".k2-pop") ? "covered" : "outside";
      });
    const places: string[] = [];
    while (places.at(-1) !== "outside" && places.length < 10) {
      await page.keyboard.press("Tab");
      places.push(await reached());
    }
    expect(places).toContain("picker");
    expect(places).not.toContain("covered");
  });
}, 60_000);

/** The panels whose content is long above and below the pickers, and what scrolls in each. */
const deepPanels = [
  ["Deep", ".k2-pop"],
  ["Foot", ".k2-pop-body"],
  ["Own", ".own-area"],
] as const;
/**
 * Scrolls the area around a control until the control stands in its middle, or 4 px above its lower edge, where core
 * would make room for it, and says where both stand then.
 */
const putAt = async (target: Locator, area: string, place: "middle" | "low") => {
  const stood = await target.evaluate(
    (element, [within, where]) => {
      const around = element.closest<HTMLElement>(within!)!;
      const room = () => around.getBoundingClientRect().top + around.clientHeight - element.getBoundingClientRect().bottom;
      around.scrollTop += (where === "low" ? 4 : around.clientHeight / 2) - room();
      return { room: room(), scrolled: around.scrollTop };
    },
    [area, place],
  );
  expect(stood.scrolled).toBeGreaterThan(0);
  near(stood.room, place === "low" ? 4 : await target.evaluate((element, within) => element.closest(within)!.clientHeight / 2, area));
  return standing(target, area);
};
const standing = async (target: Locator, area: string) => ({
  scrolled: await target.evaluate((element, within) => element.closest(within)!.scrollTop, area),
  y: (await box(target)).y,
});
/**
 * Notes where the area around a control stands from the way back on, until `stoodStill` reads it: in every frame, last in
 * it, as it is drawn then, and each time the browser says that something scrolled. The frames alone are not enough: the
 * browser draws a smooth scroll also while the page is busy, and the sheet may take it back before the next frame (#6799).
 */
const notePlaces = (target: Locator, area: string) =>
  target.evaluate((element, within) => {
    const around = element.closest(within)!;
    const panel = element.closest(".k2-pop")!;
    const places: number[] = [];
    window.__k2Places = places;
    const over = new AbortController();
    // while the picker shows, the panel itself stands at its top
    const note = () => !panel.hasAttribute("data-step") && places.push(around.scrollTop);
    window.addEventListener("scroll", note, { capture: true, signal: over.signal });
    const frame = () => {
      if (window.__k2Places !== places) return over.abort();
      requestAnimationFrame(frame);
      // a new observer hears after the layout and after the observers of the page
      const drawn = new ResizeObserver(() => {
        drawn.disconnect();
        note();
      });
      drawn.observe(around);
    };
    requestAnimationFrame(frame);
  }, area);
/** The content stands where it stood, and was nowhere else in between. */
const stoodStill = async (target: Locator, area: string, before: { scrolled: number; y: number }) => {
  const after = await standing(target, area);
  near(after.scrolled, before.scrolled);
  near(after.y, before.y);
  const places = await target.page().evaluate(() => {
    const noted = window.__k2Places ?? [];
    window.__k2Places = undefined;
    return noted;
  });
  expect(places.length).toBeGreaterThan(0);
  for (const place of places) near(place, before.scrolled);
  expect(await focused(target)).toBe(true);
};
/** What an application wrote into the style of the area around a control. */
const styleOf = (target: Locator, area: string) =>
  target.evaluate((element, within) => element.closest(within)!.getAttribute("style") ?? "", area);
const stepBack = async (page: Page, back: "arrow" | "Escape") => {
  if (back === "arrow") await page.locator(".k2-pop-step .k2-panel-back").tap();
  else await page.keyboard.press("Escape");
  await stepOf(page).waitFor({ state: "detached" });
};
const openDeep = async (page: Page, name: string) => {
  await button(page, name).tap();
  await windows(page).waitFor();
  await settled(page);
};
const closeDeep = async (page: Page) => {
  await page.keyboard.press("Escape");
  await windows(page).waitFor({ state: "hidden" });
};

// A sheet of core scrolls what gets the focus into sight. On the way back that is the button, which shows already.
for (const [width, height, still] of [
  [390, 844, false],
  [390, 844, true],
  [390, 664, false],
  [820, 1180, false],
] as const)
  test(`${width} x ${height}${still ? ", less motion" : ""}: the content of a sheet stands still on the way to a picker and back`, async () => {
    await withPage({ width, height, still }, async (page) => {
      for (const [name, area] of deepPanels) {
        await openDeep(page, name);
        for (const [target, way, back] of [
          [colour(page, "Fill"), "tap", "arrow"],
          [icon(page, "Icon"), "key", "Escape"],
        ] as const)
          for (const place of ["middle", "low"] as const) {
            // With less motion core makes its room at once, as the press gives the focus: there the button has it before.
            await (still || way === "key" ? target : windows(page)).focus();
            await settled(page);
            const before = await putAt(target, area, place);
            const style = await styleOf(target, area);
            if (way === "tap") await target.tap();
            else await page.keyboard.press("Enter");
            await stepOf(page).waitFor();
            await settled(page);
            expect(await stepOf(page).evaluate((element) => element.scrollTop)).toBe(0);
            await notePlaces(target, area);
            await stepBack(page, back);
            // as long as a smooth scroll takes
            await page.waitForTimeout(400);
            await settled(page);
            await stoodStill(target, area, before);
            expect(await styleOf(target, area)).toBe(style);
          }
        await closeDeep(page);
      }
    });
  }, 60_000);

/** A stand-in for an on-screen keyboard: while a text field has the focus, it covers half of the window, at most 320 px. */
const keyboard = () => {
  const real = window.visualViewport!;
  const seen = new EventTarget();
  let up = false;
  for (const name of ["width", "offsetLeft", "offsetTop", "pageLeft", "pageTop", "scale"] as const)
    Object.defineProperty(seen, name, { get: () => real[name] });
  Object.defineProperty(seen, "height", { get: () => real.height - (up ? Math.min(320, real.height / 2) : 0) });
  Object.defineProperty(window, "visualViewport", { value: seen });
  real.addEventListener("resize", () => seen.dispatchEvent(new Event("resize")));
  const follow = () =>
    setTimeout(() => {
      const typing = !!document.activeElement?.matches("input:not([type=checkbox]), textarea");
      if (typing === up) return;
      up = typing;
      seen.dispatchEvent(new Event("resize"));
    }, window.__k2Keyboard);
  document.addEventListener("focusin", follow);
  document.addEventListener("focusout", follow);
};

/** A slow machine: a part that glides moves on between two measurements. */
const slowMeasures = () => {
  const measure = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    const box = measure.call(this);
    for (const end = performance.now() + 4; performance.now() < end; );
    return box;
  };
};

// Once the keyboard is gone, core scrolls what has the focus into sight again: smoothly, or at once with less motion.
for (const { delay, still = false, slow = false } of [
  { delay: 0 },
  { delay: 30 },
  { delay: 80 },
  { delay: 160 },
  { delay: 80, still: true },
  { delay: 80, slow: true },
])
  test(`the content of a sheet stands still when the keyboard goes ${delay} ms after the way back${still ? ", less motion" : ""}${slow ? ", on a slow machine" : ""}`, async () => {
    await withPage({ width: 390, height: 844, still, before: keyboard }, async (page) => {
      await page.evaluate((ms) => {
        window.__k2Keyboard = ms;
      }, delay);
      if (slow) await page.evaluate(slowMeasures);
      const target = colour(page, "Fill");
      const up = page.locator("[data-keyboard]");
      for (const [name, area] of deepPanels) {
        await openDeep(page, name);
        for (const [place, back] of [
          ["middle", "arrow"],
          ["low", "Escape"],
        ] as const) {
          // the focus leaves the button: until then the sheet holds the place of the round before, for up to a second
          await windows(page).focus();
          // with less motion core makes its room as the press gives the focus: there the button has it before
          if (still) await target.focus();
          await settled(page);
          const before = await putAt(target, area, place);
          await target.tap();
          await stepOf(page).getByRole("textbox", { name: "Colour code" }).tap();
          await up.waitFor({ state: "attached" });
          await settled(page);
          await notePlaces(target, area);
          await stepBack(page, back);
          await up.waitFor({ state: "detached" });
          // as long as a smooth scroll takes
          await page.waitForTimeout(400);
          await settled(page);
          await stoodStill(target, area, before);
        }
        await closeDeep(page);
      }
    });
  }, 60_000);

// A window that changes while the picker shows may leave the button out of sight, also with the keyboard open.
const windowChanges: readonly {
  change: string;
  from?: readonly [number, number];
  to: readonly (readonly [number, number])[];
  delay: number;
  gone?: boolean;
  above?: boolean;
  still?: boolean;
}[] = [
  { change: "a turned phone", to: [[844, 390]], delay: 80 },
  { change: "a turned phone, and the keyboard is gone before", to: [[844, 390]], delay: 0, gone: true },
  {
    change: "a phone turned there and back",
    to: [
      [844, 390],
      [390, 844],
    ],
    delay: 80,
    still: true,
  },
  { change: "a turned tablet", from: [820, 1180], to: [[1180, 820]], delay: 80 },
  { change: "a lower window", to: [[390, 660]], delay: 300 },
  { change: "a slightly lower window", to: [[390, 780]], delay: 30 },
  { change: "fields that came above the button", to: [], delay: 300, above: true },
];
for (const { change, from = [390, 844], to, delay, gone = false, above = false, still = false } of windowChanges)
  test(`the button is in sight after the way back from a picker with the keyboard: ${change}`, async () => {
    const [width, height] = from;
    await withPage({ width, height, before: keyboard }, async (page) => {
      await page.evaluate((ms) => {
        window.__k2Keyboard = ms;
      }, delay);
      const up = page.locator("[data-keyboard]");
      const panel = windows(page);
      for (const [name, area] of [...deepPanels.slice(1), ["End", ".k2-pop-body"]] as const) {
        await openDeep(page, name);
        for (const [target, place] of [
          [colour(page, "Fill"), "middle"],
          [icon(page, "Icon"), "low"],
        ] as const) {
          await panel.focus();
          await settled(page);
          if (name === "End")
            await panel.locator(area).evaluate((element) => {
              element.scrollTop = element.scrollHeight;
            });
          const before = name === "End" ? await standing(target, area) : await putAt(target, area, place);
          expect(before.scrolled).toBeGreaterThan(0);
          await target.tap();
          await stepOf(page).waitFor();
          await settled(page);
          await stepOf(page).locator("input").first().tap();
          await up.waitFor({ state: "attached" });
          if (gone) {
            await stepOf(page).focus();
            await up.waitFor({ state: "detached" });
          }
          for (const [wide, high] of to) {
            await page.setViewportSize({ width: wide, height: high });
            await settled(page);
          }
          await page.evaluate((more) => window.__k2Above?.(more), above);
          await settled(page);
          if (still) await notePlaces(target, area);
          await stepBack(page, gone ? "arrow" : "Escape");
          await up.waitFor({ state: "detached" });
          // as long as a smooth scroll takes
          await page.waitForTimeout(400);
          await settled(page);
          expect(await focused(target)).toBe(true);
          await wholeInSight(target, panel.locator(area));
          await wholeInSight(target, panel);
          const shown = await box(target);
          expect(shown.y + shown.height).toBeLessThanOrEqual(page.viewportSize()!.height);
          if (still) await stoodStill(target, area, before);
          await page.evaluate(() => window.__k2Above?.(false));
          await page.setViewportSize({ width, height });
          await settled(page);
        }
        await closeDeep(page);
      }
    });
  }, 60_000);

test("the content of a sheet is free as soon as a person scrolls or goes to a text field", async () => {
  await withPage({ width: 390, height: 844, before: keyboard }, async (page) => {
    await page.evaluate(() => {
      window.__k2Keyboard = 30;
    });
    await openDeep(page, "Foot");
    const area = ".k2-pop-body";
    const target = colour(page, "Fill");
    const before = await putAt(target, area, "middle");
    await target.tap();
    await stepOf(page).waitFor();
    await settled(page);
    await stepBack(page, "arrow");
    // a finger, as the browser reports it, and the scroll that it makes
    await target.evaluate((element, within) => {
      const around = element.closest(within)!;
      around.dispatchEvent(new Event("touchmove", { bubbles: true }));
      around.scrollTop -= 60;
    }, area);
    await settled(page);
    near((await standing(target, area)).scrolled, before.scrolled - 60);

    await target.tap();
    await stepOf(page).waitFor();
    await settled(page);
    await stepBack(page, "arrow");
    const line = field(page, "Line 1").getByRole("textbox");
    await line.tap();
    await page.locator("[data-keyboard]").waitFor({ state: "attached" });
    await page.waitForTimeout(400);
    await settled(page);
    // core brought the field above the keyboard
    const { y, height } = await box(line);
    expect(y + height).toBeLessThanOrEqual(844 - 320);
  });
}, 60_000);

test("the content keeps its scroll place when a step comes back before the panel has its height again", async () => {
  await withPage({ height: 400 }, async (page) => {
    await button(page, "Middle").click();
    const panel = windows(page);
    await panel.waitFor();
    const place = () => panel.evaluate((element) => element.scrollTop);
    await icon(page, "Icon").evaluate((element) => element.scrollIntoView({ block: "end" }));
    const before = await place();
    expect(before).toBeGreaterThan(0);
    for (let round = 0; round < 3; round++) {
      await pressNow(icon(page, "Icon"));
      await frames(page, 15);
      await page.keyboard.press("Escape");
      await frames(page, 2);
    }
    await settled(page);
    expect(await place()).toBe(before);
  });
}, 60_000);

test("a panel above its button in the corner keeps its bottom and stays in the window as that changes", async () => {
  await withPage({}, async (page) => {
    await button(page, "Corner").click();
    const panel = page.locator(".k2-pop:visible");
    await panel.waitFor();
    await settled(page);
    const before = await box(panel);
    expect(before.y + before.height).toBeLessThan((await box(button(page, "Corner"))).y);
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await settled(page);
    const during = await box(panel);
    near(during.y + during.height, before.y + before.height);
    near(during.x, before.x);
    near(during.width, before.width);
    // a low window: it moves up to its edge and no further, and its list gives the room
    await page.setViewportSize({ width: 1200, height: 420 });
    await settled(page);
    await expectSoon(page, async () => {
      const low = await box(panel);
      return low.y >= 7.5 && low.y + low.height <= 412.5 && low.x + low.width <= 1192.5;
    });
    await page.setViewportSize({ width: 1440, height: 800 });
    await settled(page);
    await page.keyboard.press("Escape");
    await stepOf(page).waitFor({ state: "detached" });
    await settled(page);
    await expectSoon(page, async () => JSON.stringify(await panel.boundingBox()) === JSON.stringify(before));
  });
}, 60_000);

/** core places a panel again within half a second after the window changed */
const expectSoon = async (page: Page, holds: () => Promise<boolean>) => {
  for (let round = 0; round < 40 && !(await holds()); round++) await page.waitForTimeout(50);
  expect(await holds()).toBe(true);
};

test("a press beside the panel closes it whole, and so does the application", async () => {
  await withPage({}, async (page) => {
    const panel = page.locator(".k2-pop:visible");
    await button(page, "Look").click();
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await page.mouse.click(900, 400);
    await panel.waitFor({ state: "hidden" });
    // it opens on its own content again
    await button(page, "Look").click();
    await panel.waitFor();
    expect(await stepOf(page).count()).toBe(0);
    await icon(page, "Icon").waitFor();
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });

    await button(page, "Corner").click();
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await page.evaluate(() => window.__k2Close?.());
    await panel.waitFor({ state: "hidden" });
    expect(await focused(button(page, "Corner"))).toBe(true);
  });
}, 60_000);

// The height of the sheet still glides to that of the picker as it closes, and ends on its way down.
test("a sheet that closes while its picker comes slides out to the end", async () => {
  await withPage(
    {
      width: 390,
      height: 844,
      before: () => {
        window.__k2Cut = 0;
        const finish = Animation.prototype.finish;
        Animation.prototype.finish = function () {
          if (this.effect instanceof KeyframeEffect && this.effect.target?.matches(".k2-pop[data-closed]")) window.__k2Cut! += 1;
          finish.call(this);
        };
      },
    },
    async (page) => {
      const panel = page.locator(".k2-pop:visible");
      await button(page, "New label").tap();
      await page.locator(".k2-dialog:visible").waitFor();
      await settled(page);
      for (const wait of [0, 60, 120]) {
        await button(page, "More").tap();
        await panel.waitFor();
        await settled(page);
        await colour(page, "Fill").locator("visible=true").tap();
        await stepOf(page).waitFor();
        await page.waitForTimeout(wait);
        await page.touchscreen.tap(190, 20);
        await panel.waitFor({ state: "hidden" });
        await settled(page);
      }
      expect(await page.evaluate(() => window.__k2Cut)).toBe(0);
    },
  );
}, 60_000);

test("the focus stays in the panel when the button is gone or takes none", async () => {
  await withPage({}, async (page) => {
    const panel = page.locator(".k2-pop:visible");
    await button(page, "Look").click();
    await panel.waitFor();
    await settled(page);
    const before = await box(panel);
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await page.evaluate(() => window.__k2Busy?.(true));
    await stepOf(page).waitFor({ state: "detached" });
    await page.waitForTimeout(100);
    expect(await inFocus(panel)).toBe(true);
    await page.evaluate(() => window.__k2Busy?.(false));
    // sooner it is the second press of a double click
    await page.waitForTimeout(560);
    await icon(page, "Icon").click();
    await stepOf(page).waitFor();
    await page.evaluate(() => window.__k2Hide?.(true));
    await stepOf(page).waitFor({ state: "detached" });
    await settled(page);
    await page.waitForTimeout(100);
    expect(await inFocus(panel)).toBe(true);
    const after = await box(panel);
    near(after.y, before.y);
    expect(after.height).toBeLessThan(before.height);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  });
}, 60_000);

test("on a page a picker opens at its field, on the phone in one sheet", async () => {
  for (const width of [1440, 390])
    await withPage({ width }, async (page) => {
      await press(page, icon(page, "Page icon"));
      const panel = windows(page);
      await panel.waitFor();
      await settled(page);
      expect(await panel.count()).toBe(1);
      expect(await panel.getAttribute("data-presentation")).toBe(width === 390 ? "sheet" : "popover");
      if (width === 1440) near((await box(panel)).y, (await box(icon(page, "Page icon"))).y + 36 + 4);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
      expect(await focused(icon(page, "Page icon"))).toBe(true);
      await press(page, colour(page, "Page colour"));
      await panel.waitFor();
      expect(await panel.getAttribute("data-presentation")).toBe(width === 390 ? "sheet" : "popover");
    });
}, 60_000);

test("Android's back gesture leads back one step", async () => {
  const before = () => {
    const watchers: EventTarget[] = [];
    class Watcher extends EventTarget {
      constructor() {
        super();
        watchers.push(this);
      }
      destroy() {
        const at = watchers.indexOf(this);
        if (at >= 0) watchers.splice(at, 1);
      }
      requestClose() {}
      close() {}
    }
    Object.assign(window, {
      CloseWatcher: Watcher,
      __k2Back: () => {
        const last = watchers.pop();
        last?.dispatchEvent(new Event("close"));
      },
    });
  };
  const userAgent = "Mozilla/5.0 (Linux; Android 15; Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  await withPage({ width: 390, userAgent, before }, async (page) => {
    const back = () => page.evaluate(() => (window as unknown as { __k2Back: () => void }).__k2Back());
    await button(page, "Look").tap();
    await settled(page);
    await icon(page, "Icon").tap();
    await stepOf(page).waitFor();
    await settled(page);
    await back();
    await stepOf(page).waitFor({ state: "detached" });
    await settled(page);
    expect(await windows(page).count()).toBe(1);
    expect(await focused(icon(page, "Icon"))).toBe(true);
    // the next one is not for the picker
    await back();
    expect(await windows(page).count()).toBe(1);
  });
}, 60_000);
