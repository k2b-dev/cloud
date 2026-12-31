import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";

/**
 * "Today" and zooming shortly after one another. Whatever comes first counts as done before the other begins, so the
 * picture ends where it does when someone waits in between. The test's own clock says when the second one comes.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const TODAY = "2027-03-10";
/** Every step with a day before today and one after it, near enough that "Today" glides. */
const STARTS = [
  ["day", ["2027-03-09", "2027-03-12"]],
  ["week", ["2027-03-03", "2027-03-17"]],
  ["2weeks", ["2027-02-10", "2027-04-14"]],
  ["3weeks", ["2027-02-10", "2027-04-14"]],
  ["4weeks", ["2027-02-10", "2027-04-14"]],
  ["month", ["2027-02-10", "2027-04-14"]],
] as const;
/** Years away, where "Today" jumps and does not glide. */
const FAR = ["2024-08-14", "2029-08-08"] as const;
/** How far the glide to today is when the zoom begins. */
const SHARES = [0, 0.25, 0.5, 0.75, 0.95];
/** How much of the time after which a gesture comes to rest has passed when the jump comes. The last one is just before. */
const WAITS = [0, 0.25, 0.5, 0.75, 0.99];
const GESTURES = ["pinch in", "pinch out", "notch in", "notch out"] as const;
const CHANGES = [...GESTURES, "+", "-", "slider"] as const;
const JUMPS = ["today", "h", "next", "previous", "outside"] as const;

type Change = (typeof CHANGES)[number];
type Jump = (typeof JUMPS)[number];
/** One case: `at` is a share of the glide or of the wait, and without it the first one comes to rest before the second begins. */
type Case = { step: (typeof STARTS)[number][0]; date: string; change: Change; jump: Jump; first: "jump" | "zoom"; at?: number };

