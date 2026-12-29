import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, settled } from "../../../test/browser";
import { besideCalendar, cardOutside } from "../../../test/time-calendar-beside";
import { type At, atRest, leftovers, nextFrames, soon } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages, fingers } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { DAY_MINUTES, dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarEvent, TimeCalendarStep } from "./types";

/**
 * Events moved again and again with real input: from the picture, out of the list of a day and from outside, at changing
 * places and speeds, always the same for the same seed. The test keeps its own books: what lies below the pointer when it
 * presses and when it lets go says where the event has to stand. After every drop all events are compared with them.
 */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

/** From when to when on the clock of the shop, in minutes since 1970. `listed`: only the list of its day has it. `held`: the calendar shows it nevertheless, because it was moved. */
type Known = { from: number; to: number; allDay: boolean; listed?: boolean; held?: boolean };
type Books = Map<string, Known>;
/** What lay below the pointer: the entry, the day, and in the hours the minute of that day. */
type Below = { entry?: string; day?: string; minute?: number };
type Where = { step: TimeCalendarStep; width: number; height: number; finger?: boolean };

// No clock changes in these weeks, so that a day always has the same hours.
const MONDAY = dayOfKey("2027-05-10");
const CARD = { x: 60, y: 14 };
const CARD_MINUTES = 45;
const lehmer = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
};
const two = (value: number) => String(value).padStart(2, "0");
const wall = (minutes: number, allDay: boolean) => {
  const [key, rest] = [keyOfDay(Math.floor(minutes / DAY_MINUTES)), minutes % DAY_MINUTES];
  return allDay ? key : `${key}T${two(Math.floor(rest / 60))}:${two(rest % 60)}`;
};
const eventOf = (id: string, { from, to, allDay }: Known): TimeCalendarEvent => ({
  id,
  title: id,
  start: wall(from, allDay),
  end: wall(to, allDay),
  tone: allDay ? "amber" : "blue",
});
const linesOf = (books: Iterable<[string, Known]>) =>
  Object.fromEntries([...books].map(([id, { from, to, allDay }]) => [id, `${wall(from, false)} ${to - from} ${allDay}`]));
const daysOf = ({ from, to }: Known): string[] => {
  const [first, last] = [Math.floor(from / DAY_MINUTES), Math.floor((to - 1) / DAY_MINUTES)];
  return Array.from({ length: last - first + 1 }, (_, at) => keyOfDay(first + at));
};

const booksFor = (next: (below: number) => number): Books => {
  const books: Books = new Map();
  for (let at = 0; at < 26; at++) {
    const day = (MONDAY - 7 + next(28)) * DAY_MINUTES;
    if (at % 4 === 0) {
      books.set(`Woche ${at}`, { from: day, to: day + (1 + next(4)) * DAY_MINUTES, allDay: true });
      continue;
    }
    const from = day + 480 + 15 * next(28);
    books.set(`Termin ${at}`, { from, to: from + 15 * (2 + next(6)), allDay: false });
  }
  for (let at = 0; at < 14; at++) {
    const from = (MONDAY + (at < 7 ? at : next(14))) * DAY_MINUTES + 480 + 15 * next(28);
    books.set(`Liste ${at}`, { from, to: from + 45, allDay: false, listed: true });
  }
  return books;
};
const omittedIn = (books: Books) => {
  const counts: Record<string, number> = {};
  for (const known of books.values()) if (known.listed) for (const day of daysOf(known)) counts[day] = (counts[day] ?? 0) + 1;
  return counts;
};

