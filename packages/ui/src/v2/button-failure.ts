import { createEffect, getOwner, on, onCleanup, runWithOwner } from "solid-js";
import type { ButtonMutation } from "./button";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/**
 * Which Button started a mutation's current call: the Button and the mutation's `settledAt()` at the press, so a press
 * belongs to the next settle only. Several Buttons may share one mutation, such as the delete of every row: only the
 * pressed one is busy and reports its failure, with its own `action` as retry.
 */
const presses = new WeakMap<object, readonly [button: symbol, since: number | null]>();
/** The settle each mutation was last reported for, so Buttons that share one report a failure once. */
const reported = new WeakMap<object, number>();

const running = (mutation: ButtonMutation) => mutation.status() === "pending" || mutation.status() === "loading";

/**
 * Watches a bound Button's mutation, loaded after mount so a Button island carries none of this until it runs in the
 * browser. Internal to Button; call it under the Button's owner. It
 *
 * - tells the Button when another Button started the running call (`elsewhere`), so only the pressed one is busy;
 * - reports each failed settle once, in the page's toaster or a detached region. `seen` is the settle the Button saw
 *   at mount: anything newer that failed meanwhile is reported as soon as this runs. The pressed Button reports with
 *   its own `action` as retry; a call no Button pressed (a form's Enter, a hotkey, a floating copy) is reported by the
 *   first watcher, whose retry is its own `action` too, or `mutation.retry()` without one.
 *
 * Returns the press, which the Button calls on a click it accepts.
 */
export const watchButtonFailures = (
  props: { mutation?: ButtonMutation; action?: () => unknown; failed?: string | false | ((error: Error) => string) },
  seen: number | null,
  active: () => boolean,
  elsewhere: (other: boolean) => void,
  early?: readonly [since: number | null],
) => {
  const me = Symbol();
  const owner = getOwner();
  const words = useOverlayMessages();
  const detached: { show?: ShowToast } = {};
  let last = seen;

  const press = (always?: boolean) => {
    const mutation = props.mutation;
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
        const action = props.action;
        // The retry is this button's press: its own action, which also does what the app does after a success (a bound
        // button's action is the deed of its mutation, also when a hotkey or a floating copy started the call), or
        // mutation.retry() for a button without one (a form's submit).
        const retry = () => {
          press(true);
          return action ? action() : mutation.retry();
        };
        const options = { status: "bad" as const, retry };
        const page = pageToaster();
        if (page) {
          page(message, options);
          return;
        }
        void import("./toast").then(({ showDetachedToast }) => {
          if (active()) runWithOwner(owner, () => showDetachedToast(message, options, detached));
        });
      },
    ),
  );

  return () => press();
};
