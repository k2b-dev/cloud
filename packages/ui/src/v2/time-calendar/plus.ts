import { createEffect, on, onCleanup } from "solid-js";
import type { Calendar } from "./calendar";
import type { Creating } from "./creating";
import { DAY_MINUTES } from "./days";
import { halfHour, oneHour, type Times, wholeDay } from "./target";
import type { Spot } from "./view";
import type { Point } from "./zoom";

const SIZE = 22;
/** From this height of an hour on there is room for one on each half. */
const HALVES = 48;

/**
 * The "+" of the day below the mouse. There is only one, and it stands in the picture itself, so it rolls along until the
 * pointer moves on. Who works with the keyboard has Enter instead.
 */
export const createPlus = (root: HTMLElement, area: HTMLElement, calendar: Calendar, creating: Creating): (() => void) => {
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "k2-tcal-plus";
  plus.tabIndex = -1;
  plus.setAttribute("aria-hidden", "true");
  plus.dataset.plus = "";
  let pointer: Point | undefined;
  let times: Times | undefined;
  /** What it offered when it was pressed. That counts, and it keeps still until the button is let go. */
  let taken: Times | undefined;
  let held = false;
  let cancelFrame: (() => void) | undefined;

  const spotBelow = (at: Point): Spot | undefined => {
    const below = document.elementFromPoint(at.x, at.y);
    if (!below || !area.contains(below)) return undefined;
    const handle = calendar.handle();
    if (below.closest(".k2-tcal-corner, .k2-tcal-times")) return undefined;
    if (calendar.view() === "weeks") return handle?.spotAt(at, true);
    if (calendar.view() !== "hours") return undefined;
    if (below.closest(".k2-tcal-heads")) return handle && { day: handle.spotAt(at)!.day };
    if (below.closest("[data-entry], [data-check], [data-more]")) return undefined;
    return handle?.spotAt(at, true);
  };
  const hide = () => {
    times = undefined;
    plus.remove();
  };
  const show = () => {
    if (held && creating.allowed()) return;
    const free = creating.allowed() && !calendar.kept() && !calendar.window() && !creating.draft();
    if (!pointer || !free) return hide();
    const spot = spotBelow(pointer);
    const handle = calendar.handle();
    if (!spot || !handle?.layerOf) return hide();
    const { day, minute } = spot;
    let from: number | undefined;
    let lower = calendar.view() === "hours" ? 6 : 3;
    if (minute !== undefined) {
      const hour = (handle.rectOf({ day, from: 0, to: DAY_MINUTES })?.height ?? 0) / 24;
      from = hour >= HALVES ? halfHour(minute) : Math.floor(minute / 60) * 60;
      const change = calendar.zone().changeOn(day);
      const at = day * DAY_MINUTES + from;
      if (change?.kind === "missing" && at >= change.from && at < change.to) return hide();
      lower = Math.min(3, (hour - SIZE) / 2);
    }
    const extent = { day, ...(from !== undefined && { from, to: from + 30 }) };
    const [layer, rect] = [handle.layerOf(extent), handle.rectOf(extent)];
    if (!layer || !rect) return hide();
    const box = layer.getBoundingClientRect();
    const left = `${Math.round(rect.right - box.left - layer.clientLeft - 4 - SIZE)}px`;
    // In the heads it stands beside the name of its day, above where whole days begin.
    const above = minute === undefined && calendar.view() === "hours" ? box.top : rect.top;
    const top = `${Math.round(above - box.top + lower)}px`;
    // It never lies on an entry, because a press there means the entry.
    const [x, y] = [box.left + layer.clientLeft + Number.parseFloat(left), box.top + layer.clientTop + Number.parseFloat(top)];
    const covers = [...layer.querySelectorAll("[data-entry], [data-more]")].some((other) => {
      const { left, right, top, bottom } = other.getBoundingClientRect();
      return left < x + SIZE && right > x && top < y + SIZE && bottom > y;
    });
    if (minute !== undefined && covers) return hide();
    if (plus.style.left !== left) plus.style.left = left;
    if (plus.style.top !== top) plus.style.top = top;
    if (plus.parentElement !== layer) layer.append(plus);
    times = from === undefined ? wholeDay(day) : oneHour(day * DAY_MINUTES + from, calendar.zone());
  };
  const later = () => {
    cancelFrame ??= calendar.clock.frame(() => {
      cancelFrame = undefined;
      show();
    });
  };
  const moved = (event: PointerEvent) => {
    // Let go outside of the window, where nobody told us.
    if (!(event.buttons & 1)) held = false;
    pointer = event.pointerType === "mouse" ? { x: event.clientX, y: event.clientY } : undefined;
    later();
  };
  const left = () => {
    pointer = undefined;
    later();
  };
  const pressed = (event: PointerEvent) => {
    held = event.target === plus && event.button === 0;
    taken = held ? times : undefined;
    if (event.target !== plus) hide();
  };
  const released = () => {
    held = false;
    later();
  };
  const clicked = (event: MouseEvent) => {
    event.stopPropagation();
    const wanted = taken ?? times;
    taken = undefined;
    if (!wanted) return;
    hide();
    creating.open(wanted);
  };
  plus.addEventListener("click", clicked);
  root.addEventListener("pointermove", moved, { passive: true });
  root.addEventListener("pointerdown", pressed);
  root.addEventListener("pointerup", released);
  root.addEventListener("pointercancel", released);
  root.addEventListener("pointerleave", left);
  area.addEventListener("scroll", later, { capture: true, passive: true });
  createEffect(
    on(
      [creating.allowed, calendar.kept, calendar.window, creating.draft, calendar.handle, calendar.from, calendar.index, calendar.weeks],
      later,
    ),
  );
  // A window that opens while it is pressed has overtaken it. The click of a pen can come when it has left the page already.
  createEffect(
    on(creating.draft, (draft) => {
      if (!draft) return;
      held = false;
      taken = undefined;
      hide();
    }),
  );
  const dispose = () => {
    cancelFrame?.();
    hide();
    root.removeEventListener("pointermove", moved);
    root.removeEventListener("pointerdown", pressed);
    root.removeEventListener("pointerup", released);
    root.removeEventListener("pointercancel", released);
    root.removeEventListener("pointerleave", left);
    area.removeEventListener("scroll", later, { capture: true });
  };
  onCleanup(dispose);
  return dispose;
};
