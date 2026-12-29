import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarEvent } from "./types";

// Other people's events, rolling and zooming take away what someone has just pressed or what has the focus. The click
// still counts, and the keyboard goes on.

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const DAY = "2027-03-10";
const STEPS = ["month", "3weeks"] as const;
const SIZE = { width: 1440, height: 900 };
const scene = (rest: CalendarScene): CalendarScene => ({ views: "real", date: DAY, events: shopEvents(), ...rest });

/** Earlier on the day than everything else there, so that the rest goes behind "+n more". */
const crowd = (count: number, kind: TimeCalendarEvent["kind"] = "event"): TimeCalendarEvent[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `early${at}`,
    title: `Früh ${at + 1}`,
    kind,
    start: `${DAY}T00:${String(at).padStart(2, "0")}`,
    ...(kind === "event" && { end: `${DAY}T00:45` }),
  }));
const setEvents = (page: Page, events: TimeCalendarEvent[]) => page.evaluate((next) => window.calendarPage.setEvents(next), events);
const costs = (page: Page) => page.locator('.k2-tcal-area [data-entry="costs"]');
const more = (page: Page) => page.locator(`.k2-tcal-area [data-more="${DAY}"]`);
const shownWindow = (page: Page) => page.locator(".k2-tcal-window");

/** What has the focus: an entry, "+n more", a day, or where else it is. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const { entry, day, more } = element.dataset;
    const inside = element.closest(".k2-tcal-window") ? " in the window" : "";
    return `${entry ?? day ?? (more ? "more" : element === document.body ? "the page" : element.className)}${inside}`;
  });
/** `j` goes to the next page, as long as the calendar hears the key. */
const works = async (page: Page) => {
  const from = () => page.evaluate(() => window.calendarPage.calendar!.from());
  const before = await from();
  await page.keyboard.press("j");
  return (await from()) > before;
};
/**
 * Waits until the picture has not moved for a while, the weeks, the hours or the year that zooming led to. A band that stretches or
 * straightens itself is not there yet, and after a gesture it stands still for up to 0.8 seconds before it does. As long as
 * a gesture lasts, the slider leans with it and glides to its step only afterwards. It counts how often it has looked and
 * not the time: a busy machine can hold a page for a second, and nothing has moved then because nothing could.
 */
const rested = async (page: Page, cause: string) => {
  // settled: this is the wait itself
  await page.evaluate(
    async (looks) => {
      const at = () => {
        const shown = document.querySelector<HTMLElement>(".k2-tcal-band, .k2-tcal-hours-scroll, .k2-tcal-year")!;
        const { scrollLeft, scrollTop, scrollHeight, style, dataset } = shown;
        const leans = document.querySelector(".k2-tcal-slider")!.hasAttribute("data-dragging");
        return `${shown.className} ${scrollLeft} ${scrollTop} ${scrollHeight} ${style.gridAutoRows} ${style.transform} ${leans} ${dataset.free}`;
      };
      for (let [before, same, tries] = [at(), 0, 0]; tries < 200; tries++) {
        await new Promise((done) => setTimeout(done, 50));
        await new Promise(requestAnimationFrame);
        if (at() !== before) [before, same] = [at(), 0];
        else if (++same >= looks && before.endsWith("false undefined")) return;
      }
      throw new Error(`the picture never came to rest: ${at()}`);
    },
    /wheel|pinch/.test(cause) ? 18 : 5,
  );
  await settled(page);
};
type At = { x: number; y: number };
/** Moves the weeks below the pointer, which is on them and not on the small window, or presses on something at `at`. */
const move = async (page: Page, how: "wheel" | "pinch in" | "pinch out", at?: At) => {
  if (!at) await page.mouse.move(300, 800);
  if (how === "wheel") {
    for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 40);
    return;
  }
  // settled: the fingers move, and what follows is waited for by whoever calls this
  await page.evaluate(
    async ({ deltaY, x, y }) => {
      for (let turn = 0; turn < 8; turn++) {
        await new Promise(requestAnimationFrame);
        const step = { ctrlKey: true, deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true };
        document.elementFromPoint(x, y)!.dispatchEvent(new WheelEvent("wheel", step));
      }
    },
    { deltaY: 9 * (how === "pinch in" ? -1 : 1), ...(at ?? { x: 300, y: 800 }) },
  );
};

