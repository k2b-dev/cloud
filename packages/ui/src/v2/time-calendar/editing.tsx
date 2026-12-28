import { type Accessor, createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { Calendar } from "./calendar";
import { CalendarMenu } from "./calendar-menu";
import type { SaveChange } from "./changes";
import type { Clicks } from "./clicks";
import { CreateWindow } from "./create-window";
import { createCreating, nextTimes } from "./creating";
import { DAY_MINUTES, dayOfKey } from "./days";
import { watchDoubleClicks } from "./double-click";
import { createMarks } from "./marks";
import { createPlus } from "./plus";
import { FINGER_WOBBLE, type Pressed } from "./press";
import { createSaving, type Saving } from "./saving";
import { halfHour, oneHour, quarter, type Times, wholeDay } from "./target";
import type { TimeCalendarController } from "./types";
import type { Point } from "./zoom";

/** What the calendar's other parts need of creating. */
export type Editing = ReturnType<typeof createEditing>;

/**
 * Creating an entry and the menu. It is written once for all views, on what `ViewHandle` offers, and is there only where
 * the application takes new entries.
 */
export const createEditing = (calendar: Calendar, save: SaveChange) => {
  const marks = createMarks(calendar);
  type Attached = { root: HTMLElement; area: HTMLElement; clicks: Clicks };
  const [attached, setAttached] = createSignal<Attached>();
  const saving: Saving = createSaving(calendar, save);
  const creating = createCreating(calendar, {
    marks,
    saving: () => saving,
    focusDay: () => attached()?.clicks.nearest(undefined, undefined),
    endPress: () => attached()?.clicks.press.cancel(),
  });

  /** Where someone clicked or went with the keyboard last. */
  let touched = false;
  const chosen = () => {
    if (!touched) return undefined;
    const cursor = attached()?.root.querySelector<HTMLElement>(".k2-tcal-area [data-hour]");
    return { day: calendar.day(), ...(cursor && { hour: Number(cursor.dataset.hour) }) };
  };
  /** The free day or time below a point, where something new can go. `timed` makes times of a minute of the calendar. */
  const freeAt = (target: EventTarget | null, at: Point, timed: (minute: number) => Times): Times | undefined => {
    if (!(target instanceof Element) || creating.draft() || !creating.allowed() || calendar.kept()) return undefined;
    if (!attached()?.area.contains(target) || target.closest("a, button, .k2-tcal-times, .k2-tcal-corner")) return undefined;
    if (!["weeks", "hours", "phone"].includes(calendar.view())) return undefined;
    const spot = calendar.handle()?.spotAt(at, true);
    if (!spot) return undefined;
    return spot.minute === undefined ? wholeDay(spot.day) : timed(spot.day * DAY_MINUTES + spot.minute);
  };
  let cancelOpen = () => {};
  /** A finger that holds still on free time marks it, and creates there once it is let go. Pulling it away does nothing yet. */
  const lift = (event: PointerEvent): Pressed["lift"] => {
    if (event.pointerType !== "touch") return undefined;
    const times = freeAt(event.target, { x: event.clientX, y: event.clientY }, (minute) => quarter(minute, calendar.zone()));
    if (!times) return undefined;
    return (start) => ({
      move(at) {
        if (Math.hypot(at.x - start.x, at.y - start.y) > FINGER_WOBBLE) attached()?.clicks.press.cancel();
        else marks.show({ times, title: calendar.words().messages.newEvent, as: "drawn" });
      },
      drop() {
        // Once the browser is done with letting go: it would close a window that opens before that.
        cancelOpen = calendar.clock.after(0, () => {
          // The page can hide the calendar while the finger holds. A window that nobody sees would wait there.
          if (!calendar.isHidden()) creating.open(times);
          if (!creating.draft()) marks.clear();
        });
      },
      cancel: marks.clear,
    });
  };

  const attach = (root: HTMLElement, area: HTMLElement, clicks: Clicks) => {
    setAttached({ root, area, clicks });
    createPlus(root, area, calendar, creating);
    // The browser may tell nobody that a finger let go of something that the page has hidden.
    createEffect(on(calendar.appeared, () => clicks.press.cancel(), { defer: true }));
    const unwatch = watchDoubleClicks(
      area,
      calendar.clock,
      (target, at) => (calendar.phone() ? undefined : freeAt(target, at, (minute) => oneHour(halfHour(minute), calendar.zone()))),
      (times) => creating.open(times),
    );
    // A slow page answers a tap itself and swallows the click that comes after it, so letting go counts as well.
    const touch = (event: Event) => {
      if (event instanceof PointerEvent && event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest(".k2-tcal-area [data-day]")) touched = true;
    };
    area.addEventListener("click", touch);
    area.addEventListener("pointerup", touch);
    area.addEventListener("keydown", touch, true);
    const controller: Pick<TimeCalendarController, "create" | "createTimes"> = {
      create: (kind) => creating.open(nextTimes(calendar, chosen()), kind && { kind }),
      createTimes: () => creating.timesFor(nextTimes(calendar, chosen()), "event"),
    };
    onCleanup(() => {
      cancelOpen();
      unwatch();
      area.removeEventListener("click", touch);
      area.removeEventListener("pointerup", touch);
      area.removeEventListener("keydown", touch, true);
      marks.clear();
    });
    return controller;
  };

  /** Enter or `n` on a day or an hour. True when the key did something. */
  const keys = (event: KeyboardEvent): boolean => {
    const { target } = event;
    if (!(target instanceof HTMLElement) || event.ctrlKey || event.metaKey || event.altKey) return false;
    if ((event.key !== "Enter" && event.key !== "n") || event.shiftKey || event.repeat || !creating.allowed()) return false;
    const { day, hour, entry } = target.dataset;
    if (day === undefined || entry !== undefined || !["weeks", "hours", "phone"].includes(calendar.view())) return false;
    creating.open(nextTimes(calendar, { day: dayOfKey(day), ...(hour !== undefined && { hour: Number(hour) }) }));
    return true;
  };

  return {
    creating,
    marks,
    attach,
    keys,
    lift,
    /** A window for something new is open, so that no key and no click means the picture below it. */
    open: (): boolean => creating.draft() !== undefined,
    attached: attached as Accessor<Attached | undefined>,
  };
};

/** The window for creating and the menu, beside the picture and not in it. */
export const EditingLayer = (props: { editing: Editing }) => {
  const { editing } = props;
  // The menu needs the elements of the calendar, which only the browser has.
  const [live, setLive] = createSignal(false);
  onMount(() => setLive(true));
  return (
    <>
      <CreateWindow creating={editing.creating} marks={editing.marks} />
      <Show when={live() && editing.attached()}>
        {(attached) => (
          <CalendarMenu root={attached().root} area={attached().area} clicks={attached().clicks} creating={editing.creating} />
        )}
      </Show>
    </>
  );
};
