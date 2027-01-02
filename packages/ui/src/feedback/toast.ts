import { ensureLiveRegions } from "../internal/live-region";
import { coversPage, outlastLayers } from "../internal/open-layers";
import { getK2bPortalRoot } from "../internal/portal";
import { inheritUiScope } from "../internal/portal-scope";
import { hasPopovers, hidePopover, MODAL, POPOVER_OPEN, showPopover } from "../internal/top-layer";
import { resolveUiMessages } from "../intl/messages";
import { announce } from "./announce";
import { createSuccessCheck } from "./success-check";
import { resolveToastMessages } from "./toast-messages";

export type ToastVariant = "default" | "success" | "warning" | "error";

export type ToastAction = {
  label: string;
  /**
   * A single action is an underlined label. The default `secondary` and `ghost` share this quiet style. Next to a
   * `secondaryAction` the first action is the primary button and this is ignored.
   */
  variant?: "secondary" | "ghost";
} & ({ href: string } | { onClick: () => void });

/** A link at the end of the message, such as "Open settings". Following it closes the toast. */
export type ToastLink = {
  label: string;
  href: string;
};

export type ToastOptions = {
  variant?: ToastVariant;
  /** Milliseconds until the toast closes; `0` keeps it until it is closed. Omit it for the default by variant, length, and action. */
  duration?: number;
  /**
   * The icon comes from the variant. Pass a glyph only when it says more than the tone, such as `ti-send` for a queued
   * message; it keeps the variant's colour. Never pass a tone glyph: an error is `variant: "error"`, not its icon.
   */
  iconClass?: string;
  /**
   * A finished success, such as an issued document: the success toast draws its check once when it appears, in place of
   * its icon. Leave it off for routine saves. Other variants and running progress ignore it.
   */
  celebrate?: boolean;
  /**
   * The outcome in one to three words ("Sent", "Could not save"), at most 32 characters, so it stays one line beside the
   * icon on a phone. The message then becomes the muted description under it. Leave it out only when the whole message is
   * that short; a short message alone takes the title's type.
   */
  title?: string;
  /** A callback or link on its own line below the message. */
  action?: ToastAction | null;
  /** A second action. With it, both actions sit in a row under the message: `action` first, as the primary button. */
  secondaryAction?: ToastAction | null;
  link?: ToastLink | null;
  /**
   * Fraction from 0 to 1 with a bar, or `"indeterminate"` for work of unknown length, which shows a spinner in the
   * icon. `update()` turns it into the result in place, with the same rows and height. null removes it.
   */
  progress?: number | "indeterminate" | null;
  dismissLabel?: string;
};

export type ToastHandle = {
  dismiss: () => void;
  /**
   * Changes the toast in place. Returns `false` when the toast is already gone, closed by the person or a timer, so the
   * caller can still report a result, such as a failure, with a new toast. (`void` keeps existing test doubles valid.)
   */
  update: (description: string, options?: ToastOptions) => boolean | void;
};

export type ToastSlotOptions = {
  /** Names the slot's close button: "Close: {label}". */
  label?: string;
  /**
   * Shows the close button and allows a swipe and Escape to close. Leave it off while work runs, so running work
   * never disappears silently; turn it on through `update` when nothing runs any more.
   */
  closable?: boolean;
  /** The close button, a swipe, or Escape asks the owner to close; it calls `dismiss` when it agrees. Without it, they dismiss the slot. */
  onClose?: () => void;
};

export type ToastSlot = {
  dismiss: () => void;
  /** Changes the slot's name or whether it can be closed; omitted keys keep their value. */
  update: (options: Pick<ToastSlotOptions, "label" | "closable">) => void;
};

export interface ToastFn {
  (description: string, options?: ToastOptions): ToastHandle;
  success: (description: string, options?: Omit<ToastOptions, "variant">) => ToastHandle;
  error: (description: string, options?: Omit<ToastOptions, "variant">) => ToastHandle;
  /**
   * Places an application-owned element at the edge of the toast rail, in toast chrome, as a socket that toasts stack
   * in front of; the caller owns its content and lifetime. It has no timer and stays out of the limit and `dismissAll`.
   */
  custom: (content: HTMLElement, options?: ToastSlotOptions) => ToastSlot;
  dismissAll: () => void;
}

/**
 * A title names the outcome in at most three words and 32 characters: one medium-weight line beside the icon in the
 * narrowest toast (about 260 px of text on a 390 px phone). The repository rule `toast-copy` checks the same limits.
 */
const TITLE_MAX_WORDS = 3;
const TITLE_MAX_CHARACTERS = 32;
const isShortLabel = (text: string): boolean =>
  text.trim().length <= TITLE_MAX_CHARACTERS && text.trim().split(/\s+/).filter(Boolean).length <= TITLE_MAX_WORDS;
/** Toasts in the stack at every width; older ones leave by the eviction rule below. */
const MAX_VISIBLE_TOASTS = 3;
/** A `FloatingWindow` above a dialog of v2 stands in the top layer, as the stack does. */
const RAISED_WINDOW = ".k2b-floating-window-raised";
/** The same media query that moves the rail to the top edge in the stylesheet. */
const NARROW_RAIL_QUERY = "(max-width: 63.999rem), (max-height: 29.999rem)";
/** A leaving toast fades in this time, then leaves the document. */
const ANIMATION_MS = 200;
/** Folded, each older toast shows this much of its edge behind the newer one and is this much smaller. */
const STACK_PEEK_PX = 10;
const STACK_SCALE_STEP = 0.05;
/** Fanned out, the toasts and the pinned custom slots keep this gap. */
const STACK_GAP_PX = 8;
/** A toast arrives from, and leaves towards, the rail's edge by this distance. */
const STACK_TRAVEL_PX = 18;
/** A swipe locks its axis after this distance, and dismisses past the distance or above the speed (px/ms). */
const SWIPE_AXIS_PX = 4;
const SWIPE_DISMISS_PX = 45;
const SWIPE_DISMISS_SPEED = 0.11;
/** After a swipe, the click that ends it does not reach the toast's controls. */
const SWIPE_CLICK_GUARD_MS = 350;
/** Focuses the stack from anywhere on the page. */
const STACK_SHORTCUT = "Alt+T";
/** Option+T types "†" on Apple keyboards. Read inline: the shortcut formatter's catalog would grow every island with a toast. */
const appleKeyboard = (): boolean =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);
/** Reading time: a short message stays 4 s, longer text about 1 s more per 30 characters, up to 12 s. */
const READ_BASE_MS = 4_000;
const READ_FREE_CHARACTERS = 40;
const READ_MS_PER_CHARACTER = 35;
const READ_MAX_MS = 12_000;
/** Errors and toasts with an action stay long enough to reach them with a keyboard or a screen magnifier. */
const REACHABLE_MS = 8_000;
/** An error longer than this stays until it is closed, so it can be read and copied. */
const STICKY_ERROR_CHARACTERS = 120;
export const K2B_TOAST_CONTAINER_ID = "k2b-ui-toast-container";
const CONTAINER_ATTRIBUTE = "data-k2b-toast-container";

type VariantStyle = {
  tone: "info" | "success" | "warning" | "danger";
  iconClass: string;
};

const VARIANT_STYLES: Record<ToastVariant, VariantStyle> = {
  default: { tone: "info", iconClass: "ti-info-circle" },
  success: { tone: "success", iconClass: "ti-circle-check" },
  warning: { tone: "warning", iconClass: "ti-alert-triangle" },
  error: { tone: "danger", iconClass: "ti-alert-circle" },
};

/** How long a toast stays when the caller passes no duration. */
const defaultDuration = (variant: ToastVariant, text: string, hasAction: boolean): number => {
  if (variant === "error" && text.length > STICKY_ERROR_CHARACTERS) return 0;
  const reading = Math.min(READ_MAX_MS, READ_BASE_MS + Math.max(0, text.length - READ_FREE_CHARACTERS) * READ_MS_PER_CHARACTER);
  return variant === "error" || hasAction ? Math.max(REACHABLE_MS, reading) : reading;
};

