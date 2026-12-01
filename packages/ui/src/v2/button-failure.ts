import { createEffect, getOwner, on, runWithOwner } from "solid-js";
import type { ButtonMutation } from "./button";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/**
 * Watches a bound Button's mutation and reports each failed settle once, in the page's toaster or a detached region.
 * Loaded after mount, so a Button island carries none of this until it runs in the browser. Internal to Button; call it
 * under the Button's owner. `seen` is the settle the Button saw at mount: anything newer that failed meanwhile is
 * reported as soon as this runs.
 */
export const watchButtonFailures = (
  props: { mutation?: ButtonMutation; action?: () => unknown; failed?: string | false },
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
        if (settledAt === null || settledAt === last) return;
        last = settledAt;
        const mutation = props.mutation;
        if (!mutation || mutation.status() !== "error" || props.failed === false) return;
        const message = props.failed ?? words().failed;
        const options = { status: "bad" as const, retry: () => (props.action ? props.action() : mutation.retry()) };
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
