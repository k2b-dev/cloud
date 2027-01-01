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
  /** While islands draw: where the person stands in the areas with islands, and whether one drew since the last paint. */
  scrolled?: { areas: Map<Element, Standing>; waiting: HTMLElement[]; drew: boolean };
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
  const { scrolled } = registry();
  if (scrolled && !holdsAny(scrolled.areas) && allDrawn(scrolled.waiting)) letGo();
  for (const listener of [...(registry().listeners ?? [])]) listener();
};

/** Where the person stands in a scrolled area. */
type Standing = {
  top: number;
  left: number;
  /** An area around the islands is held until the next paint; one inside them is drawn anew with them. */
  held?: {
    area: HTMLElement;
    /** What the person sees first, and how far below the upper edge of the area it stands. */
    line: Element | undefined;
    at: number;
    /** The `overflow-anchor` of the area itself. */
    anchor: string;
    spacer: HTMLElement;
  };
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
 * Keep the line that somebody reads in its place while islands draw. The page is not whole then, and the browser may lay it
 * out at any time: a component asks for it, and WebKit does it once more in between for container queries. It would pull an
 * area back where the content is too short, and follow text that only moves for that moment. So a spacer keeps the content
 * high enough, and the browser does not follow any text. Right before the next paint, `putBack` puts the line back.
 *
 * Every question lays out the page, which takes long right after an island has drawn, and a page loads each component on its
 * own. So the first mount asks for all islands that still wait. Where nothing is scrolled, the answer holds until something
 * scrolls. Otherwise it holds until a frame without a mount. Once the last island has drawn, no frame and no listener is left.
 */
const holdLines = (): Map<Element, Standing> => {
  const shared = registry();
  if (shared.scrolled?.drew) return shared.scrolled.areas;
  // The person may have scrolled since the last paint. The page is laid out, so this costs nothing.
  if ([...(shared.scrolled?.areas ?? [])].some(([area, { top, left }]) => !standsAt(area, top, left))) letGo();
  if (!shared.scrolled) {
    const areas = new Map<Element, Standing>();
    const waiting = wrappers(document).filter((island) => !shared.mounted.has(island));
    for (const area of areasOf(waiting)) {
      const { scrollTop: top, scrollLeft: left } = area;
      const inside = waiting.some((island) => island.contains(area));
      if ((!top && !left) || inside || !(area instanceof HTMLElement)) {
        areas.set(area, { top, left });
        continue;
      }
      const line = lineIn(area);
      const at = line ? line.getBoundingClientRect().top - upperEdge(area) : 0;
      const spacer = document.createElement("div");
      // Out of the flow where it scrolls with the area, so it moves nothing.
      const placed = area === document.scrollingElement || getComputedStyle(area).position !== "static";
      spacer.style.cssText = `${placed ? "position:absolute;top:0;left:0;width:1px" : "flex:none"};height:${area.scrollHeight}px;visibility:hidden`;
      areas.set(area, { top, left, held: { area, line, at, anchor: area.style.getPropertyValue("overflow-anchor"), spacer } });
    }
    for (const { held } of areas.values()) held?.area.style.setProperty("overflow-anchor", "none", "important");
    shared.scrolled = { areas, waiting, drew: false };
    if (holdsAny(areas)) beforePaint();
    else document.addEventListener("scroll", letGo, { capture: true, once: true, passive: true });
  }
  shared.scrolled.drew = true;
  for (const { held } of shared.scrolled.areas.values()) {
    if (!held) continue;
    held.area.append(held.spacer);
    // Laid out before the first island is empty: WebKit leaves out what is new when it lays out the page in between.
    void held.area.scrollHeight;
  }
  return shared.scrolled.areas;
};
const holdsAny = (areas: Map<Element, Standing>) => [...areas.values()].some(({ held }) => held);
const allDrawn = (islands: HTMLElement[]) => islands.every((island) => registry().mounted.has(island) || !island.isConnected);
const standsAt = (area: Element, top: number, left: number) => Math.hypot(area.scrollTop - top, area.scrollLeft - left) < 1;

/** An observer reports once in the next frame after the layout, so what components draw in that frame counts too. */
const beforePaint = (): void => {
  requestAnimationFrame(() => {
    const laidOut = new ResizeObserver(() => {
      laidOut.disconnect();
      putBack();
    });
    laidOut.observe(document.documentElement);
  });
};
const putBack = (): void => {
  const { scrolled } = registry();
  if (!scrolled) return;
  // Somewhere else, a component or the person scrolled the area, and it stays there.
  const moved = [...scrolled.areas].filter(([area, { top, left }]) => !standsAt(area, top, left)).map(([area]) => area);
  for (const { held } of scrolled.areas.values()) held?.spacer.remove();
  let whole = scrolled.drew && !moved.length && !allDrawn(scrolled.waiting);
  for (const [area, now] of scrolled.areas) {
    const { held } = now;
    if (!held || moved.includes(area)) continue;
    // Read before the line: WebKit takes the page back to its end only after that, and it would count twice.
    const top = area.scrollTop;
    // Drawn anew or hidden since, it has no place.
    const line = held.line?.getBoundingClientRect();
    if (line?.height) {
      const by = line.top - upperEdge(area) - held.at;
      if (Math.abs(by) >= 1) area.scrollTop = top + by;
    } else whole = false;
    now.top = area.scrollTop;
  }
  scrolled.drew = false;
  if (whole) beforePaint();
  else letGo();
};
/** The browser follows the text again, and the next mount asks anew. */
const letGo = (): void => {
  const shared = registry();
  document.removeEventListener("scroll", letGo, true);
  for (const { held } of shared.scrolled?.areas.values() ?? []) {
    // A component that set its own value meanwhile keeps it.
    if (!held?.area.style.getPropertyPriority("overflow-anchor")) continue;
    // Asked first: the browser takes back what is too low now, and forgets the text that it followed before.
    void held.area.scrollTop;
    held.area.style.setProperty("overflow-anchor", held.anchor);
    if (!held.area.style.length) held.area.removeAttribute("style");
    void held.area.scrollTop;
  }
  shared.scrolled = undefined;
};

/** The element that a hash such as `#quiet-hours` names. */
export const hashTarget = (hash: string): HTMLElement | null => {
  let id = hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed escape stays as written, as the browser treats it.
  }
  return id ? document.getElementById(id) : null;
};
const addressed = (): HTMLElement | null => hashTarget(globalThis.location?.hash ?? "");

