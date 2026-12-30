import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-picker-panel.client";

// The picker of a colour or an icon (test/v2-picker-panel.client.tsx) never opens a window above another one: on a page it
// stands at its button, in a panel or its sheet it takes the place of the content, in a dialog it unfolds under its field.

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
const below = (page: Page) => page.locator(".k2-below");
const focused = (target: Locator) => target.evaluate((element) => element === document.activeElement);
const inFocus = (target: Locator) => target.evaluate((element) => element.contains(document.activeElement));
const box = async (target: Locator) => (await target.boundingBox())!;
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
  test(`${width}: in a dialog both pickers unfold under their field`, async () => {
    await withPage({ width }, async (page) => {
      await press(page, button(page, "New label"));
      const dialog = page.locator(".k2-dialog:visible");
      await dialog.waitFor();
      await settled(page);
      for (const [target, name] of [
        [colour(page, "Colour"), "Colour"],
        [icon(page, "Label icon"), "Label icon"],
      ] as const) {
        const stood = await box(target);
        expect(await target.getAttribute("aria-expanded")).toBe("false");
        await press(page, target);
        const picker = below(page);
        await picker.waitFor();
        await settled(page);
        expect(await windows(page).count()).toBe(1);
        expect(await picker.getAttribute("aria-label")).toBe(name);
        expect(await target.getAttribute("aria-expanded")).toBe("true");
        expect(await inFocus(picker)).toBe(true);
        const at = await box(target);
        const open = await box(picker);
        expect(open.y).toBeGreaterThanOrEqual(at.y + at.height);
        // whole in sight, above the foot
        expect(open.y + open.height).toBeLessThanOrEqual((await box(button(page, "Save"))).y);
        // the field stays where it was pressed; under the last field the picker needs room, and only as much as it needs
        if (width === 1440 && name === "Colour") near(at.y, stood.y);
        else expect(at.y).toBeLessThanOrEqual(stood.y + 1);
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "detached" });
        await settled(page);
        near((await box(target)).y, stood.y);
        expect(await focused(target)).toBe(true);
        await dialog.waitFor();
        // folded, it lets go of the scroll place
        const scrolled = await dialog.locator(".k2-dialog-body").evaluate(async (element) => {
          element.style.maxHeight = "120px";
          element.scrollTop = 40;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const at = element.scrollTop;
          element.scrollTop = 0;
          element.style.maxHeight = "";
          return at;
        });
        expect(scrolled).toBe(40);
      }
      await press(page, icon(page, "Label icon"));
      await press(page, page.getByRole("gridcell").first());
      await below(page).waitFor({ state: "detached" });
      expect(await focused(icon(page, "Label icon"))).toBe(true);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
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

/** Two lines in the foot of a dialog. */
const words = "Two other rules already have this name. Choose another name, or change the rules that have it first.";
/** Opens the dialog "New rule", works in it, and gives its place and that of the fields under the change. */
const rule = async (page: Page, change: (dialog: Locator) => Promise<void>) => {
  await press(page, button(page, "New rule"));
  const dialog = page.locator(".k2-dialog:visible");
  await dialog.waitFor();
  await settled(page);
  await press(page, field(page, "Name").getByRole("textbox"));
  await change(dialog);
  await settled(page);
  const places = async () => ({
    dialog: await box(dialog),
    icon: await box(icon(page, "Rule icon")),
    colour: await box(colour(page, "Rule colour")),
    foot: await box(button(page, "Save")),
  });
  return { dialog, places };
};
const say = async (page: Page, text: string | undefined) => {
  await page.evaluate((said) => window.__k2Say?.(said), text);
  await settled(page);
};
const more = (page: Page) => press(page, page.getByRole("checkbox", { name: "More choices" }));

for (const width of [1440, 390])
  test(`${width}: a picker takes its room in a dialog that has kept its place, and gives all of it back`, async () => {
    const changes: Record<string, (page: Page) => Promise<void>> = {
      "more fields": more,
      "a status": (page) => say(page, words),
      "a status, then more fields": async (page) => {
        await say(page, words);
        await more(page);
      },
    };
    for (const still of [false, true])
      for (const [name, change] of Object.entries(changes))
        await withPage({ width, height: 900, still }, async (page) => {
          const { dialog, places } = await rule(page, () => change(page));
          const before = await places();
          for (const picks of ["colour", "icon"]) {
            const target = picks === "icon" ? icon(page, "Rule icon") : colour(page, "Rule colour");
            await target.scrollIntoViewIfNeeded();
            const stood = await places();
            await press(page, target);
            await below(page).waitFor();
            await settled(page);
            const picker = await box(below(page));
            const during = await places();
            // whole in sight: under the head and above the foot
            const body = await box(dialog.locator(".k2-dialog-body"));
            expect(picker.y).toBeGreaterThanOrEqual(body.y);
            expect(picker.y + picker.height).toBeLessThanOrEqual(body.y + body.height + 1);
            // Words in the foot do not hold the dialog at the height it had. With more fields it is as high as it can get,
            // and the phone's sheet has room for the colours without growing.
            const grown = during.dialog.height - stood.dialog.height;
            expect(grown).toBeGreaterThan(name === "a status" && (width === 1440 || picks === "icon") ? 40 : -1);
            await page.keyboard.press("Escape");
            await below(page).waitFor({ state: "detached" });
            await settled(page);
            expect({ name, places: await places() }).toEqual({ name, places: stood });
          }
          expect((await places()).dialog).toEqual(before.dialog);
        });
  }, 120_000);

/** The windows in which the dialog has more fields than it has room for. */
const lowWindows = [
  { width: 1440, height: 640 },
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const evenMore = (page: Page) => press(page, page.getByRole("checkbox", { name: "Even more" }));
/** A press in the middle of what moves, or on what is out of sight: nothing waits for it or scrolls to it. */
const pressNow = (target: Locator) => target.evaluate((element: HTMLElement) => element.click());
const frames = (page: Page, count: number) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame++) await new Promise(requestAnimationFrame);
  }, count);
