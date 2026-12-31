import { createComputed, on } from "solid-js";
import type { Calendar } from "./calendar";
import type { Clicks } from "./clicks";
import { afterAwake } from "./clock";
import { addMonths, clamp, type Day, dayOfKey, partsOfDay, startOfWeek } from "./days";
import type { Editing } from "./editing";
import { isOpenedByPage } from "./layers";
import { stepBeside } from "./steps";
import type { TimeCalendarStep } from "./types";
import type { Point } from "./zoom";

const WAY: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const STEPS: Readonly<Record<string, TimeCalendarStep>> = { 1: "day", 2: "week", 3: "month", 4: "year" };

/** The browser rolls the picture with them when the calendar leaves them to it and there is anything to roll. */
const ROLLING: ReadonlySet<string> = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
/** The browser has begun to roll with a key by then, if it does at all. */
const BEGINS = 250;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

/**
 * The keys of the calendar while the focus is in it. Nothing here works while someone types or a small window is open, and
 * with Ctrl or ⌘ they belong to the browser. Only Enter on a button or an event counts everywhere and with every held key.
 */
export const watchKeys = (root: HTMLElement, calendar: Calendar, clicks: Clicks, editing: Pick<Editing, "keys" | "open">) => {
  let pointer: Point | undefined;
  const moved = (event: PointerEvent) => {
    pointer = event.pointerType === "mouse" ? { x: event.clientX, y: event.clientY } : undefined;
  };
  const left = () => {
    pointer = undefined;
  };
  // Who works with the mouse sees no frame of the focus. The first key shows it.
  const pressed = () => {
    root.dataset.pointer = "";
  };

  /** Where the keyboard stands for a day: the day itself, and in the hours the chosen hour of the chosen day. */
  const dayCell = (day: Day) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${clicks.keyOf(day)}"][tabindex]`);
  /** A pointer that rests on the title, a button or the names of the days means no day: then the chosen one counts. */
  const isOnPicture = ({ x, y }: Point) => {
    const below = document.elementFromPoint(x, y)?.closest(".k2-tcal-area, .k2-tcal-weekdays");
    return !!below && below.matches(".k2-tcal-area") && root.contains(below);
  };
  const zoom = (by: 1 | -1) => {
    // The step beside the one that open zooming comes to rest at.
    calendar.endZoom();
    const next = stepBeside(calendar.step(), calendar.offered(), by);
    if (next) calendar.open(next, pointer && isOnPicture(pointer) ? { at: pointer } : {});
  };
  const everywhere = (key: string): (() => void) | undefined => {
    if (key === "+") return () => zoom(-1);
    if (key === "-") return () => zoom(1);
    const step = STEPS[key];
    if (step) return calendar.offered().some((offered) => offered === step) ? () => calendar.open(step) : undefined;
    if (key === "h") return calendar.goToNow;
    if (calendar.view() === "list") return undefined;
    if (key === "j") return () => calendar.turn(1);
    if (key === "k") return () => calendar.turn(-1);
    return undefined;
  };
  /** Keys on a day of the band or on one of its entries. */
  const inBand = (event: KeyboardEvent, target: HTMLElement): boolean => {
    const cell = target.closest<HTMLElement>("[data-day]");
    const small = calendar.view() === "phone";
    if (!cell || (calendar.view() !== "weeks" && !small)) return false;
    const id = target.dataset.entry;
    const entry = id === undefined ? undefined : clicks.entryOf(id);
    const chosen = calendar.day();
    const at = entry ? Math.min(Math.max(chosen, entry.first), entry.last) : dayOfKey(cell.dataset.day!);
    const monday = startOfWeek(at, calendar.weekStart());
    const page = event.key === "PageUp" ? -1 : event.key === "PageDown" ? 1 : 0;
    const way = WAY[event.key];
    const to =
      way !== undefined
        ? at + way
        : event.key === "Home"
          ? monday
          : event.key === "End"
            ? monday + 6
            : page
              ? addMonths(at, page)
              : undefined;
    if (to !== undefined) {
      if (page) calendar.goTo(to);
      else {
        calendar.choose(to);
        calendar.handle()?.reveal({ day: to });
      }
      dayCell(to)?.focus({ preventScroll: true });
      return true;
    }
    if (event.key !== " ") return false;
    // A phone lists the chosen day below the month already.
    if (target === cell && small) calendar.choose(at);
    else if (target === cell) clicks.listDay(cell.dataset.day!);
    else if (entry && (entry.task || entry.event.done !== undefined)) clicks.check(entry.id);
    else target.click();
    return true;
  };
  /** Keys on a day of the year. Enter and the space bar press it, which opens its month. */
  const inYear = (event: KeyboardEvent, target: HTMLElement): boolean => {
    const key = target.dataset.day;
    if (key === undefined || calendar.view() !== "year") return false;
    if (!(event.key in WAY) && !["PageUp", "PageDown", "Home", "End"].includes(event.key)) return false;
    // Years that still roll come to rest first, and the chosen day may then be another one.
    const chosen = calendar.day();
    calendar.begin();
    const at = calendar.day() === chosen ? dayOfKey(key) : calendar.day();
    const week = startOfWeek(at, calendar.weekStart());
    const page = event.key === "PageUp" ? -12 : event.key === "PageDown" ? 12 : 0;
    const way = WAY[event.key];
    const to = way !== undefined ? at + way : page ? addMonths(at, page) : { Home: week, End: week + 6 }[event.key];
    if (to === undefined) return false;
    if (partsOfDay(to)[0] !== partsOfDay(calendar.from())[0]) calendar.goTo(to, { glide: true });
    else {
      calendar.choose(to);
      calendar.handle()?.reveal({ day: to });
    }
    dayCell(to)?.focus({ preventScroll: true });
    return true;
  };
  /** Where the keyboard stands in the hours: the chosen hour of the chosen day. */
  const hourCell = () => root.querySelector<HTMLElement>(".k2-tcal-area [data-hour]");
  /** Keys in day and week: the arrows go by day and hour, on the hour itself or on an entry of the chosen day. */
  const inHours = (event: KeyboardEvent, target: HTMLElement): boolean => {
    const cursor = hourCell();
    const id = target.dataset.entry;
    if (!cursor || calendar.view() !== "hours" || (target !== cursor && id === undefined && target.dataset.more === undefined))
      return false;
    const way = WAY[event.key];
    const page = event.key === "PageUp" ? -1 : event.key === "PageDown" ? 1 : 0;
    if (way !== undefined || page) {
      const [days, hours] = page ? [page * (calendar.step() === "day" ? 1 : 7), 0] : Math.abs(way!) === 1 ? [way!, 0] : [0, way! / 7];
      const day = calendar.day() + days;
      const minute = clamp(Number(cursor.dataset.hour) + hours, 0, 23) * 60;
      calendar.handle()?.reveal({ day, ...(!page && { minute }) });
      calendar.choose(day);
      cursor.focus({ preventScroll: true });
      return true;
    }
    if (event.key !== " ") return false;
    const entry = id === undefined ? undefined : clicks.entryOf(id);
    if (target === cursor) clicks.listDay(clicks.keyOf(calendar.day()));
    else if (entry && (entry.task || entry.event.done !== undefined)) clicks.check(entry.id);
    else target.click();
    return true;
  };
  let cancelWatch = () => {};
  /**
   * The next scroll of what `target` lies in closes the small window. Whether the browser rolls with a key depends on the
   * system, the keys held with it and the room that is left, so only the picture can tell. The band alone cannot say that it
   * was a key and not its own way to a whole week.
   */
  const closeOnScroll = (target: Element) => {
    cancelWatch();
    const shown = calendar.window();
    const scrolled = ({ target: scroller }: Event) => {
      if (!(scroller instanceof Element) || !scroller.contains(target)) return;
      cancelWatch();
      if (calendar.window() === shown) calendar.closeWindow({ back: false });
    };
    root.addEventListener("scroll", scrolled, { capture: true, passive: true });
    const cancel = afterAwake(calendar.clock, BEGINS, () => cancelWatch());
    cancelWatch = () => {
      cancel();
      root.removeEventListener("scroll", scrolled, { capture: true });
      cancelWatch = () => {};
    };
  };
  const down = (event: KeyboardEvent) => {
    if (isTyping(event.target)) return;
    delete root.dataset.pointer;
    if (event.defaultPrevented || isOpenedByPage(event.target)) return;
    const done = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "Enter" && pressIt(event)) return;
    // It stands in front of the window for something new, when both are open.
    if (calendar.window()) {
      if (event.key === " " && pressIt(event)) return;
      // The focus is back in the picture, and a new movement closes the window.
      const { target } = event;
      if (ROLLING.has(event.key) && target instanceof Element && target.closest(".k2-tcal-area")) closeOnScroll(target);
      return;
    }
    if (editing.open()) return;
    if (editing.keys(event, clicks)) return done();
    if (event.ctrlKey || event.metaKey || event.altKey || !(event.target instanceof HTMLElement)) return;
    if (inBand(event, event.target) || inYear(event, event.target) || inHours(event, event.target)) return done();
    if (event.key === " " && pressIt(event)) return;
    if (event.repeat || (event.shiftKey && event.key !== "+")) return;
    const run = everywhere(event.key.toLowerCase());
    if (!run) return;
    done();
    run();
  };
  /**
   * After every change of the place a focused day is the chosen one, or the one where the Tab key stops when someone only
   * rolled past the chosen day. So the next key counts for what the picture shows, whatever led there. An entry keeps the
   * focus while someone only rolls and it still shows, and so does "+n more", which can stand for one. `id` and `key`: the
   * entry that had it before, and its day.
   */
  const follow = (chose: boolean, id: string | undefined, key: string | undefined) => {
    // Its week, year or view is gone. An entry can stand in the new picture as well, or behind "+n more" of its day.
    if (!document.activeElement || document.activeElement === document.body) clicks.nearest(id, key)?.focus({ preventScroll: true });
    const focused = document.activeElement;
    const cell = focused instanceof HTMLElement && root.contains(focused) && focused.closest<HTMLElement>(".k2-tcal-area [data-day]");
    if (!cell) return;
    const entry = focused.dataset.entry === undefined ? undefined : clicks.entryOf(focused.dataset.entry);
    const isDay = !entry && focused.dataset.more === undefined;
    const own = dayOfKey(cell.dataset.day!);
    const [first, last] = [entry?.first ?? own, entry?.last ?? own];
    const [{ from, to }, chosen] = [calendar.visible(), calendar.day()];
    const shows = chosen >= from && chosen < to;
    // The hours keep the page that leaves beside the new one, hidden from everyone.
    if (!focused.closest("[aria-hidden]")) {
      if (shows && first <= chosen && last >= chosen) return;
      if ((!shows || (!isDay && !chose)) && first < to && last >= from) return;
    }
    (shows ? dayCell(chosen) : clicks.nearest(undefined, undefined))?.focus({ preventScroll: true });
  };
  // It hears of the change before anything is drawn anew, while the day that leaves still has the focus.
  createComputed(
    on(
      [calendar.visible, calendar.day, calendar.view],
      ([, day], before) => {
        const chose = before?.[1] !== day;
        const focused = document.activeElement;
        if (!(focused instanceof HTMLElement) || !root.querySelector(".k2-tcal-area")?.contains(focused)) return;
        const { entry, more } = focused.dataset;
        const key = entry === undefined ? more : focused.closest<HTMLElement>("[data-day]")?.dataset.day;
        queueMicrotask(() => follow(chose, entry, key));
      },
      { defer: true },
    ),
  );
  /**
   * The one rule for what has no address, for events as well as for buttons: a new tab needs an address, so Enter with a held
   * key does the same as without. With an address it belongs to the browser. A button gets Enter alone, or with Shift, from
   * the browser as well, but not always with the other keys. The space bar presses an event.
   */
  const pressIt = (event: KeyboardEvent): boolean => {
    const { target } = event;
    const held = event.ctrlKey || event.metaKey || event.altKey;
    if (target instanceof HTMLButtonElement) {
      if (event.key !== "Enter" || !held) return false;
      event.preventDefault();
      // Keys that are still down from an event would press "Open" in the card that they have just opened.
      if (!event.repeat) target.click();
      return true;
    }
    if (!(target instanceof HTMLAnchorElement) || target.dataset.entry === undefined) return false;
    if (event.key === "Enter" && target.href) return false;
    event.preventDefault();
    if (event.key === " " && clicks.entryOf(target.dataset.entry)?.task) clicks.check(target.dataset.entry);
    else target.click();
    return true;
  };
  root.addEventListener("keydown", down);
  root.addEventListener("pointermove", moved);
  root.addEventListener("pointerleave", left);
  root.addEventListener("pointerdown", pressed, true);
  return () => {
    cancelWatch();
    root.removeEventListener("keydown", down);
    root.removeEventListener("pointermove", moved);
    root.removeEventListener("pointerleave", left);
    root.removeEventListener("pointerdown", pressed, true);
  };
};
