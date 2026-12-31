import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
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
  move,
  rested,
  SIZE,
  STEPS,
  scene,
  setEvents,
  setPlace,
  shownWindow,
  THINGS,
  without,
  works,
} from "../../../test/time-calendar-focus";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";

// Other people's events, rolling and zooming take away what has the focus. The keyboard goes on. What someone has just
// pressed is in focus-press.browser.test.ts.

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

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

test("whatever of the page had the focus instead gives it back to the event where it stands now, and only when it goes away", async () => {
  /** What opens in front of the calendar or beside it, and how it goes. */
  const things = {
    "a dialog": { tag: "dialog", open: "showModal", close: "close" },
    "a dialog that leaves the page": { tag: "dialog", open: "showModal", close: "remove" },
    "a menu": { tag: "div", open: "showPopover", close: "hidePopover" },
    "a panel": { tag: "aside", open: undefined, close: "remove" },
    // Its event has left the page, so it gives the focus to a button that stands near.
    "a question that gives it to something else": { tag: "dialog", open: "showModal", close: "stray" },
  } as const;
  for (const step of STEPS)
    for (const [name, thing] of Object.entries(things)) {
      await pages.open(scene({ step }), SIZE, async (page) => {
        await costs(page).focus();
        await page.evaluate(({ tag, open }) => {
          const element = document.createElement(tag);
          element.id = "instead";
          element.innerHTML = "<button>Yes</button>";
          if (open === "showPopover") element.popover = "manual";
          document.body.append(element);
          if (open) (element as HTMLDialogElement)[open]();
          element.querySelector("button")!.focus();
        }, thing);
        // Its event goes to another day meanwhile, so its element is another one.
        await DATA["event moved"](page);
        await settled(page);
        expect({ step, name, active: await page.evaluate(() => document.activeElement?.textContent) }).toEqual({
          step,
          name,
          active: "Yes",
        });
        await page.evaluate((close) => {
          const element = document.querySelector("#instead") as HTMLDialogElement;
          if (close !== "stray") return element[close]();
          const near = document.createElement("button");
          document.body.append(near);
          element.close();
          near.focus();
        }, thing.close);
        await settled(page);
        expect({ step, name, focused: await focused(page) }).toEqual({ step, name, focused: "costs" });
        expect(await works(page)).toBe(true);
      });
    }
}, 60_000);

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
