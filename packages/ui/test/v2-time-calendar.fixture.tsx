import { createSignal, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { SegmentedControl } from "../src/v2/segmented";
import type { Calendar } from "../src/v2/time-calendar/calendar";
import type { browserClock } from "../src/v2/time-calendar/clock";
import type { watchPress } from "../src/v2/time-calendar/press";
import { TimeCalendarFrame } from "../src/v2/time-calendar/TimeCalendar";
import type {
  TimeCalendarEvent,
  TimeCalendarLoad,
  TimeCalendarPlace,
  TimeCalendarProps,
  TimeCalendarRange,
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
  /** Where the picture begins, as an address has it after someone rolled on. */
  from?: string;
  /** The page gives every place back it hears of, together with this, as one that remembers how tall an hour was. */
  remembers?: Partial<TimeCalendarPlace>;
  /** Views that only draw days (`trial`), or the real ones. */
  views?: "trial" | "real";
  steps?: TimeCalendarProps["steps"];
  times?: boolean;
  weekStart?: 0 | 1;
  events?: TimeCalendarEvent[];
  load?: TimeCalendarLoad[];
  /** Answers every request after so many ms, and says until then that the days are loading. */
  answers?: number;
  /** The time of gestures and motion only runs when the test says so, through `calendarPage.clock`. */
  manual?: boolean;
  /** Shows a `SegmentedControl` above the calendar, to compare the slider with. */
  segmented?: boolean;
};

/** What the page heard from the calendar, and how a test changes what it gives. */
export type CalendarPage = {
  places: [TimeCalendarPlace, string][];
  ranges: string[];
  needs: { range: string; aborted: () => boolean }[];
  /** The state behind the picture, as the parts of the calendar see it. */
  calendar?: Calendar;
  clock?: ManualClock;
  setPlace: (place: TimeCalendarPlace) => void;
  setLoad: (load: TimeCalendarLoad[]) => void;
  setEvents: (events: TimeCalendarEvent[]) => void;
  setWeekStart: (day: 0 | 1) => void;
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

const segments = [
  { value: "rows", label: "Zeilen" },
  { value: "cards", label: "Karten" },
  { value: "board", label: "Tafel" },
];

export const TimeCalendarScene = (props: { scene: CalendarScene }) => {
  const { scene } = props;
  const [place, setPlace] = createSignal<TimeCalendarPlace>({
    step: scene.step ?? "week",
    date: scene.date ?? "2027-03-17",
    ...(scene.from !== undefined && { from: scene.from }),
    ...scene.remembers,
  });
  const [load, setLoad] = createSignal(scene.load);
  const [events, setEvents] = createSignal(scene.events ?? []);
  const [weekStart, setWeekStart] = createSignal(scene.weekStart);
  const clock = scene.manual ? manualClock() : undefined;
  const page: CalendarPage = { places: [], ranges: [], needs: [], clock, setPlace, setLoad, setEvents, setWeekStart };
  if (!isServer) window.calendarPage = page;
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
      <Show when={scene.segmented}>
        <SegmentedControl label="Ansicht" value="cards" options={segments} />
      </Show>
      <TimeCalendarFrame
        clock={clock}
        views={scene.views === "real" ? real : trial}
        events={events()}
        timeZone="Europe/Berlin"
        now="2027-03-10T09:24:00Z"
        weekStart={weekStart()}
        steps={scene.steps}
        times={scene.times}
        place={place()}
        load={load()}
        onPlaceChange={(next, { history }) => {
          page.places.push([next, history]);
          if (scene.remembers) setPlace({ ...next, ...scene.remembers });
        }}
        onVisibleChange={({ from, to }) => page.ranges.push(`${from} ${to}`)}
        onNeed={need}
      />
    </LocaleProvider>
  );
};
