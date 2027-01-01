import { createEffect, createSignal, type JSX, onCleanup, type Setter } from "solid-js";
import { returnFocus, ringOnReturn } from "../internal/focus-return";
import { standAbovePopover } from "../internal/open-layers";
import { hidePopover, POPOVER_OPEN, showPopover } from "../internal/top-layer";

export type ChoiceOption<T extends string = string> = {
  value: T;
  label: string;
  description?: string;
  /**
   * Shown in place of `description`, such as a colored `Tag`. A function, so each place gets its own element.
   * It shows only with a `description`, which stays the text that search and screen readers use.
   */
  descriptionVisual?: () => JSX.Element;
  icon?: string;
  color?: string;
  disabled?: boolean;
  /** Optional overlapping groups used by choice controls that expose group filtering. */
  groups?: readonly string[];
};

export type ChoiceOptionsLoader<T extends string = string> = (query: string, signal: AbortSignal) => Promise<readonly ChoiceOption<T>[]>;

/**
 * Matches label, description, value, and optional extra keywords. `byValue: false` leaves the value out: nobody sees it,
 * and an ID matches almost any letter.
 */
export const filterChoiceOptions = <
  O extends Pick<ChoiceOption<string>, "label" | "description" | "value"> & { keywords?: readonly string[] },
>(
  options: readonly O[],
  query: string,
  byValue = true,
): readonly O[] => {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return options;
  return options.filter((option) =>
    [option.label, option.description, byValue ? option.value : undefined, ...(option.keywords ?? [])].some((part) =>
      part?.toLocaleLowerCase().includes(normalized),
    ),
  );
};

/**
 * Moves through the options and wraps at the ends, skipping `disabled` ones. A
 * RichSelect row that cannot be chosen carries a `disabledReason` instead, so
 * the arrow keys still reach it and its reason can be read.
 */
export const nextEnabledChoiceIndex = <O extends { label: string; disabled?: boolean }>(
  options: readonly O[],
  current: number,
  direction: 1 | -1,
): number => {
  if (options.length === 0 || options.every((option) => option.disabled)) return -1;

  let index = current;
  for (let visited = 0; visited < options.length; visited += 1) {
    index = (index + direction + options.length) % options.length;
    if (!options[index]?.disabled) return index;
  }
  return -1;
};

/**
 * Counts the leading pills that fit into `available` pixels and measures the
 * whole row. When not all of them fit, the rest collapse into a summary pill
 * of width `more`; the first pill always stays and truncates when even it does
 * not fit. Without a measured width (no layout yet) every pill stays. Half a
 * pixel of slack absorbs layout rounding, so a row given exactly its own
 * `rowWidth` always fits.
 */
export const fitChoicePills = (
  available: number,
  widths: readonly number[],
  gap: number,
  more: number,
): { visible: number; rowWidth: number } => {
  const rowWidth = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (available <= 0 || rowWidth <= available + 0.5) return { visible: widths.length, rowWidth };
  let used = more;
  let visible = 0;
  for (const width of widths) {
    used += gap + width;
    if (used > available) break;
    visible += 1;
  }
  return { visible: Math.max(1, visible), rowWidth };
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : "Failed to load options");

/** `O` lets a control keep its own option fields, such as a Combobox badge, through loading. */
export function createChoiceLoader<T extends string, O extends ChoiceOption<T> = ChoiceOption<T>>(
  loader: () => ((query: string, signal: AbortSignal) => Promise<readonly O[]>) | undefined,
  debounceMs: () => number,
): {
  options: () => readonly O[];
  loading: () => boolean;
  error: () => string | undefined;
  load: (query: string, immediate?: boolean) => void;
  retry: () => void;
  cancel: () => void;
} {
  const [options, setOptions] = createSignal<readonly O[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request = 0;
  let lastQuery = "";

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    controller?.abort();
    controller = undefined;
    request++;
    setLoading(false);
  };

  const run = async (query: string) => {
    const loadOptions = loader();
    if (!loadOptions) {
      // The source went away while its search waited out the debounce.
      setLoading(false);
      return;
    }

    controller?.abort();
    controller = new AbortController();
    const currentController = controller;
    const currentRequest = ++request;
    setLoading(true);
    setError(undefined);

    try {
      const next = await loadOptions(query, currentController.signal);
      if (currentRequest === request && !currentController.signal.aborted) setOptions(next);
    } catch (reason) {
      if (currentRequest === request && !currentController.signal.aborted) {
        setOptions([]);
        setError(errorMessage(reason));
      }
    } finally {
      if (currentRequest === request && !timer) setLoading(false);
    }
  };

  const load = (query: string, immediate = false) => {
    lastQuery = query;
    if (timer) clearTimeout(timer);
    timer = undefined;
    // A search waiting out its debounce is already loading: the list shows its
    // loading rows, not "no results" for a request that has not run yet.
    if (loader()) setLoading(true);
    if (immediate || debounceMs() <= 0) {
      void run(query);
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      void run(query);
    }, debounceMs());
  };

  onCleanup(cancel);
  return { options, loading, error, load, retry: () => load(lastQuery, true), cancel };
}

