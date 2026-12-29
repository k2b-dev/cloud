import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { type At, atRest, changes, leftovers, newWindow, nextFrames, pinchAt, soon } from "../../../test/time-calendar-hand";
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
    if (at % 7 === 1) return { ...rest, kind: "task", start: `${keyOfDay(on)}T${two(hour)}:${two(10 * next(6))}` };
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
  const scene: CalendarScene = { views: "real", step, date: "2027-03-10", events, edits: "apply", opens: true, checks: true, menus: true };
  await pages.open(scene, WIDE, async (page) => {
    // What lay below the pointer when it was pressed last, because the picture may still move when a click comes.
    await page.evaluate(() => {
      const note = ({ target }: Event) => {
        if (!(target instanceof Element)) return;
        const inside = target.closest(".k2-tcal-area") !== null;
        Reflect.set(window, "pressedBefore", Reflect.get(window, "pressed"));
        Reflect.set(window, "pressed", {
          entry: (inside && target.closest<HTMLElement>("[data-entry]")?.dataset.entry) || undefined,
          check: (inside && target.closest<HTMLElement>("[data-check]")?.dataset.check) || undefined,
          free: inside && target.closest("[data-day]") !== null && !target.closest("a, button, .k2-tcal-times, .k2-tcal-corner"),
        });
      };
      window.addEventListener("pointerdown", note, true);
    });
    const pressed = (): Promise<{ entry?: string; check?: string; free: boolean }> => page.evaluate(() => Reflect.get(window, "pressed"));
    const card = () =>
      page.evaluate(() => {
        const shown = window.calendarPage.calendar!.window();
        return shown?.kind === "card" && document.querySelector(".k2-tcal-window[data-kind='card']") ? shown.entry.id : undefined;
      });
    let clicks = 0;
    /** A click on an entry shows the card of just this one, however much still moves. */
    const clickOnAnEntry = async (at: At, last: readonly string[]) => {
      await page.mouse.click(at.x, at.y);
      const { entry } = await pressed();
      if (entry === undefined) return;
      clicks++;
      expect({ seed, last, card: await soon(card, entry) }).toEqual({ seed, last, card: entry });
    };
    const from = () => page.evaluate(() => window.calendarPage.calendar!.from());
    const somewhere = (): At => ({ x: 70 + next(1040), y: 110 + next(690) });
    /** A place without an entry or a button, so that a press there draws something new. */
    const freePlace = async (): Promise<At> => {
      for (let tries = 0; tries < 50; tries++) {
        const at = somewhere();
        if (await page.evaluate(({ x, y }) => !document.elementFromPoint(x, y)?.closest("a, button"), at)) return at;
      }
      throw new Error("there is no free place in the picture");
    };
    const entriesInSight = (): Promise<At[]> =>
      // settled: a hand takes what lies below it at this moment, also while the picture still moves
      page.locator(".k2-tcal-area [data-entry]").evaluateAll((links) =>
        links.flatMap((link) => {
          const { left, top, width, height } = link.getBoundingClientRect();
          const at = { x: left + Math.min(20, width / 2), y: top + height / 2 };
          return link.contains(document.elementFromPoint(at.x, at.y)) ? [at] : [];
        }),
      );
    const anEntry = async (): Promise<At> => {
      const all = await entriesInSight();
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
      "copy with Alt": async () => {
        // The key comes before the pointer or while it holds something, and goes after it.
        const early = next(2) === 1;
        if (early) await page.keyboard.down("Alt");
        await hold(await anEntry(), somewhere());
        if (!early) await page.keyboard.down("Alt");
        await page.mouse.up();
        await page.keyboard.up("Alt");
      },
      "pull an end": async () => {
        const grips = await page.locator(".k2-tcal-area [data-grip]").evaluateAll((all) =>
          all.flatMap((grip) => {
            const { left, top, width, height } = grip.getBoundingClientRect();
            const at = { x: left + width / 2, y: top + height / 2 };
            return document.elementFromPoint(at.x, at.y) === grip ? [at] : [];
          }),
        );
        const grip = grips[next(grips.length || 1)];
        if (!grip) return;
        await hold(grip, somewhere());
        await page.mouse.up();
      },
      "wheel and keys during a drag": async () => {
        await hold(await anEntry(), somewhere());
        await page.mouse.wheel(0, 40 - next(80));
        for (const key of ["h", "+", "n", "Control+z"]) await page.keyboard.press(key);
        await page.mouse.up();
      },
      "Alt and an arrow": async () => {
        const at = await anEntry();
        const focused = await page.evaluate(({ x, y }) => {
          const link = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-entry]");
          link?.focus({ preventScroll: true });
          return link !== undefined && link !== null;
        }, at);
        if (!focused) return;
        const key = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"][next(4)]!;
        await page.keyboard.press(`${next(3) ? "Alt" : "Alt+Shift"}+${key}`);
      },
      "drag to the edge": async () => {
        await hold(await anEntry(), { x: 70 + next(1040), y: next(2) ? 815 : 104 });
        await page.waitForTimeout(500);
        await page.mouse.up();
      },
      click: async () => clickOnAnEntry(await anEntry(), done.slice(-6)),
      "click beside": async () => clickOnAnEntry(somewhere(), done.slice(-6)),
      "right click": async () => {
        const { x, y } = await anEntry();
        await page.mouse.click(x, y, { button: "right" });
        const { entry, free } = await pressed();
        if (entry === undefined && !free) return;
        const first = page.getByRole("menuitem").first();
        await first.waitFor();
        expect((await first.innerText()) === "Duplizieren").toBe(entry !== undefined);
        await page.keyboard.press("Escape");
        await page.getByRole("menu").waitFor({ state: "detached" });
      },
      "check off": async () => {
        const rings = await page.locator(".k2-tcal-area .k2-tcal-check").evaluateAll((all) =>
          all.flatMap((ring) => {
            const { left, top, width, height } = ring.getBoundingClientRect();
            const at = { x: left + width / 2, y: top + height / 2 };
            return document.elementFromPoint(at.x, at.y) === ring ? [at] : [];
          }),
        );
        const at = rings[next(rings.length || 1)];
        if (!at) return;
        const asked = () => page.evaluate(() => window.calendarPage.checks.map(({ id }) => id));
        const before = await asked();
        await page.mouse.click(at.x, at.y);
        const { check } = await pressed();
        if (check === undefined) return;
        expect({ seed, last: done.slice(-6), asked: await soon(asked, [...before, check]) }).toEqual({
          seed,
          last: done.slice(-6),
          asked: [...before, check],
        });
        await page.evaluate(() => window.calendarPage.checks.at(-1)!.answer());
      },
      "draw and Escape": async () => {
        await hold(await freePlace(), somewhere());
        await page.mouse.up();
        await page.waitForTimeout(20);
        await page.keyboard.press("Escape");
      },
      "double click and type": async () => {
        const { x, y } = somewhere();
        const before = (await changes(page)).length;
        await page.mouse.dblclick(x, y);
        const free = await page.evaluate(() => Reflect.get(window, "pressed").free && Reflect.get(window, "pressedBefore").free);
        await nextFrames(page);
        const opened = (await newWindow(page)) !== undefined;
        if (free) {
          expect({ seed, last: done.slice(-6), opened }).toEqual({ seed, last: done.slice(-6), opened: true });
        }
        if (opened) {
          await page.keyboard.type("Neu");
          await page.keyboard.press("Enter");
          expect(
            await soon(async () => (await changes(page)).slice(before).map((change) => change.split(" ", 2)), [["create", "Neu"]]),
          ).toEqual([["create", "Neu"]]);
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
      key: async () => {
        const key = ["j", "k", "h", "+", "-", "Escape", "Control+z"][next(7)]!;
        const before = await from();
        const hears = await page.evaluate(() => document.querySelector(".k2-tcal")!.contains(document.activeElement));
        await page.keyboard.press(key);
        if (hears && (key === "j" || key === "k"))
          expect({ seed, last: done.slice(-6), key, turned: (await from()) !== before }).toEqual({
            seed,
            last: done.slice(-6),
            key,
            turned: true,
          });
      },
      arrow: async () => {
        const [before, side] = [await from(), next(2)];
        await page.locator(".k2-tcal-arrow").nth(side).click();
        // What a pinch comes to rest at can lead to another week, so only that the page turned is certain.
        expect({ seed, last: done.slice(-6), turned: (await from()) !== before }).toEqual({ seed, last: done.slice(-6), turned: true });
      },
    };
    const names = Object.keys(deeds);
    const done: string[] = [];
    let returns = 1;
    for (let round = 0; round < rounds; round++) {
      // The keys and the wheel can lead to weeks without events, and how far depends on how fast the browser is.
      if (!(await entriesInSight()).length) {
        // Another day each time, because the calendar stays where it is when the page gives the same place again.
        const date = `2027-03-${10 + (returns++ % 2)}`;
        await page.evaluate((place) => window.calendarPage.setPlace(place), { step, date });
        await atRest(page);
      }
      const before = await held(page);
      const told = (await changes(page)).length;
      const name = names[next(names.length)]!;
      done.push(name);
      await deeds[name]!();
      // what was drawn opens its window a moment after the pointer let go
      await nextFrames(page);
      if (await newWindow(page)) await page.keyboard.press("Escape");
      // Right after every deed, while the picture still glides or a change is being saved.
      await clickOnAnEntry(await anEntry(), done.slice(-6));
      await page.keyboard.press("Escape");
      if (next(3)) await page.waitForTimeout(next(200));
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
      // A copy leaves the one it was made of alone.
      const meant = new Set(heard.filter(({ what }) => what !== "copy").map(({ id }) => id));
      expect({ seed, last, changed: changed.filter((id) => !meant.has(id)) }).toEqual({ seed, last, changed: [] });
      for (const { what, id } of heard) {
        if (what === "resize") {
          // Only one end moves, and never past the shortest length.
          const [old, new_] = [before[id]!, now[id]!].map((times) => times.split(" "));
          const ends = ([from, length]: string[]) => [Number(from), Number(from) + Number(length)] as const;
          const [[oldFrom, oldTo], [from, to]] = [ends(old!), ends(new_!)];
          expect({ seed, last, id, one: from === oldFrom || to === oldTo, least: to - from >= 15, day: new_![2] }).toEqual({
            seed,
            last,
            id,
            one: true,
            least: true,
            day: old![2],
          });
        }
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
    // Most rounds had something to click on. Otherwise the series would say nothing about lost clicks.
    expect(clicks).toBeGreaterThan(rounds / 2);
    // After all of it a click still does what it says.
    await page.keyboard.press("Escape");
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-11" }));
    await atRest(page);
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