/**
 * Links in a toast go to web pages, mail, and phone numbers only. A caller's `javascript:` or `data:` URL never runs
 * from a toast: the link is left out, and an action with such a URL becomes a button that only closes the toast.
 */
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);
const safeHref = (href: string): string | null => {
  try {
    // Resolved like the browser resolves it, so a disguised scheme shows; the link keeps the caller's own, often
    // relative, address.
    const url = new URL(href, document.baseURI);
    return SAFE_PROTOCOLS.has(url.protocol) ? href : null;
  } catch {
    return null;
  }
};

const normalizedIconClass = (iconClass: string): string => {
  const tokens = iconClass
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => token !== "ti");
  return ["ti", ...tokens].join(" ");
};

const applyIconClass = (icon: HTMLElement, iconClass: string): void => {
  icon.className = normalizedIconClass(iconClass);
};

type LiveToast = {
  dismiss: () => void;
  /** Errors, sticky toasts, and running progress stay when the rail is full; older timed confirmations leave first. */
  keep: () => boolean;
  progress: () => boolean;
  /** Under the pointer or holding keyboard focus: the rail limit never removes it. */
  held: () => boolean;
  pause: () => void;
  resume: () => void;
  /** The same plain toast again: restarts the timer, says it once more, and returns the handle; otherwise null. */
  renew: (description: string, options?: ToastOptions) => ToastHandle | null;
};

const liveToasts = new Set<LiveToast>();

/** Nothing to act on and nothing running: a repeat of such a toast says only what it already shows. */
const isPlain = (options?: ToastOptions): boolean =>
  !options?.action && !options?.secondaryAction && !options?.link && (options?.progress ?? null) === null;

/**
 * What keeps the stack fanned out and every timer paused: a card under a mouse or pen, keyboard focus in a card or
 * on the rail, or a tap on a touch screen. A swipe in progress pauses the timers without fanning the stack out.
 * While anything holds the rail, no toast times out, so nothing moves under the pointer or out from under focus.
 */
const pointerHolds = new Set<HTMLElement>();
const focusHolds = new Set<HTMLElement>();
const tapHolds = new Set<HTMLElement>();
const gestureHolds = new Set<HTMLElement>();
const stackOpen = (): boolean => pointerHolds.size + focusHolds.size + tapHolds.size > 0;
const railHeld = (): boolean => stackOpen() || gestureHolds.size > 0;

/**
 * A toast lands clear of what the person just did. On a wide screen a toast that arrives rises clear of the control
 * pressed last (by pointer, or by Enter or Space; a press inside the rail keeps it), so a failed "Send" never lands on
 * the Send button the person wants to press again. And a card hovers only once the pointer has moved since it came: a
 * toast that slides under a resting pointer, as where the person just clicked, does not fan the stack out by itself
 * (WebKit even reports that hover late, while the person reads).
 */
const PRESSABLE = 'button, a[href], [role="button"], input[type="submit"], input[type="button"], summary';
/** The stack stands this far above the control it keeps clear of. */
const CLEAR_PX = 8;
/** Weak, so a pressed control whose subtree left the page is not kept alive by the rail. */
const pressedControls = new WeakMap<Document, WeakRef<HTMLElement> | null>();
/** The control the next layout keeps the stack clear of: set when a toast arrives, taken by its first layout. */
const landings = new WeakMap<Document, WeakRef<HTMLElement>>();
/** The control the shown stack keeps clear of, for a new measure when the window changes its size. */
const liftControls = new WeakMap<Document, WeakRef<HTMLElement>>();
/** The window changed its size since the last layout: the lift is measured again. */
const resizedDocuments = new WeakSet<Document>();
/** Where the pointer was last seen in each document, and how often it has moved to a new place there. */
const pointerPlaces = new WeakMap<Document, { x: number; y: number; moves: number }>();
const pointerMoves = (doc: Document): number => pointerPlaces.get(doc)?.moves ?? 0;

/**
 * Firefox and WebKit fire no focusout when a focused element leaves the document, and WebKit no pointerleave when
 * the hovered element inside a card is removed, as when custom content replaces a button or the rail's scope
 * unmounts. While anything holds the rail, a change to the document or the pointer moving onto something else
 * drops the holds that no longer apply, so one stale hold never freezes the rail.
 */
const releaseStaleHolds = (pointerTarget?: Node | null): void => {
  for (const card of Array.from(pointerHolds))
    if (!card.isConnected || (pointerTarget !== undefined && !card.contains(pointerTarget))) setHold(pointerHolds, card, false);
  for (const card of Array.from(focusHolds))
    if (!card.isConnected || !card.contains(card.ownerDocument.activeElement)) setHold(focusHolds, card, false);
  for (const holds of [tapHolds, gestureHolds])
    for (const element of Array.from(holds)) if (!element.isConnected) setHold(holds, element, false);
};

const watchStaleHolds = (doc: Document): (() => void) => {
  const observer = new MutationObserver(() => releaseStaleHolds());
  observer.observe(doc, { childList: true, subtree: true });
  const onPointerOver = (event: Event) => releaseStaleHolds(event.target instanceof Node ? event.target : null);
  doc.addEventListener("pointerover", onPointerOver, true);
  return () => {
    observer.disconnect();
    doc.removeEventListener("pointerover", onPointerOver, true);
  };
};
let unwatchStaleHolds: (() => void) | null = null;

function setHold(holds: Set<HTMLElement>, element: HTMLElement, held: boolean): void {
  if (holds.has(element) === held) return;
  const wasHeld = railHeld();
  const wasOpen = stackOpen();
  if (held) holds.add(element);
  else holds.delete(element);
  if (railHeld() !== wasHeld) {
    for (const item of Array.from(liveToasts)) (wasHeld ? item.resume : item.pause)();
    unwatchStaleHolds?.();
    unwatchStaleHolds = wasHeld ? null : watchStaleHolds(element.ownerDocument);
  }
  if (stackOpen() !== wasOpen) scheduleLayout(element.ownerDocument);
  // A released card may be the one the rail limit had to wait for.
  if (!held) enforceCap();
}

const rails = (doc: Document): HTMLElement[] => Array.from(doc.querySelectorAll<HTMLElement>(`[${CONTAINER_ATTRIBUTE}]`));

/** A dialog can already be open when the first toast arrives, or change while the stack is showing. */
const syncModal = (rail: HTMLElement): boolean =>
  rail.toggleAttribute("data-modal", rail.ownerDocument.querySelector(`dialog${MODAL}`) !== null);

/** The rail that shows at least one open toast or custom slot. */
const shownRail = (doc: Document): HTMLElement | null =>
  rails(doc).find((rail) => Array.from(rail.children).some((slot) => slot instanceof HTMLElement && slot.dataset.state !== "closing")) ??
  null;

/** Where focus was before the shortcut, a press or Tab moved it to the stack; Escape on the stack returns it. */
let focusBefore: HTMLElement | null = null;

/** Escape on the focused stack: it folds, unless the pointer still rests on it, and focus goes back. */
const foldStack = (rail: HTMLElement): void => {
  const doc = rail.ownerDocument;
  for (const element of Array.from(tapHolds)) setHold(tapHolds, element, false);
  if (rail.contains(doc.activeElement)) {
    const origin = focusBefore?.isConnected ? focusBefore : null;
    if (origin) origin.focus({ preventScroll: true });
    else (doc.activeElement as HTMLElement | null)?.blur();
  }
  setHold(focusHolds, rail, false);
  focusBefore = null;
};

const isTextEntry = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));

/**
 * One listener set per document: the shortcut, a tap beside an open stack, and the edge moving between the top and
 * the bottom (a rotated phone, a modal dialog in a phone shell). They outlive a rail, which moves into a new element
 * whenever it returns to the top layer.
 */
