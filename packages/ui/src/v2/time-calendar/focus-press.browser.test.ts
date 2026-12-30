import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  costs,
  crowd,
  DATA,
  DAY,
  focused,
  full,
  MOTION,
  more,
  rested,
  SIZE,
  STEPS,
  scene,
  setEvents,
  shownWindow,
  works,
} from "../../../test/time-calendar-focus";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { TimeCalendarEvent } from "./types";

// Other people's events, rolling and zooming take away what someone has just pressed. The click still counts, and the
// keyboard goes on.

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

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
