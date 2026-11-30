import { refreshCurrentPath } from "@k2b/ssr/nav";
import { type ToastHandle, toast } from "@k2b/ui";

type NoticeText = { title: string; message: string; action: string };

/**
 * Shows that a soft refresh waits for the person's unsaved work: one notice with an action that tries again. Nav
 * refreshes by itself once the work is saved or discarded; the notice closes with that refresh, or with any other
 * page the swap shows. Returns the cleanup.
 */
export const installRefreshNotice = (text: () => NoticeText): (() => void) => {
  let notice: ToastHandle | undefined;
  let closing = false;
  const deferred = (): void => {
    closing = false;
    if (notice) return;
    const { title, message, action } = text();
    notice = toast(message, {
      title,
      duration: 0,
      action: {
        label: action,
        onClick: () => {
          const shown = notice;
          notice = undefined;
          shown?.dismiss();
          void refreshCurrentPath();
        },
      },
    });
  };
  // A partial refresh reports the swap first and its deferral right after: close only when no deferral follows.
  const swapped = (): void => {
    closing = true;
    queueMicrotask(() => {
      if (!closing) return;
      closing = false;
      notice?.dismiss();
      notice = undefined;
    });
  };
  window.addEventListener("ssr:nav-refresh-deferred", deferred);
  window.addEventListener("ssr:nav-swapped", swapped);
  return () => {
    window.removeEventListener("ssr:nav-refresh-deferred", deferred);
    window.removeEventListener("ssr:nav-swapped", swapped);
    notice?.dismiss();
    notice = undefined;
  };
};
