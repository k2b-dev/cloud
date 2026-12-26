import { type Accessor, createSignal, onCleanup, onMount, Show } from "solid-js";
import type { Calendar } from "./calendar";
import { CalendarMenu } from "./calendar-menu";
import { type Carry, createCarry } from "./carry";
import type { SaveChange } from "./changes";
import type { Clicks } from "./clicks";
import { CreateWindow } from "./create-window";
import { canCreate, createCreating, nextTimes } from "./creating";
import { DAY_MINUTES, dayOfKey, dayOfMinute } from "./days";
import { canMove, canResize } from "./entry";
import { createMarks } from "./marks";
import { createPlus } from "./plus";
import { type Press, watchPress } from "./press";
import { createSaving, type Saving } from "./saving";
import { halfHour, nudged, oneHour, wholeDay } from "./target";
import type { TimeCalendarController } from "./types";

/** What the calendar's other parts need of everything that changes an entry. */
export type Editing = ReturnType<typeof createEditing>;

/**
 * Everything that changes an entry by hand: moving, changing its length, creating, the menu and Undo. It is written once
 * for all views, on what `ViewHandle` offers, and is there only where the application takes such changes.
 */
export const createEditing = (calendar: Calendar, save: SaveChange) => {
  const marks = createMarks(calendar);
  type Attached = { root: HTMLElement; area: HTMLElement; clicks: Clicks };
  const [attached, setAttached] = createSignal<Attached>();
  const find = (id: string) => attached()?.clicks.find(id);
  const saving: Saving = createSaving(calendar, save, find);
  const creating = createCreating(calendar, { marks, saving: () => saving, focusDay: () => attached()?.clicks.anyDay() });
  let carry: Carry | undefined;

  /** Where someone clicked or went with the keyboard last. */
  let touched = false;
  const chosen = () => {
    if (!touched) return undefined;
    const cursor = attached()?.root.querySelector<HTMLElement>(".k2-tcal-area [data-hour]");
    return { day: calendar.day(), ...(cursor && { hour: Number(cursor.dataset.hour) }) };
  };
  const createAt = (event: MouseEvent) => {
    const { target } = event;
    if (!(target instanceof Element) || creating.draft() || calendar.phone() || !["weeks", "hours"].includes(calendar.view())) return;
    if (target.closest("a, button, .k2-tcal-times, .k2-tcal-corner")) return;
    const spot = calendar.handle()?.spotAt({ x: event.clientX, y: event.clientY }, true);
    if (!spot) return;
    creating.open(
      spot.minute === undefined ? wholeDay(spot.day) : oneHour(spot.day * DAY_MINUTES + halfHour(spot.minute), calendar.zone()),
    );
  };

  const attach = (root: HTMLElement, area: HTMLElement, clicks: Clicks, press: Press) => {
    setAttached({ root, area, clicks });
    carry = createCarry({
      root,
      area,
      calendar,
      marks,
      saving,
      entryOf: clicks.entryOf,
      find,
      stop: () => {
        press.cancel();
        outside?.cancel();
      },
      drawn(times) {
        // The times stay marked, and the window opens once the browser is done with letting go: it would close one that
        // opens before that.
        marks.show({ times, title: calendar.words().messages.newEvent, as: "drawn" });
        cancelOpen = calendar.clock.after(0, () => creating.open(times));
      },
    });
    let cancelOpen = () => {};
    let outside: Press | undefined;
    createPlus(root, area, calendar, creating);
    // A slow page answers a tap itself and swallows the click that comes after it, so letting go counts as well.
    const touch = (event: Event) => {
      if (event instanceof PointerEvent && event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest(".k2-tcal-area [data-day]")) touched = true;
    };
    area.addEventListener("dblclick", createAt);
    area.addEventListener("click", touch);
    area.addEventListener("pointerup", touch);
    area.addEventListener("keydown", touch, true);
    const controller: Pick<TimeCalendarController, "create" | "createTimes" | "dragIn"> = {
      create: (kind) => creating.open(nextTimes(calendar, chosen()), kind && { kind }),
      createTimes: () => creating.timesFor(nextTimes(calendar, chosen()), "event"),
      dragIn(event, item, onDrop) {
        const lift = carry?.incoming(item, (times) => onDrop(creating.timesFor(times, item.kind ?? "event")));
        if (!lift) return;
        // Presses outside of the calendar are nobody's business until something is dragged in.
        outside ??= watchPress(document.documentElement, calendar.clock, () => undefined);
        outside.take(event, { lift });
      },
    };
    onCleanup(() => {
      cancelOpen();
      outside?.dispose();
      area.removeEventListener("dblclick", createAt);
      area.removeEventListener("click", touch);
      area.removeEventListener("pointerup", touch);
      area.removeEventListener("keydown", touch, true);
      marks.clear();
    });
    return controller;
  };

  /** Alt and an arrow on an entry, and Enter or `n` on a day or an hour. True when the key did something. */
  const keys = (event: KeyboardEvent, clicks: Clicks): boolean => {
    const { target } = event;
    if (!(target instanceof HTMLElement) || event.ctrlKey || event.metaKey) return false;
    const hours = calendar.view() === "hours";
    const id = target.dataset.entry;
    if (event.altKey) {
      if (id === undefined || !event.key.startsWith("Arrow") || !["weeks", "hours", "phone"].includes(calendar.view())) return false;
      const entry = clicks.entryOf(id);
      const end = event.shiftKey;
      if (!entry || !(end ? canResize(calendar, entry) : canMove(calendar, entry))) return false;
      const next = nudged(entry, event.key, { hours, end }, calendar.zone());
      if (!next) return true;
      void saving.change(entry, next, end ? "size" : "move");
      const day = dayOfMinute(next.from);
      calendar.handle()?.reveal({ day, ...(hours && !entry.bar && !entry.allDay && { minute: next.from - day * DAY_MINUTES }) });
      calendar.choose(day);
      clicks.find(id)?.focus({ preventScroll: true });
      return true;
    }
    if ((event.key !== "Enter" && event.key !== "n") || event.shiftKey || event.repeat || !canCreate(calendar)) return false;
    const { day, hour } = target.dataset;
    if (day === undefined || id !== undefined || !["weeks", "hours", "phone"].includes(calendar.view())) return false;
    creating.open(nextTimes(calendar, { day: dayOfKey(day), ...(hour !== undefined && { hour: Number(hour) }) }));
    return true;
  };

  return {
    creating,
    marks,
    attach,
    keys,
    /** What a press could pick up or draw. */
    lift: (event: PointerEvent) => carry?.pressed(event),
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