const scrolled = (page: Page) => page.locator(".k2-dialog-body").evaluate((body) => body.scrollTop);
const folded = async (page: Page) => {
  await below(page).first().waitFor({ state: "detached" });
  await settled(page);
};

for (const { width, height } of lowWindows)
  test(`${width}x${height}: the field comes back however quickly and in whatever order pickers come and go`, async () => {
    await withPage({ width, height }, async (page) => {
      await rule(page, async () => {
        await more(page);
        await evenMore(page);
      });
      const pickers = [colour(page, "Rule colour"), icon(page, "Rule icon")];
      for (const target of pickers) {
        // not at the end of the content, where there is nothing left to scroll
        await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
        const place = async () => ({ scrolled: await scrolled(page), top: (await box(target)).y });
        const before = await place();
        for (const [open, back] of [
          [4, 2],
          [15, 4],
        ] as const) {
          for (let round = 0; round < 5; round++) {
            await pressNow(target);
            await frames(page, open);
            await page.keyboard.press("Escape");
            await frames(page, back);
          }
          await folded(page);
          expect(await place()).toEqual(before);
        }
      }
      for (const [first, second] of [pickers, [...pickers].reverse()] as [Locator, Locator][])
        for (const order of [
          [first, second],
          [second, first],
        ] as const) {
          await first.evaluate((element) => element.scrollIntoView({ block: "center" }));
          const place = async () => ({ scrolled: await scrolled(page), first: (await box(first)).y, second: (await box(second)).y });
          const before = await place();
          await pressNow(first);
          await settled(page);
          await pressNow(second);
          await settled(page);
          expect(await below(page).count()).toBe(2);
          await pressNow(order[0]);
          await expectSoon(page, async () => (await below(page).count()) === 1);
          await settled(page);
          // what is left stands whole in sight
          const body = await box(page.locator(".k2-dialog-body"));
          const picker = await box(below(page));
          expect(picker.y + picker.height).toBeLessThanOrEqual(body.y + body.height + 1);
          await pressNow(order[1]);
          await folded(page);
          expect(await place()).toEqual(before);
        }
    });
  }, 120_000);

