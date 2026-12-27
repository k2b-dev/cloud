import { fromJSON } from "seroval";
import { batch, type Component, getOwner, type Owner } from "solid-js";
import { createComponent, ErrorBoundary, render } from "solid-js/web";
import { PROPS_COMMENT } from "./props-comment";
import { captureTypedFields, composingIn, focusTypedField, restoreFocus, restoreTypedFields } from "./typed-fields";

/** Props received by a configured island error fallback component. */
export type IslandErrorProps = {
  error: unknown;
  reset: () => void;
};

const defaultFallback = (reset: () => void): HTMLDivElement => {
  const alert = document.createElement("div");
  alert.setAttribute("role", "alert");
  alert.setAttribute("data-ssr-error", "");
  alert.append("This part of the page could not be displayed. ");
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Try again";
  button.addEventListener("click", reset);
  alert.append(button);
  return alert;
};

const report = (element: HTMLElement, error: unknown, reset: () => void): void => {
  const event = new CustomEvent("ssr:island-error", {
    bubbles: true,
    cancelable: true,
    detail: { error, id: element.dataset.id, reset },
  });
  if (element.dispatchEvent(event)) globalThis.reportError(error);
};

type IslandRegistry = {
  /** Mounts one wrapper with the registering runtime's component and Solid instance, keyed by the entry's selector. */
  components: Map<string, (element: HTMLElement) => void>;
  /** The dispose function of each mounted wrapper. */
  mounted: WeakMap<HTMLElement, () => void>;
  roots?: WeakMap<Owner, HTMLElement>;
  /** Each wrapper's serialized props, taken from its props comment; shared so every runtime copy can mount it again. */
  props?: WeakMap<HTMLElement, string>;
  /** Internal navigation listeners called after each wrapper mounted, also when it renders nothing. */
  listeners?: Set<() => void>;
};
const islandsKey = Symbol.for("@k2b/ssr/islands");
const registry = (): IslandRegistry => {
  const shared: typeof globalThis & { [islandsKey]?: IslandRegistry } = globalThis;
  shared[islandsKey] ??= { components: new Map(), mounted: new WeakMap() };
  return shared[islandsKey];
};

/** Find the wrapper through the registering Solid runtime's owner chain, including across bundle copies. */
export const islandOf = (owner: Owner): HTMLElement | undefined => {
  const roots = registry().roots;
  for (let current: Owner | null = owner; current; current = current.owner) {
    const element = roots?.get(current);
    if (element) return element;
  }
};

/**
 * The wrapper's serialized props. The server writes them as the comment `<!--ssr-props:{…}-->`, the wrapper's first
 * child; it leaves the markup before each render, and the text last read stays readable for Try again and a mount
 * after disposal.
 */
const propsText = (element: HTMLElement): string | undefined => {
  const islands = registry();
  islands.props ??= new WeakMap();
  // The first props comment before the first element: whitespace or another comment in front of it (hand-written or
  // reformatted markup) does not hide it. By node type: a minimal DOM may define no Comment global.
  for (let node = element.firstChild; node && node.nodeType !== node.ELEMENT_NODE; node = node.nextSibling) {
    if (node.nodeType === node.COMMENT_NODE && node.nodeValue?.startsWith(PROPS_COMMENT)) {
      islands.props.set(element, node.nodeValue.slice(PROPS_COMMENT.length));
      node.remove();
      break;
    }
  }
  return islands.props.get(element);
};

/** Internal navigation API: the props an island mounted with, as serialized text. */
export const mountedProps = (element: HTMLElement): string | undefined => registry().props?.get(element);

/** Internal navigation API: the props of server markup that has not mounted, without taking its comment. */
export const serverProps = (element: HTMLElement): string | undefined => {
  for (let node = element.firstChild; node && node.nodeType !== node.ELEMENT_NODE; node = node.nextSibling)
    if (node.nodeType === node.COMMENT_NODE && node.nodeValue?.startsWith(PROPS_COMMENT)) return node.nodeValue.slice(PROPS_COMMENT.length);
};

const MISSING_PROPS =
  "[@k2b/ssr] Island props comment missing (<!--ssr-props:…-->): does a proxy or optimizer strip HTML comments from the page?";

const notifyMount = () => {
  for (const listener of [...(registry().listeners ?? [])]) listener();
};