test("a click opens the card of an event that new events push out of sight before the button is let go", async () => {
  for (const step of STEPS) {
    for (const [count, wait] of [
      [6, 0],
      [12, 30],
      [14, 120],
    ] as const) {
      await pages.open(scene({ step, opens: true }), SIZE, async (page) => {
        await pressAcrossRebuild(page, costs(page), async () => {
          if (wait) await page.waitForTimeout(wait);
          await setEvents(page, [...shopEvents(), ...crowd(count)]);
        });
        // only what is really out of sight proves something
        const where = { step, count, drawn: await costs(page).count() };
        expect(where).toEqual({ step, count, drawn: count === 6 && step === "3weeks" ? where.drawn : 0 });
        expect(await shownWindow(page).locator("h4").innerText()).toBe("Kalkulation für den Herbst");
        await page.keyboard.press("Escape");
        expect(await focused(page)).toBe(where.drawn ? "costs" : "more");
        expect(await works(page)).toBe(true);
      });
    }
  }
}, 60_000);

const without = shopEvents().filter(({ id }) => id !== "costs");
const full = [...shopEvents(), ...crowd(14)];
/** What has the focus, with the events that are there then. */
const THINGS = {
  event: { events: shopEvents(), focus: (page: Page) => costs(page).focus() },
  "+n more": { events: full, focus: (page: Page) => more(page).focus() },
  day: { events: shopEvents(), focus: (page: Page) => page.locator(`.k2-tcal-area [data-day="${DAY}"]`).focus() },
  card: { events: shopEvents(), focus: (page: Page) => costs(page).click() },
  list: { events: full, focus: (page: Page) => more(page).click() },
} as const;
const setPlace = (page: Page, step: "2weeks" | "month") =>
  page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2027-03-10" }), step);
/** The page can hear of its new size later. Weeks without room for them then make way for the month, and a window stays open. */
const resize = async (page: Page, size: { width: number; height: number }) => {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) => {
    const known = window.calendarPage.calendar!.size();
    return known.width === width && known.height === height;
  }, size);
};
/** What takes it away. The first ones are done at once, and the others set the weeks in motion. */
const DATA = {
  "event gone": (page: Page) => setEvents(page, without),
  "event moved": (page: Page) =>
    setEvents(page, [
      ...without,
      { ...shopEvents().find(({ id }) => id === "costs")!, start: "2027-03-18T09:30", end: "2027-03-18T11:00" },
    ]),
  'event behind "+n more"': (page: Page) => setEvents(page, full),
  '"+n more" gone': (page: Page) => setEvents(page, shopEvents()),
  "everything gone": (page: Page) => setEvents(page, []),
} as const;
const MOTION = {
  wheel: (page: Page, at?: At) => move(page, "wheel", at),
  "pinch in": (page: Page, at?: At) => move(page, "pinch in", at),
  "pinch out": (page: Page, at?: At) => move(page, "pinch out", at),
  "pinch into the hours and back": async (page: Page, at?: At) => {
    do {
      await move(page, "pinch in", at);
      await rested(page, "pinch in");
    } while (!(await page.locator(".k2-tcal-hours-scroll").count()));
    await move(page, "pinch out", at);
    await page.locator(".k2-tcal-band").waitFor();
  },
  "another step": (page: Page) => setPlace(page, "2weeks"),
  "another start of the week": (page: Page) => page.evaluate(() => window.calendarPage.setWeekStart(0)),
  "a place years away": (page: Page) =>
    page.evaluate(() => window.calendarPage.setPlace({ step: window.calendarPage.calendar!.chosen(), date: "2031-05-14" })),
  "another width": (page: Page) => resize(page, { width: 700, height: 900 }),
  "another height": (page: Page) => resize(page, { width: 1440, height: 470 }),
  "hidden for a moment": async (page: Page) => {
    const show = (display: string) =>
      page.evaluate((display) => {
        document.querySelector<HTMLElement>("#root")!.style.display = display;
      }, display);
    await show("none");
    await settled(page);
    await page.waitForTimeout(100);
    await show("");
    await settled(page);
  },
} as const;
/** Where it has to be then, if that is not only somewhere in the calendar. */
const WHERE: Partial<Record<string, string>> = {
  "month event event gone": DAY,
  "3weeks event event gone": DAY,
  "month event event moved": "costs",
  "3weeks event event moved": "costs",
  'month event event behind "+n more"': "more",
  '3weeks event event behind "+n more"': "more",
  'month +n more "+n more" gone': DAY,
  '3weeks +n more "+n more" gone': DAY,
  "month card event gone": DAY,
  "3weeks card event gone": DAY,
  "month list everything gone": "k2-tcal-window in the window",
};