for (const { width, height } of [...lowWindows, { width: 1440, height: 1100 }])
  test(`${width}x${height}: what changes over an open picker leaves the dialog as it would without one`, async () => {
    const changes: Record<string, (page: Page) => Promise<void>> = {
      "a status comes": (page) => say(page, words),
      "it goes": (page) => say(page, undefined),
      // its content gets longer, and only then does a status take room of it
      "more fields": (page) => pressNow(page.getByRole("checkbox", { name: "Even more" })),
      "a status comes to them": (page) => say(page, words),
      "it goes from them": (page) => say(page, undefined),
    };
    const seen = async (picks: "icon" | "colour" | undefined, long: boolean) => {
      const found: Record<string, unknown> = {};
      await withPage({ width, height }, async (page) => {
        const { dialog, places } = await rule(page, () => (long ? more(page) : Promise.resolve()));
        const target = picks === "colour" ? colour(page, "Rule colour") : icon(page, "Rule icon");
        for (const [name, change] of Object.entries(changes)) {
          await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
          await target.focus();
          if (picks) {
            await pressNow(target);
            await below(page).waitFor();
            await settled(page);
          }
          await change(page);
          await settled(page);
          if (picks) {
            await page.keyboard.press("Escape");
            await folded(page);
          }
          expect(await focused(target)).toBe(true);
          const [body, field] = [await box(dialog.locator(".k2-dialog-body")), await box(target)];
          expect(field.y).toBeGreaterThanOrEqual(body.y - 1);
          expect(field.y + field.height).toBeLessThanOrEqual(body.y + body.height + 1);
          found[name] = { ...(await places()), scrolled: await scrolled(page) };
        }
      });
      return found;
    };
    for (const long of [false, true]) {
      const without = await seen(undefined, long);
      expect({ long, picker: await seen("icon", long) }).toEqual({ long, picker: without });
    }
  }, 120_000);

/** Where the content stands once nothing scrolls it any more: a turn of the wheel may glide. */
const rested = (page: Page) =>
  page
    .locator(".k2-dialog-body, .k2-pop:popover-open")
    .first()
    .evaluate(async (scroller) => {
      let place = scroller.scrollTop;
      for (let still = 0; still < 12; still++) {
        await new Promise(requestAnimationFrame);
        if (scroller.scrollTop !== place) still = 0;
        place = scroller.scrollTop;
      }
      return place;
    });
/** The dialog with more fields than it has room for, in a low window, and a field of it in the middle or at an edge. */
const longRule = async (page: Page, target: Locator, block: ScrollLogicalPosition) => {
  const { dialog } = await rule(page, async () => {
    await more(page);
    await evenMore(page);
  });
  await target.evaluate((element, at) => element.scrollIntoView({ block: at }), block);
  await target.focus();
  await settled(page);
  return dialog;
};
/** The furthest the content scrolls while no picker shows. */
const endOf = (page: Page) => page.locator(".k2-dialog-body").evaluate((body) => body.scrollHeight - body.clientHeight);
const wholeInSight = async (page: Page, target: Locator) => {
  const [body, control] = [await box(page.locator(".k2-dialog-body")), await box(target)];
  expect(control.y).toBeGreaterThanOrEqual(body.y - 1);
  expect(control.y + control.height).toBeLessThanOrEqual(body.y + body.height + 1);
};
const unfoldNow = async (page: Page, target: Locator) => {
  await pressNow(target);
  await below(page).waitFor();
  await settled(page);
};

for (const { width, height } of lowWindows)
  test(`${width}x${height}: the field in use stays in sight at the edge of the content, whatever comes over its picker`, async () => {
    for (const name of ["icon", "colour"])
      await withPage({ width, height }, async (page) => {
        const target = name === "icon" ? icon(page, "Rule icon") : colour(page, "Rule colour");
        await longRule(page, target, "end");
        const start = await scrolled(page);
        await say(page, words);
        const without = { scrolled: await scrolled(page), top: (await box(target)).y };
        await wholeInSight(page, target);
        await say(page, undefined);
        await target.evaluate((element) => element.scrollIntoView({ block: "end" }));
        expect(await scrolled(page)).toBe(start);
        await unfoldNow(page, target);
        await say(page, words);
        await page.keyboard.press("Escape");
        await folded(page);
        expect({ scrolled: await scrolled(page), top: (await box(target)).y }).toEqual(without);
        await say(page, undefined);
        // fields that come above it move it down
        await unfoldNow(page, target);
        await page.evaluate(() => window.__k2Above?.(true));
        await settled(page);
        await page.keyboard.press("Escape");
        await folded(page);
        await wholeInSight(page, target);
        await say(page, words);
        await wholeInSight(page, target);
      });
  }, 60_000);

