import { getOwner, onCleanup } from "solid-js";
import { islandOf } from "./mount";
import type { UnsavedInputOptions } from "./nav-unsaved";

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

/** `inPage`: Back or Forward stays on the shown page. `input` marks a check of protectUnsavedInput(). */
type Check = { check: (event: BeforeLeaveEvent, inPage: boolean) => void; element?: HTMLElement; input?: UnsavedInputOptions };
export type InputCheck = Check & { input: UnsavedInputOptions };
/** The vetoed navigation that unsaved inputs ask about, one after the other. */
export type LeaveQuestion = {
  /** The newest vetoed one: the answers apply to it. */
  event: BeforeLeaveEvent;
  /** The inputs that hold it, and those that already agreed to leave. */
  inputs: InputCheck[];
  agreed: WeakSet<Check>;
  /** The input whose dialog is open. */
  asking?: InputCheck;
};
type LeaveState = {
  checks: Set<Check>;
  question?: LeaveQuestion;
  /** The one navigation the inputs in `agreed` let through, on its way out; `delta` only for a repeated Back or Forward. */
  pass?: { href: string; delta?: number; agreed: WeakSet<Check> };
};
const vetoKey = Symbol.for("@k2b/ssr/nav-veto");
const shared: typeof globalThis & { [vetoKey]?: LeaveState } = globalThis;
export const leaveState = (): LeaveState => (shared[vetoKey] ??= { checks: new Set() });

/**
 * Asks `check` before nav swaps the column that holds the calling island. Call it while the island renders or in
 * onMount: the registration ends with the island's owner (onCleanup). The returned function also ends it.
 */
export function onBeforeLeave(check: (event: BeforeLeaveEvent) => void): () => void {
  return registerLeaveCheck({ check });
}

/** onBeforeLeave for protectUnsavedInput, whose `input` also tells a soft refresh what is unsaved in its island. */
export const registerLeaveCheck = (registration: Check): (() => void) => {
  if (typeof window === "undefined") return () => {};
  const owner = getOwner();
  if (owner) registration.element = islandOf(owner);
  const { checks } = leaveState();
  checks.add(registration);
  const dispose = () => {
    checks.delete(registration);
  };
  if (owner) onCleanup(dispose);
  return dispose;
};

/** The islands that guard their input with protectUnsavedInput(): their `dirty()` decides what is unsaved there. */
export const guardedIslands = (): HTMLElement[] =>
  [...(shared[vetoKey]?.checks ?? [])].flatMap(({ element, input }) => (input && element ? [element] : []));

/** The islands whose protectUnsavedInput() input is unsaved now. A failing check counts as unsaved. */
export const unsavedIslands = (): HTMLElement[] =>
  [...(shared[vetoKey]?.checks ?? [])].flatMap(({ element, input }) => {
    if (!input || !element) return [];
    try {
      return input.dirty() ? [element] : [];
    } catch (error) {
      globalThis.reportError(error);
      return [element];
    }
  });

/** Whether an island inside `root` holds input that protectUnsavedInput() guards and that is unsaved now. */
export const holdsUnsavedInput = (root: Node): boolean => {
  for (const { element, input } of shared[vetoKey]?.checks ?? []) {
    if (!input || !element || !root.contains(element)) continue;
    try {
      if (input.dirty()) return true;
    } catch (error) {
      // A failing check keeps the input: losing it is worse than showing the island's older data.
      globalThis.reportError(error);
      return true;
    }
  }
  return false;
};

/** Returns how a swap ends the pass it carries, if any: once a newer navigation replaced it, the input stays and is protected again. */
export const carriedPass = (): (() => void) => {
  const state = shared[vetoKey];
  const pass = state?.pass;
  return () => {
    if (state && state.pass === pass) state.pass = undefined;
  };
};

/** Internal gate: returns a veto's restoration resolver, or undefined when all checks allow leaving. */
export const allowsLeave = (root: HTMLElement, url: URL, delta?: number, inPage = false): (() => void) | undefined => {
  const state = shared[vetoKey];
  if (!state) return undefined;
  if (state.pass?.href !== url.href || state.pass.delta !== delta) state.pass = undefined;
  let vetoed = false;
  let restore = () => {};
  const restored = new Promise<void>((resolve) => {
    restore = resolve;
  });
  for (const registration of [...state.checks]) {
    const { check, element, input } = registration;
    if (!state.checks.has(registration) || (element && (!element.isConnected || !root.contains(element)))) continue;
    // The first veto wins. After one for unsaved input only further input is heard, so that all of it is asked at once.
    if (input ? state.pass?.agreed.has(registration) : inPage || vetoed) continue;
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
    if (!prevented) continue;
    vetoed = true;
    if (!input) break;
  }
  // Whoever vetoes, the agreed input stays and is protected again. An allowed swap keeps its pass, because it can still
  // fall back to a document load; the islands outlive a move within the page.
  if (vetoed || inPage) state.pass = undefined;
  return vetoed ? restore : undefined;
};