for (const step of STEPS) {
  for (const [kind, causes] of [
    ["new events", DATA],
    ["motion", MOTION],
  ] as const) {
    for (const [thing, { events, focus }] of Object.entries(THINGS)) {
      test(`the focus stays in the calendar and the next key works, whatever takes it away: ${kind}, ${step}, ${thing}`, async () => {
        const wrong: string[] = [];
        for (const [cause, run] of Object.entries(causes)) {
          await pages.open(scene({ step, opens: true, events: [...events] }), SIZE, async (page) => {
            const name = `${step} ${thing} ${cause}`;
            await focus(page);
            if ((await focused(page)) === "the page") throw new Error(`${name}: nothing had the focus`);
            // A window that opens while the picture still moves goes along with it.
            if (kind === "motion") await page.waitForTimeout(300);
            await run(page);
            const seen = [await focused(page)];
            if (kind === "motion") {
              await rested(page, cause);
              seen.push(await focused(page));
            }
            if (WHERE[name] && seen[0] !== WHERE[name]) wrong.push(`${name}: ${seen[0]} instead of ${WHERE[name]}`);
            // A window that stays gives it back with Escape.
            if (await shownWindow(page).count()) {
              if (!seen.at(-1)!.endsWith("in the window")) wrong.push(`${name}: ${seen.at(-1)}, but the window is open`);
              await page.keyboard.press("Escape");
              seen.push(await focused(page));
            }
            if (seen.some((where) => !/^(costs|more|2027-\d\d-\d\d|2031-05-14)$|in the window$/.test(where)))
              wrong.push(`${name}: ${seen.join(", ")}`);
            if (!(await works(page))) wrong.push(`${name}: j does nothing`);
          });
        }
        expect(wrong).toEqual([]);
      }, 60_000);
    }
  }
}

/** What can be pressed, and what the click has done then. Nothing is left to do for what someone took away. */
const PRESSED = {
  event: {
    events: shopEvents(),
    target: costs,
    does: async (page: Page) => (await shownWindow(page).locator("h4").allInnerTexts()).join(),
    done: "Kalkulation für den Herbst",
    gone: ["event gone", "everything gone"],
  },
  "+n more": {
    events: full,
    target: more,
    does: async (page: Page) =>
      (await shownWindow(page)
        .getAttribute("data-kind", { timeout: 1000 })
        .catch(() => "")) ?? "",
    done: "day",
    gone: [],
  },
  ring: {
    events: [...shopEvents(), { id: "task", title: "Rechnung prüfen", start: "2027-03-08T14:00", kind: "task" }],
    target: (page: Page) => page.locator('.k2-tcal-area [data-check="task"]'),
    does: (page: Page) => page.evaluate(() => window.calendarPage.checks.map(({ id }) => id).join()),
    done: "task",
    gone: ["event gone", "event moved", 'event behind "+n more"', '"+n more" gone', "everything gone"],
  },
  Open: {
    events: shopEvents(),
    before: (page: Page) => costs(page).click(),
    target: (page: Page) => shownWindow(page).getByRole("button", { name: "Öffnen" }),
    does: (page: Page) => page.evaluate(() => window.calendarPage.opened.join()),
    done: "costs",
    gone: ["event gone", "everything gone"],
  },
} as const;
for (const step of STEPS) {
  for (const [thing, { events, target, does, done, gone, ...rest }] of Object.entries(PRESSED)) {
    test(`a click counts and the next key works, whatever happens between pressing and letting go: ${step}, ${thing}`, async () => {
      const wrong: string[] = [];
      for (const [cause, run] of Object.entries({ ...DATA, ...MOTION })) {
        await pages.open(scene({ step, opens: true, checks: true, events: [...events] }), SIZE, async (page) => {
          if ("before" in rest) {
            await rest.before(page);
            await settled(page);
          }
          const box = (await target(page).boundingBox())!;
          const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          await pressAcrossRebuild(page, target(page), () => run(page, at));
          const name = `${step} ${thing} ${cause}`;
          // a narrower window can end before the pointer, and what is let go outside of it counts nowhere
          const isInside = await page.evaluate(({ x, y }) => x < innerWidth && y < innerHeight, at);
          const right = isInside && !(gone as readonly string[]).includes(cause) ? done : "";
          const seen = [await does(page)];
          if (cause in MOTION) {
            await rested(page, cause);
            seen.push(await does(page));
          }
          if (seen.some((what) => what !== right)) wrong.push(`${name}: ${JSON.stringify(seen)} instead of ${JSON.stringify(right)}`);
          if (await shownWindow(page).count()) await page.keyboard.press("Escape");
          if ((await focused(page)) === "the page") wrong.push(`${name}: the focus is lost`);
          else if (!(await works(page))) wrong.push(`${name}: j does nothing`);
        });
      }
      expect(wrong).toEqual([]);
    }, 90_000);
  }
}

