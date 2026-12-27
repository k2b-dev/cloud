import type { Calendar } from "./calendar";
import type { SaveChange } from "./changes";
import { clamp, dayOfKey, keyOfDay } from "./days";
import type { Entry } from "./entries";
import { canCheck } from "./entry";
import { titleOfNew } from "./layers";
import { type Pressed, watchPress } from "./press";

const closest = (target: EventTarget | null, name: string): HTMLElement | undefined =>
  (target instanceof Element && target.closest<HTMLElement>(`[data-${name}]`)) || undefined;

/**
 * What a click means, for every view and the small windows: an entry shows its card, a ring checks off, "+n more" lists
 * its day, a week opens, and a free day is chosen. Elements only say in `data-*` what they are.
 */
export const watchClicks = (
  root: HTMLElement,
  calendar: Calendar,
  save: SaveChange,
  editing: { lift: (event: PointerEvent) => Pressed["lift"] },
) => {
  const entryOf = (id: string): Entry | undefined => calendar.entry(id) ?? calendar.lentEntry(id);
  // An entry over several weeks also stands in the pages beside the one in front.
  const find = (id: string) => {
    const name = `[data-entry="${CSS.escape(calendar.entry(id)?.id ?? id)}"]`;
    return (
      root.querySelector<HTMLElement>(`.k2-tcal-area [data-front] ${name}`) ??
      root.querySelector<HTMLElement>(`.k2-tcal-area ${name}`) ??
      undefined
    );
  };
  const dayCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"]`) ?? undefined;
  const focusCell = (key: string) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${key}"][tabindex]`) ?? undefined;
  const anyDay = () => root.querySelector<HTMLElement>('.k2-tcal-area [data-day][tabindex="0"]') ?? undefined;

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
  const open = (id: string, element: HTMLElement, x?: number): boolean => {
    const entry = entryOf(id);
    if (!entry) return true;
    if (calendar.props.card === false) {
      if (entry.event.busy || calendar.isMade(entry.id)) return true;
      calendar.closeWindow();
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
      { kind: "card", entry, anchor: () => (now() ?? dayCell(day))?.getBoundingClientRect(), beside, ...(x !== undefined && { x }) },
      () => titleOfNew(root) ?? now() ?? anyDay(),
    );
    return true;
  };
  const listDay = (key: string, back?: HTMLElement) => {
    calendar.openWindow(
      { kind: "day", day: dayOfKey(key), anchor: () => dayCell(key)?.getBoundingClientRect() },
      () => titleOfNew(root) ?? (back?.isConnected ? back : (focusCell(key) ?? anyDay())),
    );
  };

  /** The element that a click on `target` means, and what the click does. True when the browser has nothing left to do. */
  const meant = (target: EventTarget | null): { element: HTMLElement; run: (x?: number) => boolean } | undefined => {
    const does = (element: HTMLElement, run: () => void) => ({
      element,
      run: () => {
        run();
        return true;
      },
    });
    // It knows itself what it creates, as every click on it says.
    const plus = closest(target, "plus");
    if (plus) return does(plus, () => plus.click());
    const ring = closest(target, "check");
    if (ring) return does(ring, () => check(ring.dataset.check!));
    const entry = closest(target, "entry");
    if (entry) return { element: entry, run: (x) => open(entry.dataset.entry!, entry, x) };
    const more = closest(target, "more");
    if (more) return does(more, () => listDay(more.dataset.more!, more));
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

  /**
   * Whoever clicks on something else is done with what was moved last, and what they clicked on stays in view instead. The
   * ring of a task belongs to it, although it stands beside its element.
   */
  const goOn = ({ dataset }: HTMLElement) => {
    if (calendar.moved()) calendar.setMoved(dataset.entry ?? dataset.check);
  };

  const press = watchPress(root, calendar.clock, (event) => {
    const what = meant(event.target);
    const lift = editing.lift(event);
    if (!what) return lift && { lift };
    const { element, run } = what;
    const x = event.clientX;
    return {
      ...(lift && { lift }),
      on: {
        element,
        click: () => {
          goOn(element);
          if (!run(x)) (element.isConnected ? element : find(element.dataset.entry!))?.click();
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
    goOn(what.element);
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
    press,
    check,
    listDay: (key: string) => listDay(key, focusCell(key)),
    entryOf,
    find,
    anyDay,
    refocus,
    keyOf: keyOfDay,
    dispose() {
      press.dispose();
      root.removeEventListener("click", click);
      root.removeEventListener("pointerover", hover);
    },
  };
};
export type Clicks = ReturnType<typeof watchClicks>;
