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
  /** The islands that still wait on a page on which nothing is scrolled. */
  unscrolled?: HTMLElement[];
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
  const { unscrolled, mounted } = registry();
  if (unscrolled?.every((island) => mounted.has(island) || !island.isConnected)) askAgain();
  for (const listener of [...(registry().listeners ?? [])]) listener();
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
const isScrolled = (area: Element) => area.scrollTop !== 0 || area.scrollLeft !== 0;

/**
 * Whether an area around or in the islands that still wait is scrolled. To ask lays out the page, which takes long right after
 * an island has drawn. So "no" holds until something scrolls or the last of them has drawn.
 */
const anyScrolled = (): boolean => {
  const shared = registry();
  if (shared.unscrolled) return false;
  const waiting = wrappers(document).filter((island) => !shared.mounted.has(island));
  if ([...areasOf(waiting)].some(isScrolled)) return true;
  shared.unscrolled = waiting;
  document.addEventListener("scroll", askAgain, { capture: true, once: true, passive: true });
  return false;
};
const askAgain = (): void => {
  document.removeEventListener("scroll", askAgain, true);
  registry().unscrolled = undefined;
};

/**
 * Keep the line that somebody reads in its place while these islands draw. The page is not whole then, and the browser may
 * lay it out at any time: a component asks for it, and WebKit does it once more in between for container queries. It would
 * pull an area back where the content is too short, and follow text that only moves for that moment. So a spacer keeps the
 * content high enough, and the browser does not follow any text, until the returned step has put the line back.
 *
 * All of it is one task, and nobody can scroll in between. So if an area stands somewhere else at the end, a component has
 * scrolled it, and it stays there.
 */
const holdLines = (islands: Element[]): (() => void) => {
  const held = [...areasOf(islands)].flatMap((area) => {
    if (!(area instanceof HTMLElement) || !isScrolled(area) || islands.some((island) => island.contains(area))) return [];
    const { scrollTop: top, scrollLeft: left, style } = area;
    // What the person sees first, and how far below the upper edge of the area it stands.
    const line = lineIn(area);
    const at = line ? line.getBoundingClientRect().top - upperEdge(area) : 0;
    const spacer = document.createElement("div");
    // Out of the flow where it scrolls with the area, so it moves nothing.
    const placed = area === document.scrollingElement || getComputedStyle(area).position !== "static";
    spacer.style.cssText = `${placed ? "position:absolute;top:0;left:0;width:1px" : "flex:none"};height:${area.scrollHeight}px;visibility:hidden`;
    return [{ area, top, left, line, at, spacer, anchor: style.getPropertyValue("overflow-anchor") }];
  });
  for (const { area, spacer } of held) {
    area.style.setProperty("overflow-anchor", "none", "important");
    area.append(spacer);
  }
  // Laid out before the first island is empty: WebKit leaves out what is new when it lays out the page in between.
  for (const { area } of held) void area.scrollHeight;
  return () => {
    const stays = held.map(({ area, top, left }) => Math.hypot(area.scrollTop - top, area.scrollLeft - left) < 1);
    for (const { spacer } of held) spacer.remove();
    held.forEach(({ area, line, at, anchor }, index) => {
      // Read before the line: WebKit takes the page back to its end only after that, and it would count twice.
      const top = area.scrollTop;
      // Drawn anew or hidden since, it has no place.
      const box = line?.getBoundingClientRect();
      const by = stays[index] && box?.height ? box.top - upperEdge(area) - at : 0;
      if (Math.abs(by) >= 1) area.scrollTop = top + by;
      // A component that set its own value meanwhile keeps it.
      if (!area.style.getPropertyPriority("overflow-anchor")) return;
      // Asked first: the browser takes back what is too low now, and forgets the text that it followed before.
      void area.scrollTop;
      area.style.setProperty("overflow-anchor", anchor);
      if (!area.style.length) area.removeAttribute("style");
      void area.scrollTop;
    });
  };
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
  const add = (area: Element, more: Partial<ScrollPlace>) =>
    places.set(area, { focus: false, top: area.scrollTop, left: area.scrollLeft, ...places.get(area), ...more, area });
  const active = document.activeElement;
  if (active !== document.body) for (let area = active?.parentElement; area; area = area.parentElement) add(area, { focus: true });
  const inside = (area: Element) => islands.some((island) => island.contains(area));
  for (let area = addressed()?.parentElement, depth = 0; area; area = area.parentElement, depth++)
    // One around the islands is held, and asking would lay out the page again.
    if (places.has(area) || !islands.length || inside(area)) add(area, { depth });
  if (islands.length && anyScrolled()) for (const area of areasOf(islands)) if (inside(area)) add(area, {});
  return [...places.values()];
};
type Kept = { places: ScrollPlace[]; putBack?: () => void };
/** Where the person stands before these islands draw, and the step that puts their lines back right after. */
const keepPlaces = (islands: Element[]): Kept => ({
  places: scrollPlaces(islands),
  putBack: anyScrolled() ? holdLines(islands) : undefined,
});

const mountElement = <Props extends object>(
  element: HTMLElement,
  Component: Component<Props>,
  Fallback?: Component<IslandErrorProps>,
  ready?: (() => void)[],
  keep = () => keepPlaces([element]),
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
  const start = (after?: (() => void)[], { places, putBack } = keep()): void => {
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
      putBack?.();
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
  registry().components.set(selector, (element) =>
    mountElement(element, Component, Fallback, undefined, () => ({ places: scrollPlaces([]) })),
  );
  const elements = document.querySelectorAll<HTMLElement>(selector);
  if (elements.length < 2) return elements.forEach((element) => mountElement(element, Component, Fallback));
  // Repeated instances can each add styles. Install them all before the first onMount reads layout.
  // Restore early input and notify scroll restoration only after those effects have run.
  const ready: (() => void)[] = [];
  // Before the first of them draws, since each one may move the page.
  const { places, putBack } = keepPlaces([...elements]);
  try {
    batch(() => elements.forEach((element) => mountElement(element, Component, Fallback, ready, () => ({ places }))));
    for (const finish of ready) finish();
  } finally {
    // Also when an effect outside of the islands throws: nothing of the hold may stay on the page.
    putBack?.();
  }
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