for (const step of STEPS) {
  test(`Open" in the card counts once, wherever new events move it before the button is let go: ${step}`, async () => {
    const early = { id: "early", title: "Früh", start: `${DAY}T07:00`, end: `${DAY}T08:00` };
    const event = shopEvents().find(({ id }) => id === "costs")!;
    const others = shopEvents().filter(({ id }) => id !== "costs");
    const after: Record<string, TimeCalendarEvent[]> = {
      nothing: shopEvents(),
      "one earlier event": [...shopEvents(), early],
      "14 earlier events": [...shopEvents(), ...crowd(14)],
      "a longer title": [...others, { ...event, title: "Kalkulation für den Herbst und den ganzen Winter ".repeat(3) }],
      "a place": [...others, { ...event, lines: ["Besprechungsraum im ersten Stock"] }],
      "another day": [...others, { ...event, start: "2027-03-11T09:30", end: "2027-03-11T11:00" }],
    };
    const wrong: string[] = [];
    let moved = 0;
    for (const href of [undefined, "#costs"]) {
      for (const opens of [true, false]) {
        // without either of them there is nothing to open
        if (!opens && !href) continue;
        for (const [name, events] of Object.entries(after)) {
          // where the button goes is the same for a link
          if (href && !["nothing", "one earlier event", "another day"].includes(name)) continue;
          const linked = (all: TimeCalendarEvent[]) => all.map((one) => (one.id === "costs" && href ? { ...one, href } : one));
          await pages.open(scene({ step, opens, events: linked(shopEvents()) }), SIZE, async (page) => {
            await costs(page).click();
            const button = shownWindow(page).locator(".k2-tcal-window-foot").getByText("Öffnen");
            await settled(page);
            const before = await button.boundingBox();
            await pressAcrossRebuild(page, button, async () => {
              await setEvents(page, linked(events));
              await settled(page);
              if ((await button.boundingBox())!.y !== before!.y) moved++;
            });
            await settled(page);
            const seen = await page.evaluate(() => [window.calendarPage.opened.join(), location.hash]);
            const right = opens ? ["costs", ""] : ["", "#costs"];
            const which = `${step} ${name}${href ? " link" : ""}${opens ? "" : " without onOpen"}`;
            if (seen.join("|") !== right.join("|")) wrong.push(`${which}: ${seen.join("|")}`);
            if (await shownWindow(page).count()) wrong.push(`${which}: the card is still open`);
          });
        }
      }
    }
    expect(wrong).toEqual([]);
    // only a button that is not below the pointer any more proves something
    expect(moved).toBeGreaterThan(5);
  }, 60_000);
}

