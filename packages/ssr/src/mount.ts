import { fromJSON } from "seroval";
import { batch, type Component, createEffect, getOwner, type Owner } from "solid-js";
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
  /** Where the person stands in the areas with islands, and how high the server drew each island; see `standing`. */
  scrolled?: { areas: WeakMap<Element, Standing | undefined>; heights: WeakMap<Element, number> };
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
 * The first props comment before the first element: whitespace or another comment in front of it (hand-written or
 * reformatted markup) does not hide it. By node type: a minimal DOM may define no Comment global.
 */
const propsComment = (element: HTMLElement): ChildNode | undefined => {
  for (let node = element.firstChild; node && node.nodeType !== node.ELEMENT_NODE; node = node.nextSibling)
    if (node.nodeType === node.COMMENT_NODE && node.nodeValue?.startsWith(PROPS_COMMENT)) return node;
};

/**
 * The wrapper's serialized props. The server writes them as the comment `<!--ssr-props:{…}-->`, the wrapper's first
 * child; it leaves the markup before each render, and the text last read stays readable for Try again and a mount
 * after disposal.
 */
const propsText = (element: HTMLElement): string | undefined => {
  const islands = registry();
  islands.props ??= new WeakMap();
  const text = serverProps(element);
  if (text !== undefined) {
    islands.props.set(element, text);
    propsComment(element)?.remove();
  }
  return islands.props.get(element);
};

/** Internal navigation API: the props an island mounted with, as serialized text. */
export const mountedProps = (element: HTMLElement): string | undefined => registry().props?.get(element);

/** Internal navigation API: the props of server markup that has not mounted, without taking its comment. */
export const serverProps = (element: HTMLElement): string | undefined => propsComment(element)?.nodeValue?.slice(PROPS_COMMENT.length);

const MISSING_PROPS =
  "[@k2b/ssr] Island props comment missing (<!--ssr-props:…-->): does a proxy or optimizer strip HTML comments from the page?";

const notifyMount = () => {
  for (const listener of [...(registry().listeners ?? [])]) listener();
};

/** Where the person stands in a scrolled area. */
type Standing = {
  top: number;
  left: number;
  /** What they see first, which browsers hold on to when something above it changes its height. */
  line: Element | undefined;
  /** How far below the upper edge of the area that line stands. */
  at: number;
  /** How much shorter the content can get before the browser pulls the area back. */
  room: number;
};
const upperEdge = (area: Element) => (area === document.scrollingElement ? 0 : area.getBoundingClientRect().top + area.clientTop);
const lineIn = (area: Element): Element | undefined => {
  const top = upperEdge(area);
  const bottom = top + area.clientHeight;
  const look = (parent: Element): Element | undefined => {
    for (const child of parent.children) {
      const box = child.getBoundingClientRect();
      if (box.height ? box.bottom <= top + 1 || box.top >= bottom : getComputedStyle(child).display !== "contents") continue;
      if (box.height && /fixed|sticky/.test(getComputedStyle(child).position)) continue;
      const line = look(child) ?? (box.height ? child : undefined);
      if (line) return line;
    }
  };
  return look(area);
};

/** The areas in which these islands stand, up to the page, and those in them that have a scroll key. */
const areasOf = (islands: Element[]): Set<Element> => {
  const areas = new Set<Element>();
  for (const island of islands) {
    for (const area of island.querySelectorAll("[data-scroll-preserve]")) areas.add(area);
    for (let area = island.parentElement; area && !areas.has(area); area = area.parentElement) areas.add(area);
  }
  return areas;
};

/**
 * Where the person stands in an area, or nothing if it is not scrolled. Every question lays out the page, and a page loads
 * each component on its own. So the first question asks for all islands at once, and a scroll forgets the answer.
 */
const standing = (area: Element): Standing | undefined => {
  const islands = registry();
  if (!islands.scrolled) {
    const areas = new WeakMap<Element, Standing | undefined>();
    const heights = new WeakMap<Element, number>();
    islands.scrolled = { areas, heights };
    const forget = ({ target }: Event) => {
      const moved = target === document ? document.scrollingElement : target;
      if (moved instanceof Element) areas.delete(moved);
    };
    document.addEventListener("scroll", forget, { capture: true, passive: true });
    const all = wrappers(document);
    // One for all: the browser keeps every range up to date with each change of the page.
    const markup = document.createRange();
    for (const island of all) {
      markup.selectNodeContents(island);
      heights.set(island, markup.getBoundingClientRect().height);
    }
    for (const other of areasOf(all)) standing(other);
  }
  const { areas } = islands.scrolled;
  if (!areas.has(area) || areas.get(area)?.line?.isConnected === false) {
    const { scrollTop: top, scrollLeft: left } = area;
    const line = top || left ? (area.closest("solid-island,solid-client") ? area : lineIn(area)) : undefined;
    const at = line ? line.getBoundingClientRect().top - upperEdge(area) : 0;
    areas.set(area, top || left ? { top, left, line, at, room: area.scrollHeight - area.clientHeight - top } : undefined);
  }
  return areas.get(area);
};

