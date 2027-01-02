import { MODAL, POPOVER_OPEN } from "./top-layer";

/** A layer in the stack of `@ui-sdk/core`, reduced to what this module reads and gives. */
type OpenLayer = {
  el?: Element;
  active: () => boolean;
  contains: (target: Node) => boolean;
  modal: boolean | "pointer";
  /** A modal layer makes the page around it inert; this keeps `el` live until the returned function runs. */
  keep?: (el: HTMLElement) => () => void;
  onEscape?: (event: KeyboardEvent) => void;
  /** A layer of this module that says no here passes Escape on to the one below. */
  takesEscape?: () => boolean;
  /** What `standAbove` still has to give back. */
  releases?: (() => void)[];
};

type OpenPage = {
  stack: OpenLayer[];
  /** What lasts while layers come and go, such as a toast: a press in it closes no layer. */
  persistent?: Set<Element>;
};

/**
 * What `@ui-sdk/core` knows of this page; nothing until a script of v2 has loaded. It keeps it on `globalThis`, so that
 * its copies in separate scripts share one stack, and raises the number in the key when the shape changes.
 * `v2/behavior/open-layers.test.ts` fails when an update of the package does.
 */
const openPage = (): OpenPage | undefined => Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2"));

/** The layers open on this page, the topmost last. */
export const openLayers = (): OpenLayer[] | undefined => openPage()?.stack;

/** Keeps `el` live in the page that each of these layers makes inert. */
const keepLive = (el: HTMLElement, layers: OpenLayer[]) =>
  layers.flatMap((layer) => (layer.active() && layer.keep ? [layer.keep(el)] : []));

/**
 * Stands `el` above the layers open now: while it is `active`, a press in it is no press outside them, and Escape is not
 * theirs. The layer answers neither itself, so what shows `el` closes it as it did. (`bindLayer` of core would take
 * Escape from it, and from a native popover open in it.) With `takesEscape`, Escape goes to the layer below whenever that
 * says no, for a surface that answers it only while the focus is inside. It joins only where a layer is open below, and
 * this module imports nothing, so a page without v2 pays these lines alone. Returns the function that takes it out again.
 */
export const standAbove = (el: HTMLElement, active: () => boolean, takesEscape?: () => boolean): (() => void) => {
  const stack = openLayers();
  if (!stack?.length) return () => {};
  // The layers under another level of the same element keep it live already.
  const releases = keepLive(el, stack.slice(stack.findLastIndex((other) => other.el === el) + 1));
  const layer: OpenLayer = { el, active, contains: (target) => el.contains(target), modal: false, takesEscape, releases };
  if (takesEscape)
    layer.onEscape = (event) => {
      if (takesEscape()) return;
      const below = stack.slice(0, stack.indexOf(layer)).findLast((other) => other.active());
      below?.onEscape?.(event);
    };
  stack.push(layer);
  return () => {
    const index = stack.indexOf(layer);
    if (index < 0) return;
    stack.splice(index, 1);
    // A level above that stays needs the element live still, and gives it back when it goes.
    const heir = stack.slice(index).find((other) => other.el === el);
    if (heir?.releases) heir.releases.push(...releases);
    else for (const release of releases) release();
  };
};

/**
 * `standAbove` for a native popover, from right after its `showPopover()` until it is hidden or leaves the page. Every
 * popover of this package that closes on Escape calls it; `popovers-above.test.ts` finds one that does not.
 */
export const standAbovePopover = (surface: HTMLElement, takesEscape?: () => boolean): void => {
  if (!openLayers()?.length) return;
  const leave = standAbove(surface, () => surface.matches(POPOVER_OPEN), takesEscape);
  const end = () => {
    removed.disconnect();
    surface.removeEventListener("beforetoggle", toggled);
    leave();
  };
  const toggled = (event: ToggleEvent) => {
    if (event.newState === "closed") end();
  };
  // The browser hides a popover that leaves the page without an event.
  const removed = new MutationObserver(() => {
    if (!surface.isConnected) end();
  });
  surface.addEventListener("beforetoggle", toggled);
  removed.observe(surface.ownerDocument, { childList: true, subtree: true });
};

/**
 * Lets `el` outlast the layers of the page, as the toasts of v2 do (`bindPersistentLayer` of core, which a page without
 * v2 must not load): a press in it closes none of them, whichever opened first, and Escape stays theirs. Returns the
 * function that ends it.
 */
export const outlastLayers = (el: HTMLElement): (() => void) => {
  const page = openPage();
  if (!page) return () => {};
  page.persistent ??= new Set();
  page.persistent.add(el);
  const releases = keepLive(el, page.stack);
  return () => {
    page.persistent?.delete(el);
    for (const release of releases) release();
  };
};