/** An area to scroll back once these islands have drawn. `depth`: how far above the element that the address names it stands. */
type ScrollPlace = { area: Element; top: number; left: number; focus: boolean; depth?: number; back?: boolean };
/** The areas around the focus and around the element that the address names, and those in the islands that have a scroll key. */
const scrollPlaces = (islands: Element[]): ScrollPlace[] => {
  const places = new Map<Element, ScrollPlace>();
  const active = document.activeElement;
  if (active !== document.body)
    for (let area = active?.parentElement; area; area = area.parentElement)
      places.set(area, { area, top: area.scrollTop, left: area.scrollLeft, focus: true });
  const areas = islands.length ? holdLines() : undefined;
  for (let area = addressed()?.parentElement, depth = 0; area; area = area.parentElement, depth++) {
    const place = places.get(area);
    if (place) place.depth = depth;
    // One around the islands is held, and asking would lay out the page again.
    else if (!areas || islands.some((island) => island.contains(area)))
      places.set(area, { area, top: area.scrollTop, left: area.scrollLeft, focus: false, depth });
  }
  for (const [area, { top, left }] of areas ?? [])
    if ((top || left) && islands.some((island) => island.contains(area)))
      places.set(area, { focus: false, ...places.get(area), area, top, left });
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
            const { area: before, top, left, focus, depth } = held;
            const place = server.indexOf(before);
            // The key first: the browser may draw fewer elements before the area than the server.
            const key = place < 0 ? null : before.getAttribute("data-scroll-preserve");
            // Then the new element that the address names, which stands as deep in its area as the one before.
            let named = place < 0 || depth === undefined ? null : addressed()?.parentElement;
            for (let up = depth ?? 0; named && up; up--) named = named.parentElement;
            const area = (key && element.querySelector(`[data-scroll-preserve="${CSS.escape(key)}"]`)) || named || all[place] || before;
            // Once: another instance may have scrolled the area itself since.
            if (!held.back) {
              held.back = before.isConnected;
              // The browser may draw other elements than the server.
              if (area.className === before.className && Math.hypot(area.scrollTop, area.scrollLeft) < Math.hypot(top, left))
                area.scrollTo({ top, left, behavior: "instant" });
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
