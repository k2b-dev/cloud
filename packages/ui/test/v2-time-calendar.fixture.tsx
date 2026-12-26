import { createSignal, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import type { Calendar } from "../src/v2/time-calendar/calendar";
import type { browserClock } from "../src/v2/time-calendar/clock";
import type { watchPress } from "../src/v2/time-calendar/press";
import { TimeCalendarFrame } from "../src/v2/time-calendar/TimeCalendar";
import type {
  TimeCalendarController,
  TimeCalendarEvent,
  TimeCalendarLoad,
  TimeCalendarPlace,
  TimeCalendarProps,
  TimeCalendarRange,
  TimeCalendarTimes,
} from "../src/v2/time-calendar/types";
import type { ViewEntry } from "../src/v2/time-calendar/view";
import { views } from "../src/v2/time-calendar/views";
import { type ManualClock, manualClock } from "./manual-clock";
import { trialViews } from "./v2-time-calendar.trial";

/** What a test can choose. It travels as JSON, so that the server and the browser draw the same. */
export type CalendarScene = {
  locale?: string;
  step?: TimeCalendarPlace["step"];
  date?: string;
  /** Views that only draw days (`trial`), or the real ones. */
  views?: "trial" | "real";
  steps?: TimeCalendarProps["steps"];
  times?: boolean;
  weekStart?: 0 | 1;
  /** `Europe/Berlin`, on 10 March 2027 at 10:24. */
  timeZone?: string;
  now?: string;
  events?: TimeCalendarEvent[];
  load?: TimeCalendarLoad[];
  omitted?: Record<string, number>;
  /** The entry that the page has open. */
  open?: string;
  /** `false`: a click opens at once. */
  card?: boolean;
  /** The page has a way of its own to open and to check off. Without them only addresses are followed. */
  opens?: boolean;
  checks?: boolean;
  /**
   * The page takes changes: `apply` as an application whose server is quick, `wait` until the test answers, and `late` when
   * the test also gives the changed events itself, before or after the answer. Without it nothing can be changed.
   */
  edits?: "apply" | "wait" | "late";
  createKinds?: TimeCalendarProps["createKinds"];
  /** "More details" in the window for creating. */
  more?: boolean;
  /** Entries of the application's own in the menus. */
  menus?: boolean;
  /** Answers every request after so many ms, and says until then that the days are loading. */
  answers?: number;
  /** The time of gestures and motion only runs when the test says so, through `calendarPage.clock`. */
  manual?: boolean;
};

/** A change that the page heard of, with its times on the clock of UTC. */
export type SceneChange = {
  what: "create" | "move" | "copy" | "resize";
  /** The id of the entry, or the title of a new one. */
  name: string;
  start: string;
  end: string;
  allDay: boolean;
  kind?: string;
  answer: (value?: Answer) => void;
  refuse: (message: string) => void;
};
/** Yes, `false`, or the id of what the application made. */
type Answer = boolean | { id: string } | undefined;

/** What the page heard from the calendar, and how a test changes what it gives. */
export type CalendarPage = {
  places: [TimeCalendarPlace, string][];
  /** Where it takes the calendar to be: the place it gave or heard last. */
  known: TimeCalendarPlace;
  ranges: string[];
  needs: { range: string; aborted: () => boolean }[];
  /** Ids of what was opened, and the days and checks that wait for an answer of the test. */
  opened: string[];
  days: { date: string; aborted: () => boolean; answer: (events: TimeCalendarEvent[]) => void; refuse: () => void }[];
  checks: { id: string; done: boolean; answer: (value?: unknown) => void; refuse: (message: string) => void }[];
  changes: SceneChange[];
  /** What was sent on to the page's own form, dropped from outside, or chosen in a menu. */
  heard: string[];
  controller?: TimeCalendarController;
  /** The state behind the picture, as the parts of the calendar see it. */
  calendar?: Calendar;
  clock?: ManualClock;
  setPlace: (place: TimeCalendarPlace) => void;
  setLoad: (load: TimeCalendarLoad[]) => void;
  setEvents: (events: TimeCalendarEvent[]) => void;
  setOpen: (id: string | undefined) => void;
  setWeekStart: (day: 0 | 1) => void;
  setSteps: (steps: TimeCalendarProps["steps"]) => void;
  /** `false`: from now on this person may not change anything any more. */
  setWrites: (writes: boolean) => void;
};

declare global {
  interface Window {
    calendarPage: CalendarPage;
    calendarScene?: CalendarScene;
    calendarPress: { watchPress: typeof watchPress; clock: typeof browserClock };
  }
}

/** A part of the calendar that only hands its state to the test. */
const spied = (entry: ViewEntry): ViewEntry => ({
  name: entry.name,
  view: (props) => {
    onMount(() => {
      window.calendarPage.calendar = props.calendar;
    });
    return entry.view(props);
  },
});
const trial = trialViews.map(spied);
const real = views.map(spied);

export const TimeCalendarScene = (props: { scene: CalendarScene }) => {
  const { scene } = props;
  const [place, setPlace] = createSignal<TimeCalendarPlace>({ step: scene.step ?? "week", date: scene.date ?? "2027-03-17" });
  const [load, setLoad] = createSignal(scene.load);
  const [events, setEvents] = createSignal(scene.events ?? []);
  const [weekStart, setWeekStart] = createSignal(scene.weekStart);
  const [steps, setSteps] = createSignal(scene.steps);
  const [writes, setWrites] = createSignal(true);
  const clock = scene.manual ? manualClock() : undefined;
  const [open, setOpen] = createSignal(scene.open);
  const page: CalendarPage = {
    places: [],
    known: place(),
    ranges: [],
    needs: [],
    opened: [],
    days: [],
    checks: [],
    changes: [],
    heard: [],
    clock,
    setPlace: (next) => {
      page.known = next;
      setPlace(next);
    },
    setLoad,
    setEvents,
    setOpen,
    setWeekStart,
    setSteps,
    setWrites,
  };
  if (!isServer) window.calendarPage = page;
  const plain = ({ start, end, allDay }: TimeCalendarTimes) => ({ start: start.toISOString(), end: end.toISOString(), allDay });
  /** Notes a change and answers it. An application that applies it has its new events before its answer arrives. */
  const heard = (what: SceneChange["what"], name: string, times: TimeCalendarTimes, apply: () => void, kind?: string) =>
    new Promise<Answer>((answer, reject) => {
      const done = (value?: Answer) => {
        if (value !== false && scene.edits !== "late") apply();
        answer(value);
      };
      page.changes.push({ what, name, ...plain(times), kind, answer: done, refuse: (message) => reject(new Error(message)) });
      if (scene.edits === "apply") done();
    });
  const placed = (id: string, times: TimeCalendarTimes) => () =>
    setEvents((all) =>
      all.map((event) => (event.id === id ? { ...event, start: times.start, end: times.end, allDay: times.allDay } : event)),
    );
  let added = 0;
  const add = (event: Omit<TimeCalendarEvent, "id">) => () => setEvents((all) => [...all, { ...event, id: `added ${++added}` }]);
  const edits: Partial<TimeCalendarProps> = scene.edits
    ? {
        onCreate: ({ title, kind, ...times }) => heard("create", title, times, add({ title, kind, ...times }), kind),
        onMove: (event, times) => heard("move", event.id, times, placed(event.id, times)),
        onResize: (event, times) => heard("resize", event.id, times, placed(event.id, times)),
        onCopy: (event, times) => heard("copy", event.id, times, add({ ...event, ...times })),
      }
    : {};
  const need = ({ from, to }: TimeCalendarRange, signal: AbortSignal) => {
    page.needs.push({ range: `${from} ${to}`, aborted: () => signal.aborted });
    if (scene.answers === undefined) return;
    const loading: TimeCalendarLoad = { from, to, state: "loading" };
    const without = (load: TimeCalendarLoad[] = []) => load.filter((range) => range !== loading);
    setLoad((load = []) => [...load, loading]);
    signal.addEventListener("abort", () => setLoad(without));
    setTimeout(() => signal.aborted || setLoad((load) => [...without(load), { from, to, state: "loaded" }]), scene.answers);
  };
  return (
    <LocaleProvider locale={scene.locale ?? "de"}>
      <TimeCalendarFrame
        clock={clock}
        views={scene.views === "real" ? real : trial}
        events={events()}
        timeZone={scene.timeZone ?? "Europe/Berlin"}
        now={scene.now ?? "2027-03-10T09:24:00Z"}
        weekStart={weekStart()}
        steps={steps()}
        times={scene.times}
        place={place()}
        load={load()}
        omitted={scene.omitted}
        loadDay={(date, signal) =>
          new Promise((answer, refuse) =>
            page.days.push({ date, aborted: () => signal.aborted, answer, refuse: () => refuse(new Error("offline")) }),
          )
        }
        open={open()}
        card={scene.card}
        onOpen={scene.opens ? (event) => page.opened.push(event.id) : undefined}
        onCheck={
          scene.checks
            ? (event, done) =>
                new Promise((answer, refuse) =>
                  page.checks.push({ id: event.id, done, answer, refuse: (message) => refuse(new Error(message)) }),
                )
            : undefined
        }
        {...(writes() ? edits : {})}
        createKinds={scene.createKinds}
        onCreateMore={
          scene.more ? ({ title, kind, ...times }) => page.heard.push(`more ${title} ${kind} ${plain(times).start}`) : undefined
        }
        eventMenu={
          scene.menus
            ? (event) => [
                { label: "Duplizieren", onClick: () => page.heard.push(`duplicate ${event.id}`) },
                { label: "Löschen", danger: true, onClick: () => page.heard.push(`delete ${event.id}`) },
              ]
            : undefined
        }
        freeMenu={
          scene.menus ? (times) => [{ label: "Raum buchen", onClick: () => page.heard.push(`room ${plain(times).start}`) }] : undefined
        }
        controller={(controller) => {
          page.controller = controller;
        }}
        onPlaceChange={(next, { history }) => {
          page.known = next;
          page.places.push([next, history]);
        }}
        onVisibleChange={({ from, to }) => page.ranges.push(`${from} ${to}`)}
        onNeed={need}
      />
    </LocaleProvider>
  );
};
