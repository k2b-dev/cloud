import { createSignal, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { prompts } from "../src/feedback/prompts";
import { LocaleProvider } from "../src/intl/locale";
import { Select } from "../src/v2/controls";
import { Menu } from "../src/v2/menu";
import { Dialog } from "../src/v2/overlays";
import { SegmentedControl } from "../src/v2/segmented";
import type { Calendar } from "../src/v2/time-calendar/calendar";
import type { browserClock } from "../src/v2/time-calendar/clock";
import type { watchPress } from "../src/v2/time-calendar/press";
import { TimeCalendarFrame } from "../src/v2/time-calendar/TimeCalendar";
import type {
  TimeCalendarCommand,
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
import { Toasts } from "../src/v2/toast";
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
  /** `Europe/Berlin`, on 10 March 2027 at 10:24. */
  timeZone?: string;
  now?: string;
  events?: TimeCalendarEvent[];
  load?: TimeCalendarLoad[];
  omitted?: Record<string, number>;
  /** `false`: the page cannot give the entries of a single day. */
  loadsDays?: boolean;
  lastDay?: string;
  /** The entry that the page has open. */
  open?: string;
  /** The color that today and the time it is take. */
  accent?: string;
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
  /** The page has a menu in the head that chooses calendars. Without one of them it shows a button instead of the days. */
  chooser?: readonly string[];
  /** The page has a menu and a select of its own beside the calendar. */
  around?: boolean;
  /** The calendar stands in an open dialog: one of the browser, or the one of v2. */
  inside?: "native" | "v2";
  /** Two calendars with the same events in `#one` and `#two`, and the page hides the second one. */
  twice?: boolean;
  /** Answers every request after so many ms, and says until then that the days are loading. */
  answers?: number;
  /** The time of gestures and motion only runs when the test says so, through `calendarPage.clock`. */
  manual?: boolean;
  /** Shows a `SegmentedControl` above the calendar, to compare the slider with. */
  segmented?: boolean;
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
  /** The id of the window behind each new entry and each "More details". */
  drafts: string[];
  /** What was sent on to the page's own form, dropped from outside, or chosen in a menu. */
  heard: string[];
  controller?: TimeCalendarController;
  /** The commands the calendar gave the page last. */
  commands: readonly TimeCalendarCommand[];
  /** The state behind the picture, as the parts of the calendar see it. */
  calendar?: Calendar;
  clock?: ManualClock;
  /** The application wants to go there, so the page adds the next `go`. */
  setPlace: (place: TimeCalendarPlace) => void;
  /** Only gives a place back, as an address or a store does. */
  giveBack: (place: TimeCalendarPlace) => void;
  setLoad: (load: TimeCalendarLoad[]) => void;
  setEvents: (events: TimeCalendarEvent[]) => void;
  setOmitted: (omitted: Record<string, number> | undefined) => void;
  setOpen: (id: string | undefined) => void;
  setWeekStart: (day: 0 | 1) => void;
  setSteps: (steps: TimeCalendarProps["steps"]) => void;
  /** `false`: from now on this person may not change anything any more. */
  setWrites: (writes: boolean) => void;
  /** Gives or takes the right to create. */
  setCreates: (allowed: boolean) => void;
  /** The page asks something in front of the calendar, in the dialog of either generation. */
  ask: (generation: "v1" | "v2") => void;
  /** Takes the calendar out of the page. */
  leave: () => void;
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
      // The first pictures for other sizes come after the one of the calendar itself, and each has a copy that is never measured.
      if (props.calendar.measured() || !window.calendarPage.calendar) window.calendarPage.calendar = props.calendar;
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
  const [omitted, setOmitted] = createSignal(scene.omitted);
  const [weekStart, setWeekStart] = createSignal(scene.weekStart);
  const [steps, setSteps] = createSignal(scene.steps);
  const [writes, setWrites] = createSignal(true);
  const clock = scene.manual ? manualClock() : undefined;
  const [open, setOpen] = createSignal(scene.open);
  const [creates, setCreates] = createSignal(true);
  const [there, setThere] = createSignal(true);
  const [chosen, setChosen] = createSignal(scene.chooser ?? []);
  const usual = ["Laden", "Lager"];
  let go = 0;
  const page: CalendarPage = {
    places: [],
    known: place(),
    ranges: [],
    needs: [],
    opened: [],
    days: [],
    checks: [],
    changes: [],
    drafts: [],
    heard: [],
    commands: [],
    clock,
    setPlace: (next) => page.giveBack({ ...next, go: ++go }),
    giveBack: (next) => {
      page.known = next;
      setPlace(next);
    },
    setLoad,
    setEvents,
    setOmitted,
    setOpen,
    setWeekStart,
    setSteps,
    setWrites,
    setCreates,
    ask: (generation) => void (generation === "v1" ? prompts.confirm("Sicher?") : Dialog.confirm({ title: "Sicher?", confirm: "Ja" })),
    leave: () => setThere(false),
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
        onCreate: ({ id, title, kind, ...times }) => {
          page.drafts.push(id);
          return heard("create", title, times, add({ title, kind, ...times }), kind);
        },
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
  const loadDay: TimeCalendarProps["loadDay"] = (date, signal) =>
    new Promise((answer, refuse) =>
      page.days.push({ date, aborted: () => signal.aborted, answer, refuse: () => refuse(new Error("offline")) }),
    );
  const check: TimeCalendarProps["onCheck"] = (event, done) =>
    new Promise((answer, refuse) => page.checks.push({ id: event.id, done, answer, refuse: (message) => refuse(new Error(message)) }));
  const more: TimeCalendarProps["onCreateMore"] = ({ id, title, kind, ...times }) => {
    page.drafts.push(id);
    page.heard.push(`more ${title} ${kind} ${plain(times).start}`);
  };
  const eventMenu: TimeCalendarProps["eventMenu"] = (event) => [
    { label: "Duplizieren", onClick: () => page.heard.push(`duplicate ${event.id}`) },
    { label: "Löschen", danger: true, onClick: () => page.heard.push(`delete ${event.id}`) },
  ];
  const freeMenu: TimeCalendarProps["freeMenu"] = (times) => [
    { label: "Raum buchen", onClick: () => page.heard.push(`room ${plain(times).start}`) },
  ];
  // Every prop is a condition with a call in it, as applications write them: Solid makes a memo on each read of one, and
  // the guard of the test browser fails a test in which the calendar reads one outside any owner.
  const given = () => true;
  const own = <T,>(value: T) => value;
  const [opened, setOpened] = createSignal(false);
  onMount(() => setOpened(true));
  const Frame = () => (
    <Show when={there()}>
      <TimeCalendarFrame
        clock={clock}
        views={scene.views === "real" ? real : trial}
        events={given() ? events() : []}
        timeZone={given() ? own(scene.timeZone ?? "Europe/Berlin") : ""}
        now={given() ? own(scene.now ?? "2027-03-10T09:24:00Z") : ""}
        weekStart={given() ? weekStart() : undefined}
        steps={given() ? steps() : undefined}
        times={given() ? own(scene.times) : undefined}
        place={given() ? place() : own(page.known)}
        load={given() ? load() : undefined}
        omitted={given() ? omitted() : undefined}
        lastDay={given() ? own(scene.lastDay) : undefined}
        loadDay={given() && scene.loadsDays !== false ? own(loadDay) : undefined}
        open={given() ? open() : undefined}
        accent={given() ? own(scene.accent) : undefined}
        onCommandsChange={
          given()
            ? own((commands: readonly TimeCalendarCommand[]) => {
                page.commands = commands;
              })
            : undefined
        }
        card={given() ? own(scene.card) : undefined}
        onOpen={scene.opens ? own((event: TimeCalendarEvent) => page.opened.push(event.id)) : undefined}
        onCheck={scene.checks ? own(check) : undefined}
        onCreate={creates() && writes() ? own(edits.onCreate) : undefined}
        onMove={writes() ? own(edits.onMove) : undefined}
        onResize={writes() ? own(edits.onResize) : undefined}
        onCopy={writes() ? own(edits.onCopy) : undefined}
        createKinds={given() ? own(scene.createKinds) : undefined}
        onCreateMore={scene.more ? own(more) : undefined}
        eventMenu={scene.menus ? own(eventMenu) : undefined}
        freeMenu={scene.menus ? own(freeMenu) : undefined}
        headControls={
          scene.chooser ? (
            <Menu
              icon="filter"
              label={`Kalender wählen: ${chosen().length} gewählt`}
              marked={chosen().join() !== usual.join()}
              items={[...usual, "Werkstatt"].map((name) => ({
                label: name,
                checked: chosen().includes(name),
                onClick: () => setChosen((all) => (all.includes(name) ? all.filter((other) => other !== name) : [...all, name].sort())),
              }))}
            />
          ) : undefined
        }
        instead={
          scene.chooser && !chosen().length ? (
            <button type="button" onClick={() => setChosen(usual)}>
              Übliche Kalender
            </button>
          ) : undefined
        }
        controller={
          given()
            ? own((controller: TimeCalendarController) => {
                page.controller = controller;
              })
            : undefined
        }
        onPlaceChange={
          given()
            ? own<TimeCalendarProps["onPlaceChange"]>((next, { history }) => {
                page.known = next;
                page.places.push([next, history]);
                if (scene.remembers) page.giveBack({ ...next, ...scene.remembers });
              })
            : undefined
        }
        onVisibleChange={given() ? own(({ from, to }: TimeCalendarRange) => page.ranges.push(`${from} ${to}`)) : undefined}
        onNeed={given() ? own(need) : undefined}
      />
    </Show>
  );
  return (
    <LocaleProvider locale={scene.locale ?? "de"}>
      <Show when={scene.segmented}>
        <SegmentedControl label="Ansicht" value="cards" options={segments} />
      </Show>
      <Show when={!scene.inside && !scene.twice}>
        <Frame />
      </Show>
      <Show when={scene.twice}>
        <div id="one" style={{ height: "100%" }}>
          <Frame />
        </div>
        <div id="two" style={{ height: "100%", display: "none" }}>
          <Frame />
        </div>
      </Show>
      <Show when={scene.inside === "native"}>
        <dialog ref={(dialog) => onMount(() => dialog.showModal())} style={{ width: "1000px", height: "700px" }}>
          <Frame />
        </dialog>
      </Show>
      <Show when={scene.inside === "v2"}>
        <Dialog title="Termin" stage open={opened()} onOpenChange={setOpened} foot={<button type="button">Fertig</button>}>
          <div style={{ height: "560px" }}>
            <Frame />
          </div>
        </Dialog>
      </Show>
      <Show when={scene.around}>
        <div style={{ position: "fixed", bottom: "0", right: "0", width: "200px" }}>
          <Menu label="Menü der Seite" items={[{ label: "Drucken", onClick: () => page.heard.push("print") }]} />
          <Select label="Raum" options={["Laden", "Lager"]} value="Laden" onChange={(room) => page.heard.push(room)} />
        </div>
      </Show>
      {/* The next page has the messages of its own frame. */}
      <Show when={!there()}>
        <Toasts />
      </Show>
    </LocaleProvider>
  );
};
