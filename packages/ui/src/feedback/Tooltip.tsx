import { createContext, createEffect, createUniqueId, type JSX, onCleanup, onMount, splitProps, useContext } from "solid-js";
import { standAbovePopover } from "../internal/open-layers";
import { hidePopover, POPOVER_OPEN, showPopover } from "../internal/top-layer";
import { positionTooltipSurface, type TooltipPlacement } from "./tooltip-position";

export type TooltipProps = {
  content: JSX.Element;
  target: () => HTMLElement | undefined;
  placement?: TooltipPlacement;
  delay?: number;
  disabled?: boolean;
  /**
   * The element whose keyboard focus opens the hint, when a container holds
   * the focus instead of `target` (a tree item around its row). Defaults to
   * `target`.
   */
  focusTarget?: () => HTMLElement | undefined;
};

export type TooltipAnchorProps = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "content"> & Omit<TooltipProps, "target" | "focusTarget">;

export type TooltipTriggerProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "content"> &
  Omit<TooltipProps, "target" | "focusTarget">;

/**
 * True below a Tooltip.Anchor or a HoverCard, whose hint already covers the controls inside it. Not part of the public
 * index.
 */
export const AnchorContext = createContext(false);

/**
 * The hint an icon-only control shows by default: its label, unless the caller
 * passes its own `tooltip` (or `false`) or an enclosing Tooltip.Anchor already
 * owns the hint.
 */
export const useLabelTooltip = (tooltip: () => JSX.Element | false | undefined, label: () => string | undefined) => {
  const anchored = useContext(AnchorContext);
  return (): JSX.Element | false | undefined => {
    const explicit = tooltip();
    if (explicit !== undefined) return explicit;
    return anchored ? false : label();
  };
};

/**
 * Low-level tooltip surface for components that already own their target DOM
 * element. Most callers should use Button.tooltip, IconButton.tooltip, or
 * Tooltip.Anchor instead.
 */