/** Notes what lies below every press and every letting go, before the calendar hears of it. */
const watchPointer = (page: Page) =>
  page.evaluate(() => {
    const below = ({ clientX: x, clientY: y }: PointerEvent): Below => {
      const isIn = (cell: Element, across = false) => {
        const { left, right, top, bottom } = cell.getBoundingClientRect();
        return x >= left && x < right && (across || (y >= top && y < bottom));
      };
      const target = document.elementsFromPoint(x, y).find((one) => !one.closest(".k2-tcal-ghost"));
      const entry = target?.closest<HTMLElement>("[data-entry]")?.dataset.entry;
      const column = [...document.querySelectorAll<HTMLElement>("[data-front] > .k2-tcal-hour-day")].find((one) => isIn(one, true));
      if (column) {
        const { top, height } = column.getBoundingClientRect();
        const isWhole = y < document.querySelector(".k2-tcal-heads[data-front]")!.getBoundingClientRect().bottom;
        return { entry, day: column.dataset.day, ...(!isWhole && { minute: ((y - top) * 1440) / height }) };
      }
      const band = document.querySelector(".k2-tcal-band");
      if (!band || !isIn(band)) return { entry };
      const cell = [...band.querySelectorAll<HTMLElement>(".k2-tcal-week [data-day]")].find((one) => isIn(one));
      return { entry, day: cell?.dataset.day };
    };
    window.addEventListener("pointerdown", (event) => Reflect.set(window, "seriesDown", below(event)), true);
    window.addEventListener("pointerup", (event) => Reflect.set(window, "seriesUp", below(event)), true);
  });
const seen = (page: Page, which: "seriesDown" | "seriesUp"): Promise<Below> => page.evaluate((which) => Reflect.get(window, which), which);

/** All events the calendar shows, as it counts them. */
const shown = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => {
    const { calendar } = window.calendarPage;
    const index = calendar!.index();
    const ids = new Set([...calendar!.props.events.map(({ id }) => id), ...calendar!.changed().keys()]);
    return Object.fromEntries(
      [...ids].flatMap((id) => {
        const entry = index.get(id);
        if (!entry) return [];
        const from = new Date(entry.from * 60_000).toISOString().slice(0, 16);
        return [[id, `${from} ${entry.to - entry.from} ${entry.allDay}`]];
      }),
    );
  });

/** Every day of the picture on which an event stands wrongly, twice, or not at all without a "+n more". */
const faultsIn = (page: Page, days: Record<string, string[]>, starts: Record<string, number>): Promise<string[]> =>
  page.evaluate(
    ({ days, starts }) => {
      const faults: string[] = [];
      const isShown = (one: Element) => one.closest("[aria-hidden='true']") === null && one.getBoundingClientRect().height > 0;
      const hours = [...document.querySelectorAll<HTMLElement>("[data-front] > .k2-tcal-hour-day")];
      const chosen = document.querySelector<HTMLElement>(".k2-tcal-chosen");
      const phoneDay = document.querySelector<HTMLElement>(".k2-tcal-band [data-day][aria-selected='true']")?.dataset.day;
      const cells = hours.length
        ? [...document.querySelectorAll<HTMLElement>("[data-front] .k2-tcal-whole-day")]
        : [...document.querySelectorAll<HTMLElement>(".k2-tcal-band .k2-tcal-week [data-day]")].filter(isShown);
      const scope = chosen ?? document.querySelector(".k2-tcal-area")!;
      const found = new Map<string, string[]>();
      for (const piece of scope.querySelectorAll<HTMLElement>("[data-entry]")) {
        if (!isShown(piece)) continue;
        const id = piece.dataset.entry!;
        const box = piece.getBoundingClientRect();
        const middle = box.top + box.height / 2;
        let on: string[];
        const column = piece.closest<HTMLElement>(".k2-tcal-hour-day");
        if (chosen) on = [phoneDay!];
        else if (column) {
          on = [column.dataset.day!];
          const { top, height } = column.getBoundingClientRect();
          const minute = ((box.top - top) * 1440) / height;
          if (Math.abs(minute - starts[id]!) > 4) faults.push(`${id} stands at minute ${Math.round(minute)}`);
        } else {
          on = cells
            .filter((cell) => {
              const { left, right, top, bottom } = cell.getBoundingClientRect();
              const center = (left + right) / 2;
              return center > box.left && center < box.right && middle > top && middle < bottom;
            })
            .map((cell) => cell.dataset.day!);
        }
        found.set(id, [...(found.get(id) ?? []), ...on]);
      }
      const picture = new Set(chosen ? [phoneDay!] : cells.map((cell) => cell.dataset.day!));
      const more = new Set([...scope.querySelectorAll<HTMLElement>("[data-more]")].filter(isShown).map((one) => one.dataset.more!));
      for (const [id, on] of found) {
        if (new Set(on).size < on.length) faults.push(`${id} stands twice on ${on}`);
        for (const day of on) if (!days[id]?.includes(day)) faults.push(`${id} stands on ${day}`);
      }
      for (const [id, on] of Object.entries(days)) {
        for (const day of on) {
          if (picture.has(day) && !more.has(day) && !found.get(id)?.includes(day)) faults.push(`${id} is missing on ${day}`);
        }
      }
      return faults;
    },
    { days, starts },
  );