/** The scroll place, how high the picker shows and what stands under its row, on every frame of `run`. */
const onFrames = async (page: Page, run: () => Promise<void>, row = "Half icon") => {
  await page.evaluate((name) => {
    const seen: { scrolled: number; high: number; after: number }[] = [];
    let watching = 0;
    const read = () => {
      const [body, picker] = [document.querySelector(".k2-dialog-body"), document.querySelector<HTMLElement>(".k2-below")];
      const [from, after] = [name, "Rule icon"].map((words) =>
        [...document.querySelectorAll(".k2-field-name")].find((line) => line.textContent === words)?.getBoundingClientRect(),
      );
      if (body && from && after)
        seen.push({ scrolled: body.scrollTop, high: picker && !picker.hidden ? picker.offsetHeight : 0, after: after.top - from.top });
      watching = requestAnimationFrame(read);
    };
    read();
    Object.assign(window, {
      __k2Seen: () => {
        cancelAnimationFrame(watching);
        return seen;
      },
    });
  }, row);
  await run();
  return page.evaluate(() => (window as unknown as { __k2Seen: () => { scrolled: number; high: number; after: number }[] }).__k2Seen());
};

for (const width of [1440, 390])
  test(`${width}: what stands under a row moves only as far as its picker is high, on every frame`, async () => {
    await withPage({ width, height: 1100 }, async (page) => {
      await rule(page, () => more(page));
      for (const words of [{}, { hint: "Shown in the list." }])
        for (const name of ["Half icon", "Half colour"]) {
          await page.evaluate((under) => window.__k2Under?.(under), words);
          await settled(page);
          const [before] = await onFrames(page, async () => undefined, name);
          const run = async () => {
            await unfoldNow(page, name === "Half icon" ? icon(page, name) : colour(page, name));
            await page.keyboard.press("Escape");
            await folded(page);
          };
          const seen = await onFrames(page, run, name);
          expect(seen.length).toBeGreaterThan(10);
          const off = seen.filter(({ high, after }) => Math.abs(after - (before?.after ?? 0) - Math.max(0, high - 4)) > 1.5);
          expect({ name, words, off }).toEqual({ name, words, off: [] });
        }
    });
  }, 60_000);

test("a picker that unfolds again on its way back scrolls the content on, never back first", async () => {
  await withPage({ height: 640 }, async (page) => {
    const target = icon(page, "Rule icon");
    await longRule(page, target, "center");
    const start = await scrolled(page);
    for (const wait of [2, 4, 6]) {
      await unfoldNow(page, target);
      const share = ((await scrolled(page)) - start) / (await box(below(page))).height;
      const seen = await onFrames(page, async () => {
        await page.keyboard.press("Escape");
        await frames(page, wait);
        await pressNow(target);
        await settled(page);
      });
      // folding, the content goes back with the height; from the lowest height on it only goes on
      let least = Number.POSITIVE_INFINITY;
      const back = seen.filter(({ scrolled, high }) => {
        least = Math.min(least, high);
        return scrolled - start < share * least - 3;
      });
      expect({ wait, back }).toEqual({ wait, back: [] });
      await page.keyboard.press("Escape");
      await folded(page);
    }
  });
}, 60_000);

test("a field at the end of the content comes back after quick presses, though folding cuts the scroll place short", async () => {
  for (const { width, height } of lowWindows)
    await withPage({ width, height }, async (page) => {
      await rule(page, () => more(page));
      const target = colour(page, "Rule colour");
      await page.locator(".k2-dialog-body").evaluate((body) => {
        body.scrollTop = body.scrollHeight - body.clientHeight - 12;
      });
      const before = { scrolled: await scrolled(page), top: (await box(target)).y };
      for (const [open, back] of [
        [6, 5],
        [15, 8],
      ] as const) {
        for (let round = 0; round < 5; round++) {
          await pressNow(target);
          await frames(page, open);
          await page.keyboard.press("Escape");
          await frames(page, back);
        }
        await folded(page);
        expect({ scrolled: await scrolled(page), top: (await box(target)).y }).toEqual(before);
      }
    });
}, 90_000);

