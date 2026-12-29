import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarStep } from "./types";

/**
 * When rolling closes the card of an event, the list of a day and the menu. One that opens while the picture rolls goes along, also
 * when the browser hangs on the way, and someone who begins to turn the wheel anew closes it at once. The test's own clock
 * says when a frame comes and how long the page hangs.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const DAY = "2027-03-10";
/** Every one of them has an event and more than it shows, so there is something to open wherever the picture has gone. */
const DAYS = Array.from({ length: 60 }, (_, at) => keyOfDay(dayOfKey("2027-03-01") + at));
const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };
const early = (day: string) => [{ id: `early ${day}`, title: "Frühdienst", start: `${day}T10:00`, end: `${day}T11:00` }];
type Thing = "card" | "list" | "menu";
type View = { step: TimeCalendarStep; size: typeof WIDE; scroller: string; things: readonly Thing[] };
const BAND = ".k2-tcal-band";
const VIEWS: Record<string, View> = {
  month: { step: "month", size: WIDE, scroller: BAND, things: ["card", "list", "menu"] },
  "2 weeks": { step: "2weeks", size: WIDE, scroller: BAND, things: ["card", "list", "menu"] },
  week: { step: "week", size: WIDE, scroller: ".k2-tcal-hours-scroll", things: ["card", "list", "menu"] },
  day: { step: "day", size: WIDE, scroller: ".k2-tcal-hours-scroll", things: ["card", "list", "menu"] },
  year: { step: "year", size: WIDE, scroller: ".k2-tcal-year", things: ["menu"] },
  "year on a phone": { step: "year", size: PHONE, scroller: ".k2-tcal-year", things: ["menu"] },
  "month on a phone": { step: "month", size: PHONE, scroller: BAND, things: ["card", "list", "menu"] },
  "list on a phone": { step: "list", size: PHONE, scroller: ".k2-tcal-list", things: ["card", "list", "menu"] },
};

/**
 * Runs one case in the page. `rolls`: it opens while the picture rolls, which then hangs for `hang` ms, and `late`: what became due
 * meanwhile runs before the page hears of the wheel. `after`: it opens at
 * rest, and that long afterwards someone turns the wheel, `goesOn` as part of a movement that began before it opened. `task`:
 * until then the page is busy with one task of so many ms after the other.
 * Says whether it opened at all, how far the picture went on afterwards, and whether it is still open.
 */
type Case = { thing: Thing; scroller: string } & (
  | { rolls: "arrow" | "wheel"; hang: number; late?: boolean }
  | { rolls?: undefined; after: number; goesOn?: boolean; task?: number }
);
const played = async (one: Case) => {
  const { clock } = window.calendarPage;
  const scroller = document.querySelector<HTMLElement>(one.scroller)!;
  const isOpen = () => document.querySelector(".k2-tcal-window, [role='menu']") !== null;
  const place = () => Math.round(scroller.scrollLeft + scroller.scrollTop);
  const frame = async (ms = 16) => {
    clock!.run(ms);
    await new Promise(requestAnimationFrame);
  };
  const rest = async () => {
    for (let [last, same] = ["", 0]; same < 40; ) {
      await frame();
      const now = `${place()} ${scroller.dataset.free}`;
      same = now === last ? same + 1 : 0;
      last = now;
    }
  };
  /** Some steps of two fingers that come as one, which the browser follows. A year of whole pages rolls by itself. */
  const turn = (steps = 1) => {
    const { left, top } = scroller.getBoundingClientRect();
    const place = { clientX: left + 4, clientY: top + 60, bubbles: true, cancelable: true };
    const event = new WheelEvent("wheel", { ...place, deltaY: 30 * steps });
    Object.defineProperty(event, "timeStamp", { value: clock!.now() });
    if (!scroller.dispatchEvent(event)) return;
    // The browser goes from one whole week to the next.
    scroller.scrollTop += steps * (Number.parseFloat(scroller.style.gridAutoRows) || 40);
  };
  const open = () => {
    const shows = (selector: string) =>
      [...scroller.closest(".k2-tcal-area")!.querySelectorAll<HTMLElement>(selector)].find((element) => {
        const { left, right, top, bottom, width } = element.getBoundingClientRect();
        return width > 0 && left < innerWidth && right > 0 && top > 0 && bottom < innerHeight && !element.closest("[aria-hidden]");
      })!;
    if (one.thing === "card") return shows("[data-entry]").click();
    if (one.thing === "list") return shows("[data-more]").click();
    const target = shows("[data-hour], [data-day], [data-entry]");
    const { left, top } = target.getBoundingClientRect();
    const event = { clientX: Math.max(left, 0) + 2, clientY: top + 2, button: 2, bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent("contextmenu", { ...event, pointerType: "mouse" }));
  };
  await rest();
  if (one.rolls === undefined) {
    if (one.goesOn) turn();
    open();
    const opened = isOpen();
    if (one.task) {
      for (const end = clock!.now() + one.after; clock!.now() < end; await frame(4)) clock!.hang(one.task);
    } else await frame(one.after);
    const before = place();
    turn();
    for (let frames = 0; frames < 6; frames++) await frame();
    return { opened, moved: place() !== before, stays: isOpen() };
  }
  const start = place();
  if (one.rolls === "arrow") document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[1]!.click();
  for (let frames = 0; frames < 200 && Math.abs(place() - start) < 3; frames++) {
    if (one.rolls === "wheel") turn();
    await frame();
  }
  open();
  const [opened, before] = [isOpen(), place()];
  // Nothing runs while it hangs. The fingers go on, and the browser joins their steps into one with the time of the last.
  clock!.hang(one.hang);
  if (one.late) await frame(0);
  if (one.rolls === "wheel") {
    turn(5);
    for (let steps = 0; steps < 3; steps++) {
      await frame();
      turn();
    }
  }
  await rest();
  return { opened, moved: place() !== before, stays: isOpen() };
};

