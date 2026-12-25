import { createComponent, type JSX, onCleanup } from "solid-js";
import { render } from "solid-js/web";
import { returnFocus } from "../internal/focus-return";
import { popoverInFront, standAbove } from "../internal/open-layers";
import { getK2bPortalRoot } from "../internal/portal";
import { applyUiScope, readUiScope } from "../internal/portal-scope";
import { RenderErrorBoundary } from "../internal/render-error";
import { keepScroll, restoreScroll } from "../internal/scroll-places";
import { resolveUiMessages } from "../intl/messages";
import { type DialogCall, notePageDisposal, pageDisposals, readDialogCall } from "./dialog-call";
import type { FrameMotion } from "./dialog-frame-motion";
import { isPointInsideToast } from "./toast-hit";

export type DialogClose<T> = (result?: T) => void;

export type OpenDialogOptions = {
  /** Override the opener's primary palette for a dialog with its own purpose, such as a global session warning. */
  primary?: "blue" | "ai";
  /** Close only this dialog when its owning operation is cancelled. */
  signal?: AbortSignal;
  /** Hold and animate content height changes after first rest. Defaults to false; level morphs are independent. */
  followContent?: boolean;
  panelClassName?: string;
  contentClassName?: string;
  initialFocus?: "first-input" | "none" | ((dialog: HTMLDialogElement) => HTMLElement | null);
  cancelBehavior?: "resolve-undefined" | "ignore";
  ariaLabel?: string;
  ariaDescribedBy?: string;
  /** Use for a consequential confirmation that requires a response. Defaults to dialog. */
  role?: "dialog" | "alertdialog";
  /**
   * Add a same-URL history entry while the dialog is open, so the browser's or the phone's Back closes the dialog
   * instead of leaving the page. Normally closing the dialog removes the entry again; the returned promise settles after that.
   * With the Navigation API, same-URL traversals between this core's entries and the page do not reach application popstate listeners.
   * Without it, only the synthetic Back on close is suppressed.
   * Island disposal closes every open dialog immediately and forgets its marker without traversing history.
   * The same-URL entry remains for the router to replace and counts as a page entry for later dialogs.
   * A traversal that `@k2b/ssr/nav` hides from popstate listeners reaches this core through `ssr:nav-popstate`.
   */
  history?: boolean;
  /**
   * With `history`, the URL of the dialog's own entry, such as the page URL with a query parameter that names the
   * dialog. Closing returns to the entry below with its own URL. A reload on that entry keeps the URL; opening a
   * dialog with the same `historyUrl` then resumes the entry instead of adding another above it.
   */
  historyUrl?: string;
};

export type DialogRender<T> = (
  close: DialogClose<T>,
  context: {
    dialog: HTMLDialogElement;
    /** Switch this entry between a modal and a modeless window without remounting. */
    setModal: (modal: boolean) => void;
    /** Set viewport coordinates, or restore stylesheet positioning with null. Repeating the current value preserves running motion. */
    setPosition: (position: { x: number; y: number } | null) => void;
    /** Route Escape/backdrop through the same guarded handler as Cancel and X. */
    setDismissHandler: (handler: () => void | Promise<void>) => void;
    /** Request dismissal through this entry's cancellation policy and guard. */
    requestDismiss: () => Promise<void>;
    /**
     * Content that is there only after opening (a list or a form behind a request) calls this once it is: the focus
     * moves to `target`, or without one to the dialog's first focus (`initialFocus`). It never takes the focus from
     * the person: it moves only while the focus rests on nothing, on the frame or on an element that went away, or
     * while it is still in this dialog and the person did nothing in it since it opened (or since `focusPending`): no
     * key, no press, no typed, dictated or composed text, also on the frame itself. That holds for every later call
     * too. A dialog stacked on top keeps its focus.
     */
    focusReady: (target?: HTMLElement | null) => void;
    /**
     * A new view of the dialog begins to load, such as an editor opened from its list: what the person did before no
     * longer holds the focus, so `focusReady` places it again once the view is there.
     */
    focusPending: () => void;
  },
) => JSX.Element;

export type DialogCore = {
  open: <T>(view: DialogRender<T>, options?: OpenDialogOptions) => Promise<T | undefined>;
  close: (result?: unknown) => void;
  isOpen: () => boolean;
};

type DialogStackEntry = {
  uiScope: ReturnType<typeof readUiScope>;
  container: HTMLDivElement;
  dispose?: () => void;
  resolve?: (value: unknown) => void;
  panelClassName: string;
  cancelBehavior: NonNullable<OpenDialogOptions["cancelBehavior"]>;
  initialFocus: NonNullable<OpenDialogOptions["initialFocus"]>;
  opener?: HTMLElement;
  openerRing: boolean;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  role: "dialog" | "alertdialog";
  dismissHandler?: () => void | Promise<void>;
  dismissPending?: boolean;
  follow?: boolean;
  modal: boolean;
  position?: { x: number; y: number } | null;
  /** The marker of this dialog's history entry, for dialogs opened with `history`. */
  historyId?: number;
  /** The person acted while this dialog was on top, since it opened or since its last `focusPending`. */
  acted?: boolean;
};

