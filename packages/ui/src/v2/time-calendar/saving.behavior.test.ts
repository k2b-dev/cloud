import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { TimeCalendarEvent, TimeCalendarTimes } from "./types";

/** What the messages offer to take back, the newest last. */
const offers = new Map<string, () => unknown>();
let shownToasts = 0;
const toast = Object.assign(
  (_message: string, options?: { undo?: () => unknown }) => {
    const id = `toast ${++shownToasts}`;
    if (options?.undo) offers.set(id, options.undo);
    return id;
  },
  { dismiss: (id: string) => void offers.delete(id) },
);
mock.module("../toast", () => ({ useToast: () => toast }));

// They reach the messages of v2, which need a document as soon as they load.
let createCalendar: typeof import("./calendar").createCalendar;
let createChanges: typeof import("./changes").createChanges;
let createSaving: typeof import("./saving").createSaving;
let dom: DomTestHarness;
beforeEach(async () => {
  dom = createDomTestHarness();
  ({ createCalendar } = await import("./calendar"));
  ({ createChanges } = await import("./changes"));
  ({ createSaving } = await import("./saving"));
});
afterEach(() => dom.cleanup());

const FIRST = 13;
const timesOn = (day: number) => ({ start: `2027-03-${day}T09:30`, end: `2027-03-${day}T10:15` });
const dayOf = ({ start }: Pick<TimeCalendarTimes, "start">) => Number(new Date(start).toISOString().slice(8, 10));
/** Lets every promise that can go on do so. */
const settle = () => new Promise((done) => setImmediate(done));

/** A calendar with one event, whose application moves it once a test says yes. */
const calendarWith = (first: Partial<TimeCalendarEvent> = {}) => {
  offers.clear();
  const [events, setEvents] = createSignal<TimeCalendarEvent[]>([{ id: "tour", title: "Rundgang", ...timesOn(FIRST), ...first }]);
  const asked: { day: number; yes: () => void; no: () => void; fail: () => void }[] = [];
  const checks: (() => void)[] = [];
  return createRoot((dispose) => {
    const calendar = createCalendar(
      {
        timeZone: "UTC",
        now: "2027-03-10T09:24:00Z",
        place: { step: "month", date: "2027-03-10" },
        get events() {
          return events();
        },
        onMove: (_event, { start, end, allDay }) =>
          new Promise((answer, refuse) =>
            asked.push({
              day: dayOf({ start }),
              yes() {
                setEvents((all) => all.map((event) => ({ ...event, start, end, allDay })));
                answer(undefined);
              },
              no: () => answer(false),
              fail: () => refuse(new Error("no")),
            }),
          ),
      },
      manualClock(),
    );
    const save = createChanges(calendar);
    const saving = createSaving(calendar, save, () => undefined);
    const entry = () => calendar.index().get("tour")!;
    return {
      asked,
      checks,
      dispose,
      moveTo(day: number) {
        const by = (day - dayOf({ start: new Date(entry().from * 60_000) })) * 1440;
        void saving.change(entry(), { from: entry().from + by, to: entry().to + by, allDay: false }, "move");
      },
      undo() {
        const [id, run] = [...offers].at(-1)!;
        offers.delete(id);
        void run();
      },
      checkOff: () =>
        void save(
          { ...entry().event, done: true },
          () =>
            new Promise((answer) =>
              checks.push(() => {
                setEvents((all) => all.map((event) => ({ ...event, done: true })));
                answer(undefined);
              }),
            ),
        ),
      shows: () => dayOf({ start: new Date(entry().from * 60_000) }),
      isDone: () => entry().event.done === true,
    };
  });
};

type Act = "move" | "undo" | "yes" | "no" | "fail";
type Wish = { day: number } | { undoes: number };
/**
 * What has to happen, without a calendar: wishes have their turn one after the other, one that is accepted puts the event
 * somewhere, and taking back leads to where the last one accepted before it had put the event.
 */
