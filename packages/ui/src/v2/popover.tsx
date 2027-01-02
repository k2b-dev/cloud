import { createEffect, createSignal, type JSX, onCleanup, children as resolveChildren, Show, untrack } from "solid-js";
import { usePopover } from "./behavior/popover";
import { useTip } from "./behavior/tip";
import { OverPage } from "./columns-context";
import { alignTo, TriggerFace, type TriggerProps } from "./menu";
import { useOverlayMessages } from "./overlay-messages";
import { PageLayer } from "./page-layer";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

export type PopoverPanelProps = TriggerProps & {
  /** The heading of the panel, which also names it for assistive technology. */
  title?: string;
  /** What the panel shows: v2 primitives such as `Text`, `Facts`, `Check`, `Field`. */
  content: JSX.Element;
  /**
   * The buttons of a small form, the main one last: at the end, one edge from the right and from the bottom, without a
   * line. They stay in view while a long content scrolls above them.
   */
  foot?: JSX.Element;
  /**
   * A button the page drew itself, such as one in the server's HTML of a text: it opens the panel, which then draws no
   * button of its own. `label` names the panel, which stands at the end of the page. Another element, such as the same
   * button drawn anew, takes over in place.
   */
  trigger?: HTMLElement;
  /** The panel's width in px on a wide screen; 280 by default. */
  width?: number;
  /** Whether the panel is open, for a caller that closes it itself, such as after a pick; with `onOpenChange`. */
  open?: boolean;
  /** Called when the panel opens or closes, by its button, Escape or a press outside. */
  onOpenChange?: (open: boolean) => void;
};

export type PopoverTipProps = {
  /** Text or a short, non-interactive preview. Shows above the trigger on hover or keyboard focus. */
  tip: JSX.Element;
  /** The one element the hint belongs to, such as a `Button`; it gets no wrapper. */
  children: JSX.Element;
};

export type PopoverProps = PopoverPanelProps | PopoverTipProps;

/**
 * A panel behind a button, 280 px on a floating surface of 8 px radius, that does not block the page: Escape and a
 * press outside close it, focus moves in and back. The button looks like `Button`, like a menu's. On the phone (below
 * 1024 px) the panel is a sheet from the bottom with a dialog's grip and 24 px above and below its content, and a
 * button without words stays in a head as a menu's "…" does.
 */
