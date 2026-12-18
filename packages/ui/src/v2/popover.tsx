import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  type JSX,
  onCleanup,
  children as resolveChildren,
  Show,
  untrack,
} from "solid-js";
import { usePopover } from "./behavior/overlays";
import { useTip } from "./behavior/tip";
import { OverPage } from "./columns-context";
import { FieldContext, useField } from "./controls";
import { alignTo, TriggerFace, type TriggerProps } from "./menu";
import { useOverlayMessages } from "./overlay-messages";
import { PageLayer } from "./page-layer";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";

export type PopoverPanelProps = TriggerProps & {
  /** The heading of the panel, which also names it for assistive technology. */
  title?: string;
  /** A field value: full-width, clipped with an ellipsis. Children are the empty-value prompt; Field supplies label, hint and error. The caller owns the value. */
  value?: string;
  /** What the panel shows: v2 primitives such as `Text`, `Facts`, `Check`, `Field`. */
  content: JSX.Element;
  /** Whether the panel is open, for a caller that closes it itself, such as after a pick; with `onOpenChange`. */
  open?: boolean;
  /** Called when the panel opens or closes, by its button, Escape or a press outside. */
  onOpenChange?: (open: boolean) => void;
};

export type PopoverTipProps = {
  /** A short hint that shows after a moment on hover or keyboard focus, above the thing. */
  tip: string;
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
  const field = useField();
  const fieldValue = () => props.value !== undefined;
  const disabled = () => props.disabled || (fieldValue() && field?.disabled);
  const valueId = createUniqueId();
  const triggerId = createMemo(() => (fieldValue() ? field?.control : undefined));
  const words = resolveChildren(() => (fieldValue() ? props.value || props.children : props.children));
  const iconOnly = () => !fieldValue() && words() === undefined;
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
  createEffect(() => {
    if (!disabled() || (!opened() && !props.open)) return;
    setOpened(false);
    props.onOpenChange?.(false);
  });
  const popover = usePopover(() => ({
    presentation: phone() ? "sheet" : "popover",
    ...(fieldValue() || props.open !== undefined || props.wideOnly ? { open: disabled() ? false : (props.open ?? opened()) } : {}),
    onOpenChange: (open: boolean) => {
      if (open && disabled()) return;
      setOpened(open);
      if (open) setAlign(alignTo(trigger));
      props.onOpenChange?.(open);
    },
  }));
  return (
    <>
      <popover.Trigger
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        id={triggerId()}
        disabled={disabled()}
        aria-labelledby={fieldValue() && field?.label ? `${field.label} ${valueId}` : undefined}
        aria-describedby={fieldValue() ? field?.described : undefined}
        aria-invalid={fieldValue() && field?.invalid ? "true" : undefined}
        data-field-value={fieldValue() ? "" : undefined}
        data-invalid={fieldValue() && field?.invalid ? "" : undefined}
        class="k2-btn"
        data-k2-part="Button"
        data-variant={
          fieldValue()
            ? undefined
            : (props.variant ?? (iconOnly() ? "ghost" : "secondary")) === "secondary"
              ? undefined
              : (props.variant ?? "ghost")
        }
        data-icon-only={iconOnly() ? "" : undefined}
        data-menu={iconOnly() ? undefined : ""}
        data-floats={props.floats ? "" : undefined}
        data-wide-only={props.wideOnly ? "" : undefined}
        data-flush={props.flush ? "" : undefined}
        aria-label={iconOnly() ? name() : undefined}
        title={fieldValue() ? props.value : iconOnly() ? name() : undefined}
      >
        <TriggerFace
          icon={props.icon ?? (iconOnly() ? "dots" : undefined)}
          label={fieldValue() ? <span id={valueId}>{words()}</span> : words()}
          prefix={fieldValue() && !field?.label ? props.label : undefined}
          reserve={fieldValue() ? [] : undefined}
          iconOnly={iconOnly()}
          chevron={!iconOnly()}
        />
      </popover.Trigger>
      <popover.Popup class="k2-pop" data-k2-part="Popover" side="bottom" align={align()} sideOffset={4} collisionPadding={8}>
        <Show when={props.title}>{(title) => <popover.Title class="k2-pop-title">{title()}</popover.Title>}</Show>
        <div class="k2-pop-body">
          <FieldContext.Provider value={fieldValue() ? undefined : field}>
            <OverPage>{props.content}</OverPage>
          </FieldContext.Provider>
        </div>
      </popover.Popup>
    </>
  );
};

/** A hint on the thing itself: the words show above it after a moment and name or describe it for assistive technology. */
const Tip = (props: PopoverTipProps) => {
  const tip = useTip();
  const resolved = resolveChildren(() => props.children);
  const element = () => resolved.toArray().find((node): node is HTMLElement => node instanceof HTMLElement);
  createEffect(() => {
    const trigger = element();
    if (!trigger) return;
    // the browser's own hint (an icon button names itself in `title`) would show beside the tip; it comes back after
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
        <tip.Popup class="k2-tip" data-k2-part="Popover" side="top" sideOffset={6} collisionPadding={8}>
          {props.tip}
        </tip.Popup>
      </PageLayer>
    </>
  );
};

/** A panel behind a button, or with `tip` a short hint on a thing. Tooltip and preview are both a Popover. */
// The kind is fixed where the Popover is written (`tip` or a panel), so it is chosen once.
export const Popover = (props: PopoverProps) => ("tip" in props ? <Tip {...props} /> : <Panel {...props} />);