const wiredDocuments = new WeakSet<Document>();
const wireDocument = (doc: Document): void => {
  if (wiredDocuments.has(doc)) return;
  wiredDocuments.add(doc);
  doc.addEventListener("keydown", (event) => {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.code !== "KeyT" || event.defaultPrevented) return;
    const rail = shownRail(doc);
    if (!rail) return;
    // Option+T types a character on Apple keyboards; there the shortcut leaves text entry alone.
    if (isTextEntry(event.target) && appleKeyboard()) return;
    event.preventDefault();
    rail.focus({ preventScroll: true });
    // Behind a modal dialog the rail is inert and takes no focus; then nothing holds the stack open.
    if (doc.activeElement === rail) setHold(focusHolds, rail, true);
  });
  doc.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType === "mouse" || tapHolds.size === 0) return;
      if (event.target instanceof Element && event.target.closest(`[${CONTAINER_ATTRIBUTE}]`)) return;
      for (const rail of Array.from(tapHolds)) setHold(tapHolds, rail, false);
    },
    true,
  );
  // The pointer's place and the control pressed last; boundary events of a move come before the move itself, so a card
  // entered by a move still sees the count from before it.
  const track = (event: PointerEvent) => {
    const place = pointerPlaces.get(doc);
    if (place?.x === event.clientX && place.y === event.clientY) return;
    pointerPlaces.set(doc, { x: event.clientX, y: event.clientY, moves: (place?.moves ?? 0) + 1 });
  };
  const press = (target: EventTarget | null) => {
    if (!(target instanceof Element) || target.closest(`[${CONTAINER_ATTRIBUTE}]`)) return;
    const control = target.closest<HTMLElement>(PRESSABLE);
    pressedControls.set(doc, control ? new WeakRef(control) : null);
  };
  doc.addEventListener("pointermove", track, true);
  doc.addEventListener(
    "pointerdown",
    (event) => {
      track(event);
      press(event.target);
    },
    true,
  );
  doc.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Enter" || event.key === " ") press(doc.activeElement);
    },
    true,
  );
  const view = doc.defaultView;
  const relayout = () => scheduleLayout(doc);
  // A dialog can change the rail's edge on a phone without resizing a single card.
  doc.addEventListener(
    "toggle",
    (event) => {
      if (!(event.target instanceof Element)) return;
      if (event.target.matches("dialog")) {
        for (const rail of rails(doc)) syncModal(rail);
        relayout();
      } else if (event.newState === "open" && (coversPage(event.target) || event.target.matches(RAISED_WINDOW))) {
        // What opens later would cover the shown stack: a press on a toast then lands on a dialog's backdrop and closes it.
        const rail = shownRail(doc);
        if (rail) promoteToTopLayer(rail);
      }
    },
    true,
  );
  view?.addEventListener("resize", () => {
    resizedDocuments.add(doc);
    relayout();
  });
  if (typeof view?.matchMedia === "function") view.matchMedia(NARROW_RAIL_QUERY).addEventListener?.("change", relayout);
  new MutationObserver(relayout).observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ["data-k2b-mobile-shell", "data-k2b-mobile-shell-modal"],
  });
};

/** Listeners on the rail element itself; a rail that returns to the top layer is a new element and is wired again. */
const wiredRails = new WeakSet<HTMLElement>();
const wireRail = (rail: HTMLElement): HTMLElement => {
  if (wiredRails.has(rail)) return rail;
  wiredRails.add(rail);
  rail.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.target !== rail || event.defaultPrevented) return;
    // Only the shortcut takes a person into the stack. After a press on a message Escape is still for what they were in.
    if (focusHolds.has(rail)) {
      event.preventDefault();
      event.stopPropagation();
    }
    foldStack(rail);
  });
  rail.addEventListener("focusin", (event) => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !from.closest(`[${CONTAINER_ATTRIBUTE}]`)) focusBefore = from;
  });
  rail.addEventListener("focusout", (event) => {
    if (event.target === rail) setHold(focusHolds, rail, false);
  });
  return rail;
};

const ensureContainer = (): HTMLElement | null => {
  if (typeof document === "undefined") return null;
  // The shared live regions exist before the first toast's text arrives.
  ensureLiveRegions(document);
  wireDocument(document);
  // One rail for the document: each card carries its opener's scope, so a lookup ignores portal scopes.
  const root = document.documentElement;
  let container = root.querySelector<HTMLElement>(`[${CONTAINER_ATTRIBUTE}]`);
  if (container) return container;

  const messages = resolveToastMessages();
  container = document.createElement("div");
  container.id = K2B_TOAST_CONTAINER_ID;
  container.setAttribute(CONTAINER_ATTRIBUTE, "");
  if (hasPopovers(container)) container.setAttribute("popover", "manual");
  container.setAttribute("role", "region");
  container.setAttribute("aria-label", `${messages.notifications}, ${STACK_SHORTCUT}`);
  container.setAttribute("aria-keyshortcuts", STACK_SHORTCUT);
  container.tabIndex = -1;
  // Keep the source rail geometry inline: it must defeat UA popover defaults
  // even when a consumer has not loaded the optional package stylesheet yet.
  // The stylesheet sets the mobile insets. The stack sets its own height and allows shadows to overflow.
  container.style.cssText =
    "position:fixed;left:var(--k2b-toast-rail-left,auto);right:env(safe-area-inset-right,0px);" +
    "top:var(--k2b-toast-rail-top,auto);bottom:var(--k2b-toast-rail-bottom,env(safe-area-inset-bottom,0px));" +
    "z-index:50;box-sizing:border-box;" +
    "width:var(--k2b-toast-rail-width,min(25.5rem,calc(100vw - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))));" +
    "height:0px;max-width:100vw;max-height:none;" +
    "margin:0;padding:var(--k2b-toast-rail-padding,0.75rem 1rem 1rem);border:0;background:transparent;overflow:visible;" +
    "translate:0 calc(var(--k2b-toast-lift,0px) * -1);pointer-events:none;";
  getK2bPortalRoot(undefined, document.body).appendChild(container);
  return container;
};

/** Moving nodes resets their scroll offsets and drops focus; a custom slot can hold a scrolled list or a focused control. */
const captureViewState = (container: HTMLElement) => {
  const focused =
    document.activeElement instanceof HTMLElement && container.contains(document.activeElement) ? document.activeElement : null;
  const scrolled = Array.from(container.querySelectorAll<HTMLElement>("*"))
    .filter((element) => element.scrollTop || element.scrollLeft)
    .map((element) => [element, element.scrollTop, element.scrollLeft] as const);
  return (rail: HTMLElement) => {
    for (const [element, top, left] of scrolled) {
      element.scrollTop = top;
      element.scrollLeft = left;
    }
    // The rail itself held focus after Alt+T: the new rail takes it over.
    const target = focused === container ? rail : focused;
    if (target?.isConnected && rail.contains(target)) target.focus({ preventScroll: true });
  };
};

/** A tap or the shortcut that holds the stack open holds the rail that replaces it in the top layer. */
const handOverHolds = (from: HTMLElement, to: HTMLElement): void => {
  for (const holds of [focusHolds, tapHolds]) if (holds.delete(from)) holds.add(to);
};

/** Per rail with toasts, what ends its outlasting the layers of v2. */
const outlasting = new WeakMap<HTMLElement, () => void>();
const endOutlasting = (rail: HTMLElement): void => {
  outlasting.get(rail)?.();
  outlasting.delete(rail);
};
const outlast = (rail: HTMLElement): void => {
  endOutlasting(rail);
  outlasting.set(rail, outlastLayers(rail));
};

