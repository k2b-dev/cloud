import { i18n } from "@k2b/stdlib";
import { createEffect, getOwner, on, onCleanup, runWithOwner } from "solid-js";
import { useLocale } from "../intl/locale";
import type { ButtonMutation } from "./button";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/** Stands here and not with the overlay words, so only a page that reports a failure loads it. */
const failureMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { retryOver: "This can no longer be tried again here." },
    de: { retryOver: "Das lässt sich hier nicht mehr wiederholen." },
  },
});

export const checkFailureMessages = () => failureMessages.check();

/**
 * Which Button started a mutation's current call: the Button and the mutation's `settledAt()` at the press, so a press
 * belongs to the next settle only. Several Buttons may share one mutation, such as a reorder: only the pressed one is
 * busy and reports its failure.
 */
const presses = new WeakMap<object, readonly [button: symbol, since: number | null]>();
/** The settle each mutation was last reported for, so Buttons that share one report a failure once. */
const reported = new WeakMap<object, number>();
/** The Buttons on the page that are bound to a mutation: whether each can be pressed now. */
const bound = new WeakMap<object, Set<() => boolean>>();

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
 *   gone or disabled, it does nothing and says so.
 *
 * Returns the press, which the Button calls on a click it accepts.
 */
export const watchButtonFailures = (
  props: { mutation?: ButtonMutation; disabled?: boolean; failed?: string | false | ((error: Error) => string) },
  seen: number | null,
  active: () => boolean,
  elsewhere: (other: boolean) => void,
  early?: readonly [since: number | null],
) => {
  const me = Symbol();
  const owner = getOwner();
  const words = useOverlayMessages();
  const locale = useLocale();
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
    const enabled = () => !props.disabled;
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
        const run = mutation.failure();
        const retry = () => {
          if (![...(bound.get(mutation) ?? [])].some((enabled) => enabled())) return say(failureMessages.resolve([locale()]).t.retryOver);
          if (active()) press(mutation, true);
          return run?.retry();
        };
        say(message, retry);
      },
    ),
  );

  return () => press();
};
