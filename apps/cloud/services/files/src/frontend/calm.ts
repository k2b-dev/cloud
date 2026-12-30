import { type Accessor, createComputed, createSignal, onCleanup, onMount } from "solid-js";
import { entriesInSight, entryOf, listColumn } from "./list-place";

/** How long something must have stood at its place, or had the focus, before a press on it counts. */
const STOOD_MS = 300;
/** A busy page hears of a press only later, sometimes after seconds, so what stood where is kept for longer than that. */
const KEPT_MS = 10_000;
/** How long after a first press its place still belongs to it: a second one there is the rest of a double click. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 8;
/** The click of a finger comes after the finger is up. After this long there is none, as when it was held for a menu. */
const CLICK_MS = 500;

/** What a press can do something to: an entry by its ID, a link by its address, anything else by its element. */
type Thing = { is: string | Element; box: { left: number; top: number; right: number; bottom: number } };
const nameOf = (control: Element) => control.getAttribute("href") ?? control;

/** What else can be pressed beside the entries, and what may lie over them. */
const CONTROLS = ':is(nav, [data-slot="head"], [data-slot="below"], [data-k2-part="Empty"], [data-k2-part="Failed"]) :is(a[href], button)';
const OVERLAYS = '[role=dialog], [role=menu], [data-k2-part="Toast"] li';

export type Calm = {
  /** A pointer is down or a menu is open. Nothing in the list may change now. */
  still: Accessor<boolean>;
  /** The same value, but a change of it waits until no pointer is down. */
  hold: <T>(value: Accessor<T>) => Accessor<T>;
  /** The page itself is about to give this entry the focus, so nobody has seen it there yet. */
  gives: (id: string) => void;
  /**
   * Remembers this moment. The answer says whether the person has done nothing since: no press, no key, no typing, no
   * scrolling. Only then may something that arrives late move the list or the focus. With `aim`, moving the mouse over
   * the list counts too, because it would pull away what somebody looks at.
   */
  since: (options?: { aim?: boolean }) => () => boolean;
};

/**
 * One rule for a mouse, a finger and a key, in the list and in the tiles: a press counts only for something that has
 * stood at this place, or had the focus, for `STOOD_MS`. Otherwise it does nothing, because the person aimed at what was
 * there before. What stayed where it was counts at once, whatever changed around it. The click, the double click and the
 * menu of a press count only for the same thing that lay under the pointer when it went down.
 */
