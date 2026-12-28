import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";

// The slider draws the look that every segmented control shares (src/styles/segmented-tokens.css). Each test holds it
// against a real `SegmentedControl` on the same page.

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

/** What a person sees of the slider and of the `SegmentedControl` above it: the track, the chosen value and the others. */
const looks = () => {
  const shows = (element: Element) => element.getBoundingClientRect().width > 0;
  const track = (element: Element) => {
    const css = getComputedStyle(element);
    return { fill: css.backgroundColor, corner: css.borderRadius, shadow: css.boxShadow, gap: css.padding, edge: css.borderWidth };
  };
  const value = (element: Element) => {
    const css = getComputedStyle(element);
    return { fill: css.backgroundColor, corner: css.borderRadius, shadow: css.boxShadow, ink: css.color, weight: css.fontWeight };
  };
  const tints = (steps: Element[]) => [...new Set(steps.map((step) => getComputedStyle(step, "::after").backgroundColor))];
  const kinds = (values: Element[]) => [...new Set(values.map((each) => JSON.stringify(value(each))))].map((each) => JSON.parse(each));

  const control = document.querySelector(".k2-seg")!;
  const slider = document.querySelector(".k2-tcal-slider")!;
  const steps = [...slider.querySelectorAll(".k2-tcal-step")].filter(shows);
  const placed = slider.hasAttribute("data-placed");
  // Before its place is known, the chosen step is white itself; afterward the face lies under it and its step is clear.
  const chosen = steps.filter((step) => (placed ? step.ariaChecked === "true" : getComputedStyle(step).boxShadow !== "none"));
  const cut = slider.querySelector(".k2-tcal-face > i")!;
  // The shadow has two halves: one box ends on the left of the face, the other one on the right.
  const halves = [...slider.querySelectorAll(".k2-tcal-face i > i")];
  const shadows = [...new Set(halves.map((half) => getComputedStyle(half)).map((css) => `${css.boxShadow}, corner ${css.borderRadius}`))];
  const off = (a: DOMRect, b: DOMRect, side: "left" | "right") =>
    Math.max(Math.abs(a[side] - b[side]), Math.abs(a.top - b.top), Math.abs(a.bottom - b.bottom));
  const face = {
    fill: getComputedStyle(cut).backgroundColor,
    corner: / round (.+)\)$/.exec(getComputedStyle(cut).clipPath)?.[1],
    shadow: halves[0] ? getComputedStyle(halves[0]).boxShadow : "none",
  };
  return {
    control: {
      track: track(control),
      chosen: kinds([...control.querySelectorAll('[aria-checked="true"]')]),
      others: kinds([...control.querySelectorAll('[aria-checked="false"]')]),
    },
    slider: {
      track: track(slider),
      chosen: placed ? kinds(chosen).map((step) => ({ ...step, ...face })) : kinds(chosen),
      others: kinds(steps.filter((step) => !chosen.includes(step))),
    },
    step: chosen.map((step) => (step as HTMLElement).dataset.step).join(),
    shadows,
    /** How many px each half of the shadow lies beside its end of the chosen step. */
    off: placed
      ? halves.map((half, index) => off(half.getBoundingClientRect(), chosen[0]!.getBoundingClientRect(), index === 0 ? "left" : "right"))
      : [],
    tints: tints(steps),
    points: [
      ...new Set(steps.filter((step) => step.matches("[data-point]")).map((step) => getComputedStyle(step, "::before").backgroundColor)),
    ],
  };
};

const same = async (page: Page, step: string) => {
  const seen = await page.evaluate(looks);
  expect(seen.slider).toEqual(seen.control);
  expect(seen.step).toBe(step);
  expect(seen.tints).toEqual(["rgba(0, 0, 0, 0)"]);
  const { shadow, corner } = seen.control.chosen[0];
  expect(seen.shadows).toEqual([`${shadow}, corner ${corner}`]);
  // The face stands on whole px, and on a phone the steps share the width in parts of a px.
  for (const px of seen.off) expect(px).toBeLessThan(1.5);
  return seen;
};