const promoteToTopLayer = (container: HTMLElement): HTMLElement => {
  const modal = syncModal(container);
  if (!hasPopovers(container) || !container.isConnected) return wireRail(container);
  // Before the clone below, which would copy the `inert` that a v2 dialog gave the empty rail.
  outlast(container);
  let active = container;
  let restore: ((rail: HTMLElement) => void) | null = null;
  try {
    if (container.matches(POPOVER_OPEN) || modal) {
      restore = captureViewState(container);
      const next = container.cloneNode(false) as HTMLElement;
      while (container.firstChild) next.appendChild(container.firstChild);
      handOverHolds(container, next);
      const root = container.parentElement ?? getK2bPortalRoot();
      container.remove();
      root.appendChild(next);
      active = next;
      endOutlasting(container);
      outlast(next);
    }
    if (!active.matches(POPOVER_OPEN)) showPopover(active);
  } catch {
    active.removeAttribute("popover");
  }
  // Offsets apply only once the rail is rendered again, so after it is shown.
  restore?.(active);
  return wireRail(active);
};

/** Close every empty rail so an emptied container does not linger in the top
 *  layer. Rails are resolved at call time on purpose: `promoteToTopLayer`
 *  swaps the element for a fresh clone, so a container captured when the toast
 *  was created can already be detached by the time the toast is dismissed. */
const hideEmptyContainers = (): void => {
  if (typeof document === "undefined") return;
  for (const container of rails(document)) {
    if (container.childElementCount > 0 || !hasPopovers(container)) continue;
    endOutlasting(container);
    try {
      if (container.matches(POPOVER_OPEN)) hidePopover(container);
    } catch {
      // Already hidden or disconnected.
    }
  }
};

/* ------------------------------------------------------------------ stack */

/** Where layout last placed each slot, away from the edge in px; a leaving slot travels on from there. */
const placedAt = new WeakMap<HTMLElement, number>();

/** One pending layout frame per document; every change before it lands in the same layout. */
const layoutFrames = new WeakMap<Document, number>();
function scheduleLayout(doc: Document): void {
  const view = doc.defaultView;
  if (!view || layoutFrames.has(doc) || typeof view.requestAnimationFrame !== "function") return;
  layoutFrames.set(
    doc,
    view.requestAnimationFrame(() => {
      layoutFrames.delete(doc);
      for (const rail of rails(doc)) layoutRail(rail);
    }),
  );
}

/** A card that grows or shrinks, as when `update()` changes its text, moves the cards around it. */
const resizeObservers = new WeakMap<Document, ResizeObserver | null>();
const observeSize = (card: HTMLElement, observed: boolean): void => {
  const doc = card.ownerDocument;
  if (!resizeObservers.has(doc)) {
    const Observer = doc.defaultView?.ResizeObserver;
    resizeObservers.set(doc, typeof Observer === "function" ? new Observer(() => scheduleLayout(doc)) : null);
  }
  const observer = resizeObservers.get(doc);
  if (observed) observer?.observe(card);
  else observer?.unobserve(card);
};

const slotCard = (slot: HTMLElement): HTMLElement | null => (slot.firstElementChild instanceof HTMLElement ? slot.firstElementChild : null);

/** The rail's edge: a narrow modal or pinned custom panel may need the top edge. */
const railAtTop = (style: CSSStyleDeclaration): boolean => style.getPropertyValue("--k2b-toast-rail-direction").trim() === "column-reverse";

/**
 * Places every slot of a rail. Custom slots are pinned at the edge in the order they came; the toasts stack in front
 * of them, newest nearest the edge. Folded, older toasts show only their edge; fanned out, every toast shows whole,
 * with a gap. Only transform and opacity move, so nothing reflows the page while the stack moves.
 */
const layoutRail = (rail: HTMLElement): void => {
  if (!rail.isConnected) return;
  const style = getComputedStyle(rail);
  const top = railAtTop(style);
  const sign = top ? 1 : -1;
  const open = stackOpen() && shownRail(rail.ownerDocument) === rail;
  rail.dataset.edge = top ? "top" : "bottom";
  rail.dataset.expanded = String(open);
  const padTop = Number.parseFloat(style.paddingTop) || 0;
  const padBottom = Number.parseFloat(style.paddingBottom) || 0;
  const slots = Array.from(rail.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.matches(".k2b-toast-slot"),
  );
  const present = slots.filter((slot) => slot.dataset.state !== "closing");
  // Keep the last card's rail in place while it fades. Its removal closes the popover and schedules the empty layout.
  if (!present.length && slots.length) return;
  // Natural heights, read in one go before anything is written.
  const heights = new Map(present.map((slot) => [slot, slotCard(slot)?.offsetHeight ?? 0]));
  // A message too long for its toast scrolls inside it; there a finger scrolls it instead of swiping vertically.
  const overflowing = present.map((slot) => {
    const description = slotCard(slot)?.querySelector<HTMLElement>(":scope > .k2b-toast__content > .k2b-toast__description");
    return [slot, !!description && description.scrollHeight > description.clientHeight + 1] as const;
  });
  // Fanned out, the stack stays on screen: when it is taller than the room up to the far edge, the older toasts move
  // closer and overlap, each still showing its top with its close button and title.
  // The rail's box carries the lift's translate, which may be partway through its move when the window changes its size;
  // without the translate it renders at this moment, the box stands at rest, in the window, whatever block contains it.
  const railBox = rail.getBoundingClientRect();
  const viewHeight = rail.ownerDocument.documentElement.clientHeight;
  const lift = Number.parseFloat(rail.style.getPropertyValue("--k2b-toast-lift")) || 0;
  const shift = Number.parseFloat(style.getPropertyValue("translate").trim().split(/\s+/)[1] ?? "") || 0;
  const edge = (top ? railBox.top : railBox.bottom) - shift;
  const room = (top ? viewHeight - edge : edge - lift) - padTop - padBottom;
  const place = (
    slot: HTMLElement,
    y: number,
    options: { scale?: number; opacity?: number; height: number; behind?: boolean; layer: number },
  ) => {
    const entering = slot.dataset.state === "entering";
    const travelled = entering ? y - STACK_TRAVEL_PX : y;
    placedAt.set(slot, y);
    slot.style.left = style.paddingLeft;
    slot.style.right = style.paddingRight;
    slot.style.top = top ? `${padTop}px` : "auto";
    slot.style.bottom = top ? "auto" : `${padBottom}px`;
    slot.style.height = `${options.height}px`;
    slot.style.zIndex = String(options.layer);
    slot.style.setProperty("--k2b-toast-y", `${sign * travelled}px`);
    slot.style.setProperty("--k2b-toast-scale", String(options.scale ?? 1));
    slot.style.setProperty("--k2b-toast-opacity", entering ? "0" : String(options.opacity ?? 1));
    slot.toggleAttribute("data-behind", options.behind === true);
    // A folded toast behind the front one is out of reach until the stack fans out; no hidden focus target.
    slot.inert = options.behind === true;
  };

  let base = 0;
  const sockets = present.filter((slot) => slot.dataset.custom === "true");
  for (const slot of sockets) {
    const height = heights.get(slot) ?? 0;
    place(slot, base, { height, layer: 200 });
    base += height + STACK_GAP_PX;
  }
  const stack = present.filter((slot) => slot.dataset.custom !== "true").reverse();
  // Show every message at rest. Only fold when the available height cannot fit the whole stack.
  const extentNeeded = stack.reduce((total, slot) => total + (heights.get(slot) ?? 0) + STACK_GAP_PX, base - STACK_GAP_PX);
  const spread = open || extentNeeded <= room;
  const frontHeight = stack[0] ? (heights.get(stack[0]) ?? 0) : 0;
  let offset = 0;
  let previous = 0;
  let extent = 0;
  stack.forEach((slot, index) => {
    const height = heights.get(slot) ?? 0;
    if (spread) {
      const natural = base + offset;
      const y = index === 0 ? natural : Math.max(previous + STACK_PEEK_PX, Math.min(natural, room - height));
      place(slot, y, { height, layer: 100 - index });
      offset += height + STACK_GAP_PX;
      previous = y;
      extent = Math.max(extent, y + height);
    } else {
      place(slot, base + index * STACK_PEEK_PX, {
        scale: 1 - index * STACK_SCALE_STEP,
        opacity: index < MAX_VISIBLE_TOASTS ? 1 : 0,
        height: index === 0 ? height : frontHeight,
        behind: index > 0,
        layer: 100 - index,
      });
    }
  });
  const covered =
    stack.length === 0
      ? Math.max(0, base - STACK_GAP_PX)
      : spread
        ? extent
        : base + frontHeight + Math.min(stack.length - 1, MAX_VISIBLE_TOASTS - 1) * STACK_PEEK_PX;
  for (const [slot, scrolls] of overflowing) slot.toggleAttribute("data-scrolls", scrolls);
  liftRail(rail, { box: railBox, style, top, covered, rest: edge - padBottom });
  rail.style.height = covered > 0 ? `${covered + padTop + padBottom}px` : "0px";
  // Some pages have a workspace and a document-wide upload or toast rail. Leave the workspace its own stack.
  const root = rail.ownerDocument.documentElement;
  if (covered > 0 && !top) {
    const raised = Number.parseFloat(rail.style.getPropertyValue("--k2b-toast-lift")) || 0;
    root.style.setProperty("--k2-stack-rail", `${Math.ceil(viewHeight - edge + raised + padBottom + covered + STACK_GAP_PX)}px`);
  } else root.style.removeProperty("--k2-stack-rail");
};

