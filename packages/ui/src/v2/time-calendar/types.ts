import type { JSX } from "solid-js";
import type { MenuEntry } from "../menu";
import type { DataColor } from "../palette";

/**
 * The contract of `TimeCalendar`: everything an application gives it and hears from it. What the parts of the calendar
 * share among themselves is in `view.ts`.
 *
 * Days cross this border as `YYYY-MM-DD` in the calendar's zone, times as instants (`Date`).
 */

/** How much time is in view, from little to much, and beside that axis the list. */
export type TimeCalendarStep = "day" | "week" | "2weeks" | "3weeks" | "4weeks" | "month" | "year" | "list";

/** Days in the calendar's zone, `to` exclusive. */
export type TimeCalendarRange = { from: string; to: string };

/** When an entry is. */
export type TimeCalendarTimes = {
  start: Date;
  /** Exclusive: for whole days the midnight after the last day. A task has no length, its end is its start. */
  end: Date;
  allDay: boolean;
};

export type TimeCalendarEvent = {
  /** Unique within the calendar and kept across reloads. Every occurrence of a series has its own. */
  id: string;
  title: string;
  /**
   * An instant (`Date`, or ISO with an offset), a wall time in the calendar's zone (`2027-03-10T09:30`), or a day
   * (`2027-03-10`). An entry without a readable start is left out.
   */
  start: Date | string;
  /** Exclusive, as in `TimeCalendarTimes`. Without it an entry with a time gets one hour of room and stays on its day. */
  end?: Date | string;
  /** Defaults to true when `start` is a day. */
  allDay?: boolean;
  /** `task` is due at `start` and takes no time: a ring and a title without a tint. Defaults to `event`. */
  kind?: "event" | "task";
  /**
   * The ring that checks an entry off. A task always has one. On an event, `true` or `false` adds one, such as for a
   * task planned into a time slot.
   */
  done?: boolean;
  /** Further text by importance, such as the place and the people. The first line is the place in the small card. */
  lines?: readonly string[];
  /** A Tabler name without `ti-`, before the title. */
  icon?: string;
  /** A name of the v2 data palette. Defaults to `blue`. */
  tone?: DataColor;
  /** Any hex color; it comes before `tone`. The calendar works out readable shades, also for white, black and yellow. */
  color?: string;
  /** Further hex colors as small dots behind the title, such as those of more tags. The first three show. */
  dots?: readonly string[];
  /** A small flag behind the title, such as for a high priority. The label is its text for a screen reader. */
  flag?: { label: string; high?: boolean };
  /** The entry's own page. It makes the entry a link, so a middle click opens a new tab. */
  href?: string;
  /** Part of a series: shows the repeat sign. Its changes offer no Undo, because the application asks what to change. */
  repeats?: boolean;
  /** The reader may only know that the time is taken: a lock, gray, and nothing to open or change. */
  busy?: boolean;
  /**
   * What the reader may do with this entry. Every field defaults to true, and none of them allows what the calendar has
   * no callback for (`onMove`, `onResize`, `onCheck`).
   */
  can?: { move?: boolean; resize?: boolean; check?: boolean };
};

/** What the calendar shows, enough to come back to exactly this picture. */
export type TimeCalendarPlace = {
  step: TimeCalendarStep;
  /** The day the reader looks at. It stays in the picture when the step changes. */
  date: string;
  /** The first day in the picture. Leave it out to open where `date` belongs, such as a month at its first week. */
  from?: string;
  /**
   * Whether `date` lay outside of the picture, because the person had rolled on. The calendar tells it only where `step`,
   * `date` and `from` do not say it, as on a low page. Give it back with them: it decides whether a smaller page moves on
   * to the day.
   */
  away?: boolean;
  /** Day and week: height of an hour in px. Worth remembering per device; the calendar keeps it within its limits. */
  hourHeight?: number;
  /** Day and week: the time at the upper edge, in minutes since midnight. */
  minute?: number;
  /**
   * Only from the application, and never told: the calendar goes to this place when the number is higher than every one it
   * got before. A counter does.
   */
  go?: number;
};

export type TimeCalendarPlaceChange = {
  /**
   * What the address does with it: `push` for another step (a whole zoom gesture is one), `replace` for everything
   * else. The calendar reports only once the picture rests.
   */
  history: "push" | "replace";
};