test('"Retry" counts, wherever new events move it before the button is let go', async () => {
  const load = [{ from: "2027-01-01", to: "2027-08-01", state: "failed" as const }];
  const added = (at: number) => ({ id: `new${at}`, title: `Neu ${at}`, start: `${DAY}T1${at}:15` });
  for (const step of STEPS) {
    // The day itself is not there: the calendar asks for it again.
    await pages.open(scene({ step, load, events: [...shopEvents(), ...crowd(14)] }), SIZE, async (page) => {
      await more(page).click();
      const retry = shownWindow(page).getByRole("button", { name: "Erneut" });
      const needs = () => page.evaluate(() => window.calendarPage.needs.length);
      const before = await needs();
      await settled(page);
      const { y } = (await retry.boundingBox())!;
      await pressAcrossRebuild(page, retry, async () => {
        // the list is as high as it gets, so it has to get lower for the button to move
        await setEvents(page, [...shopEvents(), added(0)]);
        await settled(page);
        expect((await retry.boundingBox())!.y).not.toBe(y);
      });
      expect({ step, asked: (await needs()) > before }).toEqual({ step, asked: true });
    });
    // Only its rest is not there. The list has asked again by itself, and that failed as well.
    await pages.open(scene({ step, omitted: { [DAY]: 25 } }), SIZE, async (page) => {
      await more(page).click();
      const list = shownWindow(page);
      const refuse = async (call: number) => {
        await page.waitForFunction((call) => window.calendarPage.days.length > call, call);
        await page.evaluate((call) => window.calendarPage.days[call]!.refuse(), call);
        await list.getByRole("alert").waitFor();
      };
      await refuse(0);
      await pressAcrossRebuild(page, list.getByRole("button", { name: "Erneut" }), async () => {
        await setEvents(page, [...shopEvents(), added(1), added(2)]);
        await refuse(1);
      });
      await list.getByRole("status").waitFor();
      expect({ step, calls: await page.evaluate(() => window.calendarPage.days.length) }).toEqual({ step, calls: 3 });
    });
    // In the head another month has a longer name.
    await pages.open(scene({ step, load, date: "2027-05-12" }), SIZE, async (page) => {
      const retry = page.locator(".k2-tcal-heading").getByRole("button", { name: "Erneut" });
      await settled(page);
      const { x } = (await retry.boundingBox())!;
      let before = 0;
      await pressAcrossRebuild(page, retry, async () => {
        await page.evaluate(() => window.calendarPage.setPlace({ step: window.calendarPage.calendar!.chosen(), date: "2027-02-10" }));
        await rested(page, "a place");
        expect((await retry.boundingBox())!.x).not.toBe(x);
        before = await page.evaluate(() => window.calendarPage.needs.length);
      });
      expect({ step, asked: (await page.evaluate(() => window.calendarPage.needs.length)) > before }).toEqual({ step, asked: true });
    });
  }
}, 40_000);

