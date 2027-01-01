import { i18n } from "@k2b/stdlib";
import { type ToastHandle, toast } from "@k2b/ui";

/**
 * Holds automatic Cloud app update reloads for a write the platform does not see, such as an upload over
 * XMLHttpRequest; call the returned function on every exit path. Typed API writes and `fetch` writes of the AI chat
 * already hold them.
 */
export { beginAppAction } from "./app-actions";

/**
 * Default window in which a second automatic reload for the same key is
 * suppressed. A page load, hydration, and the first live subscription finish
 * within a few seconds, so a condition that fails again right after a reload
 * lands well inside it; a genuinely new change minutes later still reloads.
 */
export const AUTOMATIC_RELOAD_WINDOW_MS = 30_000;

let reloadPending = false;
/** One notice at a time: every deferred reload has the same remedy. */
let pageChanged: ToastHandle | undefined;

/**
 * An open modal dialog holds the reload. A modeless window, such as global search moved aside, leaves the page
 * usable and may stay open for long, so it does not: the page would otherwise stay stale without notice.
 */
const modalOpen = () => document.querySelector('dialog[open]:not([aria-modal="false"])') !== null;

const storageKey = (key: string) => `cloud.reload.${key}`;

/**
 * Reloads the page for an automatic reason (a live event, a failed live
 * subscription, a changed view) at most once per `key` and window in this tab.
 * While a modal dialog is open, it does not reload: once the last one closes,
 * it shows a notice with a reload action. The person may have confirmed work
 * in that dialog whose request a reload would cancel, so only they reload.
 * The call returns `true` in both cases; a dialog that shows live data says
 * itself that it is stale.
 *
 * Returns `false` without reloading when the same key already reloaded within
 * the window, or when `sessionStorage` is unavailable and a repeat therefore
 * cannot be ruled out. The caller then keeps the page usable and offers a
 * user-initiated reload instead. Reloads after an explicit user action do not
 * need this guard.
 */
export const reloadOnce = (key: string, options: { windowMs?: number } = {}): boolean => {
  if (reloadPending) return true;
  const windowMs = options.windowMs ?? AUTOMATIC_RELOAD_WINDOW_MS;
  const now = Date.now();
  try {
    const storage = window.sessionStorage;
    const last = Number(storage.getItem(storageKey(key)));
    if (last > 0 && now >= last && now - last < windowMs) return false;
    storage.setItem(storageKey(key), String(now));
  } catch {
    return false;
  }
  if (typeof document === "undefined" || !modalOpen()) {
    window.location.reload();
    return true;
  }
  reloadPending = true;
  const observer = new MutationObserver(() => {
    if (modalOpen()) return;
    observer.disconnect();
    reloadPending = false;
    const t = reloadMessages.resolve([document.documentElement.lang || "en"]).t;
    pageChanged?.dismiss();
    pageChanged = toast(t.pageChanged, { duration: 0, action: { label: t.reload, onClick: () => window.location.reload() } });
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "aria-modal"] });
  return true;
};

const reloadMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      codeUnavailable: "Part of this page could not load. Reload the page and try again.",
      pageChanged: "This page changed. Reload it to see the latest version.",
      reload: "Reload",
    },
    de: {
      codeUnavailable: "Ein Teil dieser Seite konnte nicht geladen werden. Lade die Seite neu und versuche es erneut.",
      pageChanged: "Diese Seite hat sich geändert. Lade sie neu, um den aktuellen Stand zu sehen.",
      reload: "Neu laden",
    },
  },
});

/** One notice at a time: every failed load in the tab has the same remedy. */
let codeUnavailable: ToastHandle | undefined;
/** The parts the notice stands for that can still arrive. */
const missing = new Set<symbol>();

/**
 * Loads code that one action needs when the action runs, for example
 * `importOnDemand(() => import("./SettingsDialog"))`, so the page does not
 * download it up front.
 *
 * Resolves `undefined` when the code cannot load. A release replaces the
 * page's code files, so a page that was open before it cannot load code it
 * has not loaded yet; a dropped connection fails the same way. The helper
 * then offers a reload. If what failed can still arrive in place, `onNotice`
 * receives a function to call when it is there. The notice goes once every part
 * it stands for has arrived. A later failure without `onNotice` keeps its notice.
 */
export const importOnDemand = async <T>(load: () => Promise<T>, onNotice?: (arrived: () => void) => void): Promise<T | undefined> => {
  try {
    return await load();
  } catch (error) {
    console.warn("[cloud] Could not load code on demand", error);
    const t = reloadMessages.resolve([document.documentElement.lang || "en"]).t;
    codeUnavailable?.dismiss();
    codeUnavailable = toast.error(t.codeUnavailable, {
      duration: 0,
      action: { label: t.reload, onClick: () => window.location.reload() },
    });
    if (!onNotice) missing.clear();
    else {
      const part = Symbol();
      missing.add(part);
      onNotice(() => {
        if (missing.delete(part) && !missing.size) codeUnavailable?.dismiss();
      });
    }
    return undefined;
  }
};