/** Waits until a step is chosen and nothing in the slider moves. A click or a drag can arrive in the page after its call ended. */
const chosenAndStill = (page: Page, step: string) =>
  page.waitForFunction((step) => {
    const slider = document.querySelector(".k2-tcal-slider")!;
    const chosen = slider.querySelector<HTMLElement>('[aria-checked="true"]')?.dataset.step;
    const moving = slider.getAnimations({ subtree: true }).filter((animation) => animation.timeline === document.timeline);
    return chosen === step && moving.length === 0;
  }, step);

for (const dark of [false, true])
  test(`${dark ? "dark" : "light"}: the slider looks like a SegmentedControl, also in the first picture of the server`, async () => {
    for (const { width, step, shown = step, touch } of [
      { width: 1126, step: "month" },
      { width: 1126, step: "3weeks" },
      { width: 1024, step: "2weeks", touch: true },
      // The server chooses the step that has room by CSS: a day becomes its week, and weeks on a phone the month.
      { width: 600, step: "day", shown: "week" },
      { width: 390, step: "week" },
      { width: 390, step: "3weeks", shown: "month" },
    ] as { width: number; step: "day" | "week" | "2weeks" | "3weeks" | "month"; shown?: string; touch?: boolean }[]) {
      await pages.open(
        { step, segmented: true },
        { width, dark, touch },
        async (page) => {
          const { points, control } = await same(page, shown);
          // A point stands for the word of a value that is not chosen, so it has the same ink.
          if (width === 1126) expect(points).toContain(control.others[0].ink);
        },
        { early: async (page) => void (await same(page, shown)) },
      );
    }
  }, 40_000);

test("the slider follows every shared token, and keeps no value of its own", async () => {
  await pages.open({ step: "month", segmented: true }, { width: 1126 }, async (page) => {
    await page.evaluate(() => {
      const tokens = {
        track: "rgb(1, 2, 3)",
        radius: "13px",
        gap: "5px",
        "value-radius": "9px",
        weight: "700",
        ink: "rgb(4, 5, 6)",
        chosen: "rgb(7, 8, 9)",
        "chosen-ink": "rgb(10, 11, 12)",
        shadow: "0 0 0 3px rgb(13, 14, 15)",
      };
      for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(`--k2-seg-${name}`, value);
    });
    await settled(page);
    const { slider } = await same(page, "month");
    expect(slider.track).toMatchObject({ fill: "rgb(1, 2, 3)", corner: "13px", gap: "5px" });
    expect(slider.chosen).toEqual([
      { fill: "rgb(7, 8, 9)", corner: "9px", shadow: "rgb(13, 14, 15) 0px 0px 0px 3px", ink: "rgb(10, 11, 12)", weight: "700" },
    ]);
  });
}, 20_000);

for (const dark of [false, true])
  test(`${dark ? "dark" : "light"}: a value under the pointer, a pressed one and the focus look like those of a SegmentedControl`, async () => {
    await pages.open({ step: "month", segmented: true }, { width: 1126, dark }, async (page) => {
      const paint = (selector: string) =>
        page.locator(selector).evaluate((element) => {
          const css = getComputedStyle(element);
          // The steps of the slider touch, so a box inside of them has the tint and leaves the gap between two values free.
          const tint = getComputedStyle(element, element.matches(".k2-tcal-step") ? "::after" : undefined);
          return { fill: tint.backgroundColor, corner: tint.borderRadius, shadow: css.boxShadow, ink: css.color, weight: css.fontWeight };
        });
      const both = async <State>(state: (name: string) => Promise<State>) => {
        const [control, slider] = [await state('.k2-seg-item:has-text("Zeilen")'), await state('.k2-tcal-step[data-step="day"]')];
        expect(slider).toEqual(control);
        return slider;
      };
      const quiet = await both(paint);
      const hover = await both(async (name) => {
        await page.locator(name).hover();
        await settled(page);
        return paint(name);
      });
      const press = await both(async (name) => {
        await page.locator(name).hover();
        await page.mouse.down();
        await settled(page);
        const pressed = await paint(name);
        await page.mouse.up();
        await settled(page);
        return pressed;
      });
      const [gap, sides] = await page.evaluate(() => {
        const tint = getComputedStyle(document.querySelector(".k2-tcal-step")!, "::after");
        return [getComputedStyle(document.querySelector(".k2-seg")!).columnGap, [tint.left, tint.right]] as const;
      });
      expect(sides).toEqual([gap, gap]);
      expect(new Set([quiet, hover, press].map(({ fill }) => fill)).size).toBe(3);
      const focus = await both(async (name) => {
        await page.locator(name).focus();
        await page.keyboard.press("ArrowRight");
        await settled(page);
        return page.evaluate(() => {
          const css = getComputedStyle(document.activeElement!);
          return [css.outlineStyle, css.outlineWidth, css.outlineColor, css.outlineOffset, css.zIndex];
        });
      });
      expect(focus).toContain("solid");
    });
  }, 20_000);