const Panel = (incoming: PopoverPanelProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useOverlayMessages();
  const words = resolveChildren(() => props.children);
  const iconOnly = () => words() === undefined;
  const name = () => props.label ?? props.title ?? t().moreActions;
  const phone = usePhone();
  let trigger: HTMLElement | undefined;
  const [align, setAlign] = createSignal<"start" | "end">("start");
  // a panel for a wide screen only (`wideOnly`) keeps its open state here (or its caller's): when the window turns there it
  // closes the usual way, as a `Menu wideOnly` does
  const [opened, setOpened] = createSignal(false);
  createEffect(() => {
    if (!props.wideOnly || !phone()) return;
    setOpened(false);
    // only the turn to the phone closes it: a caller that opens it there itself (from its "…") keeps it open
    if (untrack(() => props.open)) props.onOpenChange?.(false);
  });
  /** A panel of a width of its own opens to the right of its button's left edge wherever it fits there. */
  const fitsAtStart = () =>
    !!props.width && !!trigger && trigger.getBoundingClientRect().left + props.width + 8 <= document.documentElement.clientWidth;
  const popover = usePopover(() => ({
    presentation: phone() ? "sheet" : "popover",
    ...(props.open !== undefined ? { open: props.open } : props.wideOnly ? { open: opened() } : {}),
    onOpenChange: (open: boolean) => {
      setOpened(open);
      if (open) setAlign(fitsAtStart() ? "start" : alignTo(trigger));
      props.onOpenChange?.(open);
    },
  }));
  createEffect(() => {
    const given = props.trigger;
    if (!given) return;
    trigger = given;
    onCleanup(popover.bindTrigger(given, { disabled: props.disabled }));
  });
  const OwnTrigger = () => (
    <popover.Trigger
      ref={(element: HTMLElement) => {
        trigger = element;
      }}
      disabled={props.disabled}
      class="k2-btn"
      data-k2-part="Button"
      data-variant={(props.variant ?? (iconOnly() ? "ghost" : "secondary")) === "secondary" ? undefined : (props.variant ?? "ghost")}
      data-icon-only={iconOnly() ? "" : undefined}
      data-menu={iconOnly() ? undefined : ""}
      data-floats={props.floats ? "" : undefined}
      data-wide-only={props.wideOnly ? "" : undefined}
      data-flush={props.flush ? "" : undefined}
      aria-label={iconOnly() ? name() : undefined}
      data-k2-tip={iconOnly() ? tipText() : undefined}
    >
      <TriggerFace icon={props.icon ?? (iconOnly() ? "dots" : undefined)} label={words()} iconOnly={iconOnly()} chevron={!iconOnly()} />
    </popover.Trigger>
  );
  const Popup = () => (
    <popover.Popup
      class="k2-pop"
      data-k2-part="Popover"
      side="bottom"
      align={align()}
      sideOffset={4}
      collisionPadding={8}
      aria-label={props.trigger && !props.title ? props.label : undefined}
      style={props.width ? { "--k2-pop-w": `${props.width}px` } : undefined}
    >
      <Show when={props.title}>{(title) => <popover.Title class="k2-pop-title">{title()}</popover.Title>}</Show>
      <div class="k2-pop-body">
        <OverPage>{props.content}</OverPage>
      </div>
      <PanelFoot>{props.foot}</PanelFoot>
    </popover.Popup>
  );
  return (
    <Show
      when={props.trigger}
      fallback={
        <>
          <OwnTrigger />
          <Popup />
        </>
      }
    >
      {/* Beside a page's own drawing, such as the text of a note, the panel would make the browser style all of it again
          on every opening. At the end of the page it costs only itself (see PageLayer). */}
      <PageLayer from={() => props.trigger}>
        <Popup />
      </PageLayer>
    </Show>
  );
};

/** The panel's buttons, made once inside the open panel: a `Show` that read the slot again would make them again. */
const PanelFoot = (props: { children: JSX.Element }) => {
  const foot = resolveChildren(() => props.children);
  return (
    <Show when={foot.toArray().some((part) => part != null && part !== false)}>
      <div class="k2-pop-foot">{foot()}</div>
    </Show>
  );
};

/** A hint on the thing itself: the words show above it after a moment and name or describe it for assistive technology. */
const Tip = (props: PopoverTipProps) => {
  const tip = useTip(() => ({ closeDelay: 150 }));
  const resolved = resolveChildren(() => props.children);
  const element = () => resolved.toArray().find((node): node is HTMLElement => node instanceof HTMLElement);
  createEffect(() => {
    const trigger = element();
    if (!trigger) return;
    // the browser's own hint of a thing with a `title` would show beside the tip; it comes back after
    const title = trigger.getAttribute("title");
    trigger.removeAttribute("title");
    const unbind = tip.bindTrigger(trigger);
    onCleanup(() => {
      unbind();
      if (title !== null) trigger.setAttribute("title", title);
    });
  });
  // the tip stands at the end of the page, so the thing stays the last child of its place (see PageLayer)
  return (
    <>
      {resolved()}
      <PageLayer from={element}>
        <tip.Popup class="k2-tip" data-k2-part="Popover" data-preview="" side="top" sideOffset={6} collisionPadding={8}>
          {props.tip}
        </tip.Popup>
      </PageLayer>
    </>
  );
};

/** A panel behind a button, or with `tip` a short hint on a thing. Tooltip and preview are both a Popover. */
// The kind is fixed where the Popover is written (`tip` or a panel), so it is chosen once.
export const Popover = (props: PopoverProps) => ("tip" in props ? <Tip {...props} /> : <Panel {...props} />);
