import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, settled } from "../../../test/browser";
import { atRest, atTime, changes, drag, leftovers, nextFrames, pull, soon, toast } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages, fingers } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarEvent, TimeCalendarStep } from "./types";

/** An event that only the list of a day knows, because the application counts it and has not given it, and is then moved. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };
const OLD = "2027-03-09";
const NEW = "2027-03-11";
const known: TimeCalendarEvent[] = [
  { id: "early", title: "Frühstück", start: `${OLD}T08:00`, end: `${OLD}T08:30`, tone: "blue" },
  { id: "beside", title: "Von nebenan", start: "2027-03-17T09:00", end: "2027-03-17T10:00", tone: "zinc" },
];
const on = (day: string): TimeCalendarEvent => ({
  id: "rest",
  title: "Abholung der Paletten",
  start: `${day}T13:30`,
  end: `${day}T14:15`,
  tone: "red",
});
const others: TimeCalendarEvent[] = [
  { id: "rest 2", title: "Pressetext lesen", start: `${OLD}T15:00`, end: `${OLD}T16:00`, tone: "violet" },
  { id: "rest 3", title: "Zählung", start: OLD, end: "2027-03-10", tone: "amber" },
];
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: OLD,
  events: known,
  omitted: { [OLD]: 3 },
  edits: "late",
  ...rest,
});
type Case = { step: TimeCalendarStep; size: typeof WIDE };
const PICTURES: Case[] = [
  { step: "month", size: WIDE },
  { step: "2weeks", size: WIDE },
  { step: "week", size: WIDE },
  { step: "month", size: PHONE },
  { step: "week", size: PHONE },
];
const nameOf = ({ step, size }: Case) => `${step} ${size.width}`;

const window_ = ".k2-tcal-window[data-kind='day']";
/** Opens the list behind "+n more" of a day and answers what it asks for. */
const openList = async (page: Page, key: string, all: readonly TimeCalendarEvent[], phone: boolean) => {
  if (phone) await page.locator(`.k2-tcal-area [data-day="${key}"]`).click();
  const asked = await page.evaluate(() => window.calendarPage.days.length);
  await page.locator(`.k2-tcal-area :is([data-front], .k2-tcal-week, .k2-tcal-chosen) [data-more="${key}"]`).first().click();
  await page.waitForFunction((asked) => window.calendarPage.days.length > asked, asked);
  await page.evaluate((all) => window.calendarPage.days.at(-1)!.answer([...all]), all);
  if (all.length) await page.locator(`${window_} [data-entry="${all.at(-1)!.id}"]`).waitFor();
  await nextFrames(page);
};
const rowOf = async (page: Page, id: string) => {
  // settled: the list was just answered, and nothing in it moves any more
  const box = (await page.locator(`${window_} [data-entry="${id}"]`).boundingBox())!;
  return { x: box.x + 40, y: box.y + box.height / 2 };
};
/** The place of a day where something can be put down, in every picture. */
const spotOf = async (page: Page, { step, size }: Case, key: string) => {
  await settled(page);
  if (step === "week" && size === WIDE) return atTime(page, key, 13);
  const box = (await page.locator(`.k2-tcal-area [data-day="${key}"]`).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
/** The days on which someone finds the event, each as often as it stands there. A phone shows the day that is chosen. */
const daysOf = async (page: Page, { size }: Case, id = "rest"): Promise<string[]> => {
  if (size !== PHONE) {
    // settled: it has to stand there at once, and only the day it belongs to is read, which no movement changes
    return page.evaluate(
      (id) =>
        [...document.querySelectorAll<HTMLElement>(`.k2-tcal-area [data-entry="${id}"]`)]
          .filter((one) => one.closest("[aria-hidden='true']") === null && one.getBoundingClientRect().height > 0)
          .map((one) => one.closest<HTMLElement>("[data-day]")!.dataset.day!),
      id,
    );
  }
  const found: string[] = [];
  for (const key of [OLD, "2027-03-10", NEW, "2027-03-12"]) {
    await page.locator(`.k2-tcal-area [data-day="${key}"]`).click();
    await nextFrames(page);
    for (let count = await page.locator(`.k2-tcal-chosen [data-entry="${id}"]`).count(); count > 0; count--) found.push(key);
  }
  return found;
};
const inListOf = async (page: Page, key: string, all: readonly TimeCalendarEvent[], phone: boolean) => {
  await openList(page, key, all, phone);
  const ids = await page.locator(`${window_} [data-entry]`).evaluateAll((all) => all.map((one) => (one as HTMLElement).dataset.entry!));
  await page.keyboard.press("Escape");
  return ids.sort();
};
/** Takes the event out of the list of its day to another one, as people do it. */
const moveOut = async (page: Page, where: Case, key = NEW) => {
  await openList(page, OLD, [known[0]!, ...others, on(OLD)], where.size === PHONE);
  await drag(page, await rowOf(page, "rest"), await spotOf(page, where, key));
};
const answer = async (page: Page, at: number, value?: boolean) => {
  await page.evaluate(({ at, value }) => window.calendarPage.changes[at]!.answer(value), { at, value });
  await nextFrames(page);
};
const give = async (page: Page, events: TimeCalendarEvent[]) => {
  await page.evaluate((events) => window.calendarPage.setEvents(events), events);
  await nextFrames(page);
};
const told = [`move rest ${NEW}T12:30 ${NEW}T13:15`];

for (const where of PICTURES) {
  const phone = where.size === PHONE;
  test(`an event out of the list of a day stands at its new day at once and stays there: ${nameOf(where)}`, async () => {
    await pages.open(scene({ step: where.step }), where.size, async (page) => {
      expect(await daysOf(page, where)).toEqual([]);
      await moveOut(page, where);
      expect([await changes(page), await leftovers(page)]).toEqual([told, []]);
      expect({ when: "at once", days: await daysOf(page, where) }).toEqual({ when: "at once", days: [NEW] });
      await answer(page, 0);
      expect({ when: "saved", days: await daysOf(page, where) }).toEqual({ when: "saved", days: [NEW] });
      await give(page, [...known, { id: "more", title: "Dazu", start: "2027-03-18" }]);
      expect({ when: "other events", days: await daysOf(page, where) }).toEqual({ when: "other events", days: [NEW] });
      // The list of the old day has it no more, and closing that list changes nothing.
      expect(await inListOf(page, OLD, [known[0]!, ...others], phone)).toEqual(["early", "rest 2", "rest 3"]);
      expect({ when: "after a list", days: await daysOf(page, where) }).toEqual({ when: "after a list", days: [NEW] });
      // The application counts it at its new day: the list there shows it once.
      await page.evaluate(([old, key]) => window.calendarPage.setOmitted({ [old!]: 2, [key!]: 1 }), [OLD, NEW]);
      await nextFrames(page);
      expect(await inListOf(page, NEW, [on(NEW)], phone)).toEqual(["rest"]);
      expect({ when: "counted there", days: await daysOf(page, where) }).toEqual({ when: "counted there", days: [NEW] });
      // It gives the event itself, first as it was before and then as it is now.
      await give(page, [...known, on(OLD)]);
      expect({ when: "given late", days: await daysOf(page, where) }).toEqual({ when: "given late", days: [NEW] });
      await give(page, [...known, on(NEW)]);
      expect({ when: "given", days: await daysOf(page, where) }).toEqual({ when: "given", days: [NEW] });
      // From now on it is one like every other.
      await give(page, [...known, on("2027-03-12")]);
      expect({ when: "moved by the page", days: await daysOf(page, where) }).toEqual({ when: "moved by the page", days: ["2027-03-12"] });
      await give(page, known);
      expect({ when: "deleted", days: await daysOf(page, where) }).toEqual({ when: "deleted", days: [] });
    });
  }, 40_000);

  test(`an event out of the list of a day that is refused is back in that list, once: ${nameOf(where)}`, async () => {
    for (const how of ["no", "an error"] as const) {
      await pages.open(scene({ step: where.step }), where.size, async (page) => {
        await moveOut(page, where);
        expect({ how, days: await daysOf(page, where) }).toEqual({ how, days: [NEW] });
        if (how === "no") await answer(page, 0, false);
        else await page.evaluate(() => window.calendarPage.changes[0]!.refuse("Der Raum ist belegt."));
        expect({ how, days: await soon(() => daysOf(page, where), []) }).toEqual({ how, days: [] });
        if (how === "an error") expect(await toast(page).first().innerText()).toContain("Der Raum ist belegt.");
        const all = [known[0]!, ...others, on(OLD)];
        expect({ how, list: await inListOf(page, OLD, all, phone) }).toEqual({ how, list: ["early", "rest", "rest 2", "rest 3"] });
        // The next try counts.
        await moveOut(page, where);
        expect({ how, days: await daysOf(page, where) }).toEqual({ how, days: [NEW] });
      });
    }
  }, 40_000);
}

test("the application gives the event itself while its answer is still open, and it stands there once", async () => {
  for (const where of [PICTURES[0]!, PICTURES[3]!]) {
    for (const [first, value, days] of [
      [NEW, undefined, [NEW]],
      [OLD, undefined, [NEW]],
      [OLD, false, [OLD]],
    ] as const) {
      const name = { where: nameOf(where), first, value };
      await pages.open(scene({ step: where.step }), where.size, async (page) => {
        await moveOut(page, where);
        await give(page, [...known, on(first)]);
        expect({ ...name, days: await daysOf(page, where) }).toEqual({ ...name, days: [NEW] });
        await answer(page, 0, value);
        expect({ ...name, days: await soon(() => daysOf(page, where), [...days]) }).toEqual({ ...name, days: [...days] });
        if (value !== false) await give(page, [...known, on(NEW)]);
        expect({ ...name, days: await daysOf(page, where) }).toEqual({ ...name, days: [...days] });
      });
    }
  }
}, 60_000);

test("the event comes from the application while it is held, and only the newest times count", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await openList(page, OLD, [known[0]!, ...others, on(OLD)], false);
    const where = PICTURES[0]!;
    await pull(page, await rowOf(page, "rest"), await spotOf(page, where, NEW));
    // Someone else moved it to the evening meanwhile.
    await give(page, [...known, { ...on(OLD), start: `${OLD}T18:00`, end: `${OLD}T18:30` }]);
    await page.mouse.up();
    await nextFrames(page);
    expect([await changes(page), await daysOf(page, where)]).toEqual([[`move rest ${NEW}T17:00 ${NEW}T17:30`], [NEW]]);
    expect(await leftovers(page)).toEqual([]);
  });
}, 20_000);

