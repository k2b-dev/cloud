import { createEffect, getOwner, on, runWithOwner } from "solid-js";
import type { ButtonMutation } from "./button";
import { buttonPresses } from "./button-press";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/** The settle each mutation was last reported for, so Buttons that share one report a failure once. */
const reported = new WeakMap<object, number>();

/**
 * Watches a bound Button's mutation and reports each failed settle once, in the page's toaster or a detached region.
 * Loaded after mount, so a Button island carries none of this until it runs in the browser. Internal to Button; call it
 * under the Button's owner. `seen` is the settle the Button saw at mount: anything newer that failed meanwhile is
 * reported as soon as this runs.
 *
 * When Buttons share a mutation, the pressed one reports with its own `action` as retry; a call no Button pressed
 * (a form's Enter, a hotkey) is reported by the first watcher with `mutation.retry()`.
 */
export const watchButtonFailures = (
  props: { mutation?: ButtonMutation; action?: () => unknown; failed?: string | false | ((error: Error) => string) },
  me: symbol,
  seen: number | null,
  active: () => boolean,
) => {
  const owner = getOwner();
  const words = useOverlayMessages();
  const detached: { show?: ShowToast } = {};
  let last = seen;
  createEffect(
    on(
      () => props.mutation?.settledAt() ?? null,
      (settledAt) => {
        const before = last;
        if (settledAt === null || settledAt === before) return;
        last = settledAt;
        const mutation = props.mutation;
        if (!mutation || mutation.status() !== "error" || props.failed === false || reported.get(mutation) === settledAt) return;
        const press = buttonPresses.get(mutation);
        const pressed = press !== undefined && press.since === before;
        // another Button started this call: that one reports it
        if (pressed && press.button !== me) return;
        reported.set(mutation, settledAt);
        const failed = props.failed;
        const message =
          typeof failed === "function" ? failed(mutation.error() ?? new Error(words().failed)) : (failed ?? words().failed);
        const action = props.action;
        const retry = () => {
          // the retry is this button's press again, so it stays the one that is busy and reports
          if (pressed) buttonPresses.set(mutation, { button: me, since: mutation.settledAt() });
          return pressed && action ? action() : mutation.retry();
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
};
