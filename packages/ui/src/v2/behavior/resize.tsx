/**
 * Column grips for v2 (the seams of `Workspace` and `Pane.Split`, the column grips of a table head): behaviour only.
 * ui-sdk's `bindDrag` follows the pointer; the keys, the px widths and the separator's values are ours, because the
 * columns are px widths in the stylesheet that their neighbours give way to, which `Resizable` (a flex group in
 * percent) does not model.
 */
import { bindDrag } from "@ui-sdk/core";
import { type Accessor, createSignal, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { resizeKey } from "../../internal/resize-key";
import { useCoreBehaviorMessages } from "./core-messages";

const STEP_PX = 8;
const LARGE_STEP_PX = 64;
/** The width of a sidebar narrowed to its rail of symbols (v2.css `.k2-ws[data-collapsed] > .k2-ws-side`). */
export const RAIL_PX = 56;

export type GripOptions = {
  /** The grip's name, such as the column's: "Liste". */
  label: Accessor<string>;
  /** The column's width in px: what the grip says and moves. */
  value: Accessor<number>;
  onChange: (px: number) => void;
  /** Show a drag without committing it. Clear the preview on release or cancellation. Keys still commit directly. */
  onPreview?: (px: number | undefined) => void;
  /** The narrowest the column gets. */
  min: Accessor<number>;
  /** The width Enter puts the column back to: its default. */
  reset: Accessor<number>;
  /**
   * Puts the column back to its default and forgets a width that was kept for it (Enter, a double click), so the next
   * page starts from the default too. Without it, Enter and a double click call `onChange` with `reset`.
   */
  onReset?: () => void;
  /**
   * A column whose own width is no one number (a pane's `narrow`): whether it stands at it, and putting it back there,
   * in place of `reset` and of the width an Escape brings back.
   */
  rest?: { on: () => boolean; back: () => void };
  /**
   * 1: the column stands before the grip (left of it, right of it in a right-to-left page) and grows as the grip moves
   * away from it; -1: it stands after the grip.
   */
  direction: Accessor<1 | -1>;
  /**
   * The page now: the column's rendered width (its flex may hold it below its value) and the most it may take beside
   * the columns around it. Nothing while it is not laid out (hidden on the phone).
   */
  measure: (grip: HTMLElement) => { now: number; max: number } | undefined;
  /** The boxes whose size changes the column or its room (the column, its neighbours, their row): measured again then. */
  observe: (grip: HTMLElement) => Iterable<Element>;
  /**
   * The column also narrows to a rail (a workspace's sidebar): dragged below half its minimum it snaps to it, dragged out again it
   * opens at least at its minimum; Enter toggles it, the arrow past the minimum shuts it and the arrow the other way
   * opens it. Its width stays while it is shut, so it opens as wide as it was. `measure` answers also while it is shut
   * (the rail's width).
   */
  collapse?: {
    collapsed: Accessor<boolean>;
    onCollapse: (collapsed: boolean) => void;
    /** What the grip says of the column while it is shut, such as "Nur Symbole". */
    text: Accessor<string>;
  };
};

/**
 * The behaviour of one column grip (a seam between panes, a table head): a separator that moves the width of one
 * column in px, while the columns around it give way by their own layout. ui-sdk's `bindDrag` follows the pointer
 * (capture, a drag outside the window, Escape puts the width back, no click on release); a lost capture ends the drag
 * where it is. Keys move 8 px (Shift 64), Home and End go to the minimum and the most, Enter and a double click back to
 * the default (with `collapse`: Enter shuts and opens the column instead). The
 * arrows and the pointer move the grip the way they point, also in a right-to-left page. `Resizable` does not fit
 * here: it lays out a flex group in percent, and these columns are px widths in a stylesheet, one of them in a table.
 *
 * The server and the first render say the column's value, its minimum and no most. Once the page is live the grip says
 * the width the column has and the most it can take, measured again whenever the column, a neighbour or their row
 * changes size. Spread the result on the grip element; its stylesheet gives it `touch-action: none`, so a touch drag
 * stays the grip's.
 */
export function useGrip(options: GripOptions) {
  const t = useCoreBehaviorMessages();
  const [seen, setSeen] = createSignal<{ now: number; max: number }>();
  const [dragging, setDragging] = createSignal(false);
  let grip: HTMLElement | undefined;
  let stop: (() => void) | undefined;
  const read = () => {
    const now = grip && options.measure(grip);
    if (now) setSeen({ now: Math.round(now.now), max: Math.round(Math.max(now.max, now.now, options.min())) });
    return now;
  };
  const clamp = (px: number, most: number) => Math.round(Math.min(Math.max(px, options.min()), Math.max(most, options.min())));
  // where a move starts: the width the column has, which its flex may hold below its value
  const start = (now: number) => Math.min(options.value(), now);
  // the way the column grows on screen: +1 to the right
  const sign = () => options.direction() * (grip && getComputedStyle(grip).direction === "rtl" ? -1 : 1);
  const shut = () => options.collapse?.collapsed() === true;
  const said = () => (shut() ? RAIL_PX : (seen()?.now ?? Math.round(options.value())));
  // the column's owner ignores a state it already has; the signal may still hold the state before a move this same task
  // flushed (a drag that ends on Escape right after crossing half the minimum), so ask it every time
  const collapse = (next: boolean) => options.collapse?.onCollapse(next);

  if (!isServer) {
    onMount(() => {
      read();
      if (!grip || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => read());
      for (const element of options.observe(grip)) observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
    onCleanup(() => stop?.());
  }

  const reset = (most: number) =>
    options.rest ? options.rest.back() : options.onReset ? options.onReset() : options.onChange(clamp(options.reset(), most));

  const keydown = (event: KeyboardEvent) => {
    const key = resizeKey(event, true);
    if (key === undefined || key === "Escape" || dragging()) return;
    grip?.removeAttribute("data-pointer-focus");
    const now = read();
    if (!now) return;
    const step = typeof key === "number" ? key * sign() * (event.shiftKey ? LARGE_STEP_PX : STEP_PX) : 0;
    if (options.collapse) {
      if (key === "Enter" || (shut() && (step > 0 || key === "End")) || (!shut() && step < 0 && start(now.now) <= options.min())) {
        event.preventDefault();
        collapse(!shut());
        return;
      }
      // a shut column moves only by opening
      if (shut()) return;
    }
    event.preventDefault();
    if (key === "Enter") return reset(now.max);
    const next = key === "Home" ? options.min() : key === "End" ? now.max : start(now.now) + step;
    const width = clamp(next, now.max);
    // Flex may already have reduced this column to make room for its neighbours. Writing the
    // rendered maximum back as a new basis would shrink it a second time on a blocked grow.
    if (width === Math.round(now.now) && options.value() > now.now) return;
    options.onChange(width);
  };

  // a double click puts the column back to its default, as Enter does
  const dblclick = (event: MouseEvent) => {
    const now = read();
    if (!now) return;
    event.preventDefault();
    reset(now.max);
    collapse(false);
  };

  const clearPointerFocus = () => grip?.removeAttribute("data-pointer-focus");
  const pointerdown = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary || !grip || stop) return;
    const now = read();
    if (!now) return;
    // no text selection while dragging; the focus still comes to the grip, so the keys go on from here
    event.preventDefault();
    const element = grip;
    // Programmatic focus can inherit :focus-visible from the last keyboard interaction.
    // Keep arrow keys working after release, but leave the highlight to hover or keyboard input.
    element.setAttribute("data-pointer-focus", "");
    element.addEventListener("blur", clearPointerFocus, { once: true });
    element.focus({ preventScroll: true });
    const before = options.value();
    // a column at its own width (a pane's `narrow`) goes back to it on Escape, not to a number
    const rest = options.rest?.on() ? options.rest : undefined;
    const wasShut = shut();
    // a column narrowed to its rail opens from there: the pointer has to carry it past half its minimum
    const from = wasShut ? RAIL_PX : start(now.now);
    const x = event.clientX;
    const way = sign();
    let preview: number | undefined;
    const done = () => {
      if (preview !== undefined) options.onPreview?.(undefined);
      stop = undefined;
      setDragging(false);
      element.removeEventListener("lostpointercapture", lost);
      window.removeEventListener("blur", interrupt);
    };
    // the capture went elsewhere (the grip left the page, another element took the pointer): the drag ends here
    const lost = (lostEvent: PointerEvent) => {
      if (lostEvent.pointerId !== event.pointerId || !stop) return;
      interrupt();
    };
    const interrupt = () => stop?.();
    setDragging(true);
    const unbind = bindDrag(element, event, {
      cancelOnEscape: true,
      onMove: (sample) => {
        const px = from + (sample.x - x) * way;
        if (options.collapse && px < options.min() / 2) {
          // shut, it keeps the width it had before the drag, to open as wide again
          options.onChange(before);
          collapse(true);
          return;
        }
        collapse(false);
        const width = clamp(px, now.max);
        if (options.onPreview) {
          preview = width;
          options.onPreview(width);
          return;
        }
        options.onChange(width === Math.round(now.now) && before > now.now ? before : width);
      },
      onEnd: (_, canceled) => {
        done();
        if (options.onPreview) {
          if (!canceled && preview !== undefined && preview !== Math.round(now.now)) options.onChange(preview);
          return;
        }
        if (!canceled) return;
        if (rest) rest.back();
        else options.onChange(before);
        collapse(wasShut);
      },
    });
    stop = () => {
      done();
      unbind();
    };
    window.addEventListener("blur", interrupt);
    element.addEventListener("lostpointercapture", lost);
  };

  return {
    ref: (element: HTMLElement) => {
      grip = element;
    },
    role: "separator" as const,
    tabindex: "0",
    get "aria-label"() {
      return options.label();
    },
    "aria-orientation": "vertical" as const,
    // a column that narrows to a rail goes down to it; its own minimum stays for a grip the server rendered (`attachWorkspace`)
    get "aria-valuemin"() {
      // read again with every measure: a neighbour's limits may move the least (two columns with widths, #5387)
      seen();
      return options.collapse ? RAIL_PX : options.min();
    },
    get "data-min"() {
      return options.collapse ? options.min() : undefined;
    },
    get "aria-valuenow"() {
      return said();
    },
    get "aria-valuemax"() {
      return seen()?.max;
    },
    // narrowed to its rail, the column opens here again: under the pointer the seam says so, as its name does
    get title() {
      return shut() ? options.label() : undefined;
    },
    get "aria-valuetext"() {
      return shut() ? options.collapse?.text() : t().width({ px: said() });
    },
    get "data-dragging"() {
      return dragging() ? "" : undefined;
    },
    // the default the grip goes back to, for a grip the server rendered, which `attachWorkspace` brings alive
    get "data-reset"() {
      return options.reset();
    },
    onPointerDown: pointerdown,
    onKeyDown: keydown,
    onDblClick: dblclick,
  };
}
