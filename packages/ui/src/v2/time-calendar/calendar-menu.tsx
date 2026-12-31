import { createEffect, on, onCleanup } from "solid-js";
import { AreaMenu, type MenuEntry } from "../menu";
import { useCalendar } from "./calendar";
import type { Clicks } from "./clicks";
import type { Creating } from "./creating";
import { DAY_MINUTES, dayOfKey, dayOfMinute } from "./days";
import { editMessages } from "./edit-messages";
import { onceCovered, onceHidden } from "./layers";
import { halfHour, oneHour, type Times, wholeDay } from "./target";

/** The menu of the calendar: the application's own on an entry, and creating and opening on a day or an hour. */
export const CalendarMenu = (props: { root: HTMLElement; area: HTMLElement; clicks: Clicks; creating: Creating }) => {
  const calendar = useCalendar();
  const { root, area, clicks, creating } = props;
  const t = () => editMessages(calendar.words().locale);
  let origin: (() => HTMLElement | undefined) | undefined;
  let marked: HTMLElement | undefined;
  /**
   * The focus goes to what the menu belongs to before it opens. A right click alone leaves it where it was, or nowhere, and
   * then a window that the menu opens has no place in the calendar to give it back to.
   */
  const standAt = (place: () => HTMLElement | undefined) => {
    origin = place;
    place()?.focus({ preventScroll: true });
  };
  let close = () => {};
  /** Nothing closes the menu any more, because it is closed already. */
  let stays = () => {};

  const mark = (element: HTMLElement | undefined) => {
    marked?.removeAttribute("data-menu-open");
    marked = element;
    marked?.setAttribute("data-menu-open", "");
  };
  onCleanup(() => {
    stays();
    mark(undefined);
  });
  // It would go on offering something new to someone who may not create any more.
  createEffect(on(creating.allowed, () => close(), { defer: true }));

  /** The times below a point or at the element with the focus; nothing where there is no free time. */
  const timesAt = (target: Element, event: MouseEvent): Times | undefined => {
    const cursor = target.closest<HTMLElement>("[data-hour]");
    if (cursor) return oneHour((dayOfKey(cursor.dataset.day!) * 24 + Number(cursor.dataset.hour)) * 60, calendar.zone());
    if (target.closest(".k2-tcal-weekdays, .k2-tcal-times, .k2-tcal-corner")) return undefined;
    // From the keyboard there is no point, only the element.
    const spot = event.clientX || event.clientY ? calendar.handle()?.spotAt({ x: event.clientX, y: event.clientY }) : undefined;
    if (spot?.minute !== undefined) return oneHour(spot.day * DAY_MINUTES + halfHour(spot.minute), calendar.zone());
    const key = target.closest<HTMLElement>("[data-open-week]")?.dataset.openWeek ?? target.closest<HTMLElement>("[data-day]")?.dataset.day;
    const day = key === undefined ? spot?.day : dayOfKey(key);
    return day === undefined || Number.isNaN(day) ? undefined : wholeDay(day);
  };
  const freeEntries = (times: Times, near: DOMRect): readonly MenuEntry[] => {
    const words = calendar.words();
    const day = dayOfMinute(times.from);
    const entries: MenuEntry[] = [];
    if (creating.allowed()) {
      for (const kind of creating.kinds()) {
        const name = kind === "task" ? words.messages.newTask : words.messages.newEvent;
        entries.push({
          label: times.allDay
            ? t().newOn({ kind: name, day: words.date(day, { year: false, weekday: false }) })
            : t().newAt({ kind: name, time: words.time(times.from) }),
          icon: kind === "task" ? "circle-plus" : "plus",
          onClick: () => creating.open(times, { kind, near }),
        });
      }
    }
    const opens = (["day", "week"] as const).filter((step) => step !== calendar.step() && calendar.offered().includes(step));
    if (entries.length && opens.length) entries.push("separator");
    for (const step of opens) {
      entries.push({
        label: step === "day" ? t().openDay : t().openWeek,
        icon: step === "day" ? "calendar-event" : "calendar-week",
        onClick: () => {
          calendar.open(step, { day });
          clicks.refocus();
        },
      });
    }
    const more = calendar.props.freeMenu?.(creating.timesFor(times, "event")) ?? [];
    if (entries.length && more.length) entries.push("separator");
    return [...entries, ...more];
  };

  const entriesFor = (event: MouseEvent): readonly MenuEntry[] | undefined => {
    const { target } = event;
    if (!(target instanceof Element) || creating.draft() || (event instanceof PointerEvent && event.pointerType === "touch"))
      return undefined;
    // The ring of a task stands beside its element and belongs to it.
    const link = target.closest<HTMLElement>("[data-entry], [data-check]");
    if (link) {
      const id = (link.dataset.entry ?? link.dataset.check)!;
      const entry = clicks.entryOf(id);
      const entries = entry && !entry.event.busy && !calendar.isMade(id) ? calendar.props.eventMenu?.(entry.event) : undefined;
      if (!entries?.length) return undefined;
      standAt(() => clicks.inPicture(link) ?? clicks.nearest(id, undefined));
      const { previousElementSibling: before } = link;
      mark(link.dataset.check !== undefined && before instanceof HTMLElement ? before : link);
      return entries;
    }
    if (!area.contains(target)) return undefined;
    const times = timesAt(target, event);
    if (!times) return undefined;
    // As a click there does.
    calendar.choose(dayOfMinute(times.from));
    if (!times.allDay) calendar.handle()?.stand?.(times.from % DAY_MINUTES);
    standAt(() => clicks.nearest(undefined, undefined));
    mark(undefined);
    return freeEntries(times, new DOMRect(event.clientX, event.clientY, 0, 0));
  };
  return (
    <AreaMenu
      area={root}
      label={t().actions}
      entriesFor={entriesFor}
      onOpenChange={(open, shut) => {
        close = shut;
        stays();
        stays = () => {};
        if (!open) return mark(undefined);
        calendar.closeWindow();
        const ends = [
          calendar.closeOnRoll(close),
          // It stands outside of the calendar, so it would stay when the page hides that, or behind a dialog that opens again.
          onceHidden(calendar.clock, root, close),
          onceCovered(root, close),
        ];
        stays = () => {
          for (const end of ends) end();
        };
      }}
      focusAfter={() => root.querySelector<HTMLElement>(".k2-tcal-new-title") ?? origin?.()}
    />
  );
};