/**
 * How far the stack must rise to stand 8 px above `control`: 0 where the control is gone or does not reach into the
 * stack's place at rest.
 */
const clearance = (control: HTMLElement | undefined, stack: LiftedStack): number => {
  if (!control?.isConnected) return 0;
  const box = control.getBoundingClientRect();
  if (box.width === 0 && box.height === 0) return 0;
  const left = stack.box.left + (Number.parseFloat(stack.style.paddingLeft) || 0);
  const right = stack.box.right - (Number.parseFloat(stack.style.paddingRight) || 0);
  const { rest } = stack;
  const reaches = box.right > left && box.left < right && box.top - CLEAR_PX < rest && box.bottom + CLEAR_PX > rest - stack.covered;
  return reaches ? Math.ceil(rest - (box.top - CLEAR_PX)) : 0;
};

/** The stack a layout lifts: `rest` is its bottom at rest in the window, without the translate the rail renders now. */
type LiftedStack = { box: DOMRect; style: CSSStyleDeclaration; top: boolean; covered: number; rest: number };

/**
 * Lifts the stack clear of the control pressed before a toast arrived (`--k2b-toast-lift`, a translate of the rail),
 * at the bottom edge of a wide screen only; a phone keeps its places. The lift is decided when a toast arrives and kept
 * while the stack shows, so nothing moves under the person reading it; a new window size measures it again, and an
 * empty rail drops it. Every layout checks that the lifted rail stands whole below the window's top, also after the
 * window shrank or a toast grew; where it would not, the stack stays at rest. The first toast lands in its place at
 * once; a stack already shown glides there in `--k2b-motion-stack`, as it makes room.
 */
const liftRail = (rail: HTMLElement, stack: LiftedStack): void => {
  const doc = rail.ownerDocument;
  const landing = landings.get(doc);
  landings.delete(doc);
  const resized = resizedDocuments.delete(doc);
  const was = Number.parseFloat(rail.style.getPropertyValue("--k2b-toast-lift")) || 0;
  const narrow = doc.defaultView?.matchMedia?.(NARROW_RAIL_QUERY).matches ?? false;
  if (landing) liftControls.set(doc, landing);
  const held = liftControls.get(doc);
  const { rest } = stack;
  let lift = was;
  if (stack.top || narrow || stack.covered === 0) {
    lift = 0;
    if (stack.covered === 0) liftControls.delete(doc);
  } else if (landing || (resized && held)) lift = clearance(held?.deref(), stack);
  // the lifted rail, its padding included, stands whole in the window; else the stack stays at rest
  if (lift > 0 && rest - lift - stack.covered < (Number.parseFloat(stack.style.paddingTop) || 0)) lift = 0;
  if (lift === was) return;
  const shown = (Number.parseFloat(rail.style.height) || 0) > 0;
  if (!shown) rail.style.transition = "none";
  if (lift > 0) rail.style.setProperty("--k2b-toast-lift", `${lift}px`);
  else rail.style.removeProperty("--k2b-toast-lift");
  if (shown) return;
  rail.getBoundingClientRect();
  rail.style.removeProperty("transition");
};

/**
 * Every toast and custom slot sits in a slot that the stack places. The card carries the chrome and `data-open` /
 * `data-closing`; the slot carries the motion.
 */
type RailItem = {
  slot: HTMLElement;
  open: () => void;
  close: (options?: { swiped?: boolean }) => void;
};

const railItem = (card: HTMLElement): RailItem => {
  // Until the pointer moves on, a card under it slid there and is not hovered (see `landings`).
  const arrived = pointerMoves(card.ownerDocument);
  const hover = (event: PointerEvent) => {
    if (event.pointerType !== "touch" && pointerMoves(card.ownerDocument) !== arrived) setHold(pointerHolds, card, true);
  };
  card.addEventListener("pointerenter", hover);
  card.addEventListener("pointermove", hover);
  card.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "touch") setHold(pointerHolds, card, false);
  });
  card.addEventListener("focusin", () => setHold(focusHolds, card, true));
  card.addEventListener("focusout", (event) => {
    if (!card.contains(event.relatedTarget as Node | null)) setHold(focusHolds, card, false);
  });
  const slot = document.createElement("div");
  slot.className = "k2b-toast-slot";
  slot.dataset.state = "entering";
  if (card.dataset.custom) slot.dataset.custom = card.dataset.custom;
  slot.style.setProperty("--k2b-toast-opacity", "0");
  slot.appendChild(card);
  return {
    slot,
    open: () => {
      observeSize(card, true);
      const rail = slot.parentElement;
      // The entering place must be laid out once before it changes, or nothing transitions.
      if (rail) layoutRail(rail);
      slot.getBoundingClientRect();
      requestAnimationFrame(() => {
        if (card.dataset.closing) return;
        slot.dataset.state = "open";
        card.dataset.open = "true";
        // In the same frame as the state, so the arrival moves from its first frame on.
        if (slot.parentElement) layoutRail(slot.parentElement);
      });
    },
    close: (options) => {
      const wasEntering = slot.dataset.state === "entering";
      slot.dataset.state = "closing";
      card.dataset.closing = "true";
      observeSize(card, false);
      // Unswiped, it fades out towards the edge from where it was.
      if (!options?.swiped && !wasEntering) {
        const sign = slot.parentElement?.dataset.edge === "top" ? 1 : -1;
        slot.style.setProperty("--k2b-toast-y", `${sign * ((placedAt.get(slot) ?? 0) - STACK_TRAVEL_PX)}px`);
      }
      slot.style.setProperty("--k2b-toast-opacity", "0");
      slot.inert = true;
      // A card that leaves under the pointer or with focus no longer holds the rail.
      if (pointerHolds.has(card)) setHold(pointerHolds, card, false);
      if (focusHolds.has(card)) setHold(focusHolds, card, false);
      scheduleLayout(card.ownerDocument);
      setTimeout(() => {
        slot.remove();
        hideEmptyContainers();
        scheduleLayout(card.ownerDocument);
      }, ANIMATION_MS);
    },
  };
};

/** A click that only ends a swipe or a tap does not press the control under the finger. */
const swallowNextClick = (card: HTMLElement): void => {
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  card.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => card.removeEventListener("click", stop, { capture: true }), SWIPE_CLICK_GUARD_MS);
};

/** Wrong-direction travel follows the finger less and less, so the toast resists instead of moving away. */
const resisted = (distance: number): number => distance / (1.5 + Math.abs(distance) / 20);

/**
 * Swiping towards the nearest screen edge dismisses a toast: down or right at the bottom edge, up or sideways at the
 * top. A tap on a touch screen holds or releases the stack.
 */