test("a step that was pressed to drag the face away has no tint under it", async () => {
  await pages.open({ step: "month", segmented: true }, { width: 1126 }, async (page) => {
    const middle = async (step: string) => {
      await settled(page);
      const box = (await page.locator(`.k2-tcal-step[data-step="${step}"]`).boundingBox())!;
      return [box.x + box.width / 2, box.y + box.height / 2] as const;
    };
    await page.mouse.move(...(await middle("day")));
    await page.mouse.down();
    await page.mouse.move(...(await middle("year")), { steps: 12 });
    await chosenAndStill(page, "year");
    await same(page, "year");
    await page.mouse.up();
  });
}, 20_000);

test("choosing a step moves no word and changes no width", async () => {
  await pages.open({ step: "month" }, { width: 1126 }, async (page) => {
    const places = () =>
      page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".k2-tcal-slider, .k2-tcal-points, .k2-tcal-step:not([data-point]), .k2-tcal-step:not([data-point]) > span",
          ),
        ].map((element) => [element.getBoundingClientRect().left, element.getBoundingClientRect().width]),
      );
    const before = await places();
    for (const step of ["day", "week", "2weeks", "3weeks", "4weeks", "year"]) {
      await page.locator(`.k2-tcal-step[data-step="${step}"]`).click();
      await chosenAndStill(page, step);
      expect({ step, places: await places() }).toEqual({ step, places: before });
    }
  });
}, 20_000);

test("the word of a chosen step fades in once", async () => {
  await pages.open({ step: "month" }, { width: 1126 }, async (page) => {
    const chosen = Array.from({ length: 6 }, () => ["2weeks", "3weeks", "4weeks"] as const).flat();
    // settled: the fades themselves are counted, and a second one begins up to 320 ms after the click
    const faded = await page.evaluate(async (chosen) => {
      const faded: string[] = [];
      document.querySelector(".k2-tcal-slider")!.addEventListener("transitionrun", (event) => {
        const { propertyName, target } = event as TransitionEvent;
        const step = (target as HTMLElement).parentElement?.dataset.step;
        if (propertyName === "opacity" && step) faded.push(step);
      });
      for (const step of chosen) {
        document.querySelector<HTMLElement>(`.k2-tcal-step[data-step="${step}"]`)!.click();
        await new Promise((done) => setTimeout(done, 400));
      }
      return faded;
    }, chosen);
    expect(faded).toEqual([...chosen]);
  });
}, 20_000);

test("with less motion nothing of the slider fades or glides", async () => {
  await pages.open({ step: "3weeks" }, { width: 1126, reducedMotion: "reduce" }, async (page) => {
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll(".k2-tcal-slider, .k2-tcal-slider *")].flatMap((element) =>
        [undefined, "::before", "::after"].flatMap((part) => {
          const { transitionDuration } = getComputedStyle(element, part);
          return /[1-9]/.test(transitionDuration) ? [`${element.className}${part ?? ""} ${transitionDuration}`] : [];
        }),
      ),
    );
    expect(moving).toEqual([]);
  });
}, 20_000);
