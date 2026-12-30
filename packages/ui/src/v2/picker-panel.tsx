import { createEffect, createSignal, createUniqueId, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { noteTouch, touchedLast } from "../internal/last-touch";
import type { PartProps } from "./behavior/adapter";
import { usePopover } from "./behavior/overlays";
import { showStep, unfold } from "./behavior/steps";
import { Icon } from "./icon";
import { alignTo } from "./menu";
import { useOverlayMessages } from "./overlay-messages";
import { usePhone } from "./phone";

/**
 * Where the picker of a control opens, so no window ever opens above another one:
 * - `beside`: on a page, in a panel at its button;
 * - `step`: in a panel, or its sheet on the phone, in the place of the content, with the way back above it;
 * - `below`: in a dialog and in any other window, under its control.
 */
type Place = "beside" | "step" | "below";

const windowOf = (button: HTMLElement) => button.closest<HTMLElement>('.k2-pop, .k2-dialog, dialog, [role="dialog"], [popover]');

const placeOf = (button: HTMLElement): Place => {
  const surface = windowOf(button);
  if (!surface) return "beside";
  if (surface.matches(".k2-pop")) return "step";
  // a large dialog in columns (`Dialog stage`) is as good as a page: its bars have no room under a button; as the
  // phone's sheet it is a window as any other, and so are the settings, which are a form
  return surface.matches('[data-stage]:not(.k2-settings-dialog, [data-presentation="sheet"])') ? "beside" : "below";
};

/** The words of a field's label, without what stands beside them ("optional"), by the id of its line. */
export const labelWords = (label: string | undefined) => {
  const line = label ? document.getElementById(label) : null;
  return (line?.querySelector(".k2-field-name") ?? line)?.textContent?.trim();
};

/** What takes the focus: the first control of the picker, or for a finger the picker, so no keyboard comes up unasked. */
const firstIn = (panel: HTMLElement) =>
  (!touchedLast() &&
    [...panel.querySelectorAll<HTMLElement>("input, button, [tabindex='0']")].find(
      (element) => element.tabIndex >= 0 && !element.matches(".k2-panel-back, :disabled"),
    )) ||
  panel;

/** The picker in the place of what its panel showed. */
const Step = (props: {
  button: HTMLElement;
  name: string;
  class: string;
  back: () => void;
  /** Gets what leaves the step, to be called before the step goes. */
  shown: (leave: () => void) => void;
  children: JSX.Element;
}) => {
  const t = useOverlayMessages();
  const surface = windowOf(props.button);
  if (!surface) return;
  let step!: HTMLDivElement;
  const portal = (
    <Portal
      mount={surface}
      ref={(element) => {
        step = element;
        step.className = `k2-pop-step ${props.class}`;
        step.tabIndex = -1;
        step.setAttribute("role", "group");
        step.setAttribute("aria-label", props.name);
      }}
    >
      <button type="button" class="k2-mi k2-panel-back" aria-label={t().backTo({ name: props.name })} onClick={() => props.back()}>
        <Icon name="chevron-left" />
        <span class="k2-mi-label">{props.name}</span>
      </button>
      {props.children}
    </Portal>
  );
  // after the portal, so it runs once the step stands in the panel, and leaves before the portal takes it away
  onMount(() => {
    const leave = showStep(surface, step, props.button, firstIn(step), props.back);
    props.shown(leave);
    onCleanup(leave);
  });
  return portal;
};

/** The picker under its control. It stays until it has folded, and unfolds again from where it is. */
const Unfolded = (props: {
  button: HTMLElement;
  open: boolean;
  id: string;
  name: string;
  class: string;
  back: () => void;
  folded: () => void;
  children: JSX.Element;
}) => {
  let panel!: HTMLDivElement;
  let fold: ReturnType<typeof unfold> | undefined;
  // moving the focus runs what others do as it leaves them, which is nothing this effect follows
  createEffect(
    on(
      () => props.open,
      (open) => {
        const surface = windowOf(props.button);
        if (open && surface) fold = unfold(surface, panel, props.button, firstIn(panel), props.back);
        else fold?.(props.folded);
      },
    ),
  );
  onCleanup(() => fold?.());
  return (
    <div ref={panel} id={props.id} class={`k2-below ${props.class}`} role="group" aria-label={props.name} tabIndex={-1}>
      {props.children}
    </div>
  );
};

/**
 * The button and the picker of a control that offers a further choice, such as the icons of an `IconInput`. The picker
 * finds its own place (`Place`) at the press, so nobody who uses the control says anything about it.
 */
export const usePickerPanel = (options: {
  /** Heads the picker inside a panel and names it there and in a dialog. */
  name: () => string;
  /** On a page the picker is a sheet on the phone, and else lines up with the nearer end of its button. */
  sheet?: boolean;
  /** The class of the picker, wherever it opens. */
  class: string;
  content: () => JSX.Element;
}) => {
  noteTouch();
  const phone = usePhone();
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [place, setPlace] = createSignal<Place>("beside");
  const [align, setAlign] = createSignal<"start" | "end">("start");
  /** Under its control the picker stays until it has folded. */
  const [below, setBelow] = createSignal(false);
  let button: HTMLElement | undefined;
  let leaveStep: (() => void) | undefined;
  const popover = usePopover(() => ({
    open: open() && place() === "beside",
    presentation: options.sheet && phone() ? "sheet" : "popover",
    // core's popover stays shut anywhere but on a page, so every press there asks to open it
    onOpenChange: (next) => {
      if (!next || !button) return setOpen(false);
      if (open()) return close();
      setPlace(placeOf(button));
      if (options.sheet) setAlign(alignTo(button));
      setBelow(place() === "below");
      setOpen(true);
    },
  }));
  const close = () => {
    // before the picker goes: what was typed in it is taken as the focus leaves
    leaveStep?.();
    leaveStep = undefined;
    setOpen(false);
  };

  const Trigger = (props: PartProps) => {
    // known before the first press for a screen reader, and found again at each press
    onMount(() => button && setPlace(placeOf(button)));
    // core says these for its own popover, which stays shut anywhere but on a page
    createEffect(() => {
      if (!button) return;
      if (place() === "beside") return button.setAttribute("aria-haspopup", "dialog");
      button.removeAttribute("aria-haspopup");
      button.setAttribute("aria-expanded", String(open()));
      if (place() === "below" && open()) button.setAttribute("aria-controls", id);
      else button.removeAttribute("aria-controls");
    });
    // a button that goes takes its picker along
    onCleanup(close);
    return (
      <popover.Trigger
        {...props}
        ref={(element: HTMLElement) => {
          button = element;
          props.ref?.(element);
        }}
      />
    );
  };

  /** Stands with the control: its panel on a page, its step in a panel. */
  const Panel = () => (
    <>
      <popover.Popup
        class={`k2-pop ${options.class}`}
        data-k2-part="Popover"
        side="bottom"
        align={align()}
        sideOffset={4}
        collisionPadding={8}
      >
        {options.content()}
      </popover.Popup>
      <Show when={open() && place() === "step" && button}>
        {(from) => (
          <Step button={from()} name={options.name()} class={options.class} back={close} shown={(leave) => (leaveStep = leave)}>
            {options.content()}
          </Step>
        )}
      </Show>
    </>
  );

  /** Stands after the control, in the flow of its field: its picker in a dialog. */
  const Below = () => (
    <Show when={below() && button}>
      {(from) => (
        <Unfolded
          button={from()}
          open={open()}
          id={id}
          name={options.name()}
          class={options.class}
          back={close}
          folded={() => setBelow(false)}
        >
          {options.content()}
        </Unfolded>
      )}
    </Show>
  );
  return { Trigger, Panel, Below, Title: popover.Title, Close: popover.Close, open, place, close };
};