const attachGestures = (
  item: RailItem,
  card: HTMLElement,
  dismiss: (swiped: boolean) => void,
  custom?: { swipeable: () => boolean },
): (() => void) => {
  let gesture: { id: number; x: number; y: number; at: number; axis: "x" | "y" | null; dx: number; dy: number } | null = null;
  const slot = item.slot;
  const rail = () => slot.parentElement;
  const allowed = (direction: "left" | "right" | "up" | "down") =>
    rail()?.dataset.edge === "top" ? direction !== "down" : direction === "right" || direction === "down";

  card.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || card.dataset.closing) return;
    const target = event.target instanceof Element ? event.target : null;
    // A mouse selects the message and presses the controls; a finger can start a swipe anywhere.
    if (event.pointerType === "mouse" && target?.closest("a, button, .k2b-toast__content")) return;
    // A custom slot is swiped only by a finger, only once its owner lets it close, and never from a list it scrolls.
    if (custom && (event.pointerType === "mouse" || !custom.swipeable() || target?.closest("ol, ul, [role='region'], a, button, input")))
      return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, axis: null, dx: 0, dy: 0 };
    setHold(gestureHolds, card, true);
  });
  card.addEventListener("pointermove", (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.axis) {
      if (Math.abs(dx) < SWIPE_AXIS_PX && Math.abs(dy) < SWIPE_AXIS_PX) return;
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      card.setPointerCapture?.(event.pointerId);
      slot.dataset.swiping = "true";
    }
    gesture.dx = dx;
    gesture.dy = dy;
    const x = gesture.axis === "x" ? (allowed(dx > 0 ? "right" : "left") ? dx : resisted(dx)) : 0;
    const y = gesture.axis === "y" ? (allowed(dy > 0 ? "down" : "up") ? dy : resisted(dy)) : 0;
    slot.style.setProperty("--k2b-toast-swipe-x", `${x}px`);
    slot.style.setProperty("--k2b-toast-swipe-y", `${y}px`);
    slot.style.setProperty("--k2b-toast-fade", String(Math.max(0.35, 1 - Math.hypot(x, y) / 220)));
  });
  const release = () => {
    gesture = null;
    delete slot.dataset.swiping;
    slot.style.setProperty("--k2b-toast-fade", "1");
    setHold(gestureHolds, card, false);
  };
  const end = (event: PointerEvent, cancelled: boolean) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const ended = gesture;
    release();
    const owner = rail();
    if (ended.axis && !cancelled) {
      swallowNextClick(card);
      const distance = ended.axis === "x" ? ended.dx : ended.dy;
      const direction = ended.axis === "x" ? (distance > 0 ? "right" : "left") : distance > 0 ? "down" : "up";
      const speed = Math.abs(distance) / Math.max(1, event.timeStamp - ended.at);
      if (allowed(direction) && (Math.abs(distance) >= SWIPE_DISMISS_PX || speed > SWIPE_DISMISS_SPEED)) {
        slot.style.setProperty(
          ended.axis === "x" ? "--k2b-toast-swipe-x" : "--k2b-toast-swipe-y",
          `${Math.sign(distance) * (ended.axis === "x" ? 110 : 140)}%`,
        );
        dismiss(true);
        return;
      }
    } else if (!ended.axis && !cancelled && event.pointerType !== "mouse" && owner && !custom) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("a, button")) setHold(tapHolds, owner, !tapHolds.has(owner));
    }
    slot.style.setProperty("--k2b-toast-swipe-x", "0px");
    slot.style.setProperty("--k2b-toast-swipe-y", "0px");
  };
  card.addEventListener("pointerup", (event) => end(event, false));
  card.addEventListener("pointercancel", (event) => end(event, true));
  card.addEventListener("lostpointercapture", (event) => end(event, true));
  // Before its axis locks, a gesture has no pointer capture: a pointer that leaves the card ends it, so it never pauses the timers for good.
  card.addEventListener("pointerleave", (event) => {
    if (gesture && !gesture.axis) end(event, true);
  });
  // A toast that closes in the middle of a gesture, by its timer's neighbour, an update, or the rail limit, lets go.
  return () => {
    if (gesture) release();
  };
};

/**
 * The rail is full: older timed confirmations leave first, then older errors and sticky toasts. Running progress, the
 * newest toast, and a toast under the pointer or with focus stay; the rail waits until they are released.
 */
function enforceCap(): void {
  while (liveToasts.size > MAX_VISIBLE_TOASTS) {
    const older = Array.from(liveToasts)
      .slice(0, -1)
      .filter((item) => !item.held());
    const victim = older.find((item) => !item.keep()) ?? older.find((item) => !item.progress());
    if (!victim) return;
    victim.dismiss();
  }
}

const createToastCard = (doc: Document): HTMLDivElement => {
  const element = doc.createElement("div");
  element.className = "k2b-toast";
  element.dataset.k2bToast = "";
  inheritUiScope(element);
  return element;
};

/** The kind of button an action becomes in its place. */
const actionVariant = (action: ToastAction, paired: boolean, first: boolean): "primary" | "secondary" | "ghost" =>
  paired ? (first ? "primary" : "secondary") : (action.variant ?? "secondary");