const model = () => {
  const wishes: Wish[] = [];
  const outcomes: ("yes" | "no")[] = [];
  const before: number[] = [];
  const asked: number[] = [];
  let stands = FIRST;
  /** The next wish is asked for, unless it takes back what was refused. */
  const next = () => {
    const wish = wishes[outcomes.length];
    if (!wish || asked.length > outcomes.filter((_, at) => at in before).length) return;
    if ("undoes" in wish && outcomes[wish.undoes] === "no") {
      outcomes.push("no");
      return next();
    }
    before[outcomes.length] = stands;
    asked.push("undoes" in wish ? before[wish.undoes]! : wish.day);
  };
  return {
    asked,
    stands: () => stands,
    waits: () => outcomes.length < wishes.length,
    moves: () => wishes.filter((wish) => "day" in wish).length,
    /** The message of the last move stands until it is refused, pressed or replaced. */
    offers: () => {
      const last = wishes.at(-1);
      return last !== undefined && "day" in last && outcomes[wishes.length - 1] !== "no";
    },
    act(act: Act) {
      if (act === "move") wishes.push({ day: 15 + wishes.length });
      else if (act === "undo") wishes.push({ undoes: wishes.length - 1 });
      else {
        if (act === "yes") stands = asked.at(-1)!;
        outcomes.push(act === "yes" ? "yes" : "no");
      }
      next();
    },
  };
};
/** Every order of up to `most` moves, Undo wherever a message offers it, and every answer at every time. */
const orders = (most: number, answers: readonly Act[]): Act[][] => {
  const found: Act[][] = [];
  const go = (acts: Act[]) => {
    const now = model();
    for (const act of acts) now.act(act);
    if (acts.length > 0 && !now.waits()) found.push(acts);
    if (now.moves() < most) go([...acts, "move"]);
    if (now.offers()) go([...acts, "undo"]);
    if (now.waits()) for (const answer of answers) go([...acts, answer]);
  };
  go([]);
  return found;
};

const play = async (acts: readonly Act[]) => {
  const { asked, moveTo, undo, shows, dispose } = calendarWith();
  const wanted = model();
  let answered = 0;
  let wishes = 0;
  for (const act of acts) {
    if (act === "move") moveTo(15 + wishes++);
    else if (act === "undo") {
      undo();
      wishes++;
    } else asked[answered++]![act]();
    await settle();
    wanted.act(act);
  }
  const seen = { acts, asked: asked.map(({ day }) => day), shows: shows() };
  dispose();
  return { seen, wanted: { acts, asked: wanted.asked, shows: wanted.stands() } };
};

test("whatever the order of moves, Undo and answers, the event stands where the last accepted wish put it, and no refused place is asked for", async () => {
  const all = [...orders(3, ["yes", "no"]), ...orders(2, ["yes", "no", "fail"])];
  // Among them are two quick moves, Undo and another move, of which the first is refused.
  expect(all).toContainEqual(["move", "move", "undo", "move", "no", "yes", "yes", "yes"]);
  const wrong: unknown[] = [];
  for (const acts of all) {
    const { seen, wanted } = await play(acts);
    if (JSON.stringify(seen) !== JSON.stringify(wanted)) wrong.push({ seen, wanted });
  }
  expect({ wrong: wrong.length, first: wrong.slice(0, 3) }).toEqual({ wrong: 0, first: [] });
}, 60_000);

test("a task that is checked off after Undo goes along when Undo leads somewhere else", async () => {
  const { asked, checks, moveTo, undo, checkOff, shows, isDone, dispose } = calendarWith({ kind: "task" });
  moveTo(18);
  moveTo(16);
  undo();
  checkOff();
  for (const answer of ["no", "yes", "yes"] as const) {
    asked.at(-1)![answer]();
    await settle();
  }
  expect(asked.map(({ day }) => day)).toEqual([18, 16, FIRST]);
  expect([shows(), isDone()]).toEqual([FIRST, true]);
  checks[0]!();
  await settle();
  expect([shows(), isDone()]).toEqual([FIRST, true]);
  dispose();
});
