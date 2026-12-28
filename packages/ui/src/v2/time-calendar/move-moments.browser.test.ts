import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  atTime,
  changes,
  inDay,
  inside,
  leftovers,
  newWindow,
  nextFrames,
  pieces,
  pinchAt,
  pull,
  soon,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { TimeCalendarEvent } from "./types";

/** Everything that the pointer can hold, times everything that can happen meanwhile. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };

type Kind = {
  step: "month" | "week";
  /** The entry in the hand. Something new and something from outside have none. */
  entry?: string;
  copies?: boolean;
  from: (page: Page) => Promise<At>;
  to: (page: Page) => Promise<At>;
  /** What the picture says while it is held. */
  says: string;
  /** What the application hears when it is let go, or for what time the window opens. */
  lands: string;
};
const OUTSIDE = { x: 540, y: 14 };
const costsAt = async (page: Page, day: string, hour: number): Promise<At> => {
  const [taken, start, to] = [await inside(page, "costs", 30), await atTime(page, "2027-03-10", 9.5), await atTime(page, day, hour, 30)];
  return { x: to.x, y: to.y + taken.y - start.y };
};
const KINDS: Record<string, Kind> = {
  "moves in the band": {
    step: "month",
    entry: "tour",
    from: (page) => inside(page, "tour"),
    to: (page) => inDay(page, "2027-03-18"),
    says: "Rundgang durch das Lager\nDo, 18. März, 09:30",
    lands: "move tour 2027-03-18T08:30 2027-03-18T09:15",
  },
  "is copied in the band": {
    step: "month",
    entry: "tour",
    copies: true,
    from: (page) => inside(page, "tour"),
    to: (page) => inDay(page, "2027-03-18"),
    says: "Rundgang durch das Lager\nKopie · Do, 18. März, 09:30",
    lands: "copy tour 2027-03-18T08:30 2027-03-18T09:15",
  },
  "changes its length in the band": {
    step: "month",
    entry: "offers",
    from: async (page) => {
      const bar = (await pieces(page, "offers"))[0]!;
      return { x: bar.right - 4, y: bar.top + 10 };
    },
    to: (page) => inDay(page, "2027-03-18"),
    says: "10 Tage",
    lands: "resize offers 2027-03-08T23:00 2027-03-18T23:00 all day",
  },
  "is drawn over days": {
    step: "month",
    from: (page) => inDay(page, "2027-03-23"),
    to: (page) => inDay(page, "2027-03-25"),
    says: "3 Tage",
    lands: "window 23.–25. März · 3 Tage",
  },
  "moves in the hours": {
    step: "week",
    entry: "costs",
    from: (page) => inside(page, "costs", 30),
    to: (page) => costsAt(page, "2027-03-11", 16),
    says: "16:00–17:30",
    lands: "move costs 2027-03-11T15:00 2027-03-11T16:30",
  },
  "changes its length in the hours": {
    step: "week",
    entry: "costs",
    from: async (page) => {
      const block = (await pieces(page, "costs"))[0]!;
      return { x: block.left + 40, y: block.bottom - 3 };
    },
    to: async (page) => {
      const [end, to] = [await atTime(page, "2027-03-10", 11), await atTime(page, "2027-03-10", 12.5)];
      return { x: to.x, y: (await pieces(page, "costs"))[0]!.bottom - 3 + to.y - end.y };
    },
    says: "09:30–12:30",
    lands: "resize costs 2027-03-10T08:30 2027-03-10T11:30",
  },
  "is drawn over hours": {
    step: "week",
    from: (page) => atTime(page, "2027-03-09", 15.1),
    to: (page) => atTime(page, "2027-03-09", 17),
    says: "15:00–17:00",
    lands: "window Di, 9. März, 15:00–17:00",
  },
  "comes from outside": {
    step: "week",
    from: async () => OUTSIDE,
    to: (page) => atTime(page, "2027-03-12", 14.3),
    says: "Lieferschein\n14:15–15:00",
    lands: "outside 2027-03-12T13:15",
  },
};

/** What happens while it is held. `ends` tells whether it is put back, for a kind, and `moves` that the picture moves on its own. */
type Moment = { run: (page: Page, kind: Kind) => Promise<unknown>; ends: (kind: Kind) => boolean; moves?: boolean };
const setEvents = (page: Page, events: TimeCalendarEvent[]) => page.evaluate((events) => window.calendarPage.setEvents(events), events);
const withEntry = (change: (event: TimeCalendarEvent) => TimeCalendarEvent[]) => (kind: Kind) =>
  shopEvents().flatMap((event) => (event.id === kind.entry ? change(event) : [event]));
