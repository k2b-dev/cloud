import { createEffect, on, onCleanup } from "solid-js";
import type { Calendar } from "./calendar";
import type { Creating } from "./creating";
import { DAY_MINUTES } from "./days";
import { scaleOf } from "./scale";
import { halfHour, oneHour, type Times, wholeDay } from "./target";
import type { Spot } from "./view";
import type { Point } from "./zoom";

const SIZE = 22;
/** From this height of an hour on there is room for one on each half. */
const HALVES = 48;
/** So long after the picture moved below a pointer that rests, the "+" is there to be pressed. */
const STANDS = 150;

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
  /** Where it stood in the window, and whether the pointer has moved since. */
  let stood = "";
  let aims = false;
  let cancelPass = () => {};

  const stand = () => {
    cancelPass();
    delete plus.dataset.passing;
  };
  /** The picture moves and takes it along: nobody has aimed at it, so a press means what lies below it. */
  const pass = () => {
    if (held) return;
    cancelPass();
    plus.dataset.passing = "";
    cancelPass = calendar.clock.after(STANDS, stand);
  };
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
    stood = "";
    plus.remove();
  };
  const show = () => {
    if (held && creating.allowed()) return;
    const aimed = aims;
    aims = false;
    const free = creating.allowed() && !calendar.kept() && !calendar.window() && !creating.draft();
    if (!pointer || !free) return hide();
    // Another view comes in a little smaller or larger, and the "+" goes along until that stands. The scale counts as 1 a few
    // frames before.
    const scale = scaleOf(area);
    if (scale !== 1 || area.getAnimations().length > 0) later();
    const spot = spotBelow(pointer);
    const handle = calendar.handle();
    if (!spot || !handle?.layerOf) return hide();
    const { day, minute } = spot;
    let from: number | undefined;
    let lower = calendar.view() === "hours" ? 6 : 3;
    if (minute !== undefined) {
      const hour = (handle.rectOf({ day, from: 0, to: DAY_MINUTES })?.height ?? 0) / 24 / scale;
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
    const left = `${Math.round((rect.right - box.left) / scale - layer.clientLeft - 4 - SIZE)}px`;
    // In the heads it stands beside the name of its day, above where whole days begin.
    const above = minute === undefined && calendar.view() === "hours" ? box.top : rect.top;
    const top = `${Math.round((above - box.top) / scale + lower)}px`;
    // It never lies on an entry, because a press there means the entry.
    const x = box.left + (layer.clientLeft + Number.parseFloat(left)) * scale;
    const y = box.top + (layer.clientTop + Number.parseFloat(top)) * scale;
    const covers = [...layer.querySelectorAll("[data-entry], [data-more]")].some((other) => {
      const { left, right, top, bottom } = other.getBoundingClientRect();
      return left < x + SIZE && right > x && top < y + SIZE && bottom > y;
    });
    if (minute !== undefined && covers) return hide();
    if (plus.style.left !== left) plus.style.left = left;
    if (plus.style.top !== top) plus.style.top = top;
    if (plus.parentElement !== layer) layer.append(plus);
    const at = `${Math.round(x)} ${Math.round(y)}`;
    if (aimed) stand();
    else if (at !== stood) pass();
    stood = at;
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
    const { clientX: x, clientY: y } = event;
    // Safari also tells of a movement when only the picture moved, and the pointer is where it was.
    aims ||= pointer?.x !== x || pointer.y !== y;
    pointer = event.pointerType === "mouse" ? { x, y } : undefined;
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
  // Another page or view begins to move in this very frame, before anything of it is drawn.
  createEffect(on([calendar.from, calendar.handle], pass, { defer: true }));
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
    cancelPass();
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
