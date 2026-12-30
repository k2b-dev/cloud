import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import { changedElsewhere } from "./space-calendar.browser-server";
import { at, createStoredSpaces, DAYS, TOAST } from "./stored-space.test-fixture";

// The calendar of a Space in a real browser before the real API and its database: where an event was dropped is where the
// server has it, and what a deletion leaves is counted in the database. No event is lost, doubled or put anywhere else.
const suite = databaseSuite();
setDefaultTimeout(120_000);

type Shown = { title: string; day: number; hour: number };
const words = (events: Shown[]) => events.map(({ title, day, hour }) => `${title} ${DAYS[day]} ${hour}`).sort();
const stored = (events: Shown[]) => events.map(({ title, day, hour }) => `${title} ${at(day, hour)}`).sort();

/** Always the same row of numbers from 0 to 1. */
const numbers = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};
const gate = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { held: promise, release: resolve };
};

/** What the week shows, as "title day hour": every entry once for each place it stands at. */
const shownEvents = (tab: Page) =>
  tab.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-front] > .k2-tcal-hour-day[data-day]")]
      .flatMap((day) => {
        const { y, height } = day.getBoundingClientRect();
        return [...day.querySelectorAll<HTMLElement>("[data-entry]")].map((entry) => {
          const quarter = Math.round(((entry.getBoundingClientRect().y - y) / height) * 96);
          const title = entry.querySelector(".k2-tcal-title")?.textContent ?? entry.textContent;
          return `${title} ${day.dataset.day} ${quarter / 4}`;
        });
      })
      .sort(),
  );

/**
 * A place on the event where nothing lies above it and no edge is pulled, and the size of a day and an hour. As far from
 * the sides of the day as it goes: something held at the side of the calendar turns the page.
 */
const grip = async (tab: Page, { title, day, hour }: Shown) => {
  await settled(tab);
  const found = await tab.evaluate(
    ({ title, key, hour }) => {
      const column = document.querySelector<HTMLElement>(`[data-front] > .k2-tcal-hour-day[data-day="${key}"]`);
      if (!column) return undefined;
      const box = column.getBoundingClientRect();
      for (const entry of column.querySelectorAll<HTMLElement>("[data-entry]")) {
        const { x, y, width, height } = entry.getBoundingClientRect();
        if (entry.querySelector(".k2-tcal-title")?.textContent !== title) continue;
        if (Math.abs(((y - box.y) / box.height) * 24 - hour) > 0.1) continue;
        let best: { x: number; y: number; side: number } | undefined;
        for (let down = 8; down < height - 8; down += 6)
          for (let across = 3; across < width - 3; across += 6) {
            const at = { x: x + across, y: y + down };
            const under = document.elementFromPoint(at.x, at.y);
            const side = Math.min(at.x - box.x, box.right - at.x);
            if (under && !under.closest("[data-grip]") && under.closest("[data-entry]") === entry && side > (best?.side ?? 0))
              best = { ...at, side };
          }
        if (best) return { ...best, day: box.width, hour: box.height / 24, bottom: y + height };
      }
    },
    { title, key: DAYS[day]!, hour },
  );
  if (!found) throw new Error(`${title} is not free to take on ${DAYS[day]} at ${hour}: ${(await shownEvents(tab)).join(", ")}`);
  return found;
};
const drop = async (tab: Page, from: Shown, to: Omit<Shown, "title">) => {
  const { x, y, day, hour } = await grip(tab, from);
  await tab.mouse.move(x, y);
  await tab.mouse.down();
  await tab.mouse.move(x + (to.day - from.day) * day, y + (to.hour - from.hour) * hour, { steps: 5 });
  await tab.mouse.up();
  await settled(tab);
};
const answer = async (tab: Page, question: string, choice: RegExp) => {
  const dialog = tab.getByRole("dialog", { name: question });
  await dialog.getByRole("button", { name: choice }).click();
  await dialog.waitFor({ state: "hidden" });
  await settled(tab);
};
/** An event of a series. "This and future" cuts the series, and the later part goes on as one of its own. */
type InSeries = Shown & { part: number };
const movedInSeries = (events: InSeries[], index: number, by: number, choice: RegExp, days = 0) => {
  const { part } = events[index]!;
  const later = 1 + Math.max(...events.map((event) => event.part));
  for (const [other, event] of events.entries()) {
    if (event.part !== part) continue;
    if (other === index || choice === ALL || (choice === FOLLOWING && other > index)) {
      event.hour += by;
      event.day += days;
    }
    if (choice === FOLLOWING && other >= index) event.part = later;
  }
};
const MOVE = "Edit recurring event";
const DELETE = "Delete recurring event";
const ONE = /This occurrence/;
const FOLLOWING = /This and future/;
const ALL = /Entire series/;

/** Waits until the calendar shows exactly these events. */
const shows = async (tab: Page, events: Shown[]) => {
  const wanted = words(events);
  const deadline = Date.now() + 8000;
  let now = await shownEvents(tab);
  while (JSON.stringify(now) !== JSON.stringify(wanted) && Date.now() < deadline) {
    await Bun.sleep(50); // real clock: the page reads again in its own time
    now = await shownEvents(tab);
  }
  expect(now).toEqual(wanted);
};
/** Waits until every change has its answer and the calendar has read again. */
const saved = async (tab: Page, control: { busy: number }) => {
  for (let still = 0; still < 6; still++) {
    if (control.busy > 0 || (await tab.locator(".k2-tcal [data-carried]").count()) > 0) still = -1;
    await Bun.sleep(50); // real clock: the page sends the next request only after an answer
  }
  await settled(tab);
};
const reload = async (tab: Page) => {
  await tab.reload();
  await tab.waitForSelector('body[data-ready="true"]');
  await settled(tab);
};