const showToast = (description: string, options?: ToastOptions): ToastHandle => {
  const initialContainer = ensureContainer();
  if (!initialContainer) {
    return { dismiss: () => {}, update: () => false };
  }
  // The same words again, such as a second "Link copied", renew the toast in front instead of stacking a twin.
  const renewed = Array.from(liveToasts).at(-1)?.renew(description, options);
  if (renewed) return renewed;
  const toastMessages = resolveToastMessages();
  const doc = initialContainer.ownerDocument;
  // Focus returns here when a focused toast closes and no other toast can take it.
  const opener =
    doc.activeElement instanceof HTMLElement && !doc.activeElement.closest(`[${CONTAINER_ATTRIBUTE}]`) ? doc.activeElement : null;

  let dismissed = false;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;
  let currentVariant: ToastVariant = options?.variant ?? "default";
  let currentProgress = options?.progress ?? null;
  let currentCelebrate = options?.celebrate ?? false;
  let currentAction = options?.action ?? null;
  let currentSecondary = options?.secondaryAction ?? null;
  let currentLink = options?.link ?? null;
  let currentTitle = options?.title;
  let currentDescription = description;
  let dismissLabel = options?.dismissLabel;
  let explicitDuration = options?.duration;
  let remainingDuration = 0;
  let timerStartedAt = 0;
  let lastAnnouncement = "";

  const toastElement = createToastCard(doc);
  toastElement.dataset.tone = VARIANT_STYLES[currentVariant].tone;

  // The close button stays first in the tab order, even on a compact confirmation.
  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "k2b-toast__close";
  const closeIcon = doc.createElement("i");
  closeIcon.className = "ti ti-x";
  closeIcon.setAttribute("aria-hidden", "true");
  closeButton.appendChild(closeIcon);

  const leadElement = doc.createElement("div");
  leadElement.className = "k2b-toast__icon";
  leadElement.setAttribute("aria-hidden", "true");
  const leadIconElement = doc.createElement("i");
  leadElement.appendChild(leadIconElement);
  const renderLead = (iconClassOverride?: string) => {
    leadElement.dataset.tone = VARIANT_STYLES[currentVariant].tone;
    applyIconClass(leadIconElement, iconClassOverride ?? VARIANT_STYLES[currentVariant].iconClass);
  };
  renderLead(options?.iconClass);
  // The check takes the glyph's place and draws as it enters; updates that keep it leave it still.
  let checkElement: SVGElement | null = null;
  const renderCheck = () => {
    const celebrating = currentCelebrate && currentVariant === "success" && currentProgress === null;
    if (!celebrating) {
      if (checkElement?.isConnected) checkElement.replaceWith(leadIconElement);
      return;
    }
    checkElement ??= createSuccessCheck(doc);
    if (!checkElement.isConnected) leadIconElement.replaceWith(checkElement);
  };
  renderCheck();

  const contentElement = doc.createElement("div");
  contentElement.className = "k2b-toast__content";
  const titleElement = doc.createElement("div");
  titleElement.className = "k2b-toast__title";
  const descriptionElement = doc.createElement("div");
  descriptionElement.className = "k2b-toast__description";
  // A titled progress toast places the bar between its title and its summary line.
  const progressElement = doc.createElement("progress");
  progressElement.className = "k2b-toast__progress";
  progressElement.max = 1;
  contentElement.append(titleElement, descriptionElement, progressElement);

  const actionsElement = doc.createElement("div");
  actionsElement.className = "k2b-toast__actions";

  toastElement.append(closeButton, leadElement, contentElement, actionsElement);
  const item = railItem(toastElement);

  const text = () => [currentTitle, currentDescription].filter(Boolean).join(". ");
  const effectiveDuration = () =>
    explicitDuration ?? defaultDuration(currentVariant, text(), currentAction !== null || currentSecondary !== null);
  /** The error word is read before the message; the actions and the link are left out. */
  const spoken = () => (currentVariant === "error" ? `${resolveUiMessages().error}: ${text()}` : text());
  const say = () => {
    lastAnnouncement = spoken();
    announce(lastAnnouncement, { politeness: currentVariant === "error" ? "assertive" : "polite" });
  };

  const renderClose = () => {
    closeButton.setAttribute("aria-label", dismissLabel ?? toastMessages.dismissNamed({ name: currentTitle || currentDescription }));
  };

  // The message is one text node; the link after it is one element kept across updates, so focus on it survives them.
  const descriptionText = doc.createTextNode("");
  const linkElement = doc.createElement("a");
  linkElement.className = "k2b-toast__link";
  linkElement.addEventListener("click", () => dismiss());
  descriptionElement.append(descriptionText);
  const renderText = () => {
    titleElement.textContent = currentTitle ?? "";
    titleElement.hidden = !currentTitle;
    descriptionText.data = currentDescription;
    // A short message without a title, such as "Link copied", is the outcome itself: it reads in the title's type.
    // Anything longer stays calm body text, so an old sentence never turns into a bold paragraph.
    if (!currentTitle && currentProgress === null && !currentLink && isShortLabel(currentDescription))
      contentElement.dataset.short = "true";
    else delete contentElement.dataset.short;
    const href = currentLink ? safeHref(currentLink.href) : null;
    if (currentLink && href !== null) {
      linkElement.href = href;
      linkElement.textContent = currentLink.label;
      if (!linkElement.isConnected) descriptionElement.append(" ", linkElement);
    } else if (linkElement.isConnected) {
      // A removed link hands its focus to the close button, so the keyboard stays in the toast.
      const focused = linkElement.contains(doc.activeElement);
      descriptionElement.replaceChildren(descriptionText);
      if (focused) closeButton.focus({ preventScroll: true });
    }
    renderClose();
  };
  renderText();

  const clearDismissTimer = () => {
    if (dismissTimer === null) return;
    clearTimeout(dismissTimer);
    dismissTimer = null;
  };

  const pauseDismissTimer = () => {
    if (dismissTimer === null) return;
    remainingDuration = Math.max(0, remainingDuration - (Date.now() - timerStartedAt));
    clearDismissTimer();
  };

  const resumeDismissTimer = () => {
    if (dismissed || currentProgress !== null || remainingDuration <= 0 || railHeld() || doc.hidden) return;
    clearDismissTimer();
    timerStartedAt = Date.now();
    dismissTimer = setTimeout(() => dismiss(), remainingDuration);
  };

  const resetDismissTimer = () => {
    clearDismissTimer();
    remainingDuration = effectiveDuration();
    // Only a timed, short acknowledgement can dispense with a visible close button.
    toastElement.toggleAttribute(
      "data-compact",
      remainingDuration > 0 &&
        (currentVariant === "success" || currentVariant === "default") &&
        contentElement.hasAttribute("data-short") &&
        !currentAction &&
        !currentSecondary,
    );
    // A toast that stays until it is closed or its progress ends; a phone shell keeps the end of its content clear of it.
    if (remainingDuration === 0 || currentProgress !== null) toastElement.dataset.persistent = "true";
    else delete toastElement.dataset.persistent;
    resumeDismissTimer();
  };

  const onVisibilityChange = () => (doc.hidden ? pauseDismissTimer() : resumeDismissTimer());

  /** The close button of the nearest open toast in one direction, past neighbours that are still closing. */
  const nearestOpenClose = (step: (slot: Element) => Element | null): HTMLElement | null => {
    for (let slot = step(item.slot); slot; slot = step(slot)) {
      const button = slot.querySelector<HTMLElement>(".k2b-toast:not([data-closing]) .k2b-toast__close");
      if (button) return button;
    }
    return null;
  };

  /** A focused toast hands focus to its neighbour, or back to where the user was, instead of dropping it on the page. */
  const moveFocusAway = () => {
    const next = nearestOpenClose((slot) => slot.nextElementSibling) ?? nearestOpenClose((slot) => slot.previousElementSibling);
    // A press on the message puts the focus on the rail, which hides with its last toast.
    const onRail = !next && doc.activeElement === item.slot.parentElement;
    if (!onRail && !toastElement.contains(doc.activeElement)) return;
    // The opener can lie behind a dialog that opened since; then the focus goes back to where it was in that dialog.
    const target = next ?? [opener, focusBefore].find((element) => element?.isConnected && !element.closest("[inert]"));
    if (target) target.focus({ preventScroll: true });
    else (doc.activeElement as HTMLElement | null)?.blur();
  };

  const dismiss = (swiped = false) => {
    if (dismissed) return;
    dismissed = true;
    clearDismissTimer();
    liveToasts.delete(live);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
    moveFocusAway();
    cancelGesture();
    item.close({ swiped });
  };

  const renderProgress = () => {
    // Work of unknown length shows a spinner in place of the glyph, so its result keeps the same rows.
    progressElement.hidden = typeof currentProgress !== "number";
    toastElement.dataset.progress = String(currentProgress !== null);
    progressElement.setAttribute("aria-label", currentTitle || currentDescription);
    // With a title, the message is the summary line under the bar ("6 of 12 files"), read instead of a bare percentage.
    if (typeof currentProgress === "number" && currentTitle && currentDescription)
      progressElement.setAttribute("aria-valuetext", currentDescription);
    else progressElement.removeAttribute("aria-valuetext");
    if (typeof currentProgress === "number")
      progressElement.value = Number.isFinite(currentProgress) ? Math.max(0, Math.min(1, currentProgress)) : 0;
    else progressElement.removeAttribute("value");
  };
  renderProgress();

  const createAction = (action: ToastAction, variant: "primary" | "secondary" | "ghost"): HTMLAnchorElement | HTMLButtonElement => {
    let element: HTMLAnchorElement | HTMLButtonElement;
    const href = "href" in action ? safeHref(action.href) : null;
    if (href !== null) {
      element = doc.createElement("a");
      element.href = href;
    } else {
      element = doc.createElement("button");
      element.type = "button";
    }
    element.className = "k2b-toast__action";
    element.dataset.variant = variant;
    element.textContent = action.label;
    element.addEventListener("click", () => {
      if ("onClick" in action) action.onClick();
      else dismiss();
    });
    return element;
  };
  const renderActions = () => {
    const previous = Array.from(toastElement.querySelectorAll<HTMLElement>(".k2b-toast__action"));
    const focusedIndex = previous.findIndex((element) => element.contains(doc.activeElement));
    const actions = [currentAction, currentSecondary].filter((action): action is ToastAction => action !== null);
    const paired = actions.length > 1;
    const elements = actions.map((action, index) => createAction(action, actionVariant(action, paired, index === 0)));
    actionsElement.append(...elements);
    actionsElement.hidden = elements.length === 0;
    // The keyboard stays in the toast, on the new action in the same place or the close button, instead of falling to the page.
    if (focusedIndex >= 0) (elements[focusedIndex] ?? elements.at(-1) ?? closeButton).focus({ preventScroll: true });
    for (const element of previous) element.remove();
  };
  renderActions();

  /** A result that replaces the message in place fades in, so the change is seen without the toast moving. */
  const markSwap = () => {
    delete contentElement.dataset.swap;
    void contentElement.offsetWidth;
    contentElement.dataset.swap = "true";
  };

  const update = (nextDescription: string, nextOptions?: ToastOptions): boolean => {
    if (dismissed) return false;
    const has = (key: keyof ToastOptions) => nextOptions !== undefined && Object.prototype.hasOwnProperty.call(nextOptions, key);
    const previousProgress = currentProgress;
    currentDescription = nextDescription;

    const variantChanged = nextOptions?.variant !== undefined && nextOptions.variant !== currentVariant;
    if (variantChanged) {
      currentVariant = nextOptions.variant!;
      toastElement.dataset.tone = VARIANT_STYLES[currentVariant].tone;
      renderLead(nextOptions.iconClass);
    } else if (nextOptions?.iconClass !== undefined) {
      applyIconClass(leadIconElement, nextOptions.iconClass);
    }

    if (has("title")) currentTitle = nextOptions!.title;
    if (has("link")) currentLink = nextOptions!.link ?? null;
    if (nextOptions?.dismissLabel) dismissLabel = nextOptions.dismissLabel;
    if (has("action") || has("secondaryAction")) {
      if (has("action")) currentAction = nextOptions!.action ?? null;
      if (has("secondaryAction")) currentSecondary = nextOptions!.secondaryAction ?? null;
      renderActions();
    }
    if (has("duration")) explicitDuration = nextOptions!.duration;
    if (has("progress")) currentProgress = nextOptions!.progress ?? null;
    if (has("celebrate")) currentCelebrate = nextOptions!.celebrate ?? false;
    renderText();
    renderProgress();
    renderCheck();
    resetDismissTimer();
    if (variantChanged || (previousProgress !== null && currentProgress === null)) markSwap();

    // Progress is announced at its start, half way, and its end, never at every step, and only with something new to say.
    // The comparison includes the error word, so a change to an error with the same text is still announced.
    const ticking = previousProgress !== null && currentProgress !== null;
    const halfway =
      typeof currentProgress === "number" && currentProgress >= 0.5 && !(typeof previousProgress === "number" && previousProgress >= 0.5);
    if ((!ticking || halfway || variantChanged) && spoken() !== lastAnnouncement) say();
    // Finished progress or a new duration can make this toast one the rail limit removes.
    enforceCap();
    return true;
  };

  closeButton.addEventListener("click", () => dismiss());
  toastElement.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
  doc.addEventListener("visibilitychange", onVisibilityChange);
  const cancelGesture = attachGestures(item, toastElement, (swiped) => dismiss(swiped));

  const handle: ToastHandle = { dismiss: () => dismiss(), update };
  const live: LiveToast = {
    dismiss: () => dismiss(),
    keep: () => currentVariant === "error" || currentProgress !== null || effectiveDuration() === 0,
    progress: () => currentProgress !== null,
    held: () => pointerHolds.has(toastElement) || focusHolds.has(toastElement),
    pause: pauseDismissTimer,
    resume: resumeDismissTimer,
    renew: (nextDescription, nextOptions) => {
      const same =
        isPlain(nextOptions) &&
        isPlain({ action: currentAction, secondaryAction: currentSecondary, link: currentLink, progress: currentProgress }) &&
        (nextOptions?.variant ?? "default") === currentVariant &&
        nextOptions?.title === currentTitle &&
        nextDescription === currentDescription &&
        nextOptions?.dismissLabel === dismissLabel;
      if (!same) return null;
      // The card stays as it is, so nothing moves or flickers; only its time starts again, and the repeat is heard.
      explicitDuration = nextOptions?.duration;
      resetDismissTimer();
      say();
      return handle;
    },
  };
  liveToasts.add(live);
  const pressed = pressedControls.get(doc);
  if (pressed?.deref()) landings.set(doc, pressed);
  promoteToTopLayer(initialContainer).appendChild(item.slot);
  resetDismissTimer();
  item.open();
  say();
  enforceCap();
  return handle;
};

