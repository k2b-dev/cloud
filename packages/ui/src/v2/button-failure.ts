import { type Owner, runWithOwner } from "solid-js";
import { useOverlayMessages } from "./overlay-messages";
import type { ShowToast } from "./toast";
import { pageToaster } from "./toast-host";

/** Failure copy and detached rendering load only when a bound deed fails. Internal to Button. */
export const reportButtonFailure = (failure: {
  owner: Owner | null;
  page: ShowToast | undefined;
  failed: string | undefined;
  retry: () => unknown;
  detached: { show?: ShowToast };
  active: () => boolean;
}) => {
  runWithOwner(failure.owner, () => {
    const message = failure.failed ?? useOverlayMessages()().failed;
    const options = { status: "bad" as const, retry: failure.retry };
    const page = failure.page ?? pageToaster();
    if (page) page(message, options);
    else
      void import("./toast").then(({ showDetachedToast }) => {
        if (failure.active()) runWithOwner(failure.owner, () => showDetachedToast(message, options, failure.detached));
      });
  });
};