const popoverIsOpen = (popover: HTMLElement | undefined): boolean => {
  if (!popover) return false;
  try {
    return popover.matches(POPOVER_OPEN);
  } catch {
    return false;
  }
};

export type ChoicePopoverPlacement = {
  /**
   * `trigger` (default) makes the popover at least as wide as the trigger and
   * as wide as its longest name, so names stay on one line; `own` keeps
   * the width its stylesheet sets, such as a RichSelect with a preview.
   */
  width?: "trigger" | "own";
  /** The side tried first. The popover flips when the other side has more room. */
  side?: "below" | "above";
  /**
   * The popover holds its own search, so it stays as high as it was while someone types. Above its trigger a shorter
   * one would move the search away from under the text being typed, and below it could change its side.
   */
  holdHeight?: boolean;
};

/**
 * Places the popover under (or above) its trigger. `floor` is the narrowest
 * width it may take, such as the width it already had while open, so filtering
 * the options never makes it narrower.
 */
export const placeChoicePopover = (trigger: HTMLElement, popover: HTMLElement, placement: ChoicePopoverPlacement = {}, floor = 0): void => {
  const margin = 8;
  const gap = 4;
  const triggerRect = trigger.getBoundingClientRect();
  // The popover starts at the trigger's left edge and is never narrower than
  // the trigger. Its stylesheet lets it grow to its longest name, as a menu
  // does, so a name stays on one line beside a narrow trigger.
  if (placement.width !== "own") {
    popover.dataset.width = "fit";
    const minWidth = Math.min(Math.max(triggerRect.width, floor), window.innerWidth - margin * 2);
    popover.style.setProperty("--k2b-choice-min-width", `${minWidth}px`);
  }

  // A stylesheet minimum, such as a popover with filter chips, can make it
  // wider than the trigger, so the clamp below uses the rendered width.
  const popoverRect = popover.getBoundingClientRect();
  const width = popoverRect.width;
  const left = Math.max(margin, Math.min(triggerRect.left, window.innerWidth - width - margin));
  const roomBelow = window.innerHeight - triggerRect.bottom - gap - margin;
  const roomAbove = triggerRect.top - gap - margin;
  const opensAbove =
    placement.side === "above"
      ? popoverRect.height <= roomAbove || roomAbove > roomBelow
      : popoverRect.height > roomBelow && roomAbove > roomBelow;
  const top = opensAbove
    ? Math.max(margin, triggerRect.top - popoverRect.height - gap)
    : Math.min(triggerRect.bottom + gap, window.innerHeight - popoverRect.height - margin);

  popover.style.left = `${left}px`;
  popover.style.top = `${Math.max(margin, top)}px`;
};