/** Whether `opened` shows a layer that covers the page, such as a v2 dialog with its backdrop. */
export const coversPage = (opened: Element): boolean =>
  openLayers()?.some((layer) => layer.modal === true && layer.active() && !!layer.el && opened.contains(layer.el)) ?? false;

/**
 * Whether a modal surface has opened above the layer of `el`: a dialog of v2, or a native one that joined with
 * `standAbove`. Nobody reaches the page until it closes, so the focus it takes has not left `el` for the page.
 */
export const belowModal = (el: Element): boolean => {
  const stack = openLayers() ?? [];
  const own = stack.findIndex((layer) => layer.el === el);
  return own >= 0 && stack.slice(own + 1).some((layer) => layer.active() && (layer.modal === true || !!layer.el?.matches(MODAL)));
};

let opened = 0;
const openedAt = new WeakMap<Element, number>();
/**
 * What opened last gets Escape first: this is the one order of everything that opens, also on a page without a layer of
 * v2. Every popup and dialog of both generations is a popover, so the browser reports it here by itself. What opens
 * without being one, such as a floating window or the details of a row, calls this itself. An element without a number
 * opened before this script ran, so it counts as the first.
 */
export const noteOpened = (el: Element): void => {
  openedAt.set(el, ++opened);
};
if (typeof document !== "undefined")
  document.addEventListener(
    "beforetoggle",
    ({ target, newState }) => {
      if (newState === "open" && target instanceof Element) noteOpened(target);
    },
    true,
  );
const orderOf = (el: Element | null): number => (el ? (openedAt.get(el) ?? orderOf(el.parentElement)) : 0);

/** The layers of `@ui-sdk/core` that close on Escape. Those of this module only pass it on. */
const closing = () => (openLayers() ?? []).filter((layer) => layer.onEscape && !layer.releases && layer.active());

/** Whether `other` opened inside `el` or after it. What `el` itself stands in never did. */
export const inFrontOf = (el: Element, other?: Element): boolean =>
  !!other && !other.contains(el) && (el.contains(other) || orderOf(other) > orderOf(el));

/**
 * Whether something in front of `el` still takes this Escape: a layer of v2, a native modal dialog such as the Lightbox,
 * or a popover that the browser itself closes. The browser does so once the page has heard the key and without marking
 * it, so `el` must leave that Escape alone.
 */
export const coveredForEscape = (el: Element): boolean =>
  [...document.querySelectorAll(`${POPOVER_OPEN}:not([popover=manual]), dialog${MODAL}`), ...closing().map((layer) => layer.el)].some(
    (other) => inFrontOf(el, other),
  );

/**
 * For something that folds or closes around other things, such as the details of a row: everything inside `el` decides
 * about an Escape first, also with Solid's `onKeyDown`, which runs at the document. The layers around `el`, such as a
 * dialog, hear the key on their own element and thus earlier. Call it from `on:keydown` on `el`: until the page has heard
 * this key, `el` is the topmost layer, so they leave it alone, and the last layer in front of `el` still gets it. Only
 * that one: when it is a popover that the browser closes, the dialog that the popover stands in stays. Then ask
 * `escapeLeft` at the document.
 */
export const holdEscape = (el: HTMLElement): void => {
  const stack = openLayers();
  if (!stack?.length) return;
  const layer: OpenLayer = {
    el,
    active: () => true,
    contains: (target) => el.contains(target),
    modal: false,
    takesEscape: () => false,
    onEscape: (event) =>
      stack.findLast((other) => other.active() && other.takesEscape?.() !== false && inFrontOf(el, other.el))?.onEscape?.(event),
    releases: [],
  };
  stack.push(layer);
  setTimeout(() => stack.splice(stack.indexOf(layer), 1));
};

/** Whether this Escape from inside `el` is for `el`: nothing took it, and nothing in front of `el` still will. */
export const escapeLeft = (event: KeyboardEvent, el: Element): boolean =>
  event.key === "Escape" &&
  !event.defaultPrevented &&
  !event.isComposing &&
  event.target instanceof Node &&
  el.contains(event.target) &&
  !coveredForEscape(el);

/** Whether a popover is open in front of `el`. One that is a layer below it, such as the panel it was opened from, is not. */
export const popoverInFront = (el: Element): boolean => {
  const stack = openLayers() ?? [];
  const own = stack.findIndex((layer) => layer.el === el);
  const below = stack.slice(0, Math.max(own, 0)).map((layer) => layer.el);
  return [...document.querySelectorAll(POPOVER_OPEN)].some((popover) => !below.includes(popover));
};