type ScrollPlace = {
  area: Element;
  top: number;
  left: number;
  focus: boolean;
  drawn?: boolean;
  line?: Element;
  at?: number;
  back?: boolean;
};
/**
 * How far the person has scrolled: every area around the focus, up to the page, and the areas around and in these islands
 * that the browser cannot keep in place itself. Either the islands draw the first visible line anew (`drawn`), and WebKit
 * then holds on to something else; an area inside an island is drawn anew too. Or the `line` stays, but without the islands
 * the content is so short that the browser pulls the area back when a component makes it lay out the page. In all other
 * cases the browser holds the line itself, also when an island above it changes its height.
 */
const scrollPlaces = (islands: Element[]): ScrollPlace[] => {
  const places = new Map<Element, ScrollPlace>();
  const active = document.activeElement;
  if (active !== document.body)
    for (let area = active?.parentElement; area; area = area.parentElement)
      places.set(area, { area, top: area.scrollTop, left: area.scrollLeft, focus: true });
  const risk = (area: Element) => {
    const now = standing(area);
    if (!now) return;
    const drawn = islands.some((island) => island.contains(now.line ?? null));
    const heights = registry().scrolled?.heights;
    const height = islands.reduce((sum, island) => sum + (heights?.get(island) ?? Number.POSITIVE_INFINITY), 0);
    return drawn || (now.line && height > now.room) ? { ...now, drawn } : undefined;
  };
  for (const area of areasOf(islands)) {
    if (!risk(area)) continue;
    // Asked again: an island that mounted before may have scrolled the area in the same frame.
    registry().scrolled?.areas.delete(area);
    const now = risk(area);
    if (now) places.set(area, { ...now, area, focus: places.has(area) });
  }
  return [...places.values()];
};

const mountElement = <Props extends object>(
  element: HTMLElement,
  Component: Component<Props>,
  Fallback?: Component<IslandErrorProps>,
  ready?: (() => void)[],
  scrolled = () => scrollPlaces([element]),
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
  const start = (after?: (() => void)[], places = scrolled()): void => {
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
      const server = [...all];
      const focused = active ? server.indexOf(active) : -1;
      let kept: ((target: Element | null) => boolean)[] = [];
      const typed = captureTypedFields(element);
      element.innerHTML = "";
      const dispose = render(() => {
        const owner = getOwner();
        if (owner) {
          const islands = registry();
          islands.roots ??= new WeakMap();
          islands.roots.set(owner, element);
        }
        // The first effect: the markup is there, and what the component scrolls itself comes after it and stays.
        createEffect(() => {
          kept = [];
          for (const held of places) {
            const { area: before, top, left, focus, drawn, line, at = 0 } = held;
            const place = server.indexOf(before);
            // The key first: the browser may draw fewer elements before the area than the server.
            const key = place < 0 ? null : before.getAttribute("data-scroll-preserve");
            const area = (key && element.querySelector(`[data-scroll-preserve="${CSS.escape(key)}"]`)) || all[place] || before;
            // Once: another instance may have scrolled the area itself since.
            if (!held.back) {
              held.back = before.isConnected;
              const off = Math.hypot(area.scrollTop - top, area.scrollLeft - left) >= 1;
              if (!drawn && line) {
                // The line, not the place: an island above it may be higher or lower now.
                if (off) area.scrollTop += line.getBoundingClientRect().top - upperEdge(area) - at;
              } else if (drawn ? off : Math.hypot(area.scrollTop, area.scrollLeft) < Math.hypot(top, left)) {
                // The browser may draw other elements than the server.
                if (area.className === before.className) area.scrollTo({ top, left, behavior: "instant" });
              }
            }
            if (!focus) continue;
            const holds = (found: Element | undefined, target: Element | null) =>
              found?.contains(target) && Math.hypot(found.scrollTop - top, found.scrollLeft - left) < 2;
            // Looked for again: an effect of the component may have drawn this part of its markup after this one.
            kept.push((target) => Boolean(holds(area, target) || holds(all[place], target)));
          }
        });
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
      if (focused >= 0 || typed.length) {
        restore = () => {
          if (mounted.get(element) !== dispose) return;
          // Take the nodes before any event, since the collection is live.
          const node = all[focused];
          const typedFocus = restoreTypedFields(element, typed);
          const inPlace = kept.every((holds) => holds(typedFocus?.field ?? node ?? null));
          if (typedFocus) focusTypedField(typedFocus, inPlace);
          else if (node instanceof HTMLElement) restoreFocus(node, restoreHeading(active, node) || inPlace);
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
  start(ready);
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
  // A swap or a refresh says itself where the page then stands, so its islands keep only the places around the focus.
  registry().components.set(selector, (element) => mountElement(element, Component, Fallback, undefined, () => scrollPlaces([])));
  const elements = document.querySelectorAll<HTMLElement>(selector);
  if (elements.length < 2) return elements.forEach((element) => mountElement(element, Component, Fallback));
  // Repeated instances can each add styles. Install them all before the first onMount reads layout.
  // Restore early input and notify scroll restoration only after those effects have run.
  const ready: (() => void)[] = [];
  // Before the first of them draws, since each one may move the page.
  const places = scrollPlaces([...elements]);
  batch(() => elements.forEach((element) => mountElement(element, Component, Fallback, ready, () => places)));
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
