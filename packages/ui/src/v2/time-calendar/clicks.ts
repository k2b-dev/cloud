import type { Calendar } from "./calendar";
import type { SaveChange } from "./changes";
import { clamp, dayOfKey, keyOfDay } from "./days";
import type { Entry } from "./entries";
import { canCheck } from "./entry";
import { watchPress } from "./press";

const closest = (target: EventTarget | null, name: string): HTMLElement | undefined =>
  (target instanceof Element && target.closest<HTMLElement>(`[data-${name}]`)) || undefined;

/**
 * What a click means, for every view and the small windows: an entry shows its card, a ring checks off, "+n more" lists
 * its day, a week opens, and a free day is chosen. Elements only say in `data-*` what they are.
 */
export const watchClicks = (root: HTMLElement, calendar: Calendar, save: SaveChange) => {
  const entryOf = (id: string): Entry | undefined => calendar.index().get(id) ?? calendar.lent().get(id);
  // An entry over several weeks also stands in the pages beside the one in front.
  const find = (id: string) => {
    const name = `[data-entry="${CSS.escape(id)}"]`;
    return (
      root.querySelector<HTMLElement>(`.k2-tcal-area [data-front] ${name}`) ??
      root.querySelector<HTMLElement>(`.k2-tcal-area ${name}`) ??
      undefined
    );
  };
  const dayCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"]`) ?? undefined;
  const focusCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"][tabindex]`) ?? undefined;
  const anyDay = () => root.querySelector<HTMLElement>('.k2-tcal-area [data-day][tabindex="0"]') ?? undefined;
  /** Where the focus goes for an entry or a day: the entry, "+n more" of its day, the day, or the day where Tab stops. */
  const nearest = (id: string | undefined, key: string | undefined) =>
    (id === undefined ? undefined : find(id)) ??
    (key === undefined ? undefined : (root.querySelector<HTMLElement>(`.k2-tcal-area [data-more="${key}"]`) ?? focusCell(key))) ??
    anyDay();

  /** What was pressed went away with its picture. The focus goes on to the chosen day, so that the keys still work. */
  const refocus = () => {
    if (!root.contains(document.activeElement)) anyDay()?.focus({ preventScroll: true });
  };

  const check = (id: string) => {
    const entry = entryOf(id);
    const onCheck = calendar.props.onCheck;
    if (!entry || !onCheck || !canCheck(calendar, entry)) return;
    const done = !entry.event.done;
    void save({ ...entry.event, done }, async () => onCheck(entry.event, done));
  };
  /** True when the calendar does it itself, instead of the browser following the link. */
  const open = (id: string, element: HTMLElement, x?: number, pressed?: DOMRect): boolean => {
    const entry = entryOf(id);
    if (!entry) return true;
    if (calendar.props.card === false) {
      if (entry.event.busy) return true;
      calendar.closeWindow(true);
      if (!calendar.props.onOpen) return entry.event.href === undefined;
      calendar.props.onOpen(entry.event);
      return true;
    }
    const list = calendar.window();
    if (list?.kind === "day" && element.closest(".k2-tcal-window")) {
      const { left } = element.getBoundingClientRect();
      calendar.openWindow({ kind: "card", entry, anchor: list.anchor, x: left + 24 });
      return true;
    }
    const beside = element.dataset.look === "block";
    const now = () => (element.isConnected ? element : find(id));
    // New events can push it behind "+n more" between pressing and letting go. Its card then stands at its day.
    const day = keyOfDay(clamp(calendar.from(), entry.first, entry.until));
    calendar.openWindow(
      {
        kind: "card",
        entry,
        anchor: () => (now() ?? dayCell(day))?.getBoundingClientRect(),
        pressed,
        beside,
        ...(x !== undefined && { x }),
      },
      () => now() ?? nearest(undefined, day),
    );
    return true;
  };
  const listDay = (key: string, back?: HTMLElement, pressed?: DOMRect) => {
    calendar.openWindow({ kind: "day", day: dayOfKey(key), anchor: () => dayCell(key)?.getBoundingClientRect(), pressed }, () =>
      back?.isConnected ? back : nearest(undefined, key),
    );
  };

  type Meant = { element: HTMLElement; run: (x?: number, pressed?: DOMRect) => boolean };
  /** The element that a click on `target` means, and what the click does. True when the browser has nothing left to do. */
  const meant = (target: EventTarget | null): Meant | undefined => {
    const does = (element: HTMLElement, run: (pressed?: DOMRect) => void): Meant => ({
      element,
      run: (_x, pressed) => {
        run(pressed);
        return true;
      },
    });
    const ring = closest(target, "check");
    if (ring) return does(ring, () => check(ring.dataset.check!));
    const entry = closest(target, "entry");
    if (entry) return { element: entry, run: (x, pressed) => open(entry.dataset.entry!, entry, x, pressed) };
    const more = closest(target, "more");
    if (more) return does(more, (pressed) => listDay(more.dataset.more!, more, pressed));
    const week = closest(target, "open-week");
    if (week) {
      return does(week, () => {
        const [start, day] = [dayOfKey(week.dataset.openWeek!), calendar.day()];
        calendar.open("week", { day: day >= start && day < start + 7 ? day : start });
        refocus();
      });
    }
    const single = closest(target, "open-day");
    if (single) {
      return does(single, () => {
        calendar.open("day", { day: dayOfKey(single.dataset.openDay!) });
        refocus();
      });
    }
    const day = closest(target, "day");
    return day && does(day, () => calendar.choose(dayOfKey(day.dataset.day!)));
  };

  const press = watchPress(root, calendar.clock, (event) => {
    const what = meant(event.target);
    if (!what) return undefined;
    const { element, run } = what;
    const pressed = element.getBoundingClientRect();
    return {
      on: {
        element,
        click: () => {
          if (!run(event.clientX, pressed)) (element.isConnected ? element : find(element.dataset.entry!))?.click();
        },
      },
    };
  });

  const click = (event: MouseEvent) => {
    const what = meant(event.target);
    if (!what) return;
    // A new tab or window is the browser's.
    const aside = event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
    const link = what.element.dataset.entry !== undefined;
    if (link && aside) return;
    if (what.run(event.detail ? event.clientX : undefined) && link) event.preventDefault();
  };
  /** The whole title for the pointer where the picture cuts it. */
  const hover = (event: PointerEvent) => {
    const entry = closest(event.target, "entry");
    const title = entry?.querySelector<HTMLElement>(".k2-tcal-title");
    if (!entry || !title) return;
    const cut = title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight + 2;
    if (cut) entry.title = title.textContent?.trim() ?? "";
    else entry.removeAttribute("title");
  };
  root.addEventListener("click", click);
  root.addEventListener("pointerover", hover);
  return {
    check,
    listDay: (key: string) => listDay(key, focusCell(key)),
    entryOf,
    find,
    nearest,
    keyOf: keyOfDay,
    dispose() {
      press.dispose();
      root.removeEventListener("click", click);
      root.removeEventListener("pointerover", hover);
    },
  };
};
export type Clicks = ReturnType<typeof watchClicks>;