const without = withEntry(() => []);
const never = () => false;
const always = () => true;
const anEntry = (kind: Kind) => kind.entry !== undefined;
const press = async (page: Page, ...keys: string[]) => {
  for (const key of keys) await page.keyboard.press(key);
};
const MOMENTS: Record<string, Moment> = {
  nothing: { run: async () => {}, ends: never },
  Escape: { run: (page) => press(page, "Escape"), ends: always },
  "the pointer gets lost": {
    run: (page) =>
      page.evaluate(() =>
        document.querySelector(".k2-tcal")!.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true })),
      ),
    ends: always,
  },
  "the button was let go where nobody told the page": {
    run: (page) =>
      page.evaluate(() =>
        document.querySelector(".k2-tcal")!.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, buttons: 0, bubbles: true })),
      ),
    ends: always,
  },
  "the other button is pressed": {
    async run(page) {
      await page.mouse.down({ button: "right" });
      await page.mouse.up({ button: "right" });
      await nextFrames(page);
      expect(await page.getByRole("menu").count()).toBe(0);
    },
    ends: always,
  },
  "keys that mean something else": {
    async run(page) {
      await press(page, "j", "h", "1", "-", "n", "Enter", "Space", "ArrowRight", "PageDown", "Control+z");
      expect(await page.locator(".k2-tcal-window").count()).toBe(0);
    },
    ends: never,
  },
  "two fingers zoom": { run: async (page, { to }) => pinchAt(page, await to(page), 1.8, 3), ends: never, moves: true },
  "the same events arrive again": { run: (page) => setEvents(page, shopEvents()), ends: never },
  "other events arrive": {
    run: (page) =>
      setEvents(page, [
        ...Array.from({ length: 5 }, (_, at) => ({ id: `other ${at}`, title: "Von nebenan", start: `2027-03-${17 + (at % 2)}T06:00` })),
        ...shopEvents(),
      ]),
    ends: never,
  },
  "someone takes the event away": { run: (page, kind) => setEvents(page, without(kind)), ends: anEntry },
  "someone takes the event away in the very moment it is let go": {
    run: (page, kind) =>
      page.evaluate(
        (events) => window.addEventListener("pointerup", () => window.calendarPage.setEvents(events), { capture: true, once: true }),
        without(kind),
      ),
    ends: anEntry,
  },
  "it becomes an event of whole days": {
    run: (page, kind) =>
      setEvents(
        page,
        withEntry((event) => [
          event.id === "offers"
            ? { ...event, start: "2027-03-09T10:00", end: "2027-03-09T11:00" }
            : { ...event, start: "2027-03-10", end: "2027-03-11" },
        ])(kind),
      ),
    ends: anEntry,
  },
  "this event is closed to the person": {
    run: (page, kind) => setEvents(page, withEntry((event) => [{ ...event, can: { move: false, resize: false } }])(kind)),
    ends: anEntry,
  },
  "the page hides the calendar and shows it again": {
    async run(page) {
      await show(page, "none");
      await nextFrames(page);
      await show(page, "");
      await atRest(page);
    },
    ends: always,
    moves: true,
  },
  "the page hides the calendar in the very moment it is let go": {
    run: (page) =>
      page.evaluate(() => {
        const root = document.getElementById("root")!;
        const hide = () => {
          root.style.display = "none";
          requestAnimationFrame(() => requestAnimationFrame(() => root.style.removeProperty("display")));
        };
        window.addEventListener("pointerup", hide, { capture: true, once: true });
      }),
    ends: always,
    moves: true,
  },
  "the person may not write any more": {
    run: (page) => page.evaluate(() => window.calendarPage.setWrites(false)),
    // What comes from outside is the application's own.
    ends: (kind) => kind.from !== KINDS["comes from outside"]!.from,
  },
};

const show = (page: Page, display: string) =>
  page.evaluate((display) => {
    document.getElementById("root")!.style.display = display;
  }, display);

