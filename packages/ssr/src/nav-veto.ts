import { getOwner, onCleanup } from "solid-js";
import { islandOf } from "./mount";

export type BeforeLeaveEvent = {
  /** Where the swap would go (absolute URL). */
  readonly url: URL;
  /** Back/Forward only: how many entries history moved, negative for Back. Undefined for a click or swapPage(). */
  readonly delta?: number;
  /**
   * Resolves once nav undid the vetoed navigation and history is back on this page's entry: right away for a click
   * or swapPage(), after the rollback for Back/Forward. Open history-backed dialogs only then.
   * Never rejects. If nobody vetoes, it never resolves.
   */
  readonly restored: Promise<void>;
  /** Keeps the person on this page. */
  preventDefault(): void;
};

/** `inPage`: Back or Forward stays on the shown page. Only protectUnsavedInput() may have to ask then. */
type LeaveCheck = (event: BeforeLeaveEvent, inPage: boolean) => void;
type Check = { check: LeaveCheck; element?: HTMLElement; unsaved?: () => boolean };
const vetoKey = Symbol.for("@k2b/ssr/nav-veto");
const shared: typeof globalThis & { [vetoKey]?: Set<Check> } = globalThis;

/**
 * Asks `check` before nav swaps the column that holds the calling island. Call it while the island renders or in
 * onMount: the registration ends with the island's owner (onCleanup). The returned function also ends it.
 */
export function onBeforeLeave(check: (event: BeforeLeaveEvent) => void): () => void {
  return registerLeaveCheck((event, inPage) => {
    if (!inPage) check(event);
  });
}

/**
 * onBeforeLeave for protectUnsavedInput, which also hears Back and Forward within the page and tells a soft refresh
 * whether its island holds unsaved input.
 */
export const registerLeaveCheck = (check: LeaveCheck, unsaved?: () => boolean): (() => void) => {
  if (typeof window === "undefined") return () => {};
  const owner = getOwner();
  const registration: Check = { check, element: owner ? islandOf(owner) : undefined, ...(unsaved ? { unsaved } : {}) };
  shared[vetoKey] ??= new Set();
  const checks = shared[vetoKey];
  checks.add(registration);
  const dispose = () => {
    checks.delete(registration);
  };
  if (owner) onCleanup(dispose);
  return dispose;
};

/** The islands that guard their input with protectUnsavedInput(): their `dirty()` decides what is unsaved there. */
export const guardedIslands = (): HTMLElement[] =>
  [...(shared[vetoKey] ?? [])].flatMap(({ element, unsaved }) => (unsaved && element ? [element] : []));

/** The islands whose protectUnsavedInput() input is unsaved now. A failing check counts as unsaved. */
export const unsavedIslands = (): HTMLElement[] =>
  [...(shared[vetoKey] ?? [])].flatMap(({ element, unsaved }) => {
    if (!unsaved || !element) return [];
    try {
      return unsaved() ? [element] : [];
    } catch (error) {
      globalThis.reportError(error);
      return [element];
    }
  });

/** Whether an island inside `root` holds input that protectUnsavedInput() guards and that is unsaved now. */
export const holdsUnsavedInput = (root: Node): boolean => {
  for (const { element, unsaved } of shared[vetoKey] ?? []) {
    if (!unsaved || !element || !root.contains(element)) continue;
    try {
      if (unsaved()) return true;
    } catch (error) {
      // A failing check keeps the input: losing it is worse than showing the island's older data.
      globalThis.reportError(error);
      return true;
    }
  }
  return false;
};

/** Internal gate: returns a veto's restoration resolver, or undefined when all checks allow leaving. */
export const allowsLeave = (root: HTMLElement, url: URL, delta?: number, inPage = false): (() => void) | undefined => {
  let restore = () => {};
  const restored = new Promise<void>((resolve) => {
    restore = resolve;
  });
  const checks = shared[vetoKey];
  for (const registration of [...(checks ?? [])]) {
    const { check, element } = registration;
    if (!checks?.has(registration) || (element && (!element.isConnected || !root.contains(element)))) continue;
    let prevented = false;
    try {
      check(
        {
          url: new URL(url.href),
          delta,
          restored,
          preventDefault: () => {
            prevented = true;
          },
        },
        inPage,
      );
    } catch (error) {
      // Even a check that prevented before throwing must not trap the person on this page.
      globalThis.reportError(error);
      continue;
    }
    if (prevented) return restore;
  }
  return undefined;
};
