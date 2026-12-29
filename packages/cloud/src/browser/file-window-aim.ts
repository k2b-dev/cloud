import { onCleanup } from "solid-js";

/** How long something has to stand under the pointer before a press on it counts. */
export const AIM_MS = 300;
/** A busy page hears of a press only later. What was drawn is kept long enough to know what stood there when it began. */
const KEPT_MS = 1_000;

type Rect = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
/** One thing a person can press. */
export type Target = Rect & { key: string };

const inside = ({ x, y }: Point, rect: Rect) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

/**
 * Remembers what stood where during the last moment. A press counts only for something that stood under the pointer, at
 * this place, for `AIM_MS` before the press began. What was there before makes no difference: nothing, a placeholder,
 * something else, the same thing at another place, or no window at all.
 */
export const createAim = (now: () => number) => {
  let seen: { at: number; targets: readonly Target[] }[] = [];
  return {
    /** Everything that can be pressed from now on; what comes later in the list lies on top. */
    see(targets: readonly Target[]) {
      const at = now();
      seen.push({ at, targets });
      // One layout from before that time stays, because it was still there when the time began.
      const first = seen.findLastIndex((layout) => layout.at <= at - KEPT_MS);
      if (first > 0) seen = seen.slice(first);
    },
    /** Whether a press on `key` at this point, which the person began at `began`, counts. */
    means(key: string, point: Point, began: number): boolean {
      const since = began - AIM_MS;
      if (!seen[0] || seen[0].at > since) return false;
      return seen.every((layout, index) => {
        const gone = (seen[index + 1]?.at ?? Number.POSITIVE_INFINITY) <= since;
        return gone || layout.targets.findLast((target) => inside(point, target))?.key === key;
      });
    },
  };
};

const TARGETS = "[data-aim], button:not([data-aim] button), [data-floats]";
/** A press on this only opens a dialog of the device. It hands over and changes nothing, and dropping it looks broken. */
const FREE = "[data-opens-device]";
/** A part that scrolls hides what it scrolled out. */
const SCROLLS = "[data-scrolls]";

/**
 * Watches the window for presses on something that did not stand there when the person aimed, and drops them before any
 * part of the window hears of them. `covered` says that something else lies over the whole window.
 *
 * A click without a pointer counts at once: the browser gives it a `detail` of 0. It comes from a key on a button that
 * has the focus, or from a screen reader. A mouse or a finger always counts its clicks from 1, so none of its presses,
 * also no second one, gets past the rule this way.
 *
 * A press on a button that opens a dialog of the device counts at once too. The button says so itself.
 */
export const guardAim = (root: HTMLElement, covered: () => boolean) => {
  const aim = createAim(() => performance.now());
  const names = new WeakMap<Element, string>();
  let count = 0;
  const keyOf = (element: Element) => {
    const known = element.getAttribute("data-aim") ?? names.get(element) ?? `element ${count++}`;
    names.set(element, known);
    return known;
  };
  const look = () => {
    if (covered()) return aim.see([]);
    aim.see(
      [...root.querySelectorAll(TARGETS)].flatMap((element): Target[] => {
        const { left, top, right, bottom } = element.getBoundingClientRect();
        const view = element.closest(SCROLLS)?.getBoundingClientRect() ?? { left, top, right, bottom };
        const seen = {
          left: Math.max(left, view.left),
          top: Math.max(top, view.top),
          right: Math.min(right, view.right),
          bottom: Math.min(bottom, view.bottom),
        };
        return seen.left < seen.right && seen.top < seen.bottom ? [{ key: keyOf(element), ...seen }] : [];
      }),
    );
  };
  // Whatever moves something: what is drawn, the size of the window, scrolling, and the end of an animation.
  const changes = new MutationObserver(look);
  changes.observe(root, { childList: true, characterData: true, subtree: true });
  const sizes = new ResizeObserver(look);
  sizes.observe(root);
  let frame = 0;
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(look);
  };
  const moving = ["scroll", "animationend", "transitionend"] as const;
  for (const name of moving) document.addEventListener(name, later, true);
  onCleanup(() => {
    changes.disconnect();
    sizes.disconnect();
    cancelAnimationFrame(frame);
    for (const name of moving) document.removeEventListener(name, later, true);
  });

  let pressed: { key: string; counts: boolean } | undefined;
  let clicked: string | undefined;
  const elementOf = ({ target }: Event) => (target instanceof Element ? target.closest("[data-aim], button") : null);
  const hitOf = (event: Event) => {
    const hit = elementOf(event);
    // A dialog over the window, such as the large view, looks after its own presses.
    if (!hit || hit.closest("dialog") !== root.closest("dialog")) return undefined;
    return keyOf(hit.closest("[data-aim]") ?? hit);
  };
  root.addEventListener(
    "pointerdown",
    (event) => {
      const key = hitOf(event);
      look();
      const free = elementOf(event)?.matches(FREE) === true;
      const counts = (key: string) => free || aim.means(key, { x: event.clientX, y: event.clientY }, event.timeStamp);
      pressed = key === undefined ? undefined : { key, counts: counts(key) };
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
      if (twice && pressed?.key === key && pressed.counts) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  return look;
};