/*
 * A custom slot shares the rail, chrome, and motion with toasts, and is pinned at the rail's edge: toasts stack in
 * front of it instead of covering it. It has no timer, close button, swipe, or live region of its own, and neither
 * the toast limit nor `dismissAll` removes it: the application that placed it decides when it goes.
 */
const showCustom = (content: HTMLElement, options?: ToastSlotOptions): ToastSlot => {
  const initialContainer = ensureContainer();
  if (!initialContainer) return { dismiss: () => {}, update: () => {} };
  const doc = initialContainer.ownerDocument;
  let dismissed = false;
  let label = options?.label;
  let closable = options?.closable === true;
  const slotElement = createToastCard(doc);
  slotElement.dataset.custom = "true";
  // It stays until the application removes it, like a toast without a timer.
  slotElement.dataset.persistent = "true";
  slotElement.append(content);
  const item = railItem(slotElement);
  const dismiss = (swiped = false) => {
    if (dismissed) return;
    dismissed = true;
    cancelGesture();
    item.close({ swiped });
  };
  const requestClose = (swiped = false) => {
    if (options?.onClose) options.onClose();
    else dismiss(swiped);
  };

  // While its owner keeps it open, the slot has no close button at all, so no hidden or dead control is in reach.
  let closeButton: HTMLButtonElement | null = null;
  const render = () => {
    slotElement.dataset.closable = String(closable);
    if (closable && !closeButton) {
      closeButton = doc.createElement("button");
      closeButton.type = "button";
      closeButton.className = "k2b-toast__close";
      const icon = doc.createElement("i");
      icon.className = "ti ti-x";
      icon.setAttribute("aria-hidden", "true");
      closeButton.append(icon);
      closeButton.addEventListener("click", () => requestClose());
      slotElement.prepend(closeButton);
    } else if (!closable && closeButton) {
      const focused = closeButton.contains(doc.activeElement);
      closeButton.remove();
      closeButton = null;
      if (focused)
        (content.querySelector<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])") ?? content).focus?.({
          preventScroll: true,
        });
    }
    closeButton?.setAttribute("aria-label", resolveToastMessages().dismissNamed({ name: label ?? resolveToastMessages().notifications }));
  };
  render();

  // Escape closes a slot that may close; on running work it folds the stack and gives focus back.
  slotElement.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    if (closable) requestClose();
    else {
      const rail = item.slot.parentElement;
      if (rail) foldStack(rail);
    }
  });
  const cancelGesture = attachGestures(item, slotElement, (swiped) => (swiped ? dismissSwiped() : requestClose()), {
    swipeable: () => closable,
  });
  // A swipe has already flown the slot out; the owner still decides, so it closes the slot the same way.
  const dismissSwiped = () => {
    dismiss(true);
    options?.onClose?.();
  };
  promoteToTopLayer(initialContainer).appendChild(item.slot);
  item.open();
  return {
    dismiss: () => dismiss(),
    update: (next) => {
      if (dismissed) return;
      if (Object.prototype.hasOwnProperty.call(next, "label")) label = next.label;
      if (next.closable !== undefined) closable = next.closable;
      render();
    },
  };
};

export { isPointInsideToast } from "./toast-hit";

const toastFn = ((description: string, options?: ToastOptions) => showToast(description, options)) as ToastFn;
toastFn.success = (description, options) => showToast(description, { ...options, variant: "success" });
toastFn.error = (description, options) => showToast(description, { ...options, variant: "error" });
toastFn.custom = showCustom;
toastFn.dismissAll = () => {
  for (const item of Array.from(liveToasts)) item.dismiss();
};

export const toast: ToastFn = toastFn;

// The press and the pointer's place that come before the first toast count too (see `landings`).
if (typeof document !== "undefined") wireDocument(document);