test("a dialog stays in the window with a status and a picker, and gets no higher than the pickers that are left need", async () => {
  for (const height of [640, 720, 800, 900])
    for (const status of [undefined, words])
      await withPage({ height }, async (page) => {
        const { dialog } = await rule(page, () => say(page, status));
        const [tall, low] = [icon(page, "Rule icon"), colour(page, "Rule colour")];
        await unfoldNow(page, low);
        const alone = await box(dialog);
        await pressNow(tall);
        await settled(page);
        const both = await box(dialog);
        expect(both.y).toBeGreaterThanOrEqual(31);
        expect(both.y + both.height).toBeLessThanOrEqual(height - 31);
        await pressNow(tall);
        await expectSoon(page, async () => (await below(page).count()) === 1);
        await settled(page);
        expect({ height, status, dialog: await box(dialog) }).toEqual({ height, status, dialog: alone });
      });
}, 90_000);

test("a window that changes over an open picker and fields that load over it leave the dialog as without one", async () => {
  const seen = async (picks: boolean, status: string | undefined) => {
    const found: Record<string, unknown> = {};
    await withPage({ height: 640 }, async (page) => {
      const { places } = await rule(page, async () => {
        await more(page);
        await say(page, status);
      });
      const target = icon(page, "Rule icon");
      const changes: Record<string, () => Promise<unknown>> = {
        "fields load": () => page.evaluate(() => window.__k2Above?.(true)),
        "they go": () => page.evaluate(() => window.__k2Above?.(false)),
        higher: () => page.setViewportSize({ width: 1440, height: 1000 }),
        lower: () => page.setViewportSize({ width: 1440, height: 640 }),
        "a status": () => say(page, status ? undefined : words),
      };
      for (const [name, change] of Object.entries(changes)) {
        await target.focus();
        if (picks) await unfoldNow(page, target);
        await change();
        await settled(page);
        await frames(page, 4);
        if (picks) {
          await page.keyboard.press("Escape");
          await folded(page);
        }
        await frames(page, 4);
        await wholeInSight(page, target);
        const { dialog, foot } = await places();
        found[name] = { height: dialog.height, foot: foot.y - dialog.y };
      }
    });
    return found;
  };
  for (const status of [undefined, words])
    expect({ status, picker: await seen(true, status) }).toEqual({ status, picker: await seen(false, status) });
}, 90_000);

test("a dialog meets a status as ever after fields that came and went by themselves over a picker", async () => {
  const seen = async (picks: boolean, status: string | undefined) => {
    const found: unknown[] = [];
    await withPage({ height: 1000 }, async (page) => {
      const { places } = await rule(page, () => say(page, status));
      const target = icon(page, "Rule icon");
      await target.focus();
      if (picks) {
        await unfoldNow(page, target);
        for (const more of [true, false]) {
          await page.evaluate((above) => window.__k2Above?.(above), more);
          await settled(page);
          await frames(page, 3);
        }
        await page.keyboard.press("Escape");
        await folded(page);
      }
      found.push(await places());
      for (const next of status ? [undefined, words] : [words, undefined]) {
        await say(page, next);
        found.push(await places());
      }
    });
    return found;
  };
  for (const status of [undefined, words])
    expect({ status, picker: await seen(true, status) }).toEqual({ status, picker: await seen(false, status) });
}, 60_000);

