import { createEffect, createSignal, type JSX, onCleanup, onMount, Show, untrack } from "solid-js";
import { placeAtAnchor, SHEET_QUERY } from "../internal/anchor-placement";
import { returnFocus, ringOnReturn } from "../internal/focus-return";
import { standAbovePopover } from "../internal/open-layers";
import { hasPopovers, hidePopover, POPOVER_OPEN, showPopover } from "../internal/top-layer";

export type AnchoredPopoverProps = {
  /** The control the panel belongs to. The panel is open while this is set. */
  anchor: HTMLElement | null | undefined;
  /** Called on Escape, a click outside, another press of the anchor, and when the anchor leaves the page. */
  onClose: () => void;
  /** The panel's accessible name; it is a non-modal dialog. */
  label: string;
  children: JSX.Element;
  /** Which edge lines up with the anchor. Defaults to `end`, like a menu at the end of a toolbar. */
  align?: "start" | "end";
  /** The side tried first; the panel flips only when the other side has more room. Defaults to `below`. */
  side?: "below" | "above";
  /**
   * The tallest the panel gets while open, in px, such as a list it can switch to. The side is chosen for this height
   * and kept, so a panel that grows never flips. Defaults to its height when it opens.
   */
  plannedHeight?: number;
  /** Width of the panel on wide screens, such as `21rem`. On a phone it is a bottom sheet across the screen. */
  width?: string;
  /**
   * `false` keeps a small notice beside its control on a phone too, inside the screen with a margin, instead of a
   * bottom sheet that would cover the control. Defaults to `true`.
   */
  sheet?: boolean;
  /** Moves the focus into the panel when it opens; defaults to the panel itself. */
  initialFocus?: () => HTMLElement | null | undefined;
  class?: string;
};

/**
 * A panel anchored to a control, for content that is more than a menu, such as a card with a slider. It opens on the
 * side with room and keeps that side while open, so a panel that changes its content never jumps to the other side.
 * Escape, a click outside and another press of the anchor close it; the focus returns to where it was. On a phone it
 * is a bottom sheet.
 */
export function AnchoredPopover(props: AnchoredPopoverProps): JSX.Element {
  let surface: HTMLDivElement | undefined;
  let previous: HTMLElement | null = null;
  let ring = false;
  let pressedAnchor: HTMLElement | undefined;
  /** The side chosen when the panel opened; kept until it closes. */
  let openedAbove: boolean | undefined;
  const [shown, setShown] = createSignal<HTMLElement>();
  const [sheet, setSheet] = createSignal(false);

  const place = () => {
    const anchor = shown();
    if (!surface || !anchor) return;
    if (!anchor.isConnected) {
      hide();
      props.onClose();
      return;
    }
    if (sheet()) {
      surface.style.left = "";
      surface.style.top = "";
      return;
    }
    const placed = placeAtAnchor(surface, anchor, {
      side: props.side,
      align: props.align ?? "end",
      above: openedAbove,
      plannedHeight: props.plannedHeight,
    });
    openedAbove = placed.above;
    surface.style.setProperty("--k2b-anchored-popover-room", `${Math.round(Math.max(120, placed.room))}px`);
  };

  const restoreFocus = () => {
    const focused = document.activeElement;
    if (focused && focused !== document.body && !surface?.contains(focused)) return;
    if (previous?.isConnected) returnFocus(previous, ring);
  };

  const hide = () => {
    restoreFocus();
    if (surface?.matches(POPOVER_OPEN)) hidePopover(surface);
    openedAbove = undefined;
    setShown(undefined);
  };

  const pressed = (event: PointerEvent) => {
    const anchor = shown();
    pressedAnchor = anchor && event.target instanceof Node && anchor.contains(event.target) ? anchor : undefined;
  };
  const clicked = (event: MouseEvent) => {
    const anchor = shown();
    if (!anchor || !(event.target instanceof Node) || !anchor.contains(event.target)) return;
    pressedAnchor = anchor;
    hide();
    props.onClose();
  };

  createEffect(() => {
    const anchor = props.anchor ?? undefined;
    untrack(() => {
      if (!anchor) {
        if (shown()) hide();
        return;
      }
      if (anchor === pressedAnchor) {
        pressedAnchor = undefined;
        props.onClose();
        return;
      }
      if (shown() === anchor || !surface) return;
      if (!shown()) {
        previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        ring = ringOnReturn(previous ?? anchor);
      }
      setSheet(props.sheet !== false && typeof matchMedia === "function" && matchMedia(SHEET_QUERY).matches);
      setShown(anchor);
      // Without the popover API, as in test DOMs, the panel stays in the flow instead of the top layer.
      if (!surface.matches(POPOVER_OPEN) && hasPopovers(surface)) {
        showPopover(surface);
        standAbovePopover(surface);
      }
      place();
      queueMicrotask(() => (props.initialFocus?.() ?? surface)?.focus({ preventScroll: true }));
    });
  });

  const scrolled = (event: Event) => {
    if (!(event.target instanceof Node && surface?.contains(event.target))) place();
  };

  onMount(() => {
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scrolled, true);
    window.visualViewport?.addEventListener("resize", place);
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("click", clicked, true);
    const observer = typeof ResizeObserver === "function" && surface ? new ResizeObserver(place) : undefined;
    if (surface) observer?.observe(surface);
    onCleanup(() => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scrolled, true);
      window.visualViewport?.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("click", clicked, true);
      if (surface?.matches(POPOVER_OPEN)) hide();
    });
  });

  return (
    <div
      ref={surface}
      popover="auto"
      role="dialog"
      aria-label={props.label}
      tabIndex={-1}
      class={["k2b-anchored-popover", props.class].filter(Boolean).join(" ")}
      data-sheet={sheet() ? "" : undefined}
      style={props.width ? { "--k2b-anchored-popover-width": props.width } : undefined}
      onToggle={(event) => {
        if ((event as ToggleEvent).newState === "open") return;
        if (shown()) {
          openedAbove = undefined;
          setShown(undefined);
          restoreFocus();
          props.onClose();
        }
        setTimeout(() => {
          pressedAnchor = undefined;
        });
      }}
    >
      <Show when={shown()}>{props.children}</Show>
    </div>
  );
}
