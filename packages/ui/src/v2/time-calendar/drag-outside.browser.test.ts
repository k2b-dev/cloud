import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { besideCalendar, cardOutside, dragged } from "../../../test/time-calendar-beside";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  atRest,
  atTime,
  boxes,
  changes,
  inDay,
  inside,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  pull,
  soon,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** What someone drags while a window for something new opens: from then on it shows no place, because it will not land. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };
const CARD = { x: 300, y: 14 };
const PICTURES = [
  { step: "week", size: WIDE },
  { step: "month", size: WIDE },
  { step: "month", size: PHONE },
] as const;
type Picture = (typeof PICTURES)[number];
const scene = (rest: CalendarScene): CalendarScene => ({
  views: "real",
  date: "2027-03-10",
  events: shopEvents(),
  edits: "apply",
  ...rest,
});
const goal = async (page: Page, { step, size }: Picture) => {
  await settled(page);
  if (step === "week") return atTime(page, "2027-03-12", 14.3);
  if (size === WIDE) return inDay(page, "2027-03-25");
  const box = (await page.locator('.k2-tcal-area [data-day="2027-03-25"]').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** What a page has around the calendar: a shortcut of its own, and a button that keeps its press to itself. */
const around = (page: Page) =>
  page.evaluate(() => {
    window.addEventListener("keydown", (event) => event.key === "F2" && window.calendarPage.controller!.create(), true);
    const button = document.createElement("button");
    button.id = "add";
    button.style.cssText = "position: fixed; right: 0; top: 0; width: 40px; height: 30px; z-index: 9";
    button.addEventListener("pointerdown", (event) => event.stopPropagation());
    button.addEventListener("click", () => window.calendarPage.controller!.create());
    document.body.append(button);
  });
/** A finger taps the button of the page while the mouse still holds something. */
const tapWithAnother = (page: Page) =>
  page.evaluate(() => {
    const button = document.getElementById("add")!;
    const init = { pointerId: 9, pointerType: "touch", isPrimary: true, bubbles: true, cancelable: true };
    button.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1 }));
    button.dispatchEvent(new PointerEvent("pointerup", init));
    button.click();
  });
const OPENERS: Record<string, (page: Page) => Promise<unknown>> = {
  "the application": (page) => page.evaluate(() => window.calendarPage.controller!.create()),
  "a key of the page": (page) => page.keyboard.press("F2"),
  "a second pointer": tapWithAnother,
};

for (const picture of PICTURES) {
  test(`a card from outside is let go when a window for something new opens: ${picture.step} ${picture.size.width}`, async () => {
    for (const [who, open] of Object.entries(OPENERS)) {
      const name = { who };
      await pages.open(scene({ step: picture.step }), picture.size, async (page) => {
        await cardOutside(page, CARD);
        await around(page);
        const to = await goal(page, picture);
        await pull(page, CARD, to);
        expect({ ...name, ...(await dragged(page)) }).toEqual({ ...name, held: true, card: 1 });
        await open(page);
        await nextFrames(page);
        expect({ ...name, open: (await newWindow(page))?.typing }).toEqual({ ...name, open: true });
        expect({ ...name, ...(await dragged(page)) }).toEqual({ ...name, held: false, card: 0 });
        // Only the times of the window are marked, and the hand that still presses changes nothing.
        const own = await marked(page);
        expect({ ...name, marks: own.length }).toEqual({ ...name, marks: 1 });
        await page.mouse.move(to.x - 60, to.y + 5, { steps: 4 });
        await nextFrames(page);
        await page.keyboard.type("Text");
        expect({ ...name, ...(await dragged(page)), marks: await marked(page) }).toEqual({ ...name, held: false, card: 0, marks: own });
        await page.mouse.up();
        await nextFrames(page);
        expect({ ...name, heard: await page.evaluate(() => window.calendarPage.heard), text: (await newWindow(page))?.text }).toEqual({
          ...name,
          heard: [],
          text: "Text",
        });
        await page.keyboard.press("Escape");
        expect({ ...name, left: await soon(() => leftovers(page), []), changes: await changes(page) }).toEqual({
          ...name,
          left: [],
          changes: [],
        });
        // The next one lands where it is shown.
        await pull(page, CARD, to);
        const shown = await marked(page);
        await page.mouse.up();
        const heard = await soon(async () => (await page.evaluate(() => window.calendarPage.heard)).length, 1);
        expect({ ...name, heard, shown: shown.length, left: await leftovers(page) }).toEqual({ ...name, heard: 1, shown: 1, left: [] });
      });
    }
  }, 60_000);
}