const opened = ({ step, size }: View, run: (page: Page) => Promise<void>) =>
  pages.open(
    {
      views: "real",
      manual: true,
      step,
      date: DAY,
      menus: true,
      opens: true,
      omitted: Object.fromEntries(DAYS.map((day) => [day, 3])),
      events: [...shopEvents(), ...DAYS.flatMap(early)],
    },
    size,
    run,
  );

for (const [name, view] of Object.entries(VIEWS)) {
  test(`${name}: what opened while the picture rolls stays open when the browser hangs on the way`, async () => {
    const lane = async (thing: Thing) => {
      const seen: string[] = [];
      for (const [rolls, hang, late] of [
        ["arrow", 600, false],
        ["wheel", 200, true],
        ["wheel", 600, false],
        ["wheel", 600, true],
      ] as const) {
        // An arrow shows other days in the list, and nothing rolls.
        if (rolls === "arrow" && view.step === "list") continue;
        await opened(view, async (page) => {
          const now = await page.evaluate(played, { thing, scroller: view.scroller, rolls, hang, late });
          if (!now.opened || !now.moved || !now.stays) seen.push(`${thing}, ${rolls} ${hang} ${late}: ${JSON.stringify(now)}`);
        });
      }
      return seen;
    };
    expect((await Promise.all(view.things.map(lane))).flat()).toEqual([]);
  }, 30_000);

  test(`${name}: a new turn of the wheel closes what is open at once, and one that goes on does not`, async () => {
    const lane = async (thing: Thing) => {
      const seen: string[] = [];
      for (const [after, goesOn, stays] of [
        [300, false, false],
        [500, false, false],
        [100, true, true],
        [150, true, false],
      ] as const) {
        await opened(view, async (page) => {
          const now = await page.evaluate(played, { thing, scroller: view.scroller, after, goesOn });
          if (!now.opened || !now.moved || now.stays !== stays) seen.push(`${thing}, ${after} ${goesOn}: ${JSON.stringify(now)}`);
        });
      }
      return seen;
    };
    expect((await Promise.all(view.things.map(lane))).flat()).toEqual([]);
  }, 30_000);
}

// Every view hears of the wheel in the same place, so two of them stand for all.
for (const name of ["month", "week"]) {
  test(`${name}: a new turn of the wheel closes what is open, also when the page is busy with one task after the other`, async () => {
    const view = VIEWS[name]!;
    const lane = async (thing: Thing) => {
      let state = "";
      await opened(view, async (page) => {
        const now = await page.evaluate(played, { thing, scroller: view.scroller, after: 400, goesOn: true, task: 45 });
        state = `${thing}: ${now.opened ? "opened" : "never opened"}, ${now.moved ? "moved" : "stands"}, ${now.stays ? "stays" : "closed"}`;
      });
      return state;
    };
    expect(await Promise.all(view.things.map(lane))).toEqual(view.things.map((thing) => `${thing}: opened, moved, closed`));
  }, 30_000);
}

/** A roll of the browser itself. It opens a card in the middle of it and is busy right after that for `hang` ms. */
for (const [name, { step, scroller, size }] of Object.entries(VIEWS).filter(([name]) => !name.startsWith("year"))) {
  test.skipIf(browserName === "webkit")(
    `${name}: a card stays open when the page is busy while the browser rolls it with a real wheel`,
    async () => {
      const lane = async (hang: number) => {
        let found = "";
        await pages.open({ views: "real", step, date: DAY, opens: true, events: DAYS.flatMap(early) }, size, async (page) => {
          const seen = page.evaluate(
            ({ scroller, hang }) =>
              new Promise<{ gap: number; opened: boolean; stays: boolean }>((done) => {
                const element = document.querySelector<HTMLElement>(scroller)!;
                const isOpen = () => document.querySelector(".k2-tcal-window") !== null;
                const start = element.scrollTop;
                let [last, gap, opened, steps] = [0, 0, false, 0];
                addEventListener(
                  "wheel",
                  ({ timeStamp }) => {
                    if (opened) gap = Math.max(gap, timeStamp - last);
                    last = timeStamp;
                    if (opened || ++steps < 8 || Math.abs(element.scrollTop - start) < 3) return;
                    const { top } = element.getBoundingClientRect();
                    const shows = [...document.querySelectorAll<HTMLElement>(".k2-tcal-area [data-entry]")].find((entry) => {
                      const box = entry.getBoundingClientRect();
                      return box.width > 0 && box.top > top + 40 && box.bottom < innerHeight && !entry.closest("[aria-hidden]");
                    })!;
                    shows.click();
                    opened = isOpen();
                    const began = performance.now();
                    while (performance.now() - began < hang);
                    setTimeout(() => done({ gap, opened, stays: isOpen() }), 400);
                  },
                  { capture: true, passive: true },
                );
              }),
            { scroller, hang },
          );
          const cdp = await page.context().newCDPSession(page);
          const box = (await page.locator(scroller).boundingBox())!;
          const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          await cdp.send("Input.synthesizeScrollGesture", { x, y, yDistance: -900, speed: 700, gestureSourceType: "mouse" });
          const { gap, ...now } = await seen;
          // Without a gap as long as the hang, the browser has not joined the steps, and this proves nothing.
          if (!now.opened || !now.stays || gap < hang * 0.8) found = `${hang}: ${JSON.stringify({ ...now, gap })}`;
        });
        return found;
      };
      expect(await Promise.all([200, 600].map(lane))).toEqual(["", ""]);
    },
    30_000,
  );
}
