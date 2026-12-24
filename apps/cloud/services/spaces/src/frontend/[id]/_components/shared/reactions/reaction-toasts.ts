import { useToast } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { MAX_ITEM_REACTION_EMOJI } from "@/contracts";
import { useSpaceMessages } from "../../../messages";

/** Owned by the detail: changing or hiding its reaction row keeps failures and Retry visible until the detail closes. */
export const createReactionToasts = () => {
  const t = useSpaceMessages();
  const toast = useToast();
  const notices = new Set<string>();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const id of notices) toast.dismiss(id);
    notices.clear();
  });
  const remember = (id: string) => {
    notices.add(id);
    // Keep at most the rail's three visible notices, dismissing older queued notices as well.
    for (const older of notices) {
      if (notices.size <= 3) break;
      toast.dismiss(older);
      notices.delete(older);
    }
  };
  const retryToast = (message: string, label: string, retry: () => unknown) => {
    if (disposed) return;
    const id = toast(message, {
      status: "bad",
      action: {
        label,
        onClick: () => {
          notices.delete(id);
          void retry();
        },
      },
    });
    remember(id);
  };
  return {
    failed: (retry: () => unknown) => retryToast(t.reactionSaveFailed, t.reactionRetry, retry),
    refreshFailed: (retry: () => unknown) => retryToast(t.itemRefreshFailed, t.retry, retry),
    // A coded limit failure explains the cap without offering a Retry that cannot add another emoji.
    limitReached: () => {
      if (!disposed) remember(toast(t.reactionLimitReached({ count: MAX_ITEM_REACTION_EMOJI }), { status: "bad" }));
    },
  };
};

export type ReactionToasts = ReturnType<typeof createReactionToasts>;