test("it can be moved again, taken back and refused after that, and always stands in one place", async () => {
  for (const where of PICTURES) {
    const name = nameOf(where);
    await pages.open(scene({ step: where.step }), where.size, async (page) => {
      const phone = where.size === PHONE;
      await moveOut(page, where);
      await answer(page, 0);
      // On to the next day, now by the event in the picture itself.
      const grab = async () => {
        if (phone) await page.locator(`.k2-tcal-area [data-day="${NEW}"]`).click();
        // It may still glide, and is taken where it stands afterwards.
        await settled(page);
        const box = (await page.locator(`${phone ? ".k2-tcal-chosen" : `[data-day="${NEW}"]`} [data-entry="rest"]`).boundingBox())!;
        return { x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 };
      };
      const next = async () => {
        const from = await grab();
        const [old, to] = [await spotOf(page, where, NEW), await spotOf(page, where, "2027-03-12")];
        await drag(page, from, phone ? to : { x: from.x + to.x - old.x, y: from.y });
      };
      await next();
      expect({ name, days: await daysOf(page, where) }).toEqual({ name, days: ["2027-03-12"] });
      await answer(page, 1, false);
      expect({ name, refused: await soon(() => daysOf(page, where), [NEW]) }).toEqual({ name, refused: [NEW] });
      await next();
      await answer(page, 2);
      expect({ name, days: await daysOf(page, where) }).toEqual({ name, days: ["2027-03-12"] });
      await toast(page).getByRole("button", { name: "Rückgängig" }).last().click();
      expect({ name, back: await soon(() => daysOf(page, where), [NEW]) }).toEqual({ name, back: [NEW] });
      await soon(async () => (await changes(page)).length, 4);
      await answer(page, 3);
      expect({ name, back: await daysOf(page, where) }).toEqual({ name, back: [NEW] });
      expect(await leftovers(page)).toEqual([]);
    });
  }
}, 60_000);