function TooltipSurface(props: TooltipProps): JSX.Element {
  const tooltipId = `k2b-tooltip-${createUniqueId()}`;
  let surface: HTMLSpanElement | undefined;
  let target: HTMLElement | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let dismissedUntilLeave = false;

  const clearTimer = () => {
    if (openTimer) clearTimeout(openTimer);
    openTimer = undefined;
  };

  function dismissOnEscape(event: KeyboardEvent) {
    if (event.key !== "Escape" || !surface?.matches(POPOVER_OPEN)) return;
    event.preventDefault();
    dismissedUntilLeave = true;
    close();
  }

  function close() {
    clearTimer();
    if (surface?.matches(POPOVER_OPEN)) {
      try {
        hidePopover(surface);
      } catch {
        // The surface may disconnect during cleanup.
      }
    }
    document.removeEventListener("keydown", dismissOnEscape);
    window.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
  }

  const open = () => {
    clearTimer();
    if (props.disabled || dismissedUntilLeave || !surface || !target || surface.matches(POPOVER_OPEN)) return;
    const show = () => {
      openTimer = undefined;
      if (props.disabled || !surface?.isConnected || !target) return;
      try {
        showPopover(surface);
        standAbovePopover(surface);
      } catch {
        return;
      }
      positionTooltipSurface(surface, target, props.placement);
      document.addEventListener("keydown", dismissOnEscape);
      window.addEventListener("scroll", close, true);
      window.addEventListener("resize", close);
    };
    const delay = props.delay ?? 250;
    if (delay <= 0) show();
    else openTimer = setTimeout(show, delay);
  };

  createEffect(() => {
    if (props.disabled) close();
  });

  onMount(() => {
    target = props.target();
    if (!target) return;
    const focusHost = props.focusTarget?.() ?? target;

    // Server HTML may carry a native title as the no-JavaScript hint; once
    // hydrated, this surface replaces it so the hint does not appear twice.
    const originalTitle = target.getAttribute("title");
    target.removeAttribute("title");
    // A hint that only repeats the control's accessible name adds nothing for
    // assistive technology, so it does not become a description. A focus
    // container without an aria-label is named by the target's own label text.
    const hint = surface?.textContent?.trim();
    const label = focusHost.getAttribute("aria-label");
    const repeatsName = label !== null ? hint === label.trim() : Boolean(props.focusTarget && hint && target.textContent?.includes(hint));
    const originalDescription = focusHost.getAttribute("aria-describedby");
    const descriptions = new Set(originalDescription?.split(/\s+/).filter(Boolean) ?? []);
    if (!repeatsName) descriptions.add(tooltipId);
    // A focus container named by its content, such as a tree item, would read
    // the open hint as part of its name; a description still reads it.
    if (surface && focusHost !== target && focusHost.contains(surface)) surface.setAttribute("aria-hidden", "true");
    if (descriptions.size > 0) focusHost.setAttribute("aria-describedby", [...descriptions].join(" "));

    // Touch has no hover, so a tap never opens the hint; the label stays the
    // accessible name.
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== "touch") open();
    };
    // Only visible focus, as from the keyboard, opens the hint. Focus that a
    // click or tap gives, or that a closing overlay returns silently, does not.
    const focusIn = (event: FocusEvent) => {
      const focused = event.target as Element | null;
      if ((focusHost === target || focused === focusHost) && focused?.matches?.(":focus-visible")) open();
    };
    const leave = () => {
      dismissedUntilLeave = false;
      close();
    };
    const focusOut = (event: FocusEvent) => {
      if (focusHost === target ? !target.contains(event.relatedTarget as Node | null) : event.target === focusHost) leave();
    };
    const dismissForUse = () => {
      dismissedUntilLeave = true;
      close();
    };

    // Keyboard activation uses the control just as a pointer press does. Capture it before
    // a local handler (for example drag pickup) stops propagation.
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === " " || event.key === "Enter") dismissForUse();
    };

    focusHost.addEventListener("keydown", keyDown, true);
    target.addEventListener("pointerenter", enter);
    target.addEventListener("pointerleave", leave);
    target.addEventListener("pointerdown", dismissForUse);
    focusHost.addEventListener("focusin", focusIn);
    focusHost.addEventListener("focusout", focusOut);

    onCleanup(() => {
      close();
      if (originalTitle !== null) target?.setAttribute("title", originalTitle);
      if (originalDescription) focusHost.setAttribute("aria-describedby", originalDescription);
      else focusHost.removeAttribute("aria-describedby");
      focusHost.removeEventListener("keydown", keyDown, true);
      target?.removeEventListener("pointerenter", enter);
      target?.removeEventListener("pointerleave", leave);
      target?.removeEventListener("pointerdown", dismissForUse);
      focusHost.removeEventListener("focusin", focusIn);
      focusHost.removeEventListener("focusout", focusOut);
    });
  });

  return (
    <span
      ref={surface}
      id={tooltipId}
      role="tooltip"
      popover="manual"
      class="k2b-tooltip"
      data-instant={props.delay !== undefined && props.delay <= 0 ? "true" : undefined}
    >
      {props.content}
    </span>
  );
}

/** Explicit tooltip target for non-button content. */
function TooltipAnchor(props: TooltipAnchorProps): JSX.Element {
  const [local, rest] = splitProps(props, ["children", "class", "content", "delay", "disabled", "placement"]);
  let target: HTMLSpanElement | undefined;

  return (
    <span {...rest} ref={target} class={`k2b-tooltip-wrapper ${local.class ?? ""}`}>
      <AnchorContext.Provider value={true}>{local.children}</AnchorContext.Provider>
      <TooltipSurface
        content={local.content}
        target={() => target}
        delay={local.delay}
        disabled={local.disabled}
        placement={local.placement}
      />
    </span>
  );
}

/** Native button target for specialized controls that do not use Button. */
function TooltipTrigger(props: TooltipTriggerProps): JSX.Element {
  const [local, rest] = splitProps(props, ["children", "content", "delay", "disabled", "placement", "ref"]);
  let target: HTMLButtonElement | undefined;
  const register = (element: HTMLButtonElement) => {
    target = element;
    if (typeof local.ref === "function") local.ref(element);
  };

  return (
    <>
      <button {...rest} ref={register} disabled={local.disabled}>
        {local.children}
      </button>
      <TooltipSurface
        content={local.content}
        target={() => target}
        delay={local.delay}
        disabled={local.disabled}
        placement={local.placement}
      />
    </>
  );
}

type TooltipComponent = ((props: TooltipProps) => JSX.Element) & {
  Anchor: (props: TooltipAnchorProps) => JSX.Element;
  Trigger: (props: TooltipTriggerProps) => JSX.Element;
};

export const Tooltip = TooltipSurface as TooltipComponent;
Tooltip.Anchor = TooltipAnchor;
Tooltip.Trigger = TooltipTrigger;

export type { TooltipPlacement } from "./tooltip-position";

export default Tooltip;
