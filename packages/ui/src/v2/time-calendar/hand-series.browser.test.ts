import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { type At, changes, leftovers, newWindow, nextFrames, pinchAt } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages, swing } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { keyOfDay } from "./days";
import type { TimeCalendarEvent } from "./types";

/** Long and random work with the mouse, the wheel and the keys over all views, always the same one for the same seed. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const FIRST = 20_870;
const lehmer = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
};
const randomEvents = (next: (below: number) => number, count: number): TimeCalendarEvent[] =>
  Array.from({ length: count }, (_, at) => {
    const on = FIRST + next(56);
    const rest = { id: `e${at}`, title: `Termin ${at}`, tone: (["blue", "red", "amber", "violet"] as const)[at % 4] };
    if (at % 3 === 0) return { ...rest, start: keyOfDay(on), end: keyOfDay(on + 1 + next(5)) };
    const hour = 6 + next(12);
    const two = (value: number) => String(value).padStart(2, "0");
    return { ...rest, start: `${keyOfDay(on)}T${two(hour)}:${two(15 * next(4))}`, end: `${keyOfDay(on)}T${two(hour + 1 + next(3))}:45` };
  });

/** What the application holds of every entry: when it begins, how long it takes, and whether it is for whole days. */
const held = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => {
    const { calendar } = window.calendarPage;
    return Object.fromEntries(
      calendar!.props.events.map((event) => {
        const entry = calendar!.index().get(event.id)!;
        return [event.id, `${entry.from} ${entry.to - entry.from} ${entry.allDay}`];
      }),
    );
  });

const play = async (seed: number, step: "week" | "month" | "day" | "2weeks", rounds: number) => {
  const next = lehmer(seed);
  const events = randomEvents(next, 70);
  const scene: CalendarScene = { views: "real", step, date: "2027-03-10", events, edits: "apply", opens: true };
  await pages.open(scene, WIDE, async (page) => {
    const somewhere = (): At => ({ x: 70 + next(1040), y: 110 + next(690) });
    /** A place without an entry or a button, so that a press there draws something new. */
    const freePlace = async (): Promise<At> => {
      for (let tries = 0; tries < 50; tries++) {
        const at = somewhere();
        if (await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest("a, button"), at)) return at;
      }
      throw new Error("there is no free place in the picture");
    };
    const anEntry = async (): Promise<At> => {
      const all = await page.locator(".k2-tcal-area [data-entry]").evaluateAll((links) =>
        links.flatMap((link) => {
          const { left, top, width, height } = link.getBoundingClientRect();
          const at = { x: left + Math.min(20, width / 2), y: top + height / 2 };
          return link.contains(document.elementFromPoint(at.x, at.y)) ? [at] : [];
        }),
      );
      return all[next(all.length || 1)] ?? somewhere();
    };
    const hold = async (from: At, to: At) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 1 + next(5) });
    };
    const deeds: Record<string, () => Promise<unknown>> = {
      drag: async () => {
        await hold(await anEntry(), somewhere());
        await page.mouse.up();
      },
      "drag and Escape": async () => {
        await hold(await anEntry(), somewhere());
        await page.keyboard.press("Escape");
        await page.mouse.up();
      },
      "drag while events arrive": async () => {
        await hold(await anEntry(), somewhere());
        await page.evaluate(() => {
          const { calendar, setEvents } = window.calendarPage;
          setEvents(calendar!.props.events.map((event) => ({ ...event })));
        });
        await page.mouse.up();
      },
      "drag to the edge": async () => {
        await hold(await anEntry(), { x: 70 + next(1040), y: next(2) ? 815 : 104 });
        await page.waitForTimeout(500);
        await page.mouse.up();
      },
      click: async () => {
        const { x, y } = await anEntry();
        await page.mouse.click(x, y);
      },
      "click beside": async () => {
        const { x, y } = somewhere();
        await page.mouse.click(x, y);
      },
      "draw and Escape": async () => {
        await hold(await freePlace(), somewhere());
        await page.mouse.up();
        await page.waitForTimeout(20);
        await page.keyboard.press("Escape");
      },
      "double click and type": async () => {
        const { x, y } = somewhere();
        await page.mouse.dblclick(x, y);
        if (await newWindow(page)) {
          await page.keyboard.type("Neu");
          await page.keyboard.press("Enter");
        } else await page.keyboard.press("Escape");
      },
      wheel: async () => {
        const { x, y } = somewhere();
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, 40 - next(80));
      },
      swipe: async () => {
        const { x, y } = somewhere();
        await page.mouse.move(x, y);
        await swing(page, next(2) ? 260 : -260);
      },
      pinch: () => pinchAt(page, somewhere(), next(2) ? 1.6 : 0.6, 4),
      key: () => page.keyboard.press(["j", "k", "h", "+", "-", "Escape", "Control+z"][next(7)]!),
      arrow: () => page.locator(".k2-tcal-arrow").nth(next(2)).click(),
    };
    const names = Object.keys(deeds);
    const done: string[] = [];
    for (let round = 0; round < rounds; round++) {
      const before = await held(page);
      const told = (await changes(page)).length;
      const name = names[next(names.length)]!;
      done.push(name);
      await deeds[name]!();
      if (next(3)) await page.waitForTimeout(next(200));
      // what was drawn opens its window a moment after the pointer let go
      await nextFrames(page);
      if (await newWindow(page)) await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.getAnimations().some((animation) => animation.timeline === document.timeline));
      await nextFrames(page);
      const now = await held(page);
      const heard = await page.evaluate(
        (from) => window.calendarPage.changes.slice(from).map(({ what, name }) => ({ what, id: name })),
        told,
      );
      const last = done.slice(-6);
      // Nothing of a movement stays behind, and no picture is empty.
      expect({ seed, last, left: await leftovers(page) }).toEqual({ seed, last, left: [] });
      expect(await page.locator(".k2-tcal-area [data-day]").count()).toBeGreaterThan(0);
      // Only what the application was told of has changed, and moving keeps the length.
      const changed = Object.keys(now).filter((id) => before[id] !== undefined && before[id] !== now[id]);
      const meant = new Set(heard.map(({ id }) => id));
      expect({ seed, last, changed: changed.filter((id) => !meant.has(id)) }).toEqual({ seed, last, changed: [] });
      for (const { what, id } of heard) {
        if (what !== "move") continue;
        const [length, day] = now[id]!.split(" ").slice(1);
        expect({ seed, last, id, length, day }).toEqual({
          seed,
          last,
          id,
          length: before[id]!.split(" ")[1],
          day: before[id]!.split(" ")[2],
        });
      }
      // One movement is one change, and one click is none.
      expect({ seed, last, few: heard.length <= 1 }).toEqual({ seed, last, few: true });
      if (name === "click" || name === "click beside" || name.endsWith("Escape"))
        expect({ seed, last, heard }).toEqual({ seed, last, heard: [] });
    }
    // After all of it a click still does what it says.
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-11" }));
    await page.waitForTimeout(700);
    await settled(page);
    const { x, y } = await anEntry();
    await page.mouse.click(x, y);
    expect(await page.locator(".k2-tcal-window").count()).toBe(1);
  });
};

for (const [seed, step] of [
  [11, "week"],
  [23, "month"],
  [37, "2weeks"],
  [59, "day"],
] as const) {
  test(
    `a long random series from the step "${step}" leaves nothing behind and changes nothing by itself`,
    () => play(seed, step, 40),
    90_000,
  );
}