export function createChoicePopover(
  disabled: () => boolean,
  placement: () => ChoicePopoverPlacement = () => ({}),
): {
  open: () => boolean;
  setTrigger: Setter<HTMLElement | undefined>;
  setPopover: Setter<HTMLElement | undefined>;
  show: () => void;
  hide: (restoreFocus?: boolean) => void;
  toggle: () => void;
  trigger: () => HTMLElement | undefined;
} {
  const [open, setOpen] = createSignal(false);
  const [trigger, setTrigger] = createSignal<HTMLElement>();
  const [popover, setPopover] = createSignal<HTMLElement>();
  let triggerRing = true;
  // The widest the open popover has been: typing a filter never narrows it.
  let widest = 0;
  // The highest it has been, for one that holds its height.
  let highest = 0;

  const place = () => {
    const triggerElement = trigger();
    const popoverElement = popover();
    if (!triggerElement || !popoverElement || !open()) return;
    placeChoicePopover(triggerElement, popoverElement, placement(), widest);
    widest = popoverElement.getBoundingClientRect().width;
    // Hold the width now, while it is the one on screen. Shorter results then
    // keep it without a resize, so the observer below never has to widen the
    // popover again during its own delivery, which WebKit reports as a
    // "ResizeObserver loop" error.
    if (placement().width !== "own") popoverElement.style.setProperty("--k2b-choice-min-width", `${widest}px`);
    if (placement().holdHeight) {
      highest = Math.max(highest, popoverElement.offsetHeight);
      popoverElement.style.setProperty("--k2b-choice-min-height", `${highest}px`);
    }
  };

  const show = () => {
    const popoverElement = popover();
    if (disabled() || !popoverElement || popoverIsOpen(popoverElement)) return;
    widest = 0;
    highest = 0;
    popoverElement.style.removeProperty("--k2b-choice-min-height");
    triggerRing = ringOnReturn(trigger());
    showPopover(popoverElement);
    standAbovePopover(popoverElement);
    setOpen(true);
    queueMicrotask(place);
  };

  const hide = (restoreFocus = false) => {
    const popoverElement = popover();
    // Before hiding, so the popover does not return focus on its own.
    if (restoreFocus) returnFocus(trigger(), triggerRing);
    if (popoverIsOpen(popoverElement)) hidePopover(popoverElement);
    setOpen(false);
  };

  createEffect(() => {
    const popoverElement = popover();
    if (!popoverElement) return;
    const syncOpenState = () => setOpen(popoverIsOpen(popoverElement));
    const containWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();

      const target = event.target instanceof Element ? event.target : undefined;
      const groups = target?.closest<HTMLElement>(".k2b-choice-groups");
      const horizontalDelta = event.shiftKey && event.deltaX === 0 ? event.deltaY : event.deltaX;
      if (groups && (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) && groups.scrollWidth > groups.clientWidth) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? groups.clientWidth : 1;
        groups.scrollLeft += horizontalDelta * unit;
        return;
      }

      // A popover with more than one scrolling region, such as a list beside a
      // preview, marks them; the wheel scrolls the one under the pointer.
      const options =
        target?.closest<HTMLElement>("[data-choice-scroll]") ?? popoverElement.querySelector<HTMLElement>(".k2b-choice-options");
      if (!options || options.scrollHeight <= options.clientHeight) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? options.clientHeight : 1;
      options.scrollTop += event.deltaY * unit;
    };
    // The focus stays on the trigger or the search field, so the keys, Escape too, keep working after a press beside the
    // options or on a disabled one.
    const keepFocus = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest("input, button:enabled, textarea, a")) event.preventDefault();
    };
    popoverElement.addEventListener("toggle", syncOpenState);
    popoverElement.addEventListener("pointerdown", keepFocus);
    popoverElement.addEventListener("wheel", containWheel, { passive: false });
    onCleanup(() => {
      popoverElement.removeEventListener("toggle", syncOpenState);
      popoverElement.removeEventListener("pointerdown", keepFocus);
      popoverElement.removeEventListener("wheel", containWheel);
    });
  });

  createEffect(() => {
    if (!open()) return;

    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || trigger()?.contains(target) || popover()?.contains(target)) return;
      hide();
    };
    const reposition = () => place();

    // Async option lists arrive after the popover is already open, so the first
    // placement measures an empty panel. Re-place whenever the panel resizes,
    // otherwise a dropdown that grows past the viewport bottom stays clipped.
    const popoverElement = popover();
    const observer = popoverElement && typeof ResizeObserver !== "undefined" ? new ResizeObserver(reposition) : undefined;
    if (popoverElement) observer?.observe(popoverElement);

    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    onCleanup(() => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    });
  });

  onCleanup(() => hide());
  return {
    open,
    setTrigger,
    setPopover,
    show,
    hide,
    toggle: () => (open() ? hide() : show()),
    trigger,
  };
}