for (const step of STEPS) {
  test(`a small window that closes gives the focus back only when it has it, whatever closes it: ${step}`, async () => {
    const closes: Record<string, (page: Page) => Promise<unknown>> = {
      "event gone": (page) => setEvents(page, without),
      Escape: (page) => page.keyboard.press("Escape"),
      "another window of the browser": (page) => page.evaluate(() => window.dispatchEvent(new Event("blur"))),
      rolling: async (page) => {
        // a movement that began with the window goes along with it
        await page.waitForTimeout(300);
        await move(page, "wheel");
      },
      zooming: async (page) => {
        await page.waitForTimeout(300);
        await move(page, "pinch in");
      },
      "another step": (page) => setPlace(page, "2weeks"),
    };
    const wrong: string[] = [];
    for (const [thing, events] of [
      ["card", shopEvents()],
      ["list", full],
    ] as const) {
      for (const [cause, close] of Object.entries(closes)) {
        // a list stays when one of its events goes
        if (thing === "list" && cause === "event gone") continue;
        for (const where of ["in the window", "in a field"] as const) {
          // the table above has everything else that closes one with the focus in it
          if (where === "in the window" && !/Escape|browser/.test(cause)) continue;
          await pages.open(scene({ step, opens: true, events: [...events] }), SIZE, async (page) => {
            await page.evaluate(() => {
              const field = document.createElement("input");
              field.id = "beside";
              field.style.cssText = "position: fixed; right: 0; bottom: 0";
              document.body.append(field);
            });
            await (thing === "card" ? costs(page) : more(page)).click();
            if (where === "in a field") {
              await page.evaluate(() => document.querySelector<HTMLElement>("#beside")!.focus());
              await page.keyboard.type("Notiz");
            }
            const name = `${step} ${thing} ${cause} ${where}`;
            if (!(await shownWindow(page).count())) wrong.push(`${name}: nothing was open`);
            await close(page);
            const motion = { rolling: "wheel", zooming: "pinch", "another step": "step" }[cause];
            if (motion) await rested(page, motion);
            else await settled(page);
            if (await shownWindow(page).count()) wrong.push(`${name}: still open`);
            if (where === "in the window") {
              if (!/^(costs|more|2027-\d\d-\d\d)$/.test(await focused(page))) wrong.push(`${name}: ${await focused(page)}`);
              if (!(await works(page))) wrong.push(`${name}: j does nothing`);
              return;
            }
            const from = () => page.evaluate(() => window.calendarPage.calendar!.from());
            const before = await from();
            await page.keyboard.type("jjj");
            const text = await page.locator("#beside").inputValue();
            if (text !== "Notizjjj" || (await from()) !== before)
              wrong.push(`${name}: ${text}, and it turned ${(await from()) - before} days`);
          });
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
}

test("a click elsewhere closes a small window and keeps the focus where it went", async () => {
  await pages.open(scene({ step: "month", opens: true }), SIZE, async (page) => {
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "beside";
      field.style.cssText = "position: fixed; right: 0; bottom: 0";
      document.body.append(field);
    });
    await costs(page).click();
    await page.locator("#beside").click();
    expect(await shownWindow(page).count()).toBe(0);
    // whoever types there while events come and go, also the one that was open, loses no letter
    const words = "Notizen zum Stand";
    for (const [at, letter] of [...words].entries()) {
      await setEvents(page, at % 2 ? crowd(3) : shopEvents());
      await page.keyboard.type(letter);
    }
    await settled(page);
    expect(await page.evaluate(() => [document.activeElement!.id, (document.activeElement as HTMLInputElement).value])).toEqual([
      "beside",
      words,
    ]);
    await setEvents(page, crowd(3));
    // and neither do they when someone has left the calendar for nothing at all
    await page.locator('.k2-tcal-area [data-entry="early0"]').focus();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await setEvents(page, shopEvents());
    await settled(page);
    expect(await focused(page)).toBe("the page");
    // also not when the calendar was hidden and something else had the focus meanwhile
    const show = (display: string) =>
      page.evaluate((display) => {
        document.querySelector<HTMLElement>("#root")!.style.display = display;
      }, display);
    await costs(page).focus();
    await show("none");
    await settled(page);
    await page.locator("#beside").focus();
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await show("");
    await settled(page);
    expect(await focused(page)).toBe("the page");
  });
}, 20_000);

test("the focus goes to +n more when the row of an event gets too low for it", async () => {
  await pages.open(scene({ step: "2weeks", events: [...shopEvents(), ...crowd(5)] }), SIZE, async (page) => {
    // the last one of a full day has no room in the month any more
    await page.locator('.k2-tcal-area [data-entry="printer"]').focus();
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-10" }));
    await settled(page);
    expect(await page.locator('.k2-tcal-area [data-entry="printer"]').count()).toBe(0);
    expect(await focused(page)).toBe("more");
    expect(await works(page)).toBe(true);
  });
}, 20_000);

test("the list of a day keeps the focus when a task goes away, also while its check mark is being saved", async () => {
  const tasks = [...shopEvents(), ...crowd(14, "task")];
  const open = tasks.filter(({ id }) => id !== "early1");
  for (const step of STEPS) {
    for (const saving of ["not checked", "asked", "saved"] as const) {
      await pages.open(scene({ step, checks: true, opens: true, events: tasks }), SIZE, async (page) => {
        await more(page).click();
        await page.keyboard.press("ArrowDown");
        // the bar of the holidays or offers may come first
        while ((await focused(page)) !== "early1 in the window") await page.keyboard.press("ArrowDown");
        if (saving !== "not checked") {
          await page.keyboard.press("Space");
          expect(await page.evaluate(() => window.calendarPage.checks.length)).toBe(1);
        }
        if (saving === "saved") await page.evaluate(() => window.calendarPage.checks[0]!.answer(true));
        await setEvents(page, open);
        await settled(page);
        expect(await shownWindow(page).locator('[data-entry="early1"]').count()).toBe(0);
        const where = await focused(page);
        expect({ step, saving, where }).toEqual({ step, saving, where: "early2 in the window" });
        await page.keyboard.press("ArrowDown");
        expect(await focused(page)).toBe("early3 in the window");
        // the answer that comes after all changes nothing
        if (saving === "asked") await page.evaluate(() => window.calendarPage.checks[0]!.answer(true));
        await settled(page);
        expect(await focused(page)).toEndWith("in the window");
      });
    }
  }
}, 60_000);
