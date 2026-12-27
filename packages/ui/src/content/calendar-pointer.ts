import { suppressTextSelection } from "../internal/text-selection";

export const CALENDAR_SNAP_MINUTES = 15;

export const snapCalendarMinutes = (minutes: number, step = CALENDAR_SNAP_MINUTES): number => Math.round(minutes / step) * step;

export const calendarDayIndexAtPoint = (clientX: number, startX: number, width: number, days: number): number | null => {
  if (days <= 0 || width <= 0 || clientX < startX || clientX >= startX + width) return null;
  return Math.min(days - 1, Math.floor(((clientX - startX) / width) * days));
};

export const calendarMinuteAtPoint = (clientY: number, top: number, height: number, startHour: number, endHour: number): number => {
  const totalMinutes = Math.max(60, (endHour - startHour + 1) * 60);
  const ratio = height > 0 ? Math.min(1, Math.max(0, (clientY - top) / height)) : 0;
  return snapCalendarMinutes(startHour * 60 + ratio * totalMinutes);
};

/** How far from the top and the bottom of the view a drag scrolls it, in pixels. */
const scrollEdge = 56;

export const calendarAutoScrollSpeed = (clientY: number, top: number, bottom: number, edge = scrollEdge, maximum = 18): number => {
  if (clientY < top + edge) return -Math.ceil(maximum * Math.min(1, (top + edge - clientY) / edge));
  if (clientY > bottom - edge) return Math.ceil(maximum * Math.min(1, (clientY - (bottom - edge)) / edge));
  return 0;
};

type Point = { clientX: number; clientY: number };

/** Whether the straight way between two points touches the middle of the view, where a drag does not scroll it. */
const crossesMiddle = (from: Point, to: Point, view: DOMRect): boolean => {
  // The part of the way, from 0 to 1, that lies within the middle's sides and between its top and bottom.
  let enter = 0;
  let leave = 1;
  for (const [start, end, low, high] of [
    [from.clientX, to.clientX, view.left, view.right],
    [from.clientY, to.clientY, view.top + scrollEdge, view.bottom - scrollEdge],
  ] as const) {
    if (low > high) return false;
    if (start === end) {
      if (start < low || start > high) return false;
      continue;
    }
    const atLow = (low - start) / (end - start);
    const atHigh = (high - start) / (end - start);
    enter = Math.max(enter, Math.min(atLow, atHigh));
    leave = Math.min(leave, Math.max(atLow, atHigh));
  }
  return enter <= leave;
};

type CalendarPointerSessionOptions<T> = {
  event: PointerEvent;
  resolve: (clientX: number, clientY: number) => T | null;
  onActivate?: () => void;
  /** `copying`: Alt (Option on a Mac) is held in a gesture that may copy (`copyable`), as the drop would copy. */
  onPreview: (value: T, copying: boolean) => void;
  onCommit: (value: T, copying: boolean) => void;
  onCancel?: () => void;
  /** The gesture copies what it carries while Alt (Option) is held, also when Alt is pressed or let go on the way. */
  copyable?: boolean;
  /** Called once whenever the session ends, even before activation, after onCommit or onCancel. */
  onEnd?: () => void;
  scrollContainer?: HTMLElement;
  threshold?: number;
  /**
   * The edges scroll only once the pointer has been well inside the container, and only while it is over it, so a drag
   * that comes in from outside, such as from a list below, does not scroll on its way in.
   */
  armAutoScroll?: boolean;
  /** Called on every move once the gesture is active, such as to move a token with the pointer. */
  onMove?: (clientX: number, clientY: number) => void;
};

let cancelActiveSession: (() => void) | null = null;

/**
 * Runs `open` once the browser has handled the pointer release that ends a drag. The browser light-dismisses an
 * `auto` popover that opens while it dispatches that `pointerup`, as the HTML popover rules ask and Chromium 156
 * does, so a popover that a drag opens must open after the release.
 */
export const afterPointerRelease = (open: () => void): void => {
  window.setTimeout(open, 0);
};

/**
 * Owns one pointer gesture from threshold crossing through commit or cancel.
 * Views provide geometry through `resolve`; this helper owns global cleanup,
 * pointer cancellation, Escape handling, and edge auto-scroll.
 */