test("a card that is only pressed when the window opens is not picked up afterwards", async () => {
  for (const picture of PICTURES) {
    for (const way of ["the application", "a key of the calendar"] as const) {
      const name = { step: picture.step, width: picture.size.width, way };
      await pages.open(scene({ step: picture.step }), picture.size, async (page) => {
        await cardOutside(page, CARD);
        await page.locator('.k2-tcal-area [data-day][tabindex="0"]').first().focus();
        const to = await goal(page, picture);
        await page.mouse.move(CARD.x, CARD.y);
        await page.mouse.down();
        if (way === "the application") await OPENERS[way]!(page);
        else {
          // The press on the card took the focus away.
          await page.locator('.k2-tcal-area [data-day][tabindex="0"]').first().focus();
          await page.keyboard.press("n");
        }
        await nextFrames(page);
        expect({ ...name, open: (await newWindow(page)) !== undefined }).toEqual({ ...name, open: true });
        await page.mouse.move(to.x, to.y, { steps: 6 });
        await nextFrames(page);
        expect({ ...name, ...(await dragged(page)) }).toEqual({ ...name, held: false, card: 0 });
        await page.mouse.up();
        await nextFrames(page);
        expect({ ...name, heard: await page.evaluate(() => window.calendarPage.heard) }).toEqual({ ...name, heard: [] });
      });
    }
  }
}, 60_000);

test("a window that opens only once the last event is saved ends the drag that began meanwhile", async () => {
  await pages.open(scene({ step: "month", edits: "wait" }), WIDE, async (page) => {
    await cardOutside(page, CARD);
    await page.evaluate(() => window.calendarPage.controller!.create());
    await page.keyboard.type("Betriebsausflug");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    await page.evaluate(() => window.calendarPage.controller!.create());
    await pull(page, CARD, await goal(page, PICTURES[1]));
    expect(await dragged(page)).toEqual({ held: true, card: 1 });
    await page.evaluate(() => window.calendarPage.changes[0]!.answer());
    expect(await soon(async () => (await newWindow(page))?.text, "")).toBe("");
    await nextFrames(page);
    expect(await dragged(page)).toEqual({ held: false, card: 0 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.calendarPage.heard)).toEqual([]);
  });
}, 20_000);

test("a quick hand picks an event up also when its first step ends beside the calendar or on a message", async () => {
  for (const step of ["week", "month"] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      await besideCalendar(page, { left: 240 });
      await atRest(page);
      const press = async () => {
        const at = await inside(page, "costs", 20);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
      };
      // Over the list of the page in a single step, and in another one back to a day.
      await press();
      await page.mouse.move(100, 400);
      expect({ step, held: (await dragged(page)).held }).toEqual({ step, held: true });
      const to = await goal(page, { step, size: WIDE });
      await page.mouse.move(to.x, to.y);
      await page.mouse.up();
      expect({ step, told: await soon(async () => (await changes(page)).length, 1) }).toEqual({ step, told: 1 });
      // The message about it lies over a day, and that day is where the next drop lands.
      await page.locator(".k2-toast").waitFor();
      await settled(page);
      const [message] = await boxes(page, ".k2-toast");
      await press();
      await page.mouse.move((message!.left + message!.right) / 2, message!.top + 8);
      await page.mouse.up();
      expect({ step, told: await soon(async () => (await changes(page)).length, 2) }).toEqual({ step, told: 2 });
      expect(await soon(() => leftovers(page), [])).toEqual([]);
    });
  }
}, 40_000);

test("a question of the page that opens during a press keeps the pointer to itself", async () => {
  await pages.open(scene({ step: "month" }), WIDE, async (page) => {
    const at = await inside(page, "costs", 20);
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.evaluate(() => window.calendarPage.ask("v2"));
    const question = page.getByRole("alertdialog");
    await question.waitFor();
    await settled(page);
    const box = (await question.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20, { steps: 3 });
    expect(await dragged(page)).toEqual({ held: false, card: 0 });
    await page.mouse.up();
    await nextFrames(page);
    expect([await question.count(), await changes(page), await leftovers(page)]).toEqual([1, [], []]);
  });
}, 20_000);
