import { createEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { noteTouch, touchedLast } from "../internal/last-touch";
import type { PartProps } from "./behavior/adapter";
import { usePopover } from "./behavior/popover";
import { replaced } from "./behavior/presses";
import { showStep } from "./behavior/steps";
import { Icon } from "./icon";
import { alignTo } from "./menu";
import { useOverlayMessages } from "./overlay-messages";
import { usePhone } from "./phone";

/** The panel (`Popover`) a button stands in, unless another window stands in between, such as a dialog opened from it. */
const panelOf = (button: HTMLElement) => {
  const surface = button.closest<HTMLElement>('.k2-pop, .k2-dialog, dialog, [role="dialog"], [popover]');
  return surface?.matches(".k2-pop") ? surface : undefined;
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

/** A further choice in the place of what its surface showed, which waits unseen, with the way back above it. */
export const PickerStep = (props: {
  /** The button that opened the step and has the focus again after it. */
  button: HTMLElement;
  /** What the step covers: the panel around the button, unless it is a part of one, such as an icon picker. */
  surface?: HTMLElement;
  name: string;
  /** Names the way back; by default it leads back to `name`. */
  backLabel?: string;
  class: string;
  /** The step gets the height its surface has, so the window around it stays as it is. */
  fill?: boolean;
  ref?: (step: HTMLElement) => void;
  back: () => void;
  /** Gets what leaves the step, to be called before the step goes. */
  shown: (leave: () => void) => void;
  children: JSX.Element;
}) => {
  const t = useOverlayMessages();
  const surface = props.surface ?? panelOf(props.button);
  if (!surface) return;
  const height = props.fill ? surface.clientHeight : undefined;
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
        if (height) step.style.height = `${height}px`;
        props.ref?.(element);
      }}
    >
      <button
        type="button"
        class="k2-mi k2-panel-back"
        aria-label={props.backLabel ?? t().backTo({ name: props.name })}
        onClick={() => props.back()}
      >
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

/**
 * The button and the picker of a control that offers a further choice, such as the icons of an `IconInput`. In a panel, or
 * its sheet on the phone, the picker is a step: it takes the place of the content, with the way back above it. Anywhere
 * else it opens in a panel of its own at the button. It finds that out by itself at the press, so nobody who uses the
 * control says anything about it.
 */
export const usePickerPanel = (options: {
  /** Heads and names the step. */
  name: () => string;
  /** In a panel of its own the picker is a sheet on the phone, and else lines up with the nearer end of its button. */
  sheet?: boolean;
  /** The class of the picker, wherever it opens. */
  class: string;
  /**
   * What the picker needs before it can open, such as its code: it opens once this is there, and stays closed when it
   * never comes (`false`). Nothing to wait for opens it at once.
   */
  ready?: () => Promise<boolean> | undefined;
  content: () => JSX.Element;
}) => {
  noteTouch();
  const phone = usePhone();
  const [open, setOpen] = createSignal(false);
  const [step, setStep] = createSignal(false);
  const [align, setAlign] = createSignal<"start" | "end">("start");
  let button: HTMLElement | undefined;
  let leaveStep: (() => void) | undefined;
  const find = () => button && setStep(!!panelOf(button));
  const popover = usePopover(() => ({
    open: open() && !step(),
    presentation: options.sheet && phone() ? "sheet" : "popover",
    onOpenChange: (next) => {
      if (!next) return setOpen(false);
      // at the press, also when the picker still has to load: later it is no longer known which press it was
      replaced();
      const show = () => {
        find();
        if (options.sheet) setAlign(alignTo(button));
        setOpen(true);
      };
      const ready = options.ready?.();
      if (ready) void ready.then((is) => is && show());
      else show();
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
    onMount(find);
    // core says this for its own popover, which a step has none of
    createEffect(() => step() && button?.removeAttribute("aria-haspopup"));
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

  /** Stands with the control and shows its picker while it is open. */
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
      <Show when={open() && step() && button}>
        {(from) => (
          <PickerStep button={from()} name={options.name()} class={options.class} back={close} shown={(leave) => (leaveStep = leave)}>
            {options.content()}
          </PickerStep>
        )}
      </Show>
    </>
  );
  return { Trigger, Panel, Title: popover.Title, Close: popover.Close, step, close };
};
