import { onCleanup } from "solid-js";

/** A press counts only for something that stood under the pointer for this long, so it cannot be meant for what was there. */
export const AIM_MS = 300;

type Rect = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
/** One thing a person can aim at. `area` names the part it scrolls with. */
export type Target = Rect & { key: string; area?: string };
/** A part that scrolls: where it stands, and how far the person scrolled it. */
export type Area = Rect & Point;
/** Everything a person could aim at from `at` on; what comes later in the list lies on top. */
export type Layout = { at: number; targets: readonly Target[]; areas: ReadonlyMap<string, Area> };

const inside = ({ x, y }: Point, rect: Rect) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

/**
 * Remembers what stood where during the last moment. It knows no part of the window by name: whatever came, went or
 * moved, a press is meant for what it hits only if nothing else could be aimed at in this place shortly before.
 */
export const createAim = (now: () => number) => {
  let seen: Layout[] = [];
  return {
    see(layout: Omit<Layout, "at">) {
      const at = now();
      seen.push({ ...layout, at });
      // One layout from before the moment stays, because it was still there when the moment began.
      const first = seen.findLastIndex((entry) => entry.at <= at - AIM_MS);
      if (first > 0) seen = seen.slice(first);
    },
    /** An area jumped by itself, so what stood in it before is somewhere else on the screen. */
    jumped(area: string, by: Point) {
      seen = seen.map((layout) => {
        const before = layout.areas.get(area);
        if (!before) return layout;
        return { ...layout, areas: new Map([...layout.areas, [area, { ...before, x: before.x + by.x, y: before.y + by.y }]]) };
      });
    },
    /** Whether `key` is what a person at this point can mean. Their own scrolling moves the point along. */
    means(key: string, point: Point): boolean {
      const since = now() - AIM_MS;
      const today = seen.at(-1)?.areas;
      return seen.every((layout, index) => {
        if ((seen[index + 1]?.at ?? Number.POSITIVE_INFINITY) <= since) return true;
        const hit = layout.targets.findLast((target) => {
          const before = target.area === undefined ? undefined : layout.areas.get(target.area);
          if (!before) return inside(point, target);
          const later = (target.area === undefined ? undefined : today?.get(target.area)) ?? before;
          return inside(point, before) && inside({ x: point.x + later.x - before.x, y: point.y + later.y - before.y }, target);
        });
        // Nothing was here before: something new may be meant, but not what came here from another place.
        return hit ? hit.key === key : !layout.targets.some((target) => target.key === key);
      });
    },
  };
};

const TARGETS = "[data-aim], button:not([data-aim] button), [data-floats]";
const AREAS = "[data-scrolls]";

/**
 * Watches the window for presses on something that was not there when the person aimed, and drops them before any part
 * of the window hears of them. `covered` says that something else lies over the whole window. Keys always count.
 */
export const guardAim = (root: HTMLElement, covered: () => boolean) => {
  const aim = createAim(() => performance.now());
  const names = new WeakMap<Element, string>();
  let count = 0;
  const nameOf = (element: Element) => {
    const known = names.get(element) ?? `element ${count++}`;
    names.set(element, known);
    return known;
  };
  const keyOf = (element: Element) => element.getAttribute("data-aim") ?? nameOf(element);
  const scrolled = new Map<string, Point>();
  /** `content` says that what is drawn changed, so an area that stands elsewhere jumped; before a press the person scrolled it. */
  const look = (content = true) => {
    if (covered()) {
      const all = Number.POSITIVE_INFINITY;
      aim.see({ areas: new Map(), targets: [{ key: "cover", left: -all, top: -all, right: all, bottom: all }] });
      return;
    }
    const areas = new Map<string, Area>();
    for (const element of root.querySelectorAll(AREAS)) {
      const name = nameOf(element);
      const { left, top, right, bottom } = element.getBoundingClientRect();
      const [x, y] = [element.scrollLeft, element.scrollTop];
      const before = scrolled.get(name);
      if (content && before && (before.x !== x || before.y !== y)) aim.jumped(name, { x: x - before.x, y: y - before.y });
      scrolled.set(name, { x, y });
      areas.set(name, { left, top, right, bottom, x, y });
    }
    const targets = [...root.querySelectorAll(TARGETS)].flatMap((element): Target[] => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      if (right <= left) return [];
      const area = element.closest(AREAS);
      return [{ key: keyOf(element), left, top, right, bottom, area: area ? nameOf(area) : undefined }];
    });
    aim.see({ areas, targets });
  };
  const changes = new MutationObserver(() => look());
  changes.observe(root, { childList: true, characterData: true, subtree: true });
  const sizes = new ResizeObserver(() => look());
  sizes.observe(root);
  onCleanup(() => {
    changes.disconnect();
    sizes.disconnect();
  });
  root.addEventListener(
    "scroll",
    ({ target }) => {
      if (target instanceof Element && target.matches(AREAS)) scrolled.set(nameOf(target), { x: target.scrollLeft, y: target.scrollTop });
    },
    true,
  );

  let pressed: { key: string; meant: boolean } | undefined;
  let clicked: string | undefined;
  const hitOf = ({ target }: Event) => {
    const hit = target instanceof Element ? target.closest("[data-aim], button") : null;
    // A dialog over the window, such as the large view, looks after its own presses.
    if (!hit || hit.closest("dialog") !== root.closest("dialog")) return undefined;
    return keyOf(hit.closest("[data-aim]") ?? hit);
  };
  root.addEventListener(
    "pointerdown",
    (event) => {
      const key = hitOf(event);
      look(false);
      pressed = key === undefined ? undefined : { key, meant: aim.means(key, { x: event.clientX, y: event.clientY }) };
    },
    true,
  );
  root.addEventListener(
    "click",
    (event) => {
      const key = hitOf(event);
      if (key === undefined || event.detail === 0) return;
      // Both clicks of a double click have to hit the same thing.
      const twice = event.detail < 2 || clicked === key;
      clicked = key;
      if (twice && pressed?.key === key && pressed.meant) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  return () => look();
};