suite("the calendar before the real server", () => {
  const spaces = createStoredSpaces();
  beforeAll(spaces.start, launchHookMs);
  afterAll(spaces.stop);
  afterEach(spaces.clear);

  test("55 moves in the week, also onto other events, twice before an answer, and of a series: each event stands where it was dropped", async () => {
    const space = await spaces.createSpace();
    const next = numbers(6940);
    const events: Shown[] = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"].map((title, index) => ({
      title,
      day: index % 7,
      hour: 9 + (index % 4) * 2,
    }));
    for (const [index, { title, day, hour }] of events.entries()) await space.add(title, at(day, hour), index % 3 ? 1 : 2);
    /** The events of the series, each with the date it has in it. */
    const standup: InSeries[] = [0, 1, 2, 3].map((day) => ({ title: "Standup", day, hour: 8, part: 0 }));
    await space.add("Standup", at(0, 8), 1, "FREQ=DAILY;COUNT=4");
    const everything = () => [...events, ...standup];
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      await shows(tab, everything());
      let moves = 0;
      const move = async (event: Shown, to: { day: number; hour: number }) => {
        await drop(tab, event, to);
        Object.assign(event, to);
        moves++;
        expect(await shownEvents(tab)).toEqual(words(everything()));
      };
      /** Too many events beside each other at one time become "+n", and then nobody can take hold of them. */
      const fits = (at: { day: number; hour: number }, all: Shown[]) =>
        all.filter((other) => other.day === at.day && Math.abs(other.hour - at.hour) < 2).length < 3;
      const elsewhere = (event: Shown) => {
        const others = everything().filter((other) => other !== event);
        for (;;) {
          const to = { day: Math.floor(next() * 7), hour: 8 + Math.floor(next() * 14) / 2 };
          if ((to.day !== event.day || to.hour !== event.hour) && fits(to, others)) return to;
        }
      };
      const moveInSeries = async (index: number, choice: RegExp) => {
        const event = standup[index]!;
        const by = [2, 1.5, 1, 0.5, -0.5, -1, -1.5].find((hours) => {
          const after = standup.map((one) => ({ ...one }));
          movedInSeries(after, index, hours, choice);
          return after.every((one) => one.hour >= 8 && fits(one, events));
        })!;
        await drop(tab, event, { day: event.day, hour: event.hour + by });
        await answer(tab, MOVE, choice);
        movedInSeries(standup, index, by, choice);
        moves++;
        await shows(tab, everything());
      };
      for (let round = 0; round < 40; round++) {
        const event = events[Math.floor(next() * events.length)]!;
        if (round % 4 === 1) {
          // Exactly onto another event
          const others = everything().filter((one) => one !== event);
          const other = others.find((one) => (one.day !== event.day || one.hour !== event.hour) && fits(one, others))!;
          await move(event, { day: other.day, hour: other.hour });
        } else if (round % 4 === 3) {
          // Twice before the server has the first one
          const first = gate();
          control.hold = first.held;
          await move(event, elsewhere(event));
          await move(event, elsewhere(event));
          first.release();
          control.hold = undefined;
        } else await move(event, elsewhere(event));
        if (round === 8) await moveInSeries(1, ONE);
        if (round === 16) await moveInSeries(2, FOLLOWING);
        if (round === 20) await moveInSeries(3, FOLLOWING);
        if (round === 24) await moveInSeries(0, ALL);
        if (round === 28) await moveInSeries(1, ONE);
        if (round % 5 === 0) await saved(tab, control);
      }
      expect(moves).toBe(55);
      await saved(tab, control);
      expect(await shownEvents(tab)).toEqual(words(everything()));
      expect(await space.events()).toEqual(stored(everything()));
      await reload(tab);
      expect(await shownEvents(tab)).toEqual(words(everything()));
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  /** A daily series from Monday to Friday, of which Tuesday and Thursday were changed on their own. */
  const prepared = async () => {
    const space = await spaces.createSpace();
    const id = await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=5");
    const person = await space.person();
    const seriesId = await space.publicId(id);
    const { tab, context, errors, control } = await person.open();
    const standup = [0, 1, 2, 3, 4].map((day) => ({ title: "Standup", day, hour: 9 }));
    await shows(tab, standup);
    for (const day of [1, 3]) {
      await drop(tab, standup[day]!, { day, hour: 12 });
      await answer(tab, MOVE, ONE);
      standup[day]!.hour = 12;
      await saved(tab, control);
    }
    expect(await space.rows()).toEqual(["Standup: changed", "Standup: changed", "Standup: series"]);
    control.writes.length = 0;
    return { space, seriesId, tab, context, errors, control, standup };
  };
  const remove = async (tab: Page, event: Shown, choice: RegExp) => {
    const { x, y } = await grip(tab, event);
    await tab.mouse.click(x, y, { button: "right" });
    await tab.getByRole("menuitem", { name: "Delete" }).click();
    await answer(tab, DELETE, choice);
  };
  const openDetails = async (tab: Page, event: Shown) => {
    const { x, y } = await grip(tab, event);
    await tab.mouse.click(x, y);
    await tab.locator('.k2-tcal-window[data-kind="card"]').getByRole("link", { name: "Open" }).click();
    await tab.waitForURL((url) => url.searchParams.has("item"));
    await tab.getByRole("button", { name: "More item actions" }).waitFor();
  };
  /** Undo has gone. */
  const gone = async (tab: Page, control: { busy: number }) => {
    await tab.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await saved(tab, control);
  };

  for (const { name, choice, day, left, rows } of [
    {
      name: "only this one, an event as the series has it",
      choice: ONE,
      day: 2,
      left: [0, 1, 3, 4],
      rows: ["changed", "changed", "series"],
    },
    { name: "only this one, an event changed on its own", choice: ONE, day: 1, left: [0, 2, 3, 4], rows: ["changed", "series"] },
    { name: "this and the following ones", choice: FOLLOWING, day: 2, left: [0, 1], rows: ["changed", "series"] },
    {
      name: "this and the following ones, from one changed on its own",
      choice: FOLLOWING,
      day: 3,
      left: [0, 1, 2],
      rows: ["changed", "series"],
    },
    { name: "the whole series", choice: ALL, day: 2, left: [], rows: [] },
    { name: "the whole series, from one changed on its own", choice: ALL, day: 1, left: [], rows: [] },
  ])
    test(`deleting ${name}: Undo brings it back, and without Undo the server has exactly what the calendar still shows`, async () => {
      const { space, tab, context, errors, control, standup } = await prepared();
      try {
        const rest = left.map((index) => standup[index]!);
        await remove(tab, standup[day]!, choice);
        expect(await shownEvents(tab)).toEqual(words(rest));
        await tab.locator(TOAST).getByRole("button", { name: "Undo" }).last().click();
        await shows(tab, standup);
        expect(control.writes).toEqual([]);
        expect(await space.events()).toEqual(stored(standup));
        await remove(tab, standup[day]!, choice);
        await gone(tab, control);
        expect(control.writes.length).toBe(1);
        expect(await shownEvents(tab)).toEqual(words(rest));
        expect(await space.events()).toEqual(stored(rest));
        expect(await space.rows()).toEqual(rows.map((kind) => `Standup: ${kind}`));
        await reload(tab);
        expect(await shownEvents(tab)).toEqual(words(rest));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  for (const { name, day, choice, left, rows } of [
    { name: "an event as the series has it", day: 2, choice: FOLLOWING, left: [0, 1], rows: ["changed", "series"] },
    { name: "an event changed on its own", day: 1, choice: ONE, left: [0, 2, 3, 4], rows: ["changed", "series"] },
    { name: "the whole series", day: 2, choice: ALL, left: [], rows: [] },
  ])
    test(`the details of ${name} ask the same, close, and leave the same on the server`, async () => {
      const { space, tab, context, errors, control, standup } = await prepared();
      try {
        const rest = left.map((index) => standup[index]!);
        await openDetails(tab, standup[day]!);
        await tab.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: /^Delete item/ }).click();
        await answer(tab, DELETE, choice);
        await tab.waitForURL((url) => !url.searchParams.has("item"));
        await saved(tab, control);
        await shows(tab, rest);
        expect(await space.events()).toEqual(stored(rest));
        expect(await space.rows()).toEqual(rows.map((kind) => `Standup: ${kind}`));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("details that are open close when the menu deletes their event, and stay open for another one", async () => {
    const { tab, context, errors, control, standup } = await prepared();
    try {
      await openDetails(tab, standup[2]!);
      await remove(tab, standup[0]!, ONE);
      expect(new URL(tab.url()).searchParams.has("item")).toBe(true);
      await remove(tab, standup[1]!, FOLLOWING);
      await tab.waitForURL((url) => !url.searchParams.has("item"));
      await gone(tab, control);
      await shows(tab, []);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("Cancel deletes nothing", async () => {
    const { space, tab, context, errors, control, standup } = await prepared();
    try {
      await remove(tab, standup[2]!, /Cancel/);
      expect(await shownEvents(tab)).toEqual(words(standup));
      expect(control.writes).toEqual([]);
      expect(await space.events()).toEqual(stored(standup));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  // #6790: the calendar sends what it showed when the person took hold of the event, never what it read later.
  const others = [
    { name: "took the repetition away", change: { recurrence: null } },
    { name: "set another repetition", change: { recurrence: { rrule: "FREQ=WEEKLY;COUNT=2", dtstart: at(0, 9), exdate: [] } } },
    {
      name: "put the first date on another day",
      change: {
        startsAt: at(1, 9),
        endsAt: at(1, 10),
        recurrence: { rrule: "FREQ=DAILY;COUNT=3", dtstart: at(1, 9), exdate: [] },
      },
    },
    {
      name: "only moved the series",
      change: { startsAt: at(0, 10), endsAt: at(0, 11), expectedRecurrence: { rrule: "FREQ=DAILY;COUNT=3", dtstart: at(0, 9) } },
    },
  ];
  /** What the server has in this week, as the calendar should show it. */
  const thisWeek = (events: string[]): Shown[] =>
    events.flatMap((event) => {
      const [title, start] = event.split(" ") as [string, string];
      const hours = (Date.parse(start) - Date.parse(at(0, 0))) / 3_600_000;
      return hours >= 0 && hours < 168 ? [{ title, day: Math.floor(hours / 24), hour: hours % 24 }] : [];
    });
  const refusal = (tab: Page) =>
    tab
      .locator(TOAST)
      .getByText(/your change was not saved|nothing was changed/)
      .first()
      .waitFor();
  /** Pulls the lower edge of an event. */
  const stretch = async (tab: Page, event: Shown, hours: number) => {
    const { x, hour, bottom } = await grip(tab, event);
    await tab.mouse.move(x, bottom - 2);
    await tab.mouse.down();
    await tab.mouse.move(x, bottom - 2 + hours * hour, { steps: 5 });
    await tab.mouse.up();
    await settled(tab);
  };
  const ways = [
    { way: "moved", act: (tab: Page, event: Shown) => drop(tab, event, { day: event.day, hour: 14 }) },
    { way: "made longer", act: (tab: Page, event: Shown) => stretch(tab, event, 1) },
  ];
  for (const { way, act } of ways)
    for (const { name, change } of others)
      test(`an event of a series is ${way} and someone else ${name} meanwhile: no answer saves anything, and one sentence says why`, async () => {
        for (const choice of [ONE, FOLLOWING, ALL]) {
          const space = await spaces.createSpace();
          const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=3"))}`;
          const kim = await space.person();
          const { tab, context, errors, control } = await (await space.person()).open();
          try {
            const standup = [0, 1, 2].map((day) => ({ title: "Standup", day, hour: 9 }));
            await shows(tab, standup);
            await act(tab, standup[1]!);
            await tab.getByRole("dialog", { name: MOVE }).waitFor();
            const changed = await kim.ask(path, { method: "PATCH", body: JSON.stringify(change) });
            expect(changed.status).toBe(200);
            const [events, rows] = [await space.events(), await space.rows()];
            await answer(tab, MOVE, choice);
            await refusal(tab);
            await saved(tab, control);
            expect([await space.events(), await space.rows()]).toEqual([events, rows]);
            await shows(tab, thisWeek(events));
            expect(control.writes).toEqual([]);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
      });

  test("only an event changed on its own is in view: its series is read when it is dropped, and a change after that is not written over", async () => {
    const space = await spaces.createSpace();
    const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=WEEKLY;COUNT=2"))}`;
    const kim = await space.person();
    // The second date, October 19, goes to Friday the 16th, and the first one to the week before.
    const own = (recurrenceId: string, day: number) =>
      kim.ask(`/${space.shortId}/items`, {
        method: "POST",
        body: JSON.stringify({
          title: "Standup",
          columnId: space.columnId,
          startsAt: at(day, 9),
          endsAt: at(day, 10),
          recurringEventId: path.split("/").at(-1),
          recurrenceId,
        }),
      });
    expect((await own(at(7, 9), 4)).status).toBe(200);
    expect((await own(at(0, 9), -3)).status).toBe(200);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const alone = { title: "Standup", day: 4, hour: 9 };
      await shows(tab, [alone]);
      await drop(tab, alone, { day: 3, hour: 11 });
      await tab.getByRole("dialog", { name: MOVE }).waitFor();
      const change = { startsAt: at(0, 12), endsAt: at(0, 13), expectedRecurrence: { rrule: "FREQ=WEEKLY;COUNT=2", dtstart: at(0, 9) } };
      expect((await kim.ask(path, { method: "PATCH", body: JSON.stringify(change) })).status).toBe(200);
      const events = await space.events();
      await answer(tab, MOVE, ALL);
      await refusal(tab);
      await saved(tab, control);
      expect(control.writes).toEqual([]);
      expect(await space.events()).toEqual(events);
      await shows(tab, thisWeek(events));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a new event whose answer was lost is there once after another try", async () => {
    const space = await spaces.createSpace();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      await settled(tab);
      const column = (await tab.locator(`[data-front] > .k2-tcal-hour-day[data-day="${DAYS[3]}"]`).boundingBox())!;
      await tab.mouse.dblclick(column.x + column.width / 2, column.y + (column.height / 24) * 10.1);
      const window = tab.locator('.k2-tcal-window[data-kind="new"]');
      await window.waitFor();
      await tab.keyboard.type("Workshop");
      control.lost = true;
      await tab.keyboard.press("Enter");
      await window.getByRole("alert").waitFor();
      await tab.keyboard.press("Enter");
      await window.waitFor({ state: "detached" });
      await saved(tab, control);
      const workshop = { title: "Workshop", day: 3, hour: 10 };
      expect(await shownEvents(tab)).toEqual(words([workshop]));
      expect(await space.events()).toEqual(stored([workshop]));
      await reload(tab);
      expect(await shownEvents(tab)).toEqual(words([workshop]));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a new event and a copy are there once, at the place where they were made", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(1, 9), 1);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      await shows(tab, [review]);
      await tab.keyboard.down("Alt");
      await drop(tab, review, { day: 3, hour: 11 });
      await tab.keyboard.up("Alt");
      const copy = { title: "Review", day: 3, hour: 11 };
      expect(await shownEvents(tab)).toEqual(words([review, copy]));
      await saved(tab, control);
      // The copy is an event like any other at once
      await drop(tab, copy, { day: 4, hour: 12 });
      await saved(tab, control);
      const both = [review, { ...copy, day: 4, hour: 12 }];
      expect(await shownEvents(tab)).toEqual(words(both));
      expect(await space.events()).toEqual(stored(both));
      await reload(tab);
      expect(await shownEvents(tab)).toEqual(words(both));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the same event of a series twice before the answer: only this one, the following ones and the whole series are never refused", async () => {
    const space = await spaces.createSpace();
    await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=5");
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const standup: InSeries[] = [0, 1, 2, 3, 4].map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
      await shows(tab, standup);
      for (const [index, choice] of [
        [1, ONE],
        [2, FOLLOWING],
        [0, ALL],
        [1, ALL],
        [3, FOLLOWING],
      ] as const) {
        const first = gate();
        control.hold = first.held;
        const event = standup[index]!;
        await drop(tab, event, { day: event.day, hour: event.hour + 1 });
        await answer(tab, MOVE, choice);
        await drop(tab, { ...event, hour: event.hour + 1 }, { day: event.day, hour: event.hour + 1.5 });
        first.release();
        control.hold = undefined;
        await answer(tab, MOVE, choice);
        movedInSeries(standup, index, 1.5, choice);
        await shows(tab, standup);
        await saved(tab, control);
        expect(await shownEvents(tab)).toEqual(words(standup));
        expect(await space.events()).toEqual(stored(standup));
      }
      expect(control.refused).toEqual([]);
      await reload(tab);
      expect(await shownEvents(tab)).toEqual(words(standup));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a single event that someone else made a series is not moved over it", async () => {
    const space = await spaces.createSpace();
    const id = await space.add("Review", at(1, 9), 1);
    const kim = await space.person();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      await shows(tab, [review]);
      const path = `/${space.shortId}/items/${await space.publicId(id)}`;
      const recurrence = { rrule: "FREQ=DAILY;COUNT=2", dtstart: at(1, 9), exdate: [] };
      expect((await kim.ask(path, { method: "PATCH", body: JSON.stringify({ recurrence }) })).status).toBe(200);
      await drop(tab, review, { day: 3, hour: 11 });
      await tab
        .locator(TOAST)
        .getByText(/repeat/i)
        .first()
        .waitFor();
      expect(control.refused).toEqual([{ path, status: 409 }]);
      const both = [review, { ...review, day: 2 }];
      await shows(tab, both);
      expect(await space.events()).toEqual(stored(both));
      // Someone deletes it, and this person moves it before the calendar knows.
      expect((await kim.ask(path, { method: "DELETE" })).status).toBe(200);
      await drop(tab, review, { day: 3, hour: 11 });
      await answer(tab, MOVE, ALL);
      await tab
        .locator(TOAST)
        .getByText(/could not find this entry/)
        .first()
        .waitFor();
      await shows(tab, []);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  /** Opens the menu of an event with the keys, as someone without a mouse does. */
  const keyMenu = async (tab: Page, event: Shown) => {
    await focusEvent(tab, event);
    await tab.keyboard.press("Shift+F10");
    await tab.getByRole("menuitem", { name: "Duplicate" }).waitFor();
  };
  const focusEvent = async (tab: Page, event: Shown) => {
    const { x, y } = await grip(tab, event);
    await tab.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.closest<HTMLElement>("[data-entry]")!.focus(), { x, y });
  };

  test("a series goes over days, by its own interval, forward and back: after each step the calendar shows what the server has", async () => {
    const space = await spaces.createSpace();
    const next = numbers(287);
    const standup: InSeries[] = [0, 1, 2, 3].map((day) => ({ title: "Standup", day, hour: 11, part: 0 }));
    await space.add("Standup", at(0, 11), 1, "FREQ=DAILY;COUNT=4");
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      await shows(tab, standup);
      const steps: string[] = [];
      const step = async (index: number, days: number, hours: number, choice: RegExp) => {
        const { title, day, hour } = standup[index]!;
        await drop(tab, { title, day, hour }, { day: day + days, hour: hour + hours });
        await answer(tab, MOVE, choice);
        movedInSeries(standup, index, hours, choice, days);
        await saved(tab, control);
        steps.push(`event ${index} by ${days} days and ${hours} hours, ${choice}`);
        const picture = await shownEvents(tab);
        expect({ steps, refused: control.refused, events: await space.events() }).toEqual({ steps, refused: [], events: stored(standup) });
        expect({ steps, picture }).toEqual({ steps, picture: words(standup) });
      };
      // By a day, and then by hours only
      await step(1, 1, 0, ALL);
      await step(2, 0, 2, ALL);
      await step(2, -1, 0, ALL);
      await step(0, 0, -1, ALL);
      await step(0, 1, 0, FOLLOWING);
      await step(3, -1, 0, FOLLOWING);
      const ways = [ALL, FOLLOWING, ONE];
      const days = [1, -1, 1, -1, 2, -2, 0];
      for (let round = 0; round < 24; round++) {
        const index = Math.floor(next() * standup.length);
        const choice = ways[round % 3]!;
        const start = Math.floor(next() * days.length);
        const move = days
          .flatMap((_, more) => [0, 1, -1.5, 2].map((hours) => [days[(start + more) % days.length]!, hours] as const))
          .find(([by, hours]) => {
            if (by === 0 && hours === 0) return false;
            const after = standup.map((one) => ({ ...one }));
            movedInSeries(after, index, hours, choice, by);
            const apart = after.every((one) =>
              after.every((other) => one === other || one.day !== other.day || Math.abs(one.hour - other.hour) >= 1),
            );
            return apart && after.every((one) => one.day >= 0 && one.day < 7 && one.hour >= 8 && one.hour <= 18);
          });
        if (move) await step(index, move[0], move[1], choice);
      }
      await reload(tab);
      expect(await shownEvents(tab)).toEqual(words(standup));
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a weekly series goes by a week in the month, forward and back, with the keys", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(1, 9), 1, "FREQ=WEEKLY;COUNT=3");
    const { tab, context, errors, control } = await (await space.person()).open("cv=month&cd=2026-10-15");
    const days = () =>
      tab.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-tcal-area [data-day] [data-entry]")]
          .map((entry) => entry.closest<HTMLElement>("[data-day]")!.dataset.day!)
          .filter((day) => day >= "2026-10-01" && day < "2026-11-08")
          .sort(),
      );
    try {
      for (const [from, key, after] of [
        ["2026-10-13", "ArrowDown", ["2026-10-20", "2026-10-27", "2026-11-03"]],
        ["2026-10-27", "ArrowUp", ["2026-10-13", "2026-10-20", "2026-10-27"]],
        ["2026-10-20", "ArrowRight", ["2026-10-14", "2026-10-21", "2026-10-28"]],
      ] as const) {
        await settled(tab);
        await tab.locator(`.k2-tcal-area [data-day="${from}"] [data-entry]`).focus();
        await tab.keyboard.press(`Alt+${key}`);
        await answer(tab, MOVE, ALL);
        await saved(tab, control);
        expect(await days()).toEqual([...after]);
        expect((await space.events()).map((event) => event.slice("Review ".length, "Review ".length + 10))).toEqual([...after]);
      }
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a series on several weekdays goes by days, for all three answers: the calendar shows the dates the server gives it", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(0, 9), 1, "FREQ=WEEKLY;BYDAY=MO,WE,FR");
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      for (const [index, days, choice] of [
        [0, 1, ALL],
        [0, -1, ALL],
        [1, -1, ONE],
        [2, -1, FOLLOWING],
        [0, 1, FOLLOWING],
        [0, -1, ALL],
      ] as const) {
        // How many are left in the week is up to the rule and the server.
        const events = thisWeek(await space.events());
        const event = events[index % events.length]!;
        await drop(tab, event, { day: event.day + days, hour: event.hour });
        await answer(tab, MOVE, choice);
        await saved(tab, control);
        await shows(tab, thisWeek(await space.events()));
      }
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const { name, rrule, choice } of [
    { name: "a single event", rrule: undefined, choice: undefined },
    { name: "an event of a series", rrule: "FREQ=DAILY;COUNT=2", choice: ONE },
    { name: "a whole series", rrule: "FREQ=DAILY;COUNT=2", choice: ALL },
  ])
    test(`${name} is moved, and someone else moves it back or further before the calendar reads again: it stands where the server has it`, async () => {
      for (const to of [1, 4]) {
        const space = await spaces.createSpace();
        const id = await space.add("Review", at(1, 9), 1, rrule);
        const kim = await space.person();
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const review = { title: "Review", day: 1, hour: 9 };
          await shows(tab, thisWeek(await space.events()));
          control.meanwhile = async () => {
            const items = `/${space.shortId}/items`;
            const root = await space.publicId(id);
            const own = control.writes.at(-1)?.method === "POST" ? await space.changed(id) : root;
            const recurrence = own === root && rrule ? { rrule, dtstart: at(2, 9) } : null;
            const change = { startsAt: at(to, 9), endsAt: at(to, 10), expectedRecurrence: recurrence };
            const moved = await kim.ask(`${items}/${own}`, { method: "PATCH", body: JSON.stringify(change) });
            expect(moved.status).toBe(200);
          };
          await drop(tab, review, { day: 2, hour: 9 });
          if (choice) await answer(tab, MOVE, choice);
          await saved(tab, control);
          const events = await space.events();
          expect(events).toContain(`Review ${at(to, 9)}`);
          await shows(tab, thisWeek(events));
          expect(control.refused).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
    });

  test("Duplicate puts the copy where the event is now: before the answer to its move, after it, and after someone else moved it", async () => {
    const space = await spaces.createSpace();
    const path = `/${space.shortId}/items/${await space.publicId(await space.add("Review", at(1, 9), 1))}`;
    const kim = await space.person();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      const all: Shown[] = [review];
      /** The copy lies on the event. Then it goes to a place of its own, so that both can be told apart. */
      const duplicated = async (away: { day: number; hour: number }) => {
        await tab.getByRole("menuitem", { name: "Duplicate" }).click();
        await tab.locator(TOAST).getByText("Review copied").first().waitFor();
        await saved(tab, control);
        expect(await space.events()).toEqual(stored([...all, review]));
        await shows(tab, [...all, review]);
        await drop(tab, review, away);
        all.push({ title: "Review", ...away });
        await saved(tab, control);
        await shows(tab, all);
      };
      await shows(tab, all);
      const first = gate();
      control.hold = first.held;
      await drop(tab, review, { day: 3, hour: 14 });
      Object.assign(review, { day: 3, hour: 14 });
      const { x, y } = await grip(tab, review);
      await tab.mouse.click(x, y, { button: "right" });
      await tab.getByRole("menuitem", { name: "Duplicate" }).waitFor();
      control.hold = undefined;
      setTimeout(first.release, 300); // real clock: the answer comes after "Duplicate"
      await duplicated({ day: 0, hour: 9 });

      await drop(tab, review, { day: 4, hour: 10 });
      Object.assign(review, { day: 4, hour: 10 });
      await saved(tab, control);
      await keyMenu(tab, review);
      await duplicated({ day: 0, hour: 12 });

      const [other] = (await space.events()).filter((event) => event.endsWith(at(4, 10)));
      expect(other).toBeDefined();
      const moved = await kim.ask(path, { method: "GET" });
      const { startsAt } = (await moved.json()) as { startsAt: string };
      const mine = all.find(({ day, hour }) => at(day, hour) === startsAt)!;
      expect(
        (
          await kim.ask(path, {
            method: "PATCH",
            body: JSON.stringify({ startsAt: at(5, 15), endsAt: at(5, 16), expectedRecurrence: null }),
          })
        ).status,
      ).toBe(200);
      Object.assign(mine, { day: 5, hour: 15 });
      await changedElsewhere(tab);
      await shows(tab, all);
      await keyMenu(tab, mine);
      await tab.getByRole("menuitem", { name: "Duplicate" }).click();
      await tab.locator(TOAST).getByText("Review copied").first().waitFor();
      await saved(tab, control);
      expect(await space.events()).toEqual(stored([...all, mine]));
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("Duplicate of an event of a series: one that was moved on its own, and one whose series moved, by mouse and by key", async () => {
    for (const choice of [ONE, ALL])
      for (const by of ["mouse", "keys", "mouse before the answer"]) {
        const space = await spaces.createSpace();
        await space.add("Standup", at(0, 11), 1, "FREQ=DAILY;COUNT=3");
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const standup: InSeries[] = [0, 1, 2].map((day) => ({ title: "Standup", day, hour: 11, part: 0 }));
          await shows(tab, standup);
          const first = gate();
          if (by === "mouse before the answer") control.hold = first.held;
          await drop(tab, standup[1]!, { day: 1, hour: 14 });
          await answer(tab, MOVE, choice);
          movedInSeries(standup, 1, 3, choice);
          if (!control.hold) await saved(tab, control);
          if (by === "keys") await keyMenu(tab, standup[1]!);
          else {
            const { x, y } = await grip(tab, standup[1]!);
            await tab.mouse.click(x, y, { button: "right" });
          }
          await tab.getByRole("menuitem", { name: "Duplicate" }).click();
          first.release();
          await tab.locator(TOAST).getByText("Standup copied").first().waitFor();
          await saved(tab, control);
          const all = [...standup, { title: "Standup", day: 1, hour: 14 }];
          expect([by, String(choice), await space.events()]).toEqual([by, String(choice), stored(all)]);
          await shows(tab, all);
          expect(control.refused).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  });

  test("a series is moved with the keys at the first try after someone else changed how it repeats, and after a refusal", async () => {
    const space = await spaces.createSpace();
    const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=5"))}`;
    const kim = await space.person();
    const repeat = async (count: number, hour: number) => {
      const recurrence = { rrule: `FREQ=DAILY;COUNT=${count}`, dtstart: at(0, hour), exdate: [] };
      expect((await kim.ask(path, { method: "PATCH", body: JSON.stringify({ recurrence }) })).status).toBe(200);
    };
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const standup = [0, 1, 2, 3, 4].map((day) => ({ title: "Standup", day, hour: 9 }));
      await shows(tab, standup);
      await repeat(4, 9);
      await changedElsewhere(tab);
      standup.pop();
      await shows(tab, standup);
      const down = async (hour: number) => {
        await focusEvent(tab, { title: "Standup", day: 1, hour });
        await tab.keyboard.press("Alt+ArrowDown");
        await answer(tab, MOVE, ALL);
      };
      await down(9);
      await saved(tab, control);
      const { hour } = thisWeek(await space.events())[0]!;
      expect(hour).toBeGreaterThan(9);
      for (const event of standup) event.hour = hour;
      await shows(tab, standup);
      expect(await space.events()).toEqual(stored(standup));
      // Someone changes it while the question is open: that answer is refused, and the next key counts for what shows then.
      await focusEvent(tab, standup[1]!);
      await tab.keyboard.press("Alt+ArrowDown");
      await tab.getByRole("dialog", { name: MOVE }).waitFor();
      await repeat(3, hour);
      control.writes.length = 0;
      await answer(tab, MOVE, ALL);
      await refusal(tab);
      await saved(tab, control);
      expect(control.writes).toEqual([]);
      standup.pop();
      await shows(tab, standup);
      await down(hour);
      await saved(tab, control);
      for (const event of standup) event.hour = 2 * hour - 9;
      await shows(tab, standup);
      expect(await space.events()).toEqual(stored(standup));
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  /** Opens the small window at a time of the week and types a title. */
  const newAt = async (tab: Page, { day, hour }: { day: number; hour: number }, title: string) => {
    await settled(tab);
    const column = (await tab.locator(`[data-front] > .k2-tcal-hour-day[data-day="${DAYS[day]}"]`).boundingBox())!;
    await tab.mouse.dblclick(column.x + column.width / 2, column.y + (column.height / 24) * (hour + 0.1));
    const window = tab.locator('.k2-tcal-window[data-kind="new"]');
    await window.waitFor();
    await tab.keyboard.type(title);
    return window;
  };
  for (const kind of ["event", "task"] as const)
    test(`the answer to a new ${kind} is lost: every other try leaves one, with what was typed last`, async () => {
      const space = await spaces.createSpace();
      const { tab, context, errors, control } = await (await space.person()).open();
      try {
        const place = { day: 3, hour: 10 };
        const lost = async (title: string) => {
          const window = await newAt(tab, place, title);
          if (kind === "task") await window.getByRole("radio", { name: "Task" }).click();
          control.lost = true;
          await window.getByRole("button", { name: "Create" }).click();
          await window.getByRole("alert").waitFor();
          return window;
        };
        const left = async () => (await space.rows()).map((row) => row.split(":")[0]);
        /** The full form with what the small window had. */
        const more = async (window: ReturnType<Page["locator"]>) => {
          await window.getByRole("button", { name: "More details" }).click();
          const form = tab.getByRole("dialog");
          await form.getByRole("button", { name: kind === "event" ? "Create Event" : "Create Task" }).waitFor();
          return form;
        };
        const sent = async (form: ReturnType<Page["locator"]>) => {
          // After a failure the button says that it is another try.
          await form.getByRole("button", { name: /^(Create Event|Create Task|Retry|Try again)$/ }).click();
        };
        const wiped = async () => {
          await space.wipe();
          await changedElsewhere(tab);
          await saved(tab, control);
        };

        let window = await lost("Again");
        await window.getByRole("button", { name: "Create" }).click();
        await window.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["Again"]);
        await wiped();

        window = await lost("Agian");
        await window.getByRole("textbox").fill("Again, spelled right");
        await window.getByRole("button", { name: "Create" }).click();
        await window.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["Again, spelled right"]);
        await wiped();

        let form = await more(await lost("In the form"));
        await sent(form);
        await form.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["In the form"]);
        await wiped();

        // The answer is lost in the form too, and then other words are typed.
        form = await more(await lost("Twice lost"));
        control.lost = true;
        await sent(form);
        await form.getByText("The connection was lost").waitFor();
        await form.getByRole("textbox", { name: "Title" }).fill("Third time");
        await sent(form);
        await form.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["Third time"]);
        await wiped();

        // It is there although the calendar said it failed, so the person takes it away and creates it after all.
        window = await lost("Gone");
        await space.wipe();
        await window.getByRole("button", { name: "Create" }).click();
        await window.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["Gone"]);
        await wiped();

        // Whoever gives up and creates something else has both.
        await lost("Given up");
        await tab.keyboard.press("Escape");
        window = await newAt(tab, { day: 1, hour: 12 }, "Another one");
        await window.getByRole("button", { name: "Create" }).click();
        await window.waitFor({ state: "detached" });
        await saved(tab, control);
        expect(await left()).toEqual(["Another one", "Given up"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  test("the answer to a copy is lost: the calendar shows what the server has, and another try makes no second one", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(1, 9), 1);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      const all = [review, { ...review, day: 3, hour: 14 }];
      await shows(tab, [review]);
      const copied = async () => {
        await tab.keyboard.down("Alt");
        await drop(tab, review, { day: 3, hour: 14 });
        await tab.keyboard.up("Alt");
        await saved(tab, control);
      };
      control.lost = true;
      await copied();
      await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
      await shows(tab, all);
      await copied();
      await shows(tab, all);
      expect(await space.events()).toEqual(stored(all));
      // With an answer the next one is a new one.
      await copied();
      expect(await space.events()).toEqual(stored([...all, all[1]!]));

      control.lost = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        await keyMenu(tab, review);
        await tab.getByRole("menuitem", { name: "Duplicate" }).click();
        await tab
          .locator(TOAST)
          .getByText(attempt ? "Review copied" : "The connection was lost")
          .first()
          .waitFor();
        await saved(tab, control);
        expect(await space.events()).toEqual(stored([...all, all[1]!, review]));
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the answer to a duplicate in the details is lost: another try makes no second one", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(1, 9), 1);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      await shows(tab, [review]);
      await openDetails(tab, review);
      control.lost = true;
      for (const said of ["The connection was lost", "Item duplicated"]) {
        await tab.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: "Duplicate item" }).click();
        await tab.locator(TOAST).getByText(said).first().waitFor();
        await saved(tab, control);
        await shows(tab, [review, { ...review, title: "Review (Copy)" }]);
        expect(await space.rows()).toEqual(["Review: single", "Review (Copy): single"]);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const { way, act, change } of [
    {
      way: "moved",
      act: (tab: Page, event: Shown) => drop(tab, event, { day: event.day, hour: event.hour + 2 }),
      change: { hours: 2, length: 0 },
    },
    { way: "made longer", act: (tab: Page, event: Shown) => stretch(tab, event, 1), change: { hours: 0, length: 1 } },
  ])
    for (const { name, choice } of [
      { name: "a single event", choice: undefined },
      { name: "only this one", choice: ONE },
      { name: "this and the following ones", choice: FOLLOWING },
      { name: "the entire series", choice: ALL },
    ])
      test(`${name} is ${way} and the answer is lost: the calendar shows what the server has, and the next change starts from there`, async () => {
        const space = await spaces.createSpace();
        const standup: InSeries[] = (choice ? [0, 1, 2] : [1]).map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
        await space.add("Standup", at(standup[0]!.day, 9), 1, choice && "FREQ=DAILY;COUNT=3");
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          await shows(tab, standup);
          const index = choice ? 1 : 0;
          const taken = standup.map(() => 1);
          for (const lost of [true, false]) {
            control.lost = lost;
            await act(tab, standup[index]!);
            if (choice) await answer(tab, MOVE, choice);
            if (lost) await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
            await saved(tab, control);
            const { part } = standup[index]!;
            standup.forEach((event, other) => {
              if (other === index || (event.part === part && (choice === ALL || (choice === FOLLOWING && other > index))))
                taken[other]! += change.length;
            });
            movedInSeries(standup, index, change.hours, choice ?? ONE);
            await shows(tab, standup);
            expect(await space.events()).toEqual(stored(standup));
            expect(await space.hours()).toEqual(standup.map((event, other) => `${at(event.day, event.hour)} ${taken[other]}`).sort());
          }
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });

  test("the answer to Undo is lost: the event stands where it was, on the server too", async () => {
    const space = await spaces.createSpace();
    await space.add("Review", at(1, 9), 1);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const review = { title: "Review", day: 1, hour: 9 };
      await shows(tab, [review]);
      await drop(tab, review, { day: 3, hour: 14 });
      await saved(tab, control);
      control.lost = true;
      await tab.locator(TOAST).getByRole("button", { name: "Undo" }).last().click();
      await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
      await saved(tab, control);
      await shows(tab, [review]);
      expect(await space.events()).toEqual(stored([review]));
      await drop(tab, review, { day: 2, hour: 10 });
      await saved(tab, control);
      await shows(tab, [{ title: "Review", day: 2, hour: 10 }]);
      expect(await space.events()).toEqual(stored([{ title: "Review", day: 2, hour: 10 }]));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the answer to a deletion is lost: the event stays away, and another try deletes nothing else", async () => {
    for (const { choice, stays } of [
      { choice: undefined, stays: () => false },
      { choice: ONE, stays: (day: number) => day !== 1 },
      { choice: FOLLOWING, stays: (day: number) => day < 1 },
      { choice: ALL, stays: () => false },
    ]) {
      const space = await spaces.createSpace();
      const standup = (choice ? [0, 1, 2] : [1]).map((day) => ({ title: "Standup", day, hour: 9 }));
      await space.add("Standup", at(standup[0]!.day, 9), 1, choice && "FREQ=DAILY;COUNT=3");
      const { tab, context, errors, control } = await (await space.person()).open();
      try {
        await shows(tab, standup);
        const { x, y } = await grip(tab, { title: "Standup", day: 1, hour: 9 });
        await tab.mouse.click(x, y, { button: "right" });
        await tab.getByRole("menuitem", { name: "Delete" }).click();
        if (choice) await answer(tab, DELETE, choice);
        control.lost = true;
        await gone(tab, control);
        const rest = standup.filter((event) => stays(event.day));
        await shows(tab, rest);
        expect(await space.events()).toEqual(stored(rest));
        await tab.locator(TOAST).getByRole("button", { name: "Try again" }).last().click();
        await gone(tab, control);
        await shows(tab, rest);
        expect(await space.events()).toEqual(stored(rest));
        expect(control.refused.map(({ status }) => status).filter((status) => status !== 404)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  });
});
