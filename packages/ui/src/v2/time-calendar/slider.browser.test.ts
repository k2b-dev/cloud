import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, settled } from "../../../test/browser";
import { nextFrames, soon } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { ScaleStep } from "./steps";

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

const placeOf = async (page: Page, step: string) => {
  const box = (await page.locator(`.k2-tcal-step[data-step="${step}"]`).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** What a drag has left, once someone paged on: nothing, and the application hears where the calendar came to. */
const pagesOn = async (page: Page) => {
  const next = page.locator(".k2-tcal-arrow").last();
  await page.evaluate(() => void window.calendarPage.places.splice(0));
  await next.click();
  await next.click();
  return soon(
    () =>
      page.evaluate(() => ({
        tells: window.calendarPage.places.length > 0,
        drags: document.querySelector(".k2-tcal-slider[data-dragging]") !== null,
        step: window.calendarPage.calendar!.step(),
      })),
    { tells: true, drags: false, step: await page.evaluate(() => window.calendarPage.calendar!.step()) },
  );
};
const free = (step: ScaleStep) => ({ tells: true, drags: false, step });
const REAL = { views: "real", step: "month" } as const;

test("a finger that taps the slider while the mouse drags it changes nothing", async () => {
  await pages.open(REAL, { width: 1126, touch: true }, async (page) => {
    for (const [from, to, tapped] of [
      ["month", "2weeks", "week"],
      ["2weeks", "year", "month"],
      ["year", "week", "3weeks"],
    ] as const) {
      const [start, end, tap] = [await placeOf(page, from), await placeOf(page, to), await placeOf(page, tapped)];
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move((start.x + end.x) / 2, start.y, { steps: 4 });
      await page.touchscreen.tap(tap.x, tap.y);
      await page.mouse.move(end.x, start.y, { steps: 4 });
      await nextFrames(page);
      expect(await page.locator('.k2-tcal-step[aria-checked="true"]').getAttribute("data-step")).toBe(to);
      await page.mouse.up();
      expect(await pagesOn(page)).toEqual(free(to));
      await settled(page);
    }
  });
}, 30_000);

/** All orders of two rows that each keep their own order. */
const mixed = (one: readonly string[], other: readonly string[]): string[][] => {
  if (one.length === 0 || other.length === 0) return [[...one, ...other]];
  return [
    ...mixed(one.slice(1), other).map((rest) => [one[0]!, ...rest]),
    ...mixed(one, other.slice(1)).map((rest) => [other[0]!, ...rest]),
  ];
};
// Only Chromium lets a test move a finger.
test.skipIf(browserName === "webkit")(
  "a mouse and a finger on the slider: the first one that presses drags it, whatever the other one does",
  async () => {
    await pages.open(REAL, { width: 1126, touch: true }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const [start, mouse, finger] = [await placeOf(page, "month"), await placeOf(page, "2weeks"), await placeOf(page, "year")];
      const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", x?: number) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y: start.y }] });
      const steps: Record<string, () => Promise<unknown>> = {
        "mouse down": () => page.mouse.down(),
        "mouse move": () => page.mouse.move(mouse.x, start.y, { steps: 3 }),
        "mouse up": () => page.mouse.up(),
        "finger down": () => touch("touchStart", start.x),
        async "finger move"() {
          for (const share of [0.3, 0.6, 1]) await touch("touchMove", start.x + (finger.x - start.x) * share);
        },
        "finger up": () => touch("touchEnd"),
        "finger cancel": () => touch("touchCancel"),
      };
      const orders = mixed(["mouse down", "mouse move", "mouse up"], ["finger down", "finger move", "finger up"]);
      for (const [at, all] of orders.entries()) {
        // The browser takes every second finger away instead.
        const order = at % 2 ? all.map((step) => (step === "finger up" ? "finger cancel" : step)) : all;
        await page.evaluate(() => window.calendarPage.calendar!.open("month"));
        await page.mouse.move(start.x, start.y);
        for (const step of order) await steps[step]!();
        // The other one counts only when it comes after the first one has let go.
        const [first, second] = order[0] === "mouse down" ? ["mouse", "finger"] : ["finger", "mouse"];
        const apart = order.findIndex((step) => step.startsWith(second!)) === 3;
        const wanted = ({ mouse: "2weeks", finger: "year" } as const)[(apart ? second : first) as "mouse" | "finger"];
        expect({ order, ...(await pagesOn(page)) }).toEqual({ order, ...free(wanted) });
      }
    });
  },
  60_000,
);

test("a drag of the slider ends when the page did not hear that the button was let go, or loses the pointer", async () => {
  await pages.open(
    REAL,
    { width: 1126 },
    async (page) => {
      const [month, few, year] = [await placeOf(page, "month"), await placeOf(page, "2weeks"), await placeOf(page, "year")];
      const deaf = (value: boolean) => page.evaluate((value) => void Reflect.set(window, "deaf", value), value);
      const pull = async () => {
        await page.evaluate(() => window.calendarPage.calendar!.open("month"));
        await page.mouse.move(month.x, month.y);
        await page.mouse.down();
        await page.mouse.move(few.x, month.y, { steps: 6 });
        await nextFrames(page);
      };
      for (const goes of ["on without a button", "down again", "on after the pointer was lost"]) {
        await pull();
        if (goes === "on after the pointer was lost") {
          await page.evaluate(() => {
            const slider = document.querySelector(".k2-tcal-slider")!;
            for (let id = 0; id < 100; id++) if (slider.hasPointerCapture(id)) slider.releasePointerCapture(id);
          });
          await page.mouse.move(year.x, month.y, { steps: 6 });
        } else {
          await deaf(true);
          await page.mouse.up();
          await deaf(false);
          if (goes === "down again") await page.mouse.down();
          else await page.mouse.move(year.x, month.y, { steps: 6 });
        }
        await nextFrames(page);
        const now = await page.evaluate(() => ({
          drags: document.querySelector(".k2-tcal-slider")!.hasAttribute("data-dragging"),
          step: window.calendarPage.calendar!.step(),
        }));
        expect({ goes, ...now }).toEqual({ goes, drags: false, step: "2weeks" });
        if (goes !== "on without a button") await page.mouse.up();
        expect({ goes, ...(await pagesOn(page)) }).toEqual({ goes, ...free("2weeks") });
      }
    },
    {
      early: (page) =>
        page.evaluate(() => {
          for (const type of ["pointerup", "mouseup", "lostpointercapture"])
            window.addEventListener(type, (event) => Reflect.get(window, "deaf") && event.stopImmediatePropagation(), true);
        }),
    },
  );
}, 30_000);

test("a slider that is taken away in the middle of a drag leaves nothing behind", async () => {
  await pages.open(REAL, { width: 1126 }, async (page) => {
    for (const left of ["month", "3weeks", "week"] as const) {
      await page.evaluate(() => window.calendarPage.calendar!.open("month"));
      await settled(page);
      const [month, few] = [await placeOf(page, "month"), await placeOf(page, "2weeks")];
      await page.mouse.move(month.x, month.y);
      await page.mouse.down();
      await page.mouse.move(few.x, month.y, { steps: 6 });
      await page.evaluate((left) => window.calendarPage.setSteps([left]), left);
      expect(await page.locator(".k2-tcal-slider").count()).toBe(0);
      await page.mouse.up();
      expect({ left, ...(await pagesOn(page)) }).toEqual({ left, ...free(left) });
      // The weeks fill the picture, as they do when nobody has dragged anything.
      await page.waitForFunction(() => {
        const { calendar } = window.calendarPage;
        const band = document.querySelector(".k2-tcal-band");
        if (!band) return calendar!.view() === "hours";
        const left = calendar!.bandRoom() - calendar!.band().weeks * Number.parseFloat(getComputedStyle(band).gridAutoRows);
        return left >= 0 && left < calendar!.band().weeks;
      });
      await page.evaluate(() => window.calendarPage.setSteps(undefined));
      await page.locator(".k2-tcal-slider[data-placed]").waitFor();
    }
    const [month, few] = [await placeOf(page, "month"), await placeOf(page, "2weeks")];
    await page.evaluate(() => window.calendarPage.calendar!.open("month"));
    await page.mouse.move(month.x, month.y);
    await page.mouse.down();
    await page.mouse.move(few.x, month.y, { steps: 6 });
    await page.evaluate(() => window.calendarPage.leave());
    await page.mouse.up();
    expect(await page.locator(".k2-tcal").count()).toBe(0);
  });
}, 30_000);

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