type Place = { area: Element; top: number; left: number };
/** Every area around the focused element, up to the page itself, as the person has scrolled it. */
const placesAround = (focused: Element | null): Place[] => {
  const places: Place[] = [];
  if (!focused || focused === document.body) return places;
  for (let area = focused.parentElement; area; area = area.parentElement) places.push({ area, top: area.scrollTop, left: area.scrollLeft });
  return places;
};
/**
 * Scrolls an area back to its place and says whether it got there. An island is empty for a moment while it draws: the
 * page and the areas around it may have moved towards their start by then, and an area `inside` it begins there. What a
 * component has scrolled itself stays.
 */
const scrollBack = (area: Element, { top, left }: Place, inside: boolean): boolean => {
  const there = () => Math.abs(area.scrollTop - top) <= 1 && Math.abs(area.scrollLeft - left) <= 1;
  const own = inside
    ? area.scrollTop !== 0 || area.scrollLeft !== 0
    : Math.abs(area.scrollTop) > Math.abs(top) || Math.abs(area.scrollLeft) > Math.abs(left);
  if (!there() && !own) area.scrollTo({ top, left, behavior: "instant" });
  return there();
};

const mountElement = <Props extends object>(
  element: HTMLElement,
  Component: Component<Props>,
  Fallback?: Component<IslandErrorProps>,
  ready?: (() => void)[],
  scrolled?: Place[],
): void => {
  const { mounted } = registry();
  if (mounted.has(element)) return;
  // Replacing the pressed link before pointerup loses the native click. Wait only for this link,
  // even when the press ends without a click (drag or release elsewhere).
  const pressed = element.matches(":active") && element.querySelector("a[href]:active");
  if (pressed) {
    const resume = () => {
      if (!element.isConnected) return;
      if (pressed.matches(":active")) requestAnimationFrame(resume);
      else mountElement(element, Component, Fallback);
    };
    requestAnimationFrame(resume);
    return;
  }
  // An unfinished input method character in the server markup finishes first; rendering now would cancel it.
  if (composingIn(element)) {
    document.addEventListener("compositionend", () => mountElement(element, Component, Fallback), { once: true });
    return;
  }
  const start = (after?: (() => void)[], places = placesAround(document.activeElement)): void => {
    const failed = (error: unknown) => {
      const retry = () => start();
      report(element, error, retry);
      element.replaceChildren(defaultFallback(retry));
      mounted.set(element, () => element.replaceChildren());
    };
    let restore: (() => void) | undefined;
    try {
      // Taken first, so the props comment is no node of the markup that focus and typed text are carried from.
      propsText(element);
      // The browser renders the island again over its server markup. Focus taken before that (a keyboard user, or a
      // test that is faster than the island's script) moves to the same element of the new markup instead of the body,
      // and text typed into a server field moves to the same field (typed-fields.ts).
      const all = element.getElementsByTagName("*");
      const active = document.activeElement;
      const server = places.length ? [...all] : [];
      const focused = active ? server.indexOf(active) : -1;
      const typed = captureTypedFields(element);
      element.innerHTML = "";
      const dispose = render(() => {
        const owner = getOwner();
        if (owner) {
          const islands = registry();
          islands.roots ??= new WeakMap();
          islands.roots.set(owner, element);
        }
        return createComponent(ErrorBoundary, {
          fallback: (error: unknown, reset: () => void) => {
            report(element, error, reset);
            if (!Fallback) return defaultFallback(reset);
            return createComponent(ErrorBoundary, {
              fallback: (fallbackError: unknown) => {
                globalThis.reportError(fallbackError);
                return defaultFallback(reset);
              },
              get children() {
                return createComponent(Fallback, { error, reset });
              },
            });
          },
          get children() {
            // Props are data: JSON.parse and Seroval fromJSON never evaluate them. Read again here: reset() reruns only this.
            const text = propsText(element);
            // The transform writes a props comment for every wrapper, also for no props: a missing one was removed.
            if (text === undefined) throw new Error(MISSING_PROPS);
            return createComponent(Component, fromJSON<Props>(JSON.parse(text)));
          },
        });
      }, element);
      mounted.set(element, dispose);
      // Without the focus or typed text in it, an island only owes the person a page that stays where they scrolled it.
      if (focused >= 0 || typed.length || places.some(({ top, left }) => top || left)) {
        restore = () => {
          if (mounted.get(element) !== dispose) return;
          // Take the nodes before any event, since the collection is live.
          const node = all[focused];
          const counterparts = places.map(({ area }) => all[server.indexOf(area)]);
          const typedFocus = restoreTypedFields(element, typed);
          const target = typedFocus?.field ?? node;
          const inPlace = places
            .map((place, index) => {
              if (!server.includes(place.area)) return scrollBack(place.area, place, false);
              const area = counterparts[index];
              if (!area) return false;
              const holds = !!target && area.contains(target);
              // The browser may draw other elements than the server did, so an area without the element has to look the same.
              if (!holds && (area.localName !== place.area.localName || area.className !== place.area.className)) return false;
              return scrollBack(area, place, true) && holds;
            })
            .every(Boolean);
          if (typedFocus) focusTypedField(typedFocus, inPlace);
          else if (node instanceof HTMLElement) {
            const heading = restoreHeading(active, node);
            restoreFocus(node, inPlace || heading);
          }
        };
      }
    } catch (error) {
      failed(error);
    }
    const finish = () => {
      try {
        restore?.();
      } catch (error) {
        failed(error);
      }
    };
    if (after) after.push(finish);
    else {
      finish();
      notifyMount();
    }
  };
  start(ready, scrolled);
};