test("when the application has moved or deleted the event itself, the calendar does not hold on to it", async () => {
  const where = PICTURES[0]!;
  // The list of a day says so.
  for (const [what, all, listed] of [
    ["deleted", [], []],
    ["moved in its day", [{ ...on(NEW), start: `${NEW}T18:00`, end: `${NEW}T18:30` }], ["rest"]],
  ] as const) {
    await pages.open(scene({ omitted: { [OLD]: 3, [NEW]: 1 } }), WIDE, async (page) => {
      await moveOut(page, where);
      await answer(page, 0);
      expect({ what, list: await inListOf(page, NEW, all, false) }).toEqual({ what, list: [...listed] });
      expect({ what, days: await daysOf(page, where) }).toEqual({ what, days: [] });
    });
  }
  // It gives all events of that day, and this one is not among them.
  await pages.open(scene({ manual: true }), WIDE, async (page) => {
    await moveOut(page, where);
    await answer(page, 0);
    await give(
      page,
      known.map((event) => ({ ...event })),
    );
    expect(await daysOf(page, where)).toEqual([NEW]);
    await page.evaluate((key) => window.calendarPage.setOmitted({ [key]: 1 }), NEW);
    await page.evaluate(() => window.calendarPage.clock!.run(31_000));
    await give(
      page,
      known.map((event) => ({ ...event })),
    );
    // It says that there is one more on that day.
    expect(await daysOf(page, where)).toEqual([NEW]);
    await page.evaluate(() => window.calendarPage.setOmitted(undefined));
    await give(
      page,
      known.map((event) => ({ ...event })),
    );
    expect(await daysOf(page, where)).toEqual([]);
  });
}, 40_000);