/**
 * The state of loading for some days. Days that no entry names were not asked for yet. Days that are asked for again after
 * a failure need `loading`, which counts before `failed`: whoever only names them as failed says that they failed again.
 */
export type TimeCalendarLoad = TimeCalendarRange & { state: "loaded" | "loading" | "failed" };

/**
 * The answer to a change. The calendar shows the change at once and holds it until the promise settles:
 * - resolved: the change stands, and `events` shows it by then or soon after. Until then the calendar goes on showing it, also when
 *   other events arrive that still hold the old state;
 * - resolved with `false`: the person changed their mind, such as in a question about a series; it goes back in silence;
 * - rejected: it goes back, and the calendar says so with the message of the error.
 */
export type TimeCalendarAnswer = Promise<unknown>;

/**
 * The answer to a new event or a copy, as `TimeCalendarAnswer`. Resolve with the event you made, or only its `id`: what the
 * calendar shows stays until `events` holds this id. Without an id it looks for a new event with the same title and time.
 *
 * An event that `events` never holds, such as one behind a filter, does not stay for good: 30 seconds after the answer it
 * goes, once other events have come.
 */
export type TimeCalendarNewAnswer = Promise<{ readonly id: string } | boolean | void>;

/** What the small window for creating sends. */
export type TimeCalendarDraft = TimeCalendarTimes & {
  /**
   * Stays the same while its window is open, so another try after a failure can be told from another entry. "More details"
   * has it too. Only this calendar knows it: it is no id to store.
   */
  id: string;
  title: string;
  kind: "event" | "task";
};

/** A task or an event dragged in from outside the calendar, such as from a list below it. */
export type TimeCalendarIncoming = {
  title: string;
  kind?: "event" | "task";
  color?: string;
  /** The length it gets where it lands on a time. */
  minutes: number;
};

/** A deed of the calendar for the page's shortcuts, its command palette and its help. */
export type TimeCalendarCommand = {
  /** Unique on the page, such as `calendar.today`. */
  id: string;
  label: string;
  /** A key such as `h`, or modifiers and a key such as `shift+n`. */
  shortcut?: string;
  /** One sentence for the palette and the help. */
  description?: string;
  icon?: string;
  run: () => void;
};

/** What the page can start from its own controls. */
export type TimeCalendarController = {
  /** Opens the window for creating at the day last touched, else today at the next full hour. */
  create: (kind?: "event" | "task") => void;
  /** Where `create` would put a new entry, for a form of the page's own. */
  createTimes: () => TimeCalendarTimes;
  /**
   * Follows a pointer that pressed something outside the calendar, shows where it would land, and calls `onDrop` there.
   * Escape and a release outside the calendar cancel.
   */
  dragIn: (event: PointerEvent, item: TimeCalendarIncoming, onDrop: (times: TimeCalendarTimes) => void) => void;
  /** Opens the help with the shortcuts; resolves when it closes. */
  openShortcuts: () => Promise<void>;
};