export const startCalendarPointerSession = <T>(options: CalendarPointerSessionOptions<T>): (() => void) => {
  if (options.event.button !== 0 || !options.event.isPrimary) return () => {};

  cancelActiveSession?.();

  const pointerId = options.event.pointerId;
  const target = options.event.currentTarget instanceof HTMLElement ? options.event.currentTarget : null;
  const startX = options.event.clientX;
  const startY = options.event.clientY;
  // Leave enough room for normal click jitter before an event becomes a drag.
  const threshold = options.threshold ?? 6;
  let clientX = startX;
  let clientY = startY;
  let active = false;
  let finished = false;
  let latest: T | null = null;
  let scrollFrame = 0;
  let releaseTextSelection: (() => void) | null = null;
  let armed = !options.armAutoScroll;
  let copying = options.copyable === true && options.event.altKey;

  const preview = () => {
    const value = options.resolve(clientX, clientY);
    if (value === null) return;
    latest = value;
    options.onPreview(value, copying);
  };
  /** Follows Alt from a pointer or key event; a change shows at once, without waiting for the next move. */
  const followAlt = (altKey: boolean) => {
    const next = options.copyable === true && altKey;
    if (next === copying) return;
    copying = next;
    if (active && latest !== null) options.onPreview(latest, copying);
  };

  const autoScroll = () => {
    scrollFrame = 0;
    if (!active || !options.scrollContainer) return;
    const rect = options.scrollContainer.getBoundingClientRect();
    const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
    const speed = armed && (inside || !options.armAutoScroll) ? calendarAutoScrollSpeed(clientY, rect.top, rect.bottom) : 0;
    if (speed !== 0) {
      const before = options.scrollContainer.scrollTop;
      options.scrollContainer.scrollTop += speed;
      if (options.scrollContainer.scrollTop !== before) preview();
    }
    scrollFrame = requestAnimationFrame(autoScroll);
  };

  const cleanup = () => {
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    if (target?.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
    releaseTextSelection?.();
    if (cancelActiveSession === cancel) cancelActiveSession = null;
  };

  const activate = () => {
    if (active) return;
    active = true;
    releaseTextSelection = suppressTextSelection(pointerId);
    target?.setPointerCapture?.(pointerId);
    options.onActivate?.();
    preview();
    if (options.scrollContainer) scrollFrame = requestAnimationFrame(autoScroll);
  };

  function cancel() {
    if (finished) return;
    finished = true;
    cleanup();
    try {
      if (active) options.onCancel?.();
    } finally {
      options.onEnd?.();
    }
  }

  function onMove(event: PointerEvent) {
    if (finished || event.pointerId !== pointerId) return;
    // The way decides, not the frames: a quick drag can reach the edge before the first frame, even in a single move.
    if (!armed && options.scrollContainer) {
      const view = options.scrollContainer.getBoundingClientRect();
      let from: Point = { clientX, clientY };
      for (const to of [...(event.getCoalescedEvents?.() ?? []), event]) {
        if (crossesMiddle(from, to, view)) armed = true;
        from = to;
      }
    }
    clientX = event.clientX;
    clientY = event.clientY;
    copying = options.copyable === true && event.altKey;
    if (!active && Math.hypot(clientX - startX, clientY - startY) >= threshold) activate();
    if (!active) return;
    event.preventDefault();
    options.onMove?.(clientX, clientY);
    preview();
  }

  function onUp(event: PointerEvent) {
    if (finished || event.pointerId !== pointerId) return;
    finished = true;
    copying = options.copyable === true && event.altKey;
    cleanup();
    try {
      if (active && latest !== null) options.onCommit(latest, copying);
      else if (active) options.onCancel?.();
    } finally {
      options.onEnd?.();
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Alt" && options.copyable) {
      // Alt alone would open the browser's menu bar in the middle of the drag.
      if (active) event.preventDefault();
      followAlt(true);
      return;
    }
    if (event.key !== "Escape") return;
    event.preventDefault();
    cancel();
  }

  function onKeyUp(event: KeyboardEvent) {
    if (event.key !== "Alt" || !options.copyable) return;
    if (active) event.preventDefault();
    followAlt(false);
  }

  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("blur", cancel);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  cancelActiveSession = cancel;
  return cancel;
};
