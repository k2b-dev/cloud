import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { useToast } from "../toast";
import type { Calendar } from "./calendar";
import { DAY_MINUTES, dayOfMinute } from "./days";
import { editMessages } from "./edit-messages";
import { spanDays, timesOf } from "./entries";
import type { Marks } from "./marks";
import type { Saving } from "./saving";
import { oneHour, type Times, wholeDay } from "./target";
import type { TimeCalendarDraft, TimeCalendarTimes } from "./types";

export type NewKind = NonNullable<TimeCalendarDraft["kind"]>;

/** A new entry that has no title yet. */
export type Draft = {
  /** Stays while the window goes on with what was typed. */
  readonly id: string;
  readonly times: Times;
  /** Where the window stands in a view that marks nothing. */
  readonly near?: DOMRect;
  readonly back?: () => HTMLElement | undefined;
};

const kindsOf = (calendar: Calendar): readonly NewKind[] => calendar.props.createKinds ?? ["event"];

/**
 * What is about to be created. It belongs to the calendar and not to a view, so that rolling, new data, another width or
 * another view leave the window and everything typed into it where they are.
 */
export const createCreating = (
  calendar: Calendar,
  options: {
    marks: Marks;
    saving: () => Saving;
    focusDay: () => HTMLElement | undefined;
    /** Ends a press that is still down. The window that opens beside it would otherwise get its day when it lets go. */
    endPress: () => void;
  },
) => {
  const toast = useToast();
  const allowed = createMemo(() => calendar.props.onCreate !== undefined);
  const [draft, setDraft] = createSignal<Draft>();
  const [title, setTitle] = createSignal("");
  const [wish, setKind] = createSignal<NewKind>("event");
  /** The application can take a kind back while the window is open. */
  const kind = createMemo((): NewKind => (kindsOf(calendar).includes(wish()) ? wish() : (kindsOf(calendar)[0] ?? "event")));
  const [busy, setBusy] = createSignal(false);
  const [refused, setError] = createSignal<string>();
  /** Why it cannot be created as it stands. */
  const error = () => {
    if (busy()) return undefined;
    return allowed() ? refused() : editMessages(calendar.words().locale).notAllowed;
  };
  const typed = createMemo(() => draft() !== undefined && title().trim() !== "");

  // Nothing that would take the text away works while there is some.
  createEffect(on(typed, (now) => now && onCleanup(calendar.keep())));
  // Whoever may not create any more needs no window for it, but keeps what is typed already.
  createEffect(on([allowed, typed], ([can, text]) => !can && !text && close(true), { defer: true }));
  let gone = false;
  onCleanup(() => {
    gone = true;
  });

  /** Something new was asked for while the last one is still on its way to the application. */
  let next: (() => void) | undefined;
  const close = (back = false) => {
    next = undefined;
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
    const zone = untrack(calendar.zone);
    const found = timesOf(times, zone);
    // The night has an hour twice when the clock goes back. What begins in it takes the later one if it only then lasts as
    // long as the clock says.
    const start = found.end.getTime() - (times.to - times.from) * 60_000;
    if (!times.allDay && start > found.start.getTime() && zone.wallOf(start) === times.from) found.start = new Date(start);
    return what === "task" ? { ...found, end: found.start } : found;
  };
  let drafts = 0;
  const current = (): TimeCalendarDraft | undefined => {
    const now = untrack(draft);
    return now && { ...timesFor(now.times, untrack(kind)), id: now.id, title: untrack(title).trim(), kind: untrack(kind) };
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
    /** Whether the application lets anyone create here. */
    allowed,
    typed,
    close,
    /** Marks the times in the picture again, after something below them moved. */
    mark() {
      const marked = shown();
      if (marked && !untrack(busy)) options.marks.show(marked);
    },
    open(times: Times, how: { kind?: NewKind; near?: DOMRect } = {}) {
      if (!untrack(allowed)) return;
      // The window still needs its text, because the application can refuse it.
      if (untrack(busy)) {
        next = () => this.open(times, how);
        return;
      }
      options.endPress();
      calendar.closeWindow();
      const { kind: wanted, near } = how;
      const before = document.activeElement;
      const back = () => (before instanceof HTMLElement && before.isConnected && before !== document.body ? before : undefined);
      batch(() => {
        // What was typed into another one stays, and only its time changes.
        const kept = untrack(typed) ? untrack(draft)?.id : undefined;
        if (!untrack(typed)) {
          setTitle("");
          setKind(wanted ?? untrack(() => kindsOf(calendar))[0] ?? "event");
        }
        setError(undefined);
        setBusy(false);
        setDraft({ id: kept ?? `draft ${++drafts}`, times, near, back });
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
        .create({ ...sent, ...(task && { end: undefined }), id: calendar.makeId("new") }, () => onCreate(sent));
      const mine = !gone && untrack(draft) === now;
      if (typeof outcome === "object" && !mine) {
        const { failed: reason } = outcome;
        return void toast(editMessages(untrack(calendar.words).locale).refused({ title: sent.title, reason }), { status: "bad" });
      }
      if (!mine) return;
      const after = next;
      next = undefined;
      if (outcome === "saved") {
        const day = dayOfMinute(now.times.from);
        const { from, to } = untrack(calendar.visible);
        // Someone can have gone on to other weeks meanwhile, and works in another field of the page.
        if (day >= from && day < to) calendar.choose(day);
        close();
        if (!document.activeElement || document.activeElement === document.body) options.focusDay()?.focus({ preventScroll: true });
        return after?.();
      }
      batch(() => {
        setBusy(false);
        if (typeof outcome === "object") setError(outcome.failed);
      });
    },
    /** The page goes on with what was typed. The focus is on the day by then, so the form of the page gives it back there. */
    more() {
      const sent = current();
      // One that is on its way would be there twice.
      if (!sent || untrack(busy)) return;
      close(true);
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