const wrappers = (root: ParentNode): HTMLElement[] => {
  const elements = [...root.querySelectorAll<HTMLElement>("solid-island,solid-client")];
  if (root instanceof HTMLElement && root.matches("solid-island,solid-client")) elements.unshift(root);
  return elements;
};

/** Mount each island/client instance in its own error boundary. */
export const mount = <Props extends object>(
  Component: Component<Props>,
  selector: string,
  Fallback?: Component<IslandErrorProps>,
): void => {
  const mountOne = (element: HTMLElement) => mountElement(element, Component, Fallback);
  registry().components.set(selector, mountOne);
  const elements = document.querySelectorAll<HTMLElement>(selector);
  if (elements.length < 2) return elements.forEach(mountOne);
  // Repeated instances can each add styles. Install them all before the first onMount reads layout.
  // Restore early input and notify scroll restoration only after those effects have run.
  const ready: (() => void)[] = [];
  // Before the first of them draws: each one may move the page while it is empty.
  const places = placesAround(document.activeElement);
  batch(() => elements.forEach((element) => mountElement(element, Component, Fallback, ready, places)));
  for (const finish of ready) finish();
  for (let i = 0; i < ready.length; i++) notifyMount();
};

/** Internal navigation API: mount registered wrappers in document order, including root itself. */
export const mountIslands = (root: ParentNode): void => {
  const { components } = registry();
  for (const element of wrappers(root)) {
    components.get(`${element.localName}[data-id="${element.dataset.id}"]`)?.(element);
  }
};

/** Internal navigation API: whether a loaded entry registered the component of this wrapper. */
export const registered = (element: HTMLElement): boolean =>
  registry().components.has(`${element.localName}[data-id="${element.dataset.id}"]`);

/** Internal navigation API: call listener after each wrapper mounts, until the returned function stops it. */
export const onIslandMount = (listener: () => void): (() => void) => {
  const shared = registry();
  shared.listeners ??= new Set();
  const listeners = shared.listeners;
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Initial scroll restoration must wait for regions that only exist after mounting. */
export const islandsPending = (root: ParentNode): boolean => {
  const { mounted } = registry();
  return wrappers(root).some((element) => !mounted.has(element));
};

/**
 * Internal navigation API: notify then dispose mounted wrappers in document order, including root itself.
 * Call while wrappers are still in the document so ssr:island-dispose reaches window listeners before Solid cleanups.
 * `announce: false` leaves the event out: the page stays, so what other islands opened stays open.
 */
export const disposeIslands = (root: ParentNode, announce = true): void => {
  const { mounted } = registry();
  for (const element of wrappers(root)) {
    const dispose = mounted.get(element);
    if (!dispose) continue;
    if (announce) element.dispatchEvent(new CustomEvent("ssr:island-dispose", { bubbles: true, detail: { id: element.dataset.id } }));
    try {
      dispose();
    } catch (error) {
      // Solid's disposer stops at a throwing cleanup before it empties the wrapper.
      element.replaceChildren();
      globalThis.reportError(error);
    } finally {
      mounted.delete(element);
    }
  }
};

// A swap can focus a server heading before its island arrives. The temporary tabindex
// belongs to navigation and is absent from the component's own markup on mount and refresh.
export function restoreHeading(before: Element | null, after: HTMLElement) {
  if (before?.tagName !== after.tagName || before.getAttribute("tabindex") !== "-1" || !before.matches("h1,h2,h3,h4,h5,h6")) return false;
  if (!after.hasAttribute("tabindex")) after.tabIndex = -1;
  return true;
}