/** Runs one case in the page and says what stands there in the end. */
const played = async ({ step, date, change, jump, first, at, today }: Case & { today: string }) => {
  const { calendar, clock, setPlace } = window.calendarPage;
  const cal = calendar!;
  const frame = () => new Promise(requestAnimationFrame);
  const all = <T extends HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
  const scroller = () => document.querySelector<HTMLElement>(".k2-tcal-band, .k2-tcal-hours-scroll")!;
  const stand = () => {
    const box = scroller().getBoundingClientRect();
    const shown = all(".k2-tcal-week, .k2-tcal-hour-page[data-front]").filter((part) => {
      const { top, bottom } = part.getBoundingClientRect();
      return bottom > box.top + 1 && top < box.bottom - 1;
    });
    const days = shown.flatMap((part) => [...part.querySelectorAll<HTMLElement>("[data-day]")].map(({ dataset }) => dataset.day!));
    const lead = shown[0]?.getBoundingClientRect();
    const net = document.querySelector(".k2-tcal-net")?.getBoundingClientRect().height ?? 0;
    return {
      step: cal.step(),
      from: cal.from(),
      day: days[0],
      today: days.includes(today),
      // `+ 0`: a hair above or left of its place rounds to -0, which is not equal to 0.
      left: lead && Math.round(lead.left - box.left) + 0,
      // The hours name their time, the weeks how far the first one is from the upper edge.
      top: net ? Math.round((scroller().scrollTop / net) * 1440) : lead && Math.round(lead.top - box.top) + 0,
      hour: Math.round(net / 24),
    };
  };
  /**
   * Lets the time run until nothing has changed for four frames and a second, and the new picture has come in. Its
   * entrance runs in the browser's own time: what it scales can read the same for four frames, and WebKit can give two
   * rectangles of one reading two different times of it.
   */
  const rest = async () => {
    let last = "";
    for (let [same, frames] = [0, 0]; same < 4; frames++) {
      if (frames > 400) throw new Error(`never rested: ${last}`);
      clock!.run(250);
      await frame();
      const now = JSON.stringify([
        stand(),
        scroller().scrollTop,
        scroller().dataset.free,
        all(".k2-tcal-band, .k2-tcal-hours-scroll").length,
      ]);
      same = now === last && !document.querySelector(".k2-tcal-area")!.getAnimations().length ? same + 1 : 0;
      last = now;
    }
  };
  const pointer = () => {
    const { left, top, width, height } = scroller().getBoundingClientRect();
    // Over today where "Today" has put it: a Wednesday, in the second row of the month or the first of some weeks.
    const row = all(".k2-tcal-week")[0]?.getBoundingClientRect().height ?? height;
    return { clientX: left + width * 0.4, clientY: top + row * (cal.step() === "month" ? 1.5 : 0.5) };
  };
  const press = (key: string) => {
    const place = pointer();
    const target = document.elementFromPoint(place.clientX, place.clientY)!;
    target.dispatchEvent(new PointerEvent("pointermove", { ...place, pointerType: "mouse", bubbles: true }));
    const focus = document.querySelector<HTMLElement>(".k2-tcal-area [tabindex='0']")!;
    focus.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  const wheel = (deltaY: number) => {
    const place = pointer();
    const event = new WheelEvent("wheel", { ...place, deltaY, ctrlKey: true, bubbles: true, cancelable: true });
    document.elementFromPoint(place.clientX, place.clientY)!.dispatchEvent(event);
  };
  const zoom = () => {
    if (change === "+" || change === "-") return press(change);
    if (change === "slider") {
      const offered = cal.offered();
      const now = offered.findIndex((other) => other === cal.step());
      return document.querySelector<HTMLElement>(`.k2-tcal-step[data-step="${offered[now ? now - 1 : 1]}"]`)!.click();
    }
    const by = change.endsWith("in") ? -1 : 1;
    if (change.startsWith("notch")) return wheel(120 * by);
    // A frame between the steps, and none after the last one: what still waits for it must count as well.
    for (let turn = 0; turn < 5; turn++) {
      if (turn) clock!.run(16);
      wheel(4 * by);
    }
  };
  const go = () => {
    if (jump === "today") return document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
    if (jump === "h") return press("h");
    if (jump === "outside") return setPlace({ step: "3weeks", date: today });
    all(".k2-tcal-arrow")[jump === "next" ? 1 : 0]!.click();
  };

  // Two places, because the calendar only goes to one that differs from the last one it was given.
  setPlace({ step: "week", date: "2026-06-10" });
  await frame();
  setPlace({ step, date, hourHeight: 60, minute: 300 });
  // Both stand at once, so nothing is on its way here.
  await frame();
  clock!.run(1000);
  await frame();
  if (first === "zoom") {
    zoom();
    if (at === undefined) await rest();
    else clock!.run((change.startsWith("notch") ? 320 : 170) * at);
    go();
  } else {
    const [from, before] = [cal.from(), scroller().scrollTop];
    const row = all(".k2-tcal-week")[0]?.getBoundingClientRect().height;
    go();
    if (at === undefined) await rest();
    else if (row === undefined) clock!.run(200 * at);
    else {
      // The browser glides in its own time. A machine that is too slow to catch it on its way finds it at the end.
      const way = ((cal.from() - from) / 7) * row;
      for (let frames = 0; frames < 120 && Math.abs(scroller().scrollTop - before) < Math.abs(way) * at; frames++) {
        clock!.run(16);
        await frame();
      }
    }
    zoom();
  }
  await rest();
  return stand();
};

/** Plays every case and the same one with a rest in between, and names those that end somewhere else. */
const wrongOf = async (cases: Case[]): Promise<string[]> => {
  const wrong: string[] = [];
  await pages.open(
    { views: "real", manual: true, step: "week", date: "2026-06-10", events: shopEvents(), steps: STARTS.map(([step]) => step) },
    { width: 1126, height: 820 },
    async (page) => {
      const waited = new Map<string, Awaited<ReturnType<typeof played>>>();
      for (const one of cases) {
        const { at, ...whole } = one;
        const name = Object.values(whole).join(" ");
        const right = waited.get(name) ?? (await page.evaluate(played, { ...whole, today: TODAY }));
        waited.set(name, right);
        // What it is compared with must itself show today, or the comparison proves nothing.
        if (one.jump !== "next" && one.jump !== "previous" && !right.today) wrong.push(`${name}, waited: ${JSON.stringify(right)}`);
        const seen = await page.evaluate(played, { ...one, today: TODAY });
        if (!Bun.deepEquals(seen, right)) wrong.push(`${name} at ${at}: ${JSON.stringify(seen)} instead of ${JSON.stringify(right)}`);
      }
    },
  );
  return wrong;
};

for (const [step, dates] of STARTS) {
  test(`${step}: zooming on the way to today begins where "Today" leads`, async () => {
    const cases = dates.flatMap((date, side) =>
      SHARES.map((at, index): Case => {
        const change = CHANGES[(index + side * SHARES.length) % CHANGES.length]!;
        return { step, date, change, jump: index % 2 ? "h" : "today", first: "jump", at };
      }),
    );
    expect(await wrongOf(cases)).toEqual([]);
  }, 60_000);

  test(`${step}: a jump out of an open zoom gesture goes on from what the zoom leads to`, async () => {
    const cases = dates.flatMap((date, side) =>
      WAITS.map((at, index): Case => ({ step, date, change: GESTURES[(index + side) % 4]!, jump: "today", first: "zoom", at })),
    );
    // The other ways to jump need no second side.
    for (const [index, at] of WAITS.entries()) {
      cases.push({ step, date: dates[index % 2]!, change: GESTURES[(index + 2) % 4]!, jump: JUMPS[1 + (index % 4)]!, first: "zoom", at });
    }
    expect(await wrongOf(cases)).toEqual([]);
  }, 60_000);

  test(`${step}: years away from today, a jump out of an open zoom gesture goes on from what the zoom leads to`, async () => {
    const cases = (["today", "next", "previous"] as const).flatMap((jump, turn) =>
      GESTURES.map((change, index): Case => {
        const at = WAITS[(index + 2 * turn) % WAITS.length]!;
        return { step, date: FAR[(index + turn) % 2]!, change, jump, first: "zoom", at };
      }),
    );
    expect(await wrongOf(cases)).toEqual([]);
  }, 60_000);

  test(`${step}: a zoom right after "Today" from years away begins today`, async () => {
    const cases = CHANGES.map((change, index): Case => ({ step, date: FAR[index % 2]!, change, jump: "today", first: "jump", at: 0 }));
    expect(await wrongOf(cases)).toEqual([]);
  }, 60_000);
}

test("the end is read once the new picture has come in, however long that takes", async () => {
  await pages.open(
    { views: "real", manual: true, step: "week", date: "2026-06-10", events: shopEvents(), steps: STARTS.map(([step]) => step) },
    { width: 1126, height: 820 },
    async (page) => {
      const one = { step: "2weeks", date: "2027-02-10", change: "notch in", jump: "today", first: "jump", today: TODAY } as const;
      const right = await page.evaluate(played, one);
      // Ten times as long, so that the entrance surely still runs when nothing else moves any more.
      await page.evaluate(() => {
        const { animate } = Element.prototype;
        Element.prototype.animate = function (...args) {
          const animation = animate.apply(this, args);
          animation.playbackRate = 0.1;
          return animation;
        };
      });
      expect(await page.evaluate(played, { ...one, at: 0.5 })).toEqual(right);
    },
  );
}, 60_000);