test("Alt and an arrow move it on once it stands in the picture", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await moveOut(page, PICTURES[0]!);
    await answer(page, 0);
    await page.locator('.k2-tcal-area [data-entry="rest"]').focus();
    await page.keyboard.press("Alt+ArrowRight");
    await nextFrames(page);
    expect(await changes(page)).toEqual([...told, "move rest 2027-03-12T12:30 2027-03-12T13:15"]);
    expect(await daysOf(page, PICTURES[0]!)).toEqual(["2027-03-12"]);
  });
}, 20_000);

// Only Chromium lets a test send a finger that moves.
test.skipIf(browserName === "webkit")(
  "a finger takes an event out of the list of a day on a phone",
  async () => {
    const where = PICTURES[3]!;
    await pages.open(scene(), { ...PHONE, touch: true }, async (page) => {
      await openList(page, OLD, [known[0]!, ...others, on(OLD)], true);
      const [from, to] = [await rowOf(page, "rest"), await spotOf(page, where, NEW)];
      const touch = await fingers(page);
      // It holds still first, and then goes to the day.
      const share = (at: number) => Math.min(1, Math.max(0, (at - 0.6) / 0.3));
      await touch(
        (at) => [{ x: from.x + (to.x - from.x) * share(at), y: from.y + (to.y - from.y) * share(at) }],
        1500,
        async () => {},
      );
      await nextFrames(page);
      expect(await changes(page)).toEqual(told);
      expect(await daysOf(page, where)).toEqual([NEW]);
      await atRest(page);
      expect(await leftovers(page)).toEqual([]);
    });
  },
  30_000,
);
