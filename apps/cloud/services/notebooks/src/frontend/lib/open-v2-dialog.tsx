import { LocaleProvider } from "@k2b/ui";
import { overlayParent } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { render } from "solid-js/web";

/**
 * Opens a v2 `Dialog` from code, from any island of a notebook (the v2 note panel as the v1 tree): `content(close)`
 * renders the dialog in a v2 scope of its own, and the promise resolves with the first value given to `close`. The
 * dialog leaves first, then its scope. As `openAccessDialog` of `@k2b/cloud/access/v2`.
 */
export const openV2Dialog = <T,>(
  content: (close: (value: T) => void) => JSX.Element,
  locale = document.documentElement.lang || "en",
): Promise<T> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    // inside an open modal dialog when it opens from one: outside it would take no input
    overlayParent().append(host);
    let settled = false;
    let stop = () => {};
    const close = (value: T) => {
      if (settled) return;
      settled = true;
      resolve(value);
      queueMicrotask(() => {
        stop();
        host.remove();
      });
    };
    stop = render(() => <LocaleProvider locale={locale}>{content(close)}</LocaleProvider>, host);
  });