test("a person who has scrolled or gone to another field while a picker shows is not brought back", async () => {
  for (const name of ["icon", "colour"])
    await withPage({ height: 640 }, async (page) => {
      const target = name === "icon" ? icon(page, "Rule icon") : colour(page, "Rule colour");
      const dialog = await longRule(page, target, "center");
      const { x, y } = await box(dialog.locator(".k2-dialog-body"));
      const end = await endOf(page);
      for (const by of [100, -100]) {
        await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
        await target.focus();
        await unfoldNow(page, target);
        const shown = await scrolled(page);
        await page.mouse.move(x + 8, y + 8);
        await page.mouse.wheel(0, by);
        await expectSoon(page, async () => (await scrolled(page)) !== shown);
        const place = await rested(page);
        await page.keyboard.press("Escape");
        await folded(page);
        expect({ by, place: await rested(page) }).toEqual({ by, place: Math.min(place, end) });
      }
      await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await target.focus();
      await unfoldNow(page, target);
      const other = field(page, "Sixth").getByRole("textbox");
      // in one go: WebKit scrolls to a field only a moment after it has the focus
      await other.evaluate((input: HTMLElement) => {
        input.focus();
        document.querySelector<HTMLElement>('.k2-dialog [aria-expanded="true"]')?.click();
      });
      await folded(page);
      expect(await focused(other)).toBe(true);
      await wholeInSight(page, other);
      // unless they have scrolled away from it
      await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await target.focus();
      await unfoldNow(page, target);
      const shown = await scrolled(page);
      await field(page, "Name").getByRole("textbox").focus();
      // or WebKit scrolls to the field only after the person has scrolled
      await expectSoon(page, async () => (await scrolled(page)) !== shown);
      await page.locator(".k2-dialog-body").evaluate((body) => {
        body.scrollTop = 200;
      });
      await pressNow(target);
      await folded(page);
      expect(await scrolled(page)).toBe(200);
      // also while the picker still folds
      await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await target.focus();
      await unfoldNow(page, target);
      // in one go, so the picker is still there
      const folding = await other.evaluate((input: HTMLElement) => {
        document.querySelector<HTMLElement>('.k2-dialog [aria-expanded="true"]')?.click();
        input.focus();
        return document.querySelector(".k2-below") !== null;
      });
      expect(folding).toBe(true);
      await folded(page);
      expect(await focused(other)).toBe(true);
      await wholeInSight(page, other);
    });
}, 60_000);

for (const name of ["icon", "colour"])
  test(`${name}: a person who scrolls while the picker unfolds or folds is not held back`, async () => {
    await withPage({ height: 640 }, async (page) => {
      const target = name === "icon" ? icon(page, "Rule icon") : colour(page, "Rule colour");
      const dialog = await longRule(page, target, "center");
      const { x, y } = await box(dialog.locator(".k2-dialog-body"));
      await page.mouse.move(x + 8, y + 8);
      const start = await scrolled(page);
      const end = await endOf(page);
      const again = async () => {
        await target.focus();
        await page.locator(".k2-dialog-body").evaluate((body, place) => {
          body.scrollTop = place;
        }, start);
        // drawn before the person scrolls on, or the browser would let this place win
        await frames(page, 2);
      };
      const wheel = (by: number) => page.mouse.wheel(0, by);
      const gesture = async () => {
        for (let step = 0; step < 12; step++) {
          await wheel(5);
          await frames(page, 2);
        }
      };
      const ways: Record<string, () => Promise<void>> = {
        down: () => wheel(60),
        up: () => wheel(-60),
        "many small steps": gesture,
        "a key": () => page.keyboard.press("PageUp"),
      };
      for (const [way, scroll] of Object.entries(ways)) {
        await again();
        await scroll();
        await expectSoon(page, async () => (await scrolled(page)) !== start);
        const without = await rested(page);
        for (const wait of [0, 4, 8]) {
          await again();
          await unfoldNow(page, target);
          const needs = (await scrolled(page)) - start;
          await page.keyboard.press("Escape");
          await frames(page, wait);
          await scroll();
          await folded(page);
          expect({ way, wait, place: await rested(page) }).toEqual({ way, wait, place: without });

          if (way === "a key") continue;
          // unfolding, it goes from where the picker has scrolled the content by then, and stays there
          await again();
          await pressNow(target);
          await frames(page, wait);
          await scroll();
          await settled(page);
          const place = await rested(page);
          expect({ way, wait, from: place >= without - 1 && place <= without + needs + 1 }).toEqual({ way, wait, from: true });
          await page.keyboard.press("Escape");
          await folded(page);
          expect({ way, wait, place: await rested(page) }).toEqual({ way, wait, place: Math.min(place, end) });
        }
      }
    });
  }, 120_000);