for (const [name, kind] of Object.entries(KINDS)) {
  test(`whatever happens while something ${name}, what shows is what happens, and nothing stays behind`, async () => {
    await pages.open({ views: "real", step: kind.step, date: "2027-03-10", events: shopEvents(), edits: "apply" }, WIDE, async (page) => {
      await page.evaluate(({ x, y }) => {
        const card = document.createElement("div");
        card.style.cssText = `position: fixed; left: ${x - 40}px; top: ${y - 10}px; width: 80px; height: 20px; z-index: 9`;
        document.body.append(card);
        card.addEventListener("pointerdown", (event) =>
          window.calendarPage.controller!.dragIn(event, { title: "Lieferschein", minutes: 45 }, ({ start }) =>
            window.calendarPage.heard.push(`outside ${start.toISOString().slice(0, 16)}`),
          ),
        );
      }, OUTSIDE);
      const place = () =>
        page.evaluate(() => {
          const { calendar } = window.calendarPage;
          return [calendar!.step(), calendar!.from()];
        });
      const before = await place();
      // A change that a key could take back by accident.
      const other = await inside(page, "lunch", 10);
      await pull(page, other, { x: other.x, y: other.y + (kind.step === "week" ? 40 : 160) });
      await page.mouse.up();
      await nextFrames(page);
      const [from, to] = [await kind.from(page), await kind.to(page)];
      for (const [moment, { run, ends, moves }] of Object.entries(MOMENTS)) {
        await setEvents(page, shopEvents());
        await page.evaluate(() => window.calendarPage.setWrites(true));
        const told = (await changes(page)).length;
        const heard = await page.evaluate(() => window.calendarPage.heard.length);
        await nextFrames(page);
        if (kind.copies) await page.keyboard.down("Alt");
        await pull(page, from, to);
        await run(page, kind);
        await nextFrames(page);
        const held = await page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal")!.dataset.carrying !== undefined);
        if (held) {
          const said = await page.locator(".k2-tcal-ghost, .k2-tcal-note, .k2-tcal-entry[data-drawn]").allInnerTexts();
          expect({ moment, said: said.join(" ") }).toEqual({ moment, said: expect.stringContaining(kind.says) });
        }
        await page.mouse.up();
        if (kind.copies) await page.keyboard.up("Alt");
        await nextFrames(page);
        // What was drawn opens its window a moment later.
        const result = async () => {
          const opened = await newWindow(page);
          return [
            ...(await changes(page)).slice(told),
            ...(await page.evaluate((from) => window.calendarPage.heard.slice(from), heard)),
            ...(opened ? [`window ${opened.when}`] : []),
          ];
        };
        const back = ends(kind);
        const expected = back ? [] : [kind.lands];
        expect({ moment, held: moment.includes("very moment") ? !back : held, result: await soon(result, expected) }).toEqual({
          moment,
          held: !back,
          result: expected,
        });
        await page.keyboard.press("Escape");
        expect({ moment, left: await soon(() => leftovers(page), []), place: await place() }).toEqual({ moment, left: [], place: before });
        // The next click counts.
        await setEvents(page, shopEvents());
        await (moves ? atRest : nextFrames)(page);
        const at = await inside(page, "lunch", 10);
        await page.mouse.click(at.x, at.y);
        const card = () => page.locator(".k2-tcal-window h4").allInnerTexts();
        expect({ moment, card: await soon(card, ["Mittag mit allen"]) }).toEqual({ moment, card: ["Mittag mit allen"] });
        await page.keyboard.press("Escape");
      }
    });
  }, 90_000);
}

test("a calendar that leaves the page takes along whatever is held", async () => {
  for (const [name, kind] of Object.entries(KINDS)) {
    const scene = { views: "real", step: kind.step, date: "2027-03-10", events: shopEvents(), edits: "apply" } as const;
    await pages.open(scene, WIDE, async (page) => {
      if (kind.from === KINDS["comes from outside"]!.from) {
        await page.evaluate(() =>
          document.addEventListener(
            "pointerdown",
            (event) =>
              window.calendarPage.controller!.dragIn(event, { title: "Lieferschein", minutes: 45 }, () =>
                window.calendarPage.heard.push("in"),
              ),
            { once: true },
          ),
        );
      }
      await pull(page, await kind.from(page), await kind.to(page));
      const held = (await page.locator(".k2-tcal-float, .k2-tcal-entry[data-drawn]").count()) > 0;
      expect({ name, held }).toEqual({ name, held: true });
      await page.evaluate(() => window.calendarPage.leave());
      await nextFrames(page);
      await page.mouse.up();
      await nextFrames(page);
      const heard = await page.evaluate(() => window.calendarPage.heard);
      expect({ name, left: await page.locator("[class*='k2-tcal']").count(), changes: await changes(page), heard }).toEqual({
        name,
        left: 0,
        changes: [],
        heard: [],
      });
    });
  }
}, 60_000);