type DialogState = {
  element?: HTMLDialogElement;
  /** The size and content motion of the open frame while levels replace each other. */
  motion?: FrameMotion;
  modal?: boolean;
  stack: DialogStackEntry[];
  scrollLocked?: boolean;
  previousBodyOverflow?: string;
  previousHtmlOverflow?: string;
  mouseDownOnDialog?: boolean;
  connectionObserver?: MutationObserver;
  /** The browser carried the last Escape to the frame, as a cancel event or a close of its own. */
  escapeRouted?: boolean;
  /** A cancel event came for the close request under way; a native close that follows it is that request's end. */
  cancelRouted?: boolean;
  /** The core closes and reopens the frame itself to switch between modal and modeless. */
  switchingMode?: boolean;
};

const DEFAULT_PANEL_CLASS = "k2b-dialog";
const DEFAULT_CONTENT_CLASS = "k2b-dialog__viewport";
/** The frame of a dialog whose content could not render: a custom or bare surface may draw no frame of its own. */
const RENDER_ERROR_PANEL_CLASS = "k2b-dialog k2b-dialog--small";
let nextDialogTitleId = 0;
let nextHistoryId = 0;
/** The history state key that marks a dialog's same-URL entry. */
const HISTORY_MARKER = "k2bDialog";

const historyRecord = (): Record<string, unknown> =>
  typeof history.state === "object" && history.state !== null ? { ...history.state } : {};
const historyMarker = (): unknown => historyRecord()[HISTORY_MARKER];
const historySnapshot = () => ({ href: location.href, length: history.length });

const resolveInitialFocusTarget = (entry: DialogStackEntry, dialog: HTMLDialogElement): HTMLElement | null => {
  const { initialFocus } = entry;
  if (initialFocus === "none") return null;
  if (typeof initialFocus === "function") return initialFocus(dialog);
  const input = entry.container.querySelector<HTMLElement>(
    "input:not([type='hidden']):not([disabled]), textarea:not([disabled]), select:not([disabled]), [role='combobox']:not([disabled]):not([aria-disabled='true'])",
  );
  return (
    input ??
    entry.container.querySelector<HTMLElement>(
      "input:not([type='hidden']):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])",
    )
  );
};

const applyAccessibleName = (dialog: HTMLDialogElement, entry: DialogStackEntry): void => {
  dialog.setAttribute("role", entry.role);
  dialog.removeAttribute("aria-label");
  dialog.removeAttribute("aria-labelledby");
  dialog.removeAttribute("aria-describedby");
  // A toned dialog names its tone in a hidden word that describes the dialog, so its heading keeps the title alone.
  const tone = entry.container.querySelector<HTMLElement>("[data-dialog-tone-label]");
  if (tone) tone.id ||= `k2b-dialog-tone-${++nextDialogTitleId}`;
  const describedBy = [entry.ariaDescribedBy, tone?.id].filter(Boolean).join(" ");
  if (describedBy) dialog.setAttribute("aria-describedby", describedBy);
  if (entry.ariaLabel) {
    dialog.setAttribute("aria-label", entry.ariaLabel);
    return;
  }
  const heading = entry.container.querySelector<HTMLElement>("h1, h2, h3");
  if (!heading) {
    dialog.setAttribute("aria-label", resolveUiMessages().dialog);
    return;
  }
  heading.id ||= `k2b-dialog-title-${++nextDialogTitleId}`;
  dialog.setAttribute("aria-labelledby", heading.id);
};

/**
 * The exit fade and the level change (morph, announcement) load in one module when the first dialog opens, so islands
 * that open dialogs do not carry them in their first bundle. Nothing waits for it: a dialog that closes before it
 * arrived leaves at once, a level that replaces another changes at once (with its scroll places kept) and says its name
 * as soon as the module is there.
 */
let frameMotion: typeof import("./dialog-frame-motion") | undefined;
let frameMotionLoading: Promise<void> | undefined;
const loadFrameMotion = (state: DialogState, announced?: DialogStackEntry): void => {
  const arrived = () => frameMotion?.connectFrameMotion(state, announced);
  if (frameMotion) return arrived();
  frameMotionLoading ??= import("./dialog-frame-motion").then(
    (module) => {
      frameMotion = module;
    },
    () => {
      // A failed chunk request may succeed on the next open.
      frameMotionLoading = undefined;
    },
  );
  void frameMotionLoading.then(arrived);
};

const schedule = (callback: () => void): void => {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(callback);
  else queueMicrotask(callback);
};

/**
 * Whether focus is still where closing a level left it, on the page or the
 * dialog: nothing took it before the next frame, neither a close handler nor a
 * Tab pressed right after Escape.
 */
const focusUnclaimed = (dialog: HTMLDialogElement): boolean => {
  const active = document.activeElement;
  return !active || active === document.body || active === dialog;
};

/** Checked by shape: a test harness or an iframe may create the event in another realm. */
const isPopState = (value: unknown): value is PopStateEvent =>
  typeof value === "object" && value !== null && "type" in value && value.type === "popstate" && "state" in value;

type HistoryEntry = { historyId?: number };
type HistoryHolder = HistoryEntry & { onBack: () => void };