test("what a person does inside a picker that unfolds does not keep it from coming into sight", async () => {
  await withPage({ height: 640 }, async (page) => {
    const target = icon(page, "Rule icon");
    await longRule(page, target, "center");
    const start = await scrolled(page);
    const ways: Record<string, () => Promise<void>> = {
      Tab: () => page.keyboard.press("Tab"),
      "a wheel over the icons": async () => {
        const { x, y } = await box(below(page).locator(".k2-icons-grid"));
        await page.mouse.move(x + 20, y + 20);
        await page.mouse.wheel(0, 60);
      },
    };
    await unfoldNow(page, target);
    const shown = await scrolled(page);
    expect(shown).toBeGreaterThan(start);
    await page.keyboard.press("Escape");
    await folded(page);
    for (const [way, act] of Object.entries(ways)) {
      await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await pressNow(target);
      await frames(page, 4);
      await act();
      await settled(page);
      expect({ way, place: await rested(page) }).toEqual({ way, place: shown });
      await page.keyboard.press("Escape");
      await folded(page);
      expect({ way, place: await rested(page) }).toEqual({ way, place: start });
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
  test(`${width}: two pickers of one row, one in a row with an end and one in a Field.Swap keep 4 px off the words under them`, async () => {
    await withPage({ width, height: 1100 }, async (page) => {
      await press(page, button(page, "Pairs"));
      await page.locator(".k2-dialog:visible").waitFor();
      await page.evaluate(() => window.__k2Under?.({ hint: "Shown in the list." }));
      await settled(page);
      const control = (name: string) => (name.endsWith("colour") ? colour(page, name) : icon(page, name));
      const keepsOff = async (name: string, alone = true) => {
        const line = await box(field(page, name).locator(".k2-field-message"));
        const end = await field(page, name)
          .locator(".k2-below")
          .evaluate((picker) => picker.lastElementChild?.getBoundingClientRect().bottom ?? 0);
        const gap = Math.round(line.y - end);
        // the messages of a row share a line, under the higher one of two pickers
        expect({ name, gap: alone ? gap : Math.min(gap, 4) }).toEqual({ name, gap: 4 });
      };
      const after = field(page, "After them").locator(".k2-field-label");
      const pairs = ["Left icon", "Right colour"];
      for (const [first, second] of [pairs, [...pairs].reverse()] as [string, string][]) {
        const before = await box(after);
        for (const name of pairs) await pressNow(control(name));
        await settled(page);
        for (const name of pairs) await keepsOff(name, false);
        await pressNow(control(first));
        await expectSoon(page, async () => (await below(page).count()) === 1);
        await settled(page);
        await keepsOff(second);
        await pressNow(control(second));
        await folded(page);
        expect(await box(after)).toEqual(before);
      }
      for (const name of ["End icon", "Swap icon", "Pane icon", "Pane colour"]) {
        const before = await box(after);
        await unfoldNow(page, control(name));
        await keepsOff(name);
        await page.keyboard.press("Escape");
        await folded(page);
        expect({ name, after: await box(after) }).toEqual({ name, after: before });
      }
    });
  }, 60_000);

for (const width of [1440, 390])
  test(`${width}: a hint and an error stand under the picker of their field, also in half of a row`, async () => {
    await withPage({ width, height: 1100 }, async (page) => {
      await rule(page, () => more(page));
      for (const message of [{ hint: "Shown in the list." }, { error: "Choose one that is free." }])
        for (const name of ["Half icon", "Half colour", "Rule icon"]) {
          await page.evaluate((under) => window.__k2Under?.(under), message);
          await settled(page);
          const other = field(page, name === "Half icon" ? "Short name" : "Long name of the other half, which needs two lines");
          const words = field(page, name).locator(".k2-field-message");
          const target = name === "Half colour" ? colour(page, name) : icon(page, name);
          const places = async () => ({
            label: await box(field(page, name).locator(".k2-field-label")),
            control: await box(target),
            words: await box(words),
            row: await box(name === "Rule icon" ? field(page, name) : page.locator(".k2-frow", { has: target })),
            after: await box(field(page, "Rule icon").locator(".k2-field-label")),
            other: await box(other.getByRole("textbox")),
          });
          await target.scrollIntoViewIfNeeded();
          const before = await places();
          await pressNow(target);
          await below(page).waitFor();
          await settled(page);
          const during = await places();
          const picker = await box(below(page));
          expect(picker.y).toBeGreaterThanOrEqual(during.control.y + during.control.height);
          near(during.words.y, picker.y + picker.height);
          expect(during.words.height).toBe(before.words.height);
          // nothing beside it moves, and what stands under it moves as far as the picker is high
          near(during.label.y - during.control.y, before.label.y - before.control.y);
          if (width === 1440) near(during.other.y - during.control.y, before.other.y - before.control.y);
          if (name !== "Rule icon") near(during.after.y - during.control.y, before.after.y - before.control.y + picker.height - 4);
          // it still has its line with a message that comes while the picker shows
          await page.evaluate(() => window.__k2Under?.({}));
          await settled(page);
          await page.evaluate((under) => window.__k2Under?.(under), message);
          await settled(page);
          expect((await box(words)).y).toBeGreaterThanOrEqual((await box(below(page))).y + picker.height - 1);
          await page.keyboard.press("Escape");
          await folded(page);
          expect({ name, places: await places() }).toEqual({ name, places: before });
        }
    });
  }, 120_000);

for (const width of [1440, 390])
  test(`${width}: the icons stand in as many columns as the picker has room for, and no name breaks`, async () => {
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
            room: element.querySelector(".k2-icons-head")?.getBoundingClientRect().width ?? 0,
            broken: names.filter((name) => name.offsetHeight > 24).map((name) => name.textContent),
          };
        });
        expect(found.broken).toEqual([]);
        expect(found.columns).toBe(Math.max(1, Math.floor(found.room / 76)));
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
      await rule(page, () => more(page));
      columns.half = await open(icon(page, "Half icon"), below(page));
      columns.dialog = await open(icon(page, "Rule icon"), below(page));
      expect(columns).toEqual(
        width === 390 ? { page: 4, Look: 4, Narrow: 4, half: 2, dialog: 4 } : { page: 5, Look: 3, Narrow: 2, half: 2, dialog: 5 },
      );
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
    await page.keyboard.press("Escape");
    await button(page, "New label").click();
    await icon(page, "Label icon").click();
    await below(page).waitFor();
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

test("two pickers in one dialog fold one after the other, the later one first", async () => {
  await withPage({}, async (page) => {
    await button(page, "New label").click();
    await colour(page, "Colour").click();
    await icon(page, "Label icon").click();
    expect(await below(page).count()).toBe(2);
    await page.keyboard.press("Escape");
    await expectSoon(page, async () => (await below(page).count()) === 1);
    expect(await colour(page, "Colour").getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await expectSoon(page, async () => (await below(page).count()) === 0);
    await page.locator(".k2-dialog").waitFor();
    // its button folds it as well, and unfolds it again before it has gone
    await colour(page, "Colour").click();
    await colour(page, "Colour").click();
    await colour(page, "Colour").click();
    await settled(page);
    expect(await below(page).count()).toBe(1);
    expect(await inFocus(below(page))).toBe(true);
  });
}, 60_000);

test("a large dialog in columns is as a page, settings and the phone's sheet are a dialog", async () => {
  await withPage({}, async (page) => {
    await button(page, "Large").click();
    await colour(page, "Stage colour").click();
    await page.locator(".k2-pop.k2-color-pop:visible").waitFor();
    expect(await below(page).count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.locator(".k2-pop.k2-color-pop:visible").waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.locator(".k2-dialog:visible").waitFor({ state: "hidden" });
    await button(page, "Settings").click();
    await icon(page, "Sign").click();
    await below(page).waitFor();
    await settled(page);
    const picker = await box(below(page));
    expect(picker.y).toBeGreaterThanOrEqual((await box(icon(page, "Sign"))).y + 32);
    expect(picker.width).toBeGreaterThan(280);
  });
  await withPage({ width: 390 }, async (page) => {
    await button(page, "Large").tap();
    await icon(page, "Stage icon").tap();
    await below(page).waitFor();
    expect(await windows(page).count()).toBe(1);
  });
}, 60_000);

test("on a page a picker opens at its field, on the phone the icons are one sheet", async () => {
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
      expect(await panel.getAttribute("data-presentation")).toBe("popover");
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