const play = async (seed: number, drops: number, { step, width, height, finger = false }: Where) => {
  const next = lehmer(seed);
  const books = booksFor(next);
  const phone = width < 600;
  const given = () => [...books].filter(([, known]) => !known.listed);
  const scene: CalendarScene = {
    views: "real",
    step,
    date: keyOfDay(MONDAY),
    events: given().map(([id, known]) => eventOf(id, known)),
    omitted: omittedIn(books),
    edits: "wait",
  };
  await pages.open(scene, { width, height, touch: finger }, async (page) => {
    // What is dragged in from outside lies beside the calendar.
    await besideCalendar(page, phone ? { top: 30 } : { left: 120 });
    await cardOutside(page, CARD, CARD_MINUTES);
    await watchPointer(page);
    await atRest(page);
    const touch = finger ? await fingers(page) : undefined;
    const last: string[] = [];
    const tally = { picture: 0, list: 0, outside: 0, refused: 0, Escape: 0 };
    let [done, returns, added] = [0, 1, 0];
    const name = () => ({ seed, done, last: last.slice(-3) });

    /** The entries in sight that a hand can take, not at an edge that changes their length. */
    const takeable = (): Promise<{ id: string; at: At }[]> =>
      // settled: a hand takes what lies below it at this moment, also while the picture still moves
      page.locator(phone ? ".k2-tcal-chosen [data-entry]" : ".k2-tcal-area [data-entry]").evaluateAll((links) =>
        links.flatMap((link) => {
          const { left, top, width, height } = link.getBoundingClientRect();
          const at = { x: left + Math.min(width / 2, 40), y: top + height * 0.45 };
          const id = (link as HTMLElement).dataset.entry!;
          return link.contains(document.elementFromPoint(at.x, at.y)) ? [{ id, at }] : [];
        }),
      );
    /** Places to put something down: a day of the band, or a quarter of an hour that lies in the picture. */
    const places = (): Promise<
      { day: string; box: { x: number; y: number; width: number; height: number }; from?: number; to?: number }[]
    > =>
      // settled: a hand goes to what it sees at this moment, also while the picture still moves
      page.evaluate(() => {
        const area = document.querySelector(".k2-tcal-area")!.getBoundingClientRect();
        const columns = [...document.querySelectorAll<HTMLElement>("[data-front] > .k2-tcal-hour-day")];
        const head = document.querySelector(".k2-tcal-heads[data-front]")?.getBoundingClientRect().bottom ?? 0;
        const boxOf = (one: Element) => {
          const { left, top, width, height } = one.getBoundingClientRect();
          return { x: left, y: top, width, height };
        };
        if (columns.length)
          return columns.map((column) => {
            const box = boxOf(column);
            const minuteAt = (y: number) => ((y - box.y) * 1440) / box.height;
            return { day: column.dataset.day!, box, from: minuteAt(head + 30), to: minuteAt(area.bottom - 60) };
          });
        const band = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".k2-tcal-band .k2-tcal-week [data-day]")].flatMap((cell) => {
          const box = boxOf(cell);
          return box.y > band.top - 2 && box.y + box.height < band.bottom + 2 ? [{ day: cell.dataset.day!, box }] : [];
        });
      });
    /** `below`: how many minutes after its beginning something is held in the hours. */
    const goal = async (below: number): Promise<At> => {
      const all = await places();
      const { box, from, to } = all[next(all.length)]!;
      const x = box.x + box.width * (0.1 + next(80) / 100);
      if (from === undefined || to === undefined) return { x, y: box.y + box.height * (0.1 + next(80) / 100) };
      // Near a quarter of an hour, but never in the middle between two, where a tenth of a pixel decides.
      const quarter = Math.ceil(from / 15) + next(Math.floor((to - from) / 15));
      const minute = quarter * 15 + (below % 15) + (next(9) - 4);
      return { x, y: box.y + (minute * box.height) / 1440 };
    };
    const pause = async () => {
      if (next(3) === 0) await page.waitForTimeout(next(180));
    };
    /** Goes to the edge of the calendar, or beside it, stays there for a while and comes back. */
    const detour = async () => {
      // settled: only what is in the calendar moves, and never its own box
      const area = (await page.locator(".k2-tcal-area").boundingBox())!;
      const [x, y] = [area.x + 10 + next(Math.floor(area.width) - 20), area.y + area.height - 4];
      const [middle, upper] = [area.y + area.height / 2, phone ? area.y + 60 : area.y + 6];
      const ways: At[] = phone
        ? [
            { x, y: upper },
            { x, y },
            { x, y: 12 },
          ]
        : [
            { x, y: upper },
            { x, y },
            { x: area.x + area.width - 4, y: middle },
            { x: 40, y: middle },
          ];
      const way = ways[next(ways.length)]!;
      await page.mouse.move(way.x, way.y, { steps: 4 });
      await page.waitForTimeout(300 + next(700));
      return way;
    };
    /** Presses, goes there and lets go. Answers with what lay below the pointer at both ends. */
    const carry = async (from: At, below: () => Promise<number>, how: "drop" | "Escape", far: boolean) => {
      if (touch) {
        const to = await goal(0);
        // It holds still first, because a finger that moves on at once rolls the picture.
        await touch((share) => {
          const part = Math.min(1, Math.max(0, (share - 0.6) / 0.35));
          return [{ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }];
        }, 950);
        return { down: await seen(page, "seriesDown"), up: await seen(page, "seriesUp") };
      }
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      const down = await seen(page, "seriesDown");
      const offset = await below();
      if (far) {
        await detour();
        // Back in the middle the picture comes to rest, and then the hand finds its place.
        // settled: only what is in the calendar moves, and never its own box
        const band = (await page.locator(phone ? ".k2-tcal-band" : ".k2-tcal-area").boundingBox())!;
        await page.mouse.move(band.x + band.width / 2, band.y + band.height / 2, { steps: 3 });
        await atRest(page);
      }
      const to = await goal(offset);
      const steps = [1, 2, 6, 25][next(4)]!;
      await page.mouse.move(to.x, to.y, { steps });
      await pause();
      if (how === "Escape") await page.keyboard.press("Escape");
      await page.mouse.up();
      return { down, up: await seen(page, "seriesUp") };
    };
    /** Opens the list of a day whose event only that list has, and finds its row. */
    const openList = async (): Promise<{ id: string; day: string; at: At } | undefined> => {
      const inSight = new Set((await places()).map(({ day }) => day));
      const waiting = [...books].filter(([, known]) => known.listed && !known.held && inSight.has(daysOf(known)[0]!));
      const one = waiting[next(waiting.length || 1)];
      if (!one) return undefined;
      const [id, known] = one;
      const day = daysOf(known)[0]!;
      await page.keyboard.press("Escape");
      if (phone) {
        // The message about the last drop lies where the list opens, so it is closed first.
        // settled: it closes by itself at any time, also between looking and clicking
        await page.locator(".k2-toast button[aria-label]").evaluateAll((all) => all.forEach((close) => (close as HTMLElement).click()));
        await page.locator(`.k2-tcal-band [data-day="${day}"]`).click();
      }
      const asked = await page.evaluate(() => window.calendarPage.days.length);
      const area = ".k2-tcal-area :is([data-front], .k2-tcal-week, .k2-tcal-chosen)";
      await page.locator(`${area} [data-more="${day}"]`).first().click();
      await page.waitForFunction((asked) => window.calendarPage.days.length > asked, asked);
      const all = [...books].filter(([, other]) => daysOf(other).includes(day)).map(([id, other]) => eventOf(id, other));
      await page.evaluate((all) => window.calendarPage.days.at(-1)!.answer(all), all);
      const row = page.locator(`.k2-tcal-window[data-kind='day'] [data-entry="${id}"]`);
      await row.waitFor();
      // The window still opens, and its rows grow with the answer.
      const place = () =>
        row.evaluate((one) => {
          const { left, top, height } = one.getBoundingClientRect();
          const at = { x: left + 40, y: top + height / 2 };
          return one.contains(document.elementFromPoint(at.x, at.y)) ? at : undefined;
        });
      await row.scrollIntoViewIfNeeded();
      await settled(page);
      const at = await place();
      expect({ ...name(), id, inReach: at !== undefined }).toEqual({ ...name(), id, inReach: true });
      return { id, day, at: at! };
    };
    /** The page gives its events anew, as after every change of its data. */
    const giveAll = (events: TimeCalendarEvent[], omitted: Record<string, number>) =>
      page.evaluate(
        ({ events, omitted }) => {
          window.calendarPage.setEvents(events);
          window.calendarPage.setOmitted(omitted);
        },
        { events, omitted },
      );
    const giveBooks = () =>
      giveAll(
        given().map(([id, known]) => eventOf(id, known)),
        omittedIn(books),
      );

    /** Everything stands where the books say, in the state and in the picture. */
    const compare = async (when: string) => {
      const visible = [...books].filter(([, known]) => !known.listed || known.held);
      const lines = linesOf(visible);
      expect({ ...name(), when, events: await soon(() => shown(page), lines) }).toEqual({ ...name(), when, events: lines });
      const days = Object.fromEntries(visible.map(([id, known]) => [id, daysOf(known)]));
      const starts = Object.fromEntries(visible.map(([id, { from }]) => [id, from % DAY_MINUTES]));
      expect({ ...name(), when, faults: await soon(() => faultsIn(page, days, starts), []) }).toEqual({ ...name(), when, faults: [] });
      expect({ ...name(), when, left: await soon(() => leftovers(page), []) }).toEqual({ ...name(), when, left: [] });
    };
    /** Where it has to stand, from what lay below the pointer. */
    const landed = ({ from, to, allDay }: Known, taken: Below, dropped: Below, byDays: boolean): Known => {
      const length = to - from;
      if (byDays || taken.minute === undefined || dropped.minute === undefined) {
        // Taken while it still glides it can lie on another day for a moment, and is held at its own nearest one.
        const own = Math.max(Math.floor(from / DAY_MINUTES), Math.min(dayOfKey(taken.day!), Math.floor((to - 1) / DAY_MINUTES)));
        const by = (dayOfKey(dropped.day!) - own) * DAY_MINUTES;
        return { from: from + by, to: to + by, allDay };
      }
      const held = dayOfKey(taken.day!) * DAY_MINUTES + taken.minute - from;
      const at = Math.round((dropped.minute - held) / 15) * 15;
      const start = dayOfKey(dropped.day!) * DAY_MINUTES + Math.max(0, Math.min(at, DAY_MINUTES - length));
      return { from: start, to: start + length, allDay };
    };

    for (let tries = 0; done < drops; tries++) {
      expect({ ...name(), enough: tries < drops * 3 }).toEqual({ ...name(), enough: true });
      const kind = (["picture", "picture", "list", "outside"] as const)[next(4)]!;
      const far = !finger && next(6) === 0;
      const how = !finger && next(8) === 0 ? "Escape" : "drop";
      const told = await page.evaluate(() => ({ changes: window.calendarPage.changes.length, heard: window.calendarPage.heard.length }));
      last.push([kind, how, ...(far ? ["far"] : [])].join(" "));
      if (kind === "outside") {
        const { up } = await carry(CARD, async () => 0, how, far);
        await nextFrames(page);
        const heard = await page.evaluate((from) => window.calendarPage.heard.slice(from), told.heard);
        if (how === "Escape") {
          expect({ ...name(), heard }).toEqual({ ...name(), heard: [] });
          tally.Escape++;
        } else {
          const day = dayOfKey(up.day!) * DAY_MINUTES;
          const start = day + Math.max(0, Math.min(Math.round((up.minute ?? 0) / 15) * 15, DAY_MINUTES - CARD_MINUTES));
          const landedAt: Known =
            up.minute === undefined
              ? { from: day, to: day + DAY_MINUTES, allDay: true }
              : { from: start, to: start + CARD_MINUTES, allDay: false };
          // The page hears it on the clock of UTC, two hours behind the shop.
          const [from, to] = [landedAt.from, landedAt.to].map((minutes) => wall(minutes - 120, false));
          const expected = [["outside", from, to, ...(landedAt.allDay ? ["all day"] : [])].join(" ")];
          expect({ ...name(), up, heard }).toEqual({ ...name(), up, heard: expected });
          books.set(`Neu ${added++}`, landedAt);
          await giveBooks();
          tally.outside++;
          done++;
        }
        await compare("dropped from outside");
      } else {
        let taken: { id: string; day?: string; at: At } | undefined;
        if (kind === "list") taken = await openList();
        else {
          const all = await takeable();
          taken = all[next(all.length || 1)];
        }
        if (!taken) {
          // The picture went on to days without events, or the list has none left. Another day each time, because the
          // calendar stays where it is when the page gives the same place again.
          const date = phone ? keyOfDay(MONDAY + next(12)) : keyOfDay(MONDAY + (returns++ % 2));
          await page.evaluate((place) => window.calendarPage.setPlace(place), { step, date });
          await atRest(page);
          continue;
        }
        const chosen = phone
          ? await page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal-band [aria-selected='true']")?.dataset.day)
          : undefined;
        const below = async () => {
          const { entry, day, minute } = await seen(page, "seriesDown");
          const known = books.get(entry!);
          return known && minute !== undefined ? dayOfKey(day!) * DAY_MINUTES + minute - known.from : 0;
        };
        const { down, up } = await carry(taken.at, below, how, far);
        expect({ ...name(), taken: taken.id, down }).toEqual({ ...name(), taken: taken.id, down: { ...down, entry: taken.id } });
        await nextFrames(page);
        const was = books.get(taken.id)!;
        // Out of a list it is held at the day of that list, wherever the window stood.
        const day = taken.day ?? chosen;
        const then = landed(was, day === undefined ? down : { day }, up, day !== undefined || was.allDay);
        const isSame = then.from === was.from || how === "Escape";
        const changes = await page.evaluate(
          (from) => window.calendarPage.changes.slice(from).map(({ what, name, start }) => `${what} ${name} ${start.slice(0, 16)}`),
          told.changes,
        );
        const expected = isSame ? [] : [`move ${taken.id} ${wall(then.from - 120, false)}`];
        expect({ ...name(), down, up, changes }).toEqual({ ...name(), down, up, changes: expected });
        if (how === "Escape") tally.Escape++;
        if (isSame) {
          await page.keyboard.press("Escape");
          await compare("not moved");
          continue;
        }
        books.set(taken.id, { ...was, ...then, ...(was.listed && { held: true }) });
        // Sometimes it is compared before the application has answered, and sometimes only afterwards.
        if (next(2)) await compare("at once");
        const refuses = next(9) === 0;
        await page.evaluate((value) => window.calendarPage.changes.at(-1)!.answer(value), !refuses);
        if (refuses) {
          books.set(taken.id, was);
          tally.refused++;
        } else {
          tally[kind]++;
          done++;
          // The application gives what only the list had at once, or later with other news.
          for (const known of books.values()) if (known.held && next(2)) Object.assign(known, { listed: false, held: false });
          await giveBooks();
        }
        await compare(refuses ? "refused" : "saved");
      }
      if (phone) {
        // The list below the month says what stands on a day.
        const all = (await places()).map(({ day }) => day);
        await page.locator(`.k2-tcal-band [data-day="${all[next(all.length)]}"]`).click();
        await nextFrames(page);
        await compare("another day");
      }
      await pause();
    }
    expect(tally.picture).toBeGreaterThan(drops / 5);
    expect(tally.list).toBeGreaterThan(finger ? 0 : 3);
    expect(tally.outside).toBeGreaterThan(finger ? 0 : 3);
  });
};

for (const [seed, drops, where] of [
  [211, 60, { step: "month", width: 1126, height: 820 }],
  [223, 45, { step: "2weeks", width: 1126, height: 820 }],
  [227, 60, { step: "week", width: 1126, height: 820 }],
  [229, 50, { step: "month", width: 390, height: 780 }],
] as const) {
  test(
    `${drops} events moved in a row stand where they were dropped, and nothing else moves: ${where.step} ${where.width}`,
    () => play(seed, drops, where),
    120_000,
  );
}
test.skipIf(browserName === "webkit")(
  "events moved in a row with a held finger stand where they were dropped, and nothing else moves",
  async () => {
    await play(233, 15, { step: "month", width: 390, height: 780, finger: true });
    await play(239, 15, { step: "week", width: 700, height: 780, finger: true });
  },
  120_000,
);