export type TimeCalendarProps = {
  /** The name of the calendar for a screen reader. Defaults to "Calendar". */
  label?: string;
  /** The hex color of what the calendar belongs to, for the mark of today. Defaults to blue. */
  accent?: string;
  /**
   * Entries of the loaded days, in any order. A new array with the same contents draws nothing again.
   *
   * Every change needs a new object for its event, and a new list or `Date` where one of those changed. An event that is
   * changed in place, as a store of Solid does, keeps its old title and time in the picture: looking for such a change
   * would cost more than a frame with some thousand events. From a store, pass copies, also of the lists and objects in an
   * event that you use: `events={store.events.map((event) => ({ ...event, lines: [...(event.lines ?? [])] }))}`.
   */
  events: readonly TimeCalendarEvent[];

  /** IANA zone for days and clock. */
  timeZone: string;
  /** Sunday (0) or Monday (1). Defaults to Monday. */
  weekStart?: 0 | 1;
  /** The server's clock when it rendered, so that server and browser draw the same today. The calendar goes on from it, and from a newer one, with the time that passes. */
  now: Date | string;

  /**
   * The steps the application offers, in any order. Too little room hides some for the time being. One step alone shows
   * no slider, and without `list` there is no button for it. Defaults to all.
   */
  steps?: readonly TimeCalendarStep[];
  /** `false` for entries that only have days: no step "day", and the week shows days instead of hours. */
  times?: boolean;
  /**
   * Where the calendar opens. From there it moves by itself and tells `onPlaceChange` where it stands. Afterwards only a
   * place with a higher `go` moves it, also to the very same place. So Back, a link and a button of the application need a
   * new `go`. Any other place changes nothing, neither the days nor the height of an hour nor the time.
   */
  place: TimeCalendarPlace;
  onPlaceChange?: (place: TimeCalendarPlace, change: TimeCalendarPlaceChange) => void;
  /** The days in the picture, once it rests, also for the first picture. For a count beside the page's filters. */
  onVisibleChange?: (range: TimeCalendarRange) => void;

  /**
   * What is loaded, loading or failed. Leave it out when `events` holds everything there is. An answer adds its days to
   * the ones that are there: days that no entry names any more are asked for again.
   */
  load?: readonly TimeCalendarLoad[];
  /**
   * Asks for days that are not loaded, once the picture rests, and again when the person presses "Retry". The signal
   * aborts when the person has moved on. The answer arrives through `events` and `load`. Each call names days that are not
   * on their way yet. Where some between them are, it calls once for the days before and once for those after.
   */
  onNeed?: (range: TimeCalendarRange, signal: AbortSignal) => void;
  /**
   * The day of the last entry there is, when the application knows it: after it the list says that nothing is planned.
   * Without it the list goes on asking, and only says until when it has looked.
   */
  lastDay?: string;
  /** Entries per day that the first picture left out of `events`; "+n more" counts them. */
  omitted?: Readonly<Record<string, number>>;
  /**
   * All entries of one day, for the list behind "+n more" while `omitted` names that day. An open list asks again when that
   * number changes, when an event of that day changes in `events`, and when any event comes or goes there. It shows the
   * answer to its last request and gives up the ones before.
   */
  loadDay?: (date: string, signal: AbortSignal) => Promise<readonly TimeCalendarEvent[]>;

  /** The id of the open entry, which is marked and kept in the picture. */
  open?: string;
  /** A click on an entry, or "Open" in the small card. Without it `href` is followed. */
  onOpen?: (event: TimeCalendarEvent) => void;
  /** `false`: a click opens at once instead of showing the small card first. */
  card?: boolean;

  /** Without it there is no way to create anything here. */
  onCreate?: (draft: TimeCalendarDraft) => TimeCalendarNewAnswer;
  /** What the window for creating can make. Defaults to events only. */
  createKinds?: readonly ("event" | "task")[];
  /** "More details" in the window for creating: the page goes on with what was typed. */
  onCreateMore?: (draft: TimeCalendarDraft) => void;
  onMove?: (event: TimeCalendarEvent, next: TimeCalendarTimes) => TimeCalendarAnswer;
  /** Alt held while letting go: the entry stays, and a copy goes to `next`. */
  onCopy?: (event: TimeCalendarEvent, next: TimeCalendarTimes) => TimeCalendarNewAnswer;
  onResize?: (event: TimeCalendarEvent, next: TimeCalendarTimes) => TimeCalendarAnswer;
  onCheck?: (event: TimeCalendarEvent, done: boolean) => TimeCalendarAnswer;

  /**
   * The page's own controls, in the head before "Today", such as a `Menu` that chooses what the calendar shows. A button
   * without words looks like the calendar's own beside it. Without it the head has no such place.
   */
  headControls?: JSX.Element;
  /**
   * Stands in place of the days while it is there, such as an `Empty` that says why there is nothing to show. The head
   * stays and works, so a menu in `headControls` stays open.
   */
  instead?: JSX.Element;

  /** Entries of the menu on an event. Without any, the browser's own menu opens. */
  eventMenu?: (event: TimeCalendarEvent) => readonly MenuEntry[];
  /** Entries of the menu on free time, after the calendar's own "New event", "Open day" and "Open week". */
  freeMenu?: (times: TimeCalendarTimes) => readonly MenuEntry[];

  /** Receives the calendar's commands whenever they change, to register them with the page's shortcuts. */
  onCommandsChange?: (commands: readonly TimeCalendarCommand[]) => void;
  /** Receives the calendar's controller once it is in the page. */
  controller?: (controller: TimeCalendarController) => void;
};