export const createDialogCore = () => {
  const state: DialogState = { stack: [] };
  /** Markers of this core's entries in the browser history, oldest first. */
  let historyIds: number[] = [];
  const issued = new Set<number>();
  /**
   * A page can claim a dialog entry by replacing its address or disposing the island.
   * Its marker stays in `historyIds` so a synthetic Back never crosses that page.
   */
  const forgotten = new Set<number>();
  const deadMarker = (marker: unknown): marker is number => typeof marker === "number" && forgotten.has(marker);
  /** How often islands were disposed, so a dialog that waits to open notices that a content swap happened meanwhile. */
  const ownMarker = (marker: unknown): marker is number => typeof marker === "number" && issued.has(marker);
  /** The address of each own entry that a dialog named with `historyUrl`. */
  const ownUrls = new Map<number, string>();
  let seen: ReturnType<typeof historySnapshot> | undefined;
  let traversalFrom: { href: string; marker: unknown } | undefined;
  let syntheticFrom: { href: string; marker: unknown } | undefined;
  const historyHolders = new Set<HistoryHolder>();
  let historySyncScheduled = false;
  let pageHidden = false;
  let disposingIslands = false;
  /** Settles when the synthetic Back that removes closed dialogs' entries has arrived. */
  let returning: Promise<void> | undefined;
  let resolveReturning: (() => void) | undefined;
  /** Ends the fade-out of the frame whose last level closed: its content stays until the frame has left. */
  let leaving: (() => void) | undefined;
  const endLeaving = () => leaving?.();

  /** Outside island disposal, closed entries leave with one Back to the newest live dialog or holder, or to the page. */
  const syncHistory = () => {
    if (returning) {
      void returning.then(() => {
        if (historySyncScheduled) syncHistory();
      });
      return;
    }
    historySyncScheduled = false;
    const openIds = new Set([...state.stack, ...historyHolders].map((entry) => entry.historyId));
    const current = historyIds.at(-1);
    let steps = 0;
    while (historyIds.length > 0 && !openIds.has(historyIds.at(-1)) && !deadMarker(historyIds.at(-1))) {
      historyIds.pop();
      steps++;
    }
    // Someone else moved the history meanwhile; leave it alone.
    if (pageHidden || steps === 0 || historyMarker() !== current || location.href !== seen?.href || history.length !== seen?.length) return;
    const back = new Promise<void>((resolve) => {
      resolveReturning = resolve;
    });
    returning = back;
    void back.then(() => {
      if (returning === back) returning = undefined;
    });
    syntheticFrom = { href: location.href, marker: current };
    history.go(-steps);
  };

  const releaseHistory = (entry: HistoryEntry) => {
    if (entry.historyId === undefined) return;
    // During a content swap the router owns history. Forget the marker without moving history; its entry stays a
    // barrier for later synthetic Backs and is left for the router to replace.
    if (disposingIslands) {
      issued.delete(entry.historyId);
      forgotten.add(entry.historyId);
      entry.historyId = undefined;
      return;
    }
    if (historySyncScheduled) return;
    historySyncScheduled = true;
    queueMicrotask(syncHistory);
  };

  /** Traversals this core already handled: a page swap router also reports the ones it hides from listeners. */
  const handled = new WeakSet<PopStateEvent>();
  /** Back or Forward moved to another entry: close dialogs and holders opened after the one it shows. */
  const onPopState = (event: PopStateEvent) => {
    if (handled.has(event)) return;
    handled.add(event);
    const resolveBack = resolveReturning;
    // Without the Navigation API, only our synthetic Back has a known departure.
    const from = typeof navigation !== "undefined" ? traversalFrom : resolveBack ? syntheticFrom : undefined;
    traversalFrom = undefined;
    syntheticFrom = undefined;
    resolveReturning = undefined;
    try {
      const marker = historyMarker();
      // A dialog's own address (`historyUrl`) changes only between its entry and the page: still a dialog-only traversal.
      const ownAddress = (entry: unknown, href: string) => ownMarker(entry) && ownUrls.get(entry) === href;
      const sameAddress = from && (from.href === location.href || ownAddress(from.marker, from.href) || ownAddress(marker, location.href));
      if (from && sameAddress && from.marker !== marker && (ownMarker(from.marker) || ownMarker(marker))) {
        event.stopImmediatePropagation();
      }
      // Only a stack still beneath a retired entry may remove it. Earlier markers belong to pages
      // reached by Back, even when the person jumps straight across the current dialog.
      const first = historyIds[0];
      historyIds =
        (ownMarker(marker) || deadMarker(marker)) && first !== undefined && first <= marker
          ? [...historyIds.filter((id) => id < marker), marker]
          : [];
      const gone = (entry: DialogStackEntry) => entry.historyId !== undefined && !historyIds.includes(entry.historyId);
      while (state.stack.some(gone)) popTop(undefined);
      for (const holder of [...historyHolders].reverse()) {
        if (holder.historyId === undefined || historyIds.includes(holder.historyId)) continue;
        historyHolders.delete(holder);
        releaseHistory(holder);
        holder.onBack();
      }
    } finally {
      seen = historySnapshot();
      resolveBack?.();
    }
  };

  /**
   * Island disposal means the page content changes, as a document load would. Every dialog closes, top first, whichever
   * code opened it: which island calls open() is not knowable after an await, in onMount or from a timer, and a modal
   * left over the new content would block it.
   */
  const onIslandDispose = () => {
    if (!disposingIslands) {
      disposingIslands = true;
      queueMicrotask(() => {
        disposingIslands = false;
      });
      // Entries released just before, whose Back has not started yet, stay as well: the router owns history now.
      // A Back already on its way still settles through `returning`.
      historySyncScheduled = false;
      const live = new Set([...state.stack, ...historyHolders].map((entry) => entry.historyId));
      for (const id of historyIds) {
        if (live.has(id) || !issued.delete(id)) continue;
        forgotten.add(id);
      }
    }
    notePageDisposal();
    while (state.stack.length > 0) popTop(undefined);
    // New page content: a frame still fading out leaves at once, as if the document were replaced.
    endLeaving();
  };

  /** `@k2b/ssr/nav` stops a traversal to another server page before later listeners and reports it here. */
  const onHiddenPopState = (event: Event) => {
    const detail: unknown = "detail" in event ? event.detail : undefined;
    if (isPopState(detail)) onPopState(detail);
  };
  const onNavigate = (event: NavigateEvent) => {
    if (event.navigationType === "traverse") traversalFrom = { href: location.href, marker: historyMarker() };
  };
  // There may never be a popstate after pagehide. A host disposing its menu here must not navigate away again.
  const onPageHide = () => {
    pageHidden = true;
    resolveReturning?.();
    resolveReturning = undefined;
    syntheticFrom = undefined;
    traversalFrom = undefined;
  };
  const onPageShow = () => {
    pageHidden = false;
  };
  /** The window whose history this core listens to; a test harness may replace the window between dialogs. */
  let listening: { window: Window; navigation?: Navigation } | undefined;
  const listen = () => {
    if (listening?.window === window) return;
    listening?.window.removeEventListener("pagehide", onPageHide, { capture: true });
    listening?.window.removeEventListener("pageshow", onPageShow);
    listening?.window.removeEventListener("popstate", onPopState, { capture: true });
    listening?.window.removeEventListener("ssr:nav-popstate", onHiddenPopState, { capture: true });
    listening?.window.removeEventListener("ssr:island-dispose", onIslandDispose, { capture: true });
    listening?.navigation?.removeEventListener("navigate", onNavigate);
    pageHidden = false;
    window.addEventListener("pagehide", onPageHide, { capture: true });
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("popstate", onPopState, { capture: true });
    window.addEventListener("ssr:nav-popstate", onHiddenPopState, { capture: true });
    // Capture opens the disposal window before target listeners can release history holders.
    window.addEventListener("ssr:island-dispose", onIslandDispose, { capture: true });
    const current = typeof navigation !== "undefined" ? navigation : undefined;
    current?.addEventListener("navigate", onNavigate);
    listening = { window, navigation: current };
  };
  // Chromium runs a window's popstate listeners in the order they were added, capture or not. The shared core is
  // created before islands mount and add their navigation listeners, so it listens from the start.
  if (typeof window !== "undefined") listen();

  /** Returns whether the dialog's own address already was the page's address: a reload or a shared link brought it. */
  const pushHistory = (entry: HistoryEntry, url?: string): boolean => {
    listen();
    const previous = historyRecord();
    // A nested dialog will take a new snapshot. Preserve a page filter that changed the outer entry first.
    const current = previous[HISTORY_MARKER];
    if (ownMarker(current) && current === historyIds.at(-1) && location.href !== seen?.href) {
      issued.delete(current);
      forgotten.add(current);
    }
    // A reload or Forward never brings back a dialog or its sensitive transient state.
    const stale = historyIds.length === 0 && previous[HISTORY_MARKER] !== undefined;
    if (stale) delete previous[HISTORY_MARKER];
    entry.historyId = ++nextHistoryId;
    issued.add(entry.historyId);
    historyIds.push(entry.historyId);
    // Only a dialog that names itself in the URL resumes the entry a reload left behind; the page entry stays below.
    const here = url !== undefined && new URL(url, location.href).href === location.href;
    const resume = stale && here;
    if (resume) history.replaceState({ ...previous, [HISTORY_MARKER]: entry.historyId }, "");
    else {
      if (stale) history.replaceState(previous, "");
      history.pushState({ ...previous, [HISTORY_MARKER]: entry.historyId }, "", url);
    }
    if (url !== undefined) ownUrls.set(entry.historyId, location.href);
    seen = historySnapshot();
    return here;
  };

  /** Internal non-dialog participation in the same history stack. Releasing never calls onBack. */
  const holdHistory = (onBack: () => void): (() => void) => {
    const holder: HistoryHolder = { onBack };
    historyHolders.add(holder);
    const pushWhenReady = () => {
      if (!historyHolders.has(holder)) return;
      // Just like open(): remove closed entries before adding another one.
      if (historySyncScheduled) syncHistory();
      if (returning) void returning.then(pushWhenReady);
      else pushHistory(holder);
    };
    pushWhenReady();
    return () => {
      if (!historyHolders.delete(holder)) return;
      releaseHistory(holder);
    };
  };

  /**
   * Settles once released entries have left history or were forgotten during island disposal. A caller that navigates waits
   * for it, as a dialog's result waits: a Back still on its way would otherwise land behind the new entry.
   */
  const historySettled = async (): Promise<void> => {
    while (historySyncScheduled || returning) {
      if (!returning) syncHistory();
      if (returning) await returning;
    }
  };

  const ensureDialogElement = () => {
    // A frame that is still fading out ends now; the new dialog gets a frame of its own.
    endLeaving();
    // Reuse the shared element whenever it is still in the document. Resolving
    // the portal root first would create a second <dialog> when focus has moved
    // into another `.k2b-ui` scope, orphaning the levels already on the stack.
    if (state.element?.isConnected) return state.element;

    const element = document.createElement("dialog");
    element.onclose = () => {
      const top = state.stack[state.stack.length - 1];
      if (state.element !== element || element.open || !top || state.switchingMode) return;
      state.escapeRouted = true;
      const afterCancel = state.cancelRouted;
      state.cancelRouted = false;
      if (afterCancel) {
        // Repeated Escape can force a non-cancelable native close after its cancel event, which already dismissed
        // what it could. A retained entry (ignore, an async guard, or a parent) still owns the modal.
        if (top.modal) element.showModal();
        else element.show();
        resolveInitialFocusTarget(top, element)?.focus();
        return;
      }
      // The browser closed the frame on a close request without a cancel event, as close watchers may without a
      // recent user activation (#3916). That is still the person's Escape. A level that takes dismissal closes; only a
      // level that must be answered, or whose guard decides, keeps the frame.
      const keep = top.cancelBehavior === "ignore" || top.dismissPending || Boolean(top.dismissHandler);
      if (!keep) popTop(undefined);
      const shown = state.stack[state.stack.length - 1];
      if (state.element !== element || element.open || !shown) return;
      if (shown.modal) element.showModal();
      else element.show();
      resolveInitialFocusTarget(shown, element)?.focus();
      if (keep && shown === top) void requestDismiss(top);
    };
    // Each stack level carries its own palette, independently of the first opener.
    getK2bPortalRoot(undefined, document.body).appendChild(element);
    state.element = element;
    return element;
  };

  const lockPageScroll = () => {
    if (typeof document === "undefined" || state.scrollLocked) return;
    state.previousBodyOverflow = document.body.style.overflow;
    state.previousHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
    state.scrollLocked = true;
  };

  const unlockPageScroll = () => {
    if (typeof document === "undefined" || !state.scrollLocked) return;
    document.body.style.overflow = state.previousBodyOverflow ?? "";
    document.documentElement.style.overflow = state.previousHtmlOverflow ?? "";
    state.scrollLocked = false;
    state.previousBodyOverflow = undefined;
    state.previousHtmlOverflow = undefined;
  };

  const applyPresentation = (entry: DialogStackEntry) => {
    const dialog = state.element;
    if (!dialog || state.stack[state.stack.length - 1] !== entry) return;
    if (dialog.className !== entry.panelClassName) dialog.className = entry.panelClassName;
    applyUiScope(dialog, entry.uiScope);
    const position = entry.position;
    if (position || dialog.style.position) dialog.style.inset = position ? `${position.y}px auto auto ${position.x}px` : "";
    dialog.style.position = position ? "fixed" : "";
    dialog.style.margin = position ? "0" : "";
    dialog.style.transform = position ? "none" : "";
    dialog.dataset.modeless = String(!entry.modal);
    dialog.setAttribute("aria-modal", String(entry.modal));
    if (dialog.open && state.modal !== entry.modal) {
      const active = document.activeElement;
      // The core's own close while it switches the mode is no close request.
      state.switchingMode = true;
      dialog.close();
      if (entry.modal) dialog.showModal();
      else dialog.show();
      state.switchingMode = false;
      if (active instanceof HTMLElement && active.isConnected && (!entry.modal || dialog.contains(active))) {
        active.focus({ preventScroll: true });
      } else resolveInitialFocusTarget(entry, dialog)?.focus({ preventScroll: true });
    }
    state.modal = entry.modal;
    if (entry.modal) lockPageScroll();
    else unlockPageScroll();
  };

  const escapeKey = (event: KeyboardEvent) => {
    const top = state.stack[state.stack.length - 1];
    if (!top || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!top.modal) {
      event.preventDefault();
      void requestDismiss(top);
      return;
    }
    // A modal level takes Escape through its cancel event. Should the browser not route this Escape there, as
    // WebKit was seen to right after a dialog opened (#3916), the level is dismissed once the key has been handled,
    // unless something took it: a popover in front of the dialog, or a handler that prevented the key.
    // Only a person's key can become the browser's cancel event; a script's key event is no close request.
    const dialog = state.element;
    if (!event.isTrusted || !event.cancelable || !dialog || popoverInFront(dialog)) return;
    state.escapeRouted = false;
    state.cancelRouted = false;
    // After the next frame the browser's own cancel task has run, so the fallback never asks a guard a second time.
    schedule(() =>
      setTimeout(() => {
        if (typeof document === "undefined" || state.escapeRouted || event.defaultPrevented) return;
        if (state.stack[state.stack.length - 1] !== top) return;
        if (!dialog.open || state.element !== dialog) return;
        void requestDismiss(top);
      }, 0),
    );
  };

  const stopConnectionObserver = () => {
    document.removeEventListener("keydown", escapeKey);
    state.connectionObserver?.disconnect();
    state.connectionObserver = undefined;
  };

  const applyCancelBehavior = (
    dialog: HTMLDialogElement,
    close: () => void,
    behavior: NonNullable<OpenDialogOptions["cancelBehavior"]>,
  ) => {
    dialog.oncancel = (event) => {
      state.escapeRouted = true;
      state.cancelRouted = true;
      if (behavior === "ignore") {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      close();
    };
    dialog.onmousedown = (event) => {
      state.mouseDownOnDialog = event.target === dialog;
    };
    dialog.onclick = (event) => {
      const realBackdropClick = state.mouseDownOnDialog === true;
      state.mouseDownOnDialog = false;
      if (event.target !== dialog || !state.modal) return;
      if (!realBackdropClick) return;
      if (behavior === "ignore") return;
      if (isPointInsideToast(event.clientX, event.clientY)) return;
      close();
    };
  };

  const requestDismiss = async (entry: DialogStackEntry) => {
    if (state.stack[state.stack.length - 1] !== entry || entry.dismissPending || entry.cancelBehavior === "ignore") return;
    if (!entry.dismissHandler) {
      popTop(undefined);
      return;
    }
    entry.dismissPending = true;
    try {
      await entry.dismissHandler();
    } catch (error) {
      // A failed guard must never discard the dialog's state.
      console.error("Dialog dismissal failed", error);
    } finally {
      entry.dismissPending = false;
    }
  };

  /** Closes the shown level. `below` are the levels under it that close with it (lowest last): they leave with the frame. */
  const popTop = (result?: unknown, below: DialogStackEntry[] = []) => {
    const top = state.stack.pop();
    if (!top) return;
    releaseHistory(top);
    const discard = () => {
      for (const entry of [top, ...below]) {
        entry.dispose?.();
        entry.container.remove();
      }
    };

    const dialog = state.element;
    const previous = state.stack[state.stack.length - 1];
    if (previous && dialog) {
      // The same morph as forward, backwards: the closed level fades out over the one below, which shows as it was.
      const motion = state.motion;
      // Back: the closed level moves before the shown one, which stays the dialog's last child.
      keepScroll(top.container, dialog);
      motion?.begin(top.container, true);
      previous.container.style.display = "";
      restoreScroll(previous.container);
      applyPresentation(previous);
      applyAccessibleName(dialog, previous);
      applyCancelBehavior(dialog, () => void requestDismiss(previous), previous.cancelBehavior);
      if (motion) motion.arrive(previous.container, discard, previous.follow);
      else discard();
      loadFrameMotion(state, previous);
      schedule(() => {
        if (!focusUnclaimed(dialog)) return;
        if (top.opener?.isConnected) returnFocus(top.opener, top.openerRing);
        else resolveInitialFocusTarget(previous, dialog)?.focus();
      });
    } else if (dialog) {
      dialog.oncancel = null;
      dialog.onmousedown = null;
      dialog.onclick = null;
      dialog.removeAttribute("aria-label");
      dialog.removeAttribute("aria-labelledby");
      dialog.removeAttribute("aria-describedby");
      // State and focus change now; the frame only fades out. It leaves the top layer and the page is usable at once.
      // From this moment it no longer acts as open: inert (no input, focus, drop or submit) and out of the
      // accessibility tree, so neither a person nor a query by role or name finds it; only its picture fades.
      // A level change still under way stops where the eye sees it; its closed levels are disposed after the fade.
      const endings = state.motion?.freeze();
      state.motion = undefined;
      dialog.inert = true;
      dialog.setAttribute("aria-hidden", "true");
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
      state.element = undefined;
      stopConnectionObserver();
      unlockPageScroll();
      let left = false;
      let finish: (() => void) | undefined;
      const remove = () => {
        left = true;
        if (finish && leaving === finish) leaving = undefined;
        endings?.();
        discard();
        dialog.remove();
      };
      if (frameMotion) finish = frameMotion.afterExitTransitions(dialog, remove);
      else remove();
      if (!left) leaving = finish;
      // After the Escape that closed it: WebKit lights the ring of whatever
      // that key press leaves focused.
      // Focus returns to where the whole dialog was opened from, not into a level that closed with it.
      const first = below.at(-1) ?? top;
      schedule(() => {
        if (first.opener?.isConnected && focusUnclaimed(dialog)) returnFocus(first.opener, first.openerRing);
      });
    } else discard();

    top.resolve?.(result);
  };

  const resetDisconnectedDialog = () => {
    if (state.stack.length === 0 || state.element?.isConnected) return;
    const entries = state.stack.splice(0);
    const dialog = state.element;
    state.motion?.stop();
    state.motion = undefined;
    state.element = undefined;
    stopConnectionObserver();
    dialog?.remove();
    unlockPageScroll();
    for (const entry of entries.reverse()) {
      releaseHistory(entry);
      entry.dispose?.();
      entry.container.remove();
      entry.resolve?.(undefined);
    }
  };

  const observeConnection = () => {
    if (state.connectionObserver || typeof MutationObserver === "undefined") return;
    document.addEventListener("keydown", escapeKey);
    state.connectionObserver = new MutationObserver(resetDisconnectedDialog);
    state.connectionObserver.observe(document.documentElement, { childList: true, subtree: true });
  };

  /** A call read in the dialog core takes its palette at once; a field's call reads it from its element later. */
  const readCall = (): DialogCall => {
    if (typeof document === "undefined") throw new Error("@k2b/ui dialogs can only be opened in the browser");
    return { ...readDialogCall(), scope: readUiScope() };
  };
  /** The context a captured call hands to the `open` it calls next. */
  let captured: DialogCall | undefined;

  /**
   * Reads the call's context now: its palette, the page it belongs to, and the opener focus returns to. A dialog whose
   * code loads first opens with it later through `target.open`, as if it had opened at the call; a test that replaces
   * `dialogCore.open` still sees every prompt.
   */
  const capture = (target: DialogCore, call: DialogCall = readCall()): DialogCore["open"] => {
    return (view, options) => {
      captured = call;
      try {
        return target.open(view, options);
      } finally {
        captured = undefined;
      }
    };
  };

  const open: DialogCore["open"] = (view, options = {}) => {
    // Taken at once: a dialog that its own render opens has a call of its own.
    const call = captured ?? readCall();
    captured = undefined;
    return openAfter(view, options, call);
  };

  const openAfter = <T>(view: DialogRender<T>, options: OpenDialogOptions, call: DialogCall): Promise<T | undefined> => {
    if (options.signal?.aborted) return Promise.resolve(undefined);
    if (options.history) {
      // Dialogs closed just now leave the history first, or this dialog's entry would be the one removed.
      if (historySyncScheduled) syncHistory();
      if (returning) return returning.then(() => openAfter(view, options, call));
    }
    // A dialog that waited for history or its code while islands were disposed would open over content it was never
    // meant for.
    if (pageDisposals() !== call.requested) return Promise.resolve(undefined);
    const dialog = ensureDialogElement();
    listen();
    const previousTop = state.stack[state.stack.length - 1];
    // The shown level fades out while the new one replaces it in the same frame; it is hidden once it has faded.
    if (previousTop) {
      // Its scroll places survive being hidden below the new level, and a move when it shows again.
      keepScroll(previousTop.container, dialog);
      state.motion?.begin(previousTop.container);
    }
    const activeElement = document.activeElement;

    const panelClassName = options.panelClassName ?? DEFAULT_PANEL_CLASS;
    const cancelBehavior = options.cancelBehavior ?? "resolve-undefined";
    const initialFocus = options.initialFocus ?? "first-input";

    const container = document.createElement("div");
    container.className = options.contentClassName ?? DEFAULT_CONTENT_CLASS;
    dialog.appendChild(container);

    // A field's call names its element; its palette is read now, from that element, not from where focus went.
    const scope = call.scope ?? readUiScope(call.source?.isConnected ? call.source : undefined);
    const entry: DialogStackEntry = {
      uiScope: { ...scope, primary: options.primary ?? scope.primary },
      container,
      panelClassName,
      cancelBehavior,
      initialFocus,
      // An opener that left the page while the code loaded hands the return to the focus at opening.
      opener: call.opener?.isConnected ? call.opener : activeElement instanceof HTMLElement ? activeElement : undefined,
      openerRing: call.openerRing,
      ariaLabel: options.ariaLabel,
      ariaDescribedBy: options.ariaDescribedBy,
      role: options.role ?? "dialog",
      modal: true,
      follow: options.followContent,
    };

    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = state.stack.indexOf(entry);
        if (index < 0) return;
        if (index === state.stack.length - 1) popTop(undefined);
        else {
          state.stack.splice(index, 1);
          releaseHistory(entry);
          entry.dispose?.();
          entry.container.remove();
          entry.resolve?.(undefined);
        }
      };
      entry.resolve = (value) => {
        options.signal?.removeEventListener("abort", abort);
        if (!options.history) {
          resolve(value as T | undefined);
          return;
        }
        // After every pending history sync, so a caller that navigates or opens the next dialog finds the history settled.
        // This holds for a marker forgotten during island disposal too, while an earlier synthetic Back is on its way.
        queueMicrotask(() => void historySettled().then(() => resolve(value as T | undefined)));
      };
      const closeTyped: DialogClose<T> = (result) => {
        if (state.stack[state.stack.length - 1] !== entry) return;
        popTop(result);
      };

      // A dialog that a reload or a shared link brings up with the page is there from the first frame, without an
      // entrance: its own address is already the page's address when it opens.
      const resumed = options.history ? pushHistory(entry, options.historyUrl) : false;
      state.stack.push(entry);
      try {
        applyPresentation(entry);
        entry.dispose = render(() => {
          // Whether the person acts while this dialog is on top: a key (also a Tab on the frame of a sheet without a
          // field), a press, text that a screen keyboard, dictation or an input method writes without a key. Only what
          // the person does counts (`isTrusted`), never a value a script sets. Then `focusReady` leaves the focus.
          const act = (event: Event) => {
            if (event.isTrusted && state.stack[state.stack.length - 1] === entry) entry.acted = true;
          };
          const acts = ["keydown", "pointerdown", "beforeinput", "input", "compositionstart"] as const;
          for (const type of acts) document.addEventListener(type, act, { capture: true });
          onCleanup(() => {
            for (const type of acts) document.removeEventListener(type, act, { capture: true });
          });
          // A v2 dialog below takes no press in this level for one outside itself, and leaves Escape to it (#6691). A
          // modeless level blocks nothing and lies below that dialog's backdrop, so it is no layer above it.
          onCleanup(standAbove(dialog, () => entry.modal && state.stack.includes(entry)));
          return createComponent(RenderErrorBoundary, {
            content: () =>
              view(closeTyped, {
                dialog,
                setModal: (modal) => {
                  entry.modal = modal;
                  applyPresentation(entry);
                },
                setPosition: (position) => {
                  if (position && (!Number.isFinite(position.x) || !Number.isFinite(position.y))) return;
                  if (state.stack[state.stack.length - 1] === entry && state.motion?.position(entry.position, position) === false) return;
                  entry.position = position ? { ...position } : null;
                  applyPresentation(entry);
                },
                requestDismiss: () => requestDismiss(entry),
                setDismissHandler: (handler) => {
                  entry.dismissHandler = handler;
                },
                focusReady: (target) => {
                  if (state.stack[state.stack.length - 1] !== entry || !container.isConnected) return;
                  const active = document.activeElement;
                  const free = focusUnclaimed(dialog) || !active?.isConnected;
                  if (!free && (entry.acted || !container.contains(active))) return;
                  const next = target ?? resolveInitialFocusTarget(entry, dialog);
                  if (next?.isConnected && next !== active) next.focus();
                },
                focusPending: () => {
                  entry.acted = false;
                },
              }),
            onClose: () => closeTyped(undefined),
            onError: () => {
              entry.panelClassName = RENDER_ERROR_PANEL_CLASS;
              container.className = DEFAULT_CONTENT_CLASS;
              applyPresentation(entry);
            },
          });
        }, container);
        applyPresentation(entry);
        applyAccessibleName(dialog, entry);
        applyCancelBehavior(dialog, () => void requestDismiss(entry), cancelBehavior);
        if (previousTop) {
          const hide = () => {
            previousTop.container.style.display = "none";
          };
          if (state.motion) state.motion.arrive(container, hide, entry.follow);
          else hide();
          loadFrameMotion(state, entry);
        }

        if (state.stack.length === 1) {
          // The native dialog returns focus to the element focused when it
          // opened, with a ring of the browser's choosing. Opening from a
          // blurred document leaves the return to popTop and its opener ring.
          if (activeElement instanceof HTMLElement) activeElement.blur();
          if (resumed) {
            dialog.dataset.noEnter = "";
            // Two frames: the first frame's style still has to see the attribute.
            schedule(() => schedule(() => delete dialog.dataset.noEnter));
          }
          if (typeof dialog.showModal === "function") {
            if (entry.modal) dialog.showModal();
            else dialog.show();
          } else dialog.setAttribute("open", "");
          // The level's own first focus at once, before any frame: the browser's pick, its first control, may show
          // a hint on visible focus that would take the first Escape (#3916). An `autofocus` the content set stays.
          const picked = document.activeElement;
          if (!(picked instanceof HTMLElement && picked.hasAttribute("autofocus"))) {
            const target = resolveInitialFocusTarget(entry, dialog);
            if (target && target !== picked) target.focus();
          }
          observeConnection();
          // Only opted-in levels follow content; the first open itself does not animate.
          loadFrameMotion(state);
        }
        options.signal?.addEventListener("abort", abort, { once: true });
        if (options.signal?.aborted) abort();
        // Where opening left focus, the native dialog's own pick included. Focus that the content or a person moved
        // before the next frame stays: a browser can hold that frame back while keys already arrive.
        const opened = document.activeElement;
        schedule(() => {
          if (state.stack[state.stack.length - 1] !== entry) return;
          if (document.activeElement !== opened && !focusUnclaimed(dialog)) return;
          resolveInitialFocusTarget(entry, dialog)?.focus();
        });
      } catch (error) {
        entry.resolve = undefined;
        if (state.stack[state.stack.length - 1] === entry) popTop(undefined);
        reject(error);
      }
    });
  };

  const close: DialogCore["close"] = (result) => {
    // Only the shown level closes visibly, without a morph; the levels below leave with the frame, since one that
    // still fades out from a level change is part of the picture that fades.
    const below = state.stack.splice(0, Math.max(0, state.stack.length - 1)).reverse();
    popTop(result, below);
    for (const entry of below) {
      releaseHistory(entry);
      entry.resolve?.(undefined);
    }
  };

  return {
    open,
    close,
    isOpen: () => state.stack.length > 0,
    capture,
    holdHistory,
    historySettled,
  };
};

const { capture, holdHistory, historySettled, ...publicDialogCore } = createDialogCore();
export const dialogCore: DialogCore = publicDialogCore;

/**
 * Internal: transient UI shares dialogs' Back handling without exposing another public dialog capability.
 * Same-URL traversals are suppressed with the Navigation API; without it, only the synthetic Back on release is suppressed.
 * Release during island disposal forgets the marker without traversing; the router may replace the remaining entry.
 */
export const holdDialogHistory = holdHistory;
/**
 * Internal: for a dialog whose code loads first. Call it synchronously where the dialog is asked for; the returned
 * `open` uses that call's palette and opener, and resolves `undefined` without opening when the page changed since.
 */
export const captureDialogOpen = (): DialogCore["open"] => capture(dialogCore);
/** Internal: the `open` of a call read earlier with `readDialogCall()`, for code that loads after the call. */
export const dialogOpenFor = (call: DialogCall): DialogCore["open"] => capture(dialogCore, call);
/** Internal: waits until released holders have left history or were forgotten during island disposal. */
export const dialogHistorySettled = historySettled;
