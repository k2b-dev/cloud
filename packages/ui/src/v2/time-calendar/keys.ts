import { createEffect, on } from "solid-js";
import type { Calendar } from "./calendar";
import type { Clicks } from "./clicks";
import { addMonths, clamp, type Day, dayOfKey, partsOfDay, startOfWeek } from "./days";
import type { Editing } from "./editing";
import { stepBeside } from "./steps";
import type { TimeCalendarStep } from "./types";
import type { Point } from "./zoom";

const WAY: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const STEPS: Readonly<Record<string, TimeCalendarStep>> = { 1: "day", 2: "week", 3: "month", 4: "year" };

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

/**
 * The keys of the calendar while the focus is in it. Nothing here works while someone types or a small window is open, and
 * with Ctrl or ⌘ they belong to the browser.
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

  const dayCell = (day: Day) => root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${clicks.keyOf(day)}"]`);
  const zoom = (by: 1 | -1) => {
    const next = stepBeside(calendar.step(), calendar.offered(), by);
    if (next) calendar.open(next, pointer && { at: pointer });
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
  /** Keys in day and week: the arrows go by day and hour, on the hour itself or on an entry of the chosen day. */
  const inHours = (event: KeyboardEvent, target: HTMLElement): boolean => {
    const cursor = root.querySelector<HTMLElement>(".k2-tcal-area [data-hour]");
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
  /** Keys on a day of the year. Enter and the space bar press it, which opens its month. */
  const inYear = (event: KeyboardEvent, target: HTMLElement): boolean => {
    const key = target.dataset.day;
    if (key === undefined || calendar.view() !== "year") return false;
    const at = dayOfKey(key);
    const week = startOfWeek(at, calendar.weekStart());
    const page = event.key === "PageUp" ? -12 : event.key === "PageDown" ? 12 : 0;
    const way = WAY[event.key];
    const to = way !== undefined ? at + way : page ? addMonths(at, page) : { Home: week, End: week + 6 }[event.key];
    if (to === undefined) return false;
    if (partsOfDay(to)[0] !== partsOfDay(at)[0]) calendar.goTo(to, { glide: true });
    else {
      calendar.choose(to);
      calendar.handle()?.reveal({ day: to });
    }
    root.querySelector<HTMLElement>(`.k2-tcal-area [data-day="${clicks.keyOf(to)}"]`)?.focus({ preventScroll: true });
    return true;
  };
  const down = (event: KeyboardEvent) => {
    if (isTyping(event.target)) return;
    delete root.dataset.pointer;
    if (event.defaultPrevented) return;
    const done = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (editing.open()) return;
    if (calendar.window()) {
      // An entry without an address is no link, so the browser does not press it.
      if (event.key === "Enter" || event.key === " ") pressEntry(event);
      return;
    }
    if (editing.keys(event, clicks)) return done();
    if (event.ctrlKey || event.metaKey || event.altKey || !(event.target instanceof HTMLElement)) return;
    if (inBand(event, event.target) || inHours(event, event.target) || inYear(event, event.target)) return done();
    if ((event.key === "Enter" || event.key === " ") && pressEntry(event)) return;
    if (event.repeat || (event.shiftKey && event.key !== "+")) return;
    const run = everywhere(event.key.toLowerCase());
    if (!run) return;
    done();
    const cell = calendar.view() === "weeks" && event.target.closest<HTMLElement>(".k2-tcal-area [data-day]");
    run();
    if (cell && calendar.view() === "weeks") follow(cell, event.target);
    clicks.refocus();
  };
  /** The focus goes to the day that a key chose, because the week it stands in can leave the band now. */
  const follow = (cell: HTMLElement, target: HTMLElement) => {
    const entry = target.dataset.entry === undefined ? undefined : clicks.entryOf(target.dataset.entry);
    const from = dayOfKey(cell.dataset.day!);
    const day = calendar.day();
    if (target.isConnected && day >= (entry?.first ?? from) && day <= (entry?.last ?? from)) return;
    dayCell(day)?.focus({ preventScroll: true });
  };
  const pressEntry = (event: KeyboardEvent): boolean => {
    if (!(event.target instanceof HTMLAnchorElement) || event.target.dataset.entry === undefined) return false;
    if (event.key === "Enter" && event.target.href) return false;
    event.preventDefault();
    if (event.key === " " && clicks.entryOf(event.target.dataset.entry)?.task) clicks.check(event.target.dataset.entry);
    else event.target.click();
    return true;
  };
  // An entry that new data puts on another day is another element there. The focus goes along.
  let focused: string | undefined;
  const entered = (event: FocusEvent) => {
    focused = event.target instanceof HTMLElement && event.target.closest(".k2-tcal-area") ? event.target.dataset.entry : undefined;
  };
  const gone = (event: FocusEvent) => {
    if (event.relatedTarget || !document.hasFocus()) focused = undefined;
  };
  createEffect(
    on(
      calendar.index,
      () => {
        if (focused !== undefined && document.activeElement === document.body) clicks.find(focused)?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
  root.addEventListener("focusin", entered);
  root.addEventListener("focusout", gone);
  root.addEventListener("keydown", down);
  root.addEventListener("pointermove", moved);
  root.addEventListener("pointerleave", left);
  root.addEventListener("pointerdown", pressed, true);
  return () => {
    root.removeEventListener("focusin", entered);
    root.removeEventListener("focusout", gone);
    root.removeEventListener("keydown", down);
    root.removeEventListener("pointermove", moved);
    root.removeEventListener("pointerleave", left);
    root.removeEventListener("pointerdown", pressed, true);
  };
};