export const createCalm = (): Calm => {
  const [pressed, setPressed] = createSignal(false);
  const [choosing, setChoosing] = createSignal(false);
  let deeds = 0;
  let aims = 0;
  /** What stood where, one layout after the other. */
  let layouts: { at: number; things: Thing[] }[] = [];
  /** What lay under the pointer when it last went down, and whether that press counts. Only the next one changes it. */
  let press: { is: Thing["is"] | null; counts: boolean } = { is: null, counts: true };
  /** The first of the presses at one place, whether it counted or not. Those after it never make its time longer. */
  let first: { is: Thing["is"] | null; at: number; x: number; y: number } | undefined;
  let focus: { is: string | null; element: Element; since: number } | undefined;
  /** The entry the page gives the focus to, until it is there: the focus may stand on another one on its way. */
  let given: string | undefined;

  const look = () => {
    const at = performance.now();
    const column = listColumn()?.getBoundingClientRect();
    const rows = entriesInSight().flatMap((row): Thing[] => {
      const [is, { left, right, top, bottom }] = [entryOf(row), row.getBoundingClientRect()];
      return is && column ? [{ is, box: { left, right, top: Math.max(top, column.top), bottom: Math.min(bottom, column.bottom) } }] : [];
    });
    // What comes later lies further up.
    const others = [CONTROLS, OVERLAYS].flatMap((parts) =>
      [...document.querySelectorAll(parts)].map((each): Thing => ({ is: nameOf(each), box: each.getBoundingClientRect() })),
    );
    // What the page opened with stood there from the beginning.
    layouts.push({ at: layouts.length ? at : 0, things: [...rows, ...others] });
    // A layout stood until the next one came.
    layouts = layouts.filter((_, index) => (layouts[index + 1]?.at ?? at) > at - KEPT_MS);
  };
  /** What a press on this element is for; `null` where a press has no wrong target. */
  const thingOf = (target: EventTarget | null) => {
    if (!(target instanceof Element) || target.closest("[role=menu]")) return null;
    const overlay = target.closest(OVERLAYS);
    // A field in a dialog takes every press: a double click selects a word there.
    if (overlay) return target.closest("a[href], button") && overlay;
    const control = target.closest(CONTROLS);
    return entryOf(target) ?? (control && nameOf(control));
  };
  const stood = (is: Thing["is"], { clientX: x, clientY: y, timeStamp }: PointerEvent) =>
    // After an even longer wait nobody knows what the person saw, and the press does nothing.
    layouts[0]!.at <= timeStamp - STOOD_MS &&
    layouts.every(({ things }, index) => {
      if ((layouts[index + 1]?.at ?? Number.POSITIVE_INFINITY) <= timeStamp - STOOD_MS) return true;
      return things.findLast(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)?.is === is;
    });
  const scrolled = () => {
    for (let element: Element | null = listColumn(); element; element = element.parentElement)
      if (element.scrollTop) return element.scrollTop;
    return 0;
  };
  const standing = () => {
    const [row, offset] = [entriesInSight()[0], scrolled()];
    return { offset, id: row ? entryOf(row) : null, top: row?.getBoundingClientRect().top ?? 0 };
  };

  onMount(() => {
    const drop = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    let release: ReturnType<typeof setTimeout> | undefined;
    const letGo = (wait = 0) => {
      clearTimeout(release);
      release = setTimeout(() => setPressed(false), wait);
    };
    const down = (event: PointerEvent) => {
      deeds++;
      given = undefined;
      clearTimeout(release);
      setPressed(true);
      look();
      const is = thingOf(event.target);
      const { timeStamp: at, clientX: x, clientY: y } = event;
      const again = first && at - first.at < DOUBLE_CLICK_MS && Math.hypot(x - first.x, y - first.y) <= DOUBLE_CLICK_PX;
      // The second press of a double click does nothing more. Only the same button may be pressed again.
      const twice = again && !(is === first?.is && event.target instanceof Element && event.target.closest("button"));
      press = { is, counts: is === null || (!twice && stood(is, event)) };
      if (!again) first = { is, at, x, y };
      if (!press.counts) drop(event);
    };
    // Until the click has come the list stays as it is, so that the click still finds what was pressed.
    const up = (event: PointerEvent) => letGo(event.pointerType === "mouse" ? 0 : CLICK_MS);
    const click = (event: MouseEvent) => {
      // A key or a screen reader makes a click or opens a menu too, without a press.
      if (event.type === "click" ? event.detail === 0 : event.type === "contextmenu" && !pressed()) return;
      if (event.type === "click") letGo();
      if (!press.counts || thingOf(event.target) !== press.is) drop(event);
    };
    const key = (event: KeyboardEvent) => {
      deeds++;
      const presses = ["Enter", " ", "F2", "ContextMenu", "F10"].includes(event.key);
      // Any other key may move the focus, and then the person has set it.
      if (!presses) given = undefined;
      if (!presses || !focus?.is || event.target !== focus.element) return;
      // A key that is held down presses again and again: on an entry one press is one deed.
      if (event.repeat || event.timeStamp - focus.since < STOOD_MS) drop(event);
    };
    const focused = ({ target }: FocusEvent) => {
      const is = target instanceof Element ? entryOf(target) : null;
      // The focus moved by itself where the page gave it, or where the entry that had it went away.
      const itself = is !== null && (is === given || (focus !== undefined && !focus.element.isConnected));
      if (is === given) given = undefined;
      if (!(target instanceof Element)) return menu();
      if (is !== null && focus?.is === is) focus.element = target;
      else {
        const now = { is, element: target, since: itself ? Number.POSITIVE_INFINITY : 0 };
        focus = now;
        // Like a place, it counts from the frame that shows it: a busy page draws it only later.
        if (itself)
          requestAnimationFrame(() => {
            now.since = performance.now();
          });
      }
      menu();
    };
    // An open menu holds the focus. Read once the focus has arrived, because it stands nowhere on its way.
    const menu = () => void setTimeout(() => setChoosing(!!document.activeElement?.closest("[role=menu]")));
    const deed = () => void deeds++;
    const aim = (event: PointerEvent) => {
      if (event.pointerType !== "touch" && event.target instanceof Element && listColumn()?.contains(event.target)) aims++;
    };
    let frame = 0;
    const later = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        look();
      });
    };
    const changes = new MutationObserver(later);
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
    look();
    const ends = new AbortController();
    const on = <Name extends keyof WindowEventMap>(names: Name[], listener: (event: WindowEventMap[Name]) => void, passive = false) => {
      // On the window, before anything on the page answers.
      for (const name of names) window.addEventListener(name, listener, { capture: true, passive, signal: ends.signal });
    };
    on(["pointerdown"], down);
    on(["pointerup"], up);
    // A finger that scrolls ends so, and a drag that leaves the window: no click comes.
    on(["pointercancel", "blur"], (event) => (event.type !== "blur" || event.target === window) && letGo());
    on(["mousedown", "click", "auxclick", "dblclick", "contextmenu"], click);
    on(["keydown"], key);
    on(["input"], deed);
    on(["wheel", "touchmove"], deed, true);
    on(["pointermove"], aim, true);
    on(["scroll", "resize", "animationend", "transitionend"], later, true);
    on(["focusin"], focused);
    // A focus that goes with its menu tells nobody, so what closes a menu looks too.
    on(["focusout", "click", "keyup"], menu);
    onCleanup(() => {
      ends.abort();
      clearTimeout(release);
      changes.disconnect();
      cancelAnimationFrame(frame);
    });
  });
  return {
    still: () => pressed() || choosing(),
    hold<T>(value: Accessor<T>) {
      const [held, setHeld] = createSignal(value());
      createComputed(() => {
        const next = value();
        if (!pressed()) setHeld(() => next);
      });
      return held;
    },
    gives(id) {
      given = id;
    },
    since({ aim = false } = {}) {
      const [done, aimed, place] = [deeds, aims, aim ? standing() : null];
      return () => {
        if (deeds !== done || !place) return deeds === done;
        const now = standing();
        // The list scrolls by itself to hold its entries where they are when one comes above them.
        const held = now.id === place.id && Math.abs(now.top - place.top) < 1;
        return aims === aimed && (now.offset === place.offset || held);
      };
    },
  };
};
