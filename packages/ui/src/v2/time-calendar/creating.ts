import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { DAY_MINUTES, dayOfMinute } from "./days";
import { spanDays, timesOf } from "./entries";
import type { Marks } from "./marks";
import type { Saving } from "./saving";
import { oneHour, type Times, wholeDay } from "./target";
import type { TimeCalendarDraft, TimeCalendarTimes } from "./types";

export type NewKind = NonNullable<TimeCalendarDraft["kind"]>;

/** A new entry that has no title yet. */
export type Draft = {
  readonly times: Times;
  /** Where the window stands in a view that marks nothing. */
  readonly near?: DOMRect;
  readonly back?: () => HTMLElement | undefined;
};

export const canCreate = (calendar: Calendar): boolean => calendar.props.onCreate !== undefined;
const kindsOf = (calendar: Calendar): readonly NewKind[] => calendar.props.createKinds ?? ["event"];

let made = 0;

/**
 * What is about to be created. It belongs to the calendar and not to a view, so that rolling, new data, another width or
 * another view leave the window and everything typed into it where they are.
 */
export const createCreating = (
  calendar: Calendar,
  options: { marks: Marks; saving: () => Saving; focusDay: () => HTMLElement | undefined },
) => {
  const toast = useToast();
  const [draft, setDraft] = createSignal<Draft>();
  const [title, setTitle] = createSignal("");
  const [kind, setKind] = createSignal<NewKind>("event");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const typed = createMemo(() => draft() !== undefined && title().trim() !== "");

  // Nothing that would take the text away works while there is some.
  createEffect(on(typed, (now) => now && onCleanup(calendar.keep())));

  const close = (back = false) => {
    const closed = untrack(draft);
    if (!closed) return;
    options.marks.clear();
    batch(() => {
      setDraft(undefined);
      setTitle("");
      setError(undefined);
      setBusy(false);
    });
    if (back) (closed.back?.() ?? options.focusDay())?.focus({ preventScroll: true });
  };
  const shown = (): Parameters<Marks["show"]>[0] | undefined => {
    const now = untrack(draft);
    const t = untrack(calendar.words).messages;
    return (
      now && {
        times: now.times,
        title: untrack(kind) === "task" ? t.newTask : t.newEvent,
        as: "drawn",
      }
    );
  };
  /** The times for the application. A task is due when it begins. */
  const timesFor = (times: Times, what: NewKind): TimeCalendarTimes => {
    const found = timesOf(times, untrack(calendar.zone));
    return what === "task" ? { ...found, end: found.start } : found;
  };
  const current = (): TimeCalendarDraft | undefined => {
    const now = untrack(draft);
    return now && { ...timesFor(now.times, untrack(kind)), title: untrack(title).trim(), kind: untrack(kind) };
  };

  return {
    draft,
    title,
    setTitle,
    kind,
    setKind,
    kinds: () => kindsOf(calendar),
    busy,
    error,
    typed,
    close,
    /** Marks the times in the picture again, after something below them moved. */
    mark() {
      const marked = shown();
      if (marked && !untrack(busy)) options.marks.show(marked);
    },
    open(times: Times, { kind: wanted, near }: { kind?: NewKind; near?: DOMRect } = {}) {
      if (!untrack(() => canCreate(calendar))) return;
      const before = document.activeElement;
      const back = () => (before instanceof HTMLElement && before.isConnected && before !== document.body ? before : undefined);
      calendar.closeWindow();
      batch(() => {
        // What was typed into another one stays, and only its time changes.
        if (!untrack(typed)) {
          setTitle("");
          const kinds = untrack(() => kindsOf(calendar));
          setKind(wanted && kinds.includes(wanted) ? wanted : (kinds[0] ?? "event"));
        }
        setError(undefined);
        setBusy(false);
        setDraft({ times, near, back });
      });
    },
    async submit() {
      const sent = current();
      const now = untrack(draft);
      const { onCreate } = calendar.props;
      if (!sent?.title || !now || !onCreate || untrack(busy)) return;
      const task = sent.kind === "task";
      batch(() => {
        setBusy(true);
        setError(undefined);
      });
      options.marks.clear();
      const outcome = await options
        .saving()
        .create({ ...sent, ...(task && { end: undefined }), id: `new ${++made}` }, () => onCreate(sent));
      const mine = untrack(draft) === now;
      if (typeof outcome === "object" && !mine) {
        const { failed: reason } = outcome;
        return void toast(reason, { status: "bad" });
      }
      if (!mine) return;
      if (outcome === "saved") {
        calendar.choose(dayOfMinute(now.times.from));
        close();
        options.focusDay()?.focus({ preventScroll: true });
        return;
      }
      batch(() => {
        setBusy(false);
        if (typeof outcome === "object") setError(outcome.failed);
      });
    },
    /** The page goes on with what was typed. */
    more() {
      const sent = current();
      if (!sent) return;
      close();
      calendar.props.onCreateMore?.(sent);
    },
    /** The times in one line, as the window says them. */
    when(): string {
      const now = draft();
      if (!now) return "";
      const task = kind() === "task";
      const { from, to } = now.times;
      return calendar
        .words()
        .when({ ...now.times, task, clockEnd: to, ...spanDays({ ...now.times, task }, calendar.zone()), from }, { year: false });
    },
    timesFor,
  };
};
export type Creating = ReturnType<typeof createCreating>;

/** Where something new goes without a pointer: the chosen day or hour, or today at the next full hour. */
export const nextTimes = (calendar: Calendar, at: { day: number; hour?: number } | undefined): Times => {
  const zone = calendar.zone();
  if (at) return at.hour === undefined ? wholeDay(at.day) : oneHour(at.day * DAY_MINUTES + at.hour * 60, zone);
  if (!calendar.times()) return wholeDay(calendar.today());
  return oneHour((Math.floor(calendar.now() / 60) + 1) * 60, zone);
};
