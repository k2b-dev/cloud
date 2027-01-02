import { createEffect, getOwner, on, onCleanup, runWithOwner } from "solid-js";
import { MODAL } from "../internal/top-layer";
import { isVisible } from "../internal/visible";
import type { ButtonMutation } from "./button";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/**
 * Which Button started a mutation's current call: the Button and the mutation's `settledAt()` at the press, so a press
 * belongs to the next settle only. Several Buttons may share one mutation, such as a reorder: only the pressed one is
 * busy and reports its failure.
 */
const presses = new WeakMap<object, readonly [button: symbol, since: number | null]>();
/** The settle each mutation was last reported for, so Buttons that share one report a failure once. */
const reported = new WeakMap<object, number>();
/** The Buttons on the page that are bound to a mutation: each one's element while it takes a press, by its own rule. */
const bound = new WeakMap<object, Set<() => HTMLElement | undefined>>();

const visible = (element: Element) => isVisible(element, { visibilityProperty: true });
/** Taken from the person by an ancestor or by the open native modal dialog (the last one, as in `overlayParent`). */
const takenAway = (element: Element) =>
  element.closest('[inert], [aria-hidden="true"]') !== null ||
  [...document.querySelectorAll(`dialog${MODAL}`)].at(-1)?.contains(element) === false;
/** Whether a person can press the Button: it is visible, or what stands for it is (the bar's "…", the floating button). */
const inSight = (button: HTMLElement) => {
  if (takenAway(button)) return false;
  if (visible(button)) return true;
  const bar = button.closest("[data-k2-folded]")?.closest(".k2-bar");
  const floating = button.matches("[data-floats]") ? button.closest("[data-k2-workspace]")?.querySelector(".k2-fab") : undefined;
  return (bar && visible(bar)) || (floating && !takenAway(floating) && visible(floating));
};

const running = (mutation: ButtonMutation) => mutation.status() === "pending" || mutation.status() === "loading";

/**
 * Watches a bound Button's mutation, loaded after mount so a Button island carries none of this until it runs in the
 * browser. Internal to Button; call it under the Button's owner. It
 *
 * - tells the Button when another Button started the running call (`elsewhere`), so only the pressed one is busy;
 * - reports each failed settle once, in the page's toaster or a detached region. `seen` is the settle the Button saw
 *   at mount: anything newer that failed meanwhile is reported as soon as this runs. The pressed Button reports; a call
 *   no Button pressed (a form's Enter, a hotkey, a floating copy) is reported by the first watcher. Retry repeats
 *   exactly the failed call with its variables, never what is selected now. When every Button bound to the mutation is
 *   gone, hidden or takes no press (disabled, busy), it does nothing and says so.
 *
 * Returns the press, which the Button calls on a click it accepts.
 */
export const watchButtonFailures = (
  props: { mutation?: ButtonMutation; failed?: string | false | ((error: Error) => string) },
  seen: number | null,
  active: () => boolean,
  enabled: () => HTMLElement | undefined,
  elsewhere: (other: boolean) => void,
  early?: readonly [since: number | null],
) => {
  const me = Symbol();
  const owner = getOwner();
  const words = useOverlayMessages();
  const detached: { show?: ShowToast } = {};
  let last = seen;

  const say = (message: string, retry?: () => unknown) => {
    const options = { status: "bad" as const, retry };
    const page = pageToaster();
    if (page) return void page(message, options);
    void import("./toast").then(({ showDetachedToast }) => {
      if (active()) runWithOwner(owner, () => showDetachedToast(message, options, detached));
    });
  };

  const press = (mutation = props.mutation, always?: boolean) => {
    // a press while another button's call runs is dropped by the mutation and takes nothing over
    if (mutation && (always || !running(mutation))) presses.set(mutation, [me, mutation.settledAt()]);
  };
  // a press the Button took before this loaded counts as this Button's, unless another Button claimed the same call
  if (early && props.mutation && presses.get(props.mutation)?.[1] !== early[0]) presses.set(props.mutation, [me, early[0]]);
  onCleanup(() => {
    const mutation = props.mutation;
    // a Button that leaves gives its call to the others, which then report it
    if (mutation && presses.get(mutation)?.[0] === me) presses.delete(mutation);
  });

  createEffect(() => {
    const mutation = props.mutation;
    if (!mutation) return;
    const buttons = bound.get(mutation) ?? new Set();
    bound.set(mutation, buttons.add(enabled));
    onCleanup(() => buttons.delete(enabled));
  });

  // the press is recorded before the call starts, so the status change that follows finds it
  createEffect(() => {
    const mutation = props.mutation;
    const pressedBy = mutation && running(mutation) ? presses.get(mutation) : undefined;
    elsewhere(pressedBy !== undefined && pressedBy[0] !== me && pressedBy[1] === mutation?.settledAt());
  });

  createEffect(
    on(
      () => props.mutation?.settledAt() ?? null,
      (settledAt) => {
        const before = last;
        if (settledAt === null || settledAt === before) return;
        last = settledAt;
        const mutation = props.mutation;
        if (!mutation || mutation.status() !== "error" || props.failed === false || reported.get(mutation) === settledAt) return;
        const pressedBy = presses.get(mutation);
        const pressed = pressedBy !== undefined && pressedBy[1] === before;
        // another Button started this call: that one reports it
        if (pressed && pressedBy[0] !== me) return;
        reported.set(mutation, settledAt);
        const failed = props.failed;
        const message = typeof failed === "function" ? failed(mutation.error() ?? new Error(words().failed)) : (failed ?? words().failed);
        const run = mutation.failure?.();
        const retry = () => {
          const pressable = [...(bound.get(mutation) ?? [])].some((enabled) => {
            const button = enabled();
            return button && inSight(button);
          });
          if (!pressable) return say(words().retryOver);
          if (active()) press(mutation, true);
          return run?.retry();
        };
        say(message, run ? retry : undefined);
      },
    ),
  );

  return () => press();
};
