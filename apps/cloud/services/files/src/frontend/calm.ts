import { type Accessor, createSignal, onCleanup, onMount } from "solid-js";
import { entryOf, listColumn } from "./list-place";

/** How long new rows must have been on the screen before a press on them counts. */
const STOOD_MS = 300;
/** So long after they are drawn, their picture is on the screen. With a browser slowed six times it took up to 23 ms. */
const PICTURE_MS = 50;
/** The second press of a double click belongs to the first one, so what came between them does not count for it. */
const DOUBLE_CLICK_MS = 500;
const DOUBLE_CLICK_PX = 8;
/** The click of a finger comes after the finger is up. After this long there is none, as when it was held for a menu. */
const CLICK_MS = 500;
/** With these keys a person scrolls the list. */
const SCROLL_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "];

/** What moves its entries by itself: the list of a folder, and the storages in the sidebar. */
type Area = "list" | "nav";
const areaOf = (target: EventTarget | null): Area | null => {
  if (!(target instanceof Element) || target.closest("[role=menu]")) return null;
  if (listColumn()?.contains(target)) return "list";
  return target.closest("nav") && "nav";
};
/** The entry or the storage that a press is for; `null` where a press has no wrong target. */
const thingOf = (target: EventTarget | null) => {
  if (!(target instanceof Element) || !areaOf(target)) return null;
  return entryOf(target) ?? target.closest("a[href]")?.getAttribute("href") ?? null;
};

export type Calm = {
  /** A pointer is down or a menu is open. Nothing in the list or the sidebar may change now. */
  still: Accessor<boolean>;
  /** The page moves these entries now, or gives one of them the focus. A press there counts again once they have been seen. */
  changed: (area: Area) => void;
  /**
   * Remembers this moment. The answer says whether the person has done nothing since: no press, no key, no typing, no
   * scrolling. Only then may something that arrives late move the list or the focus. With `aim`, moving the mouse over
   * the list and scrolling in any other way count too, because it would pull away what somebody looks at.
   */
  since: (options?: { aim?: boolean }) => () => boolean;
};

/**
 * One rule for a mouse, a finger and a key, in the list and in the tiles: after the entries have changed, a press on
 * them does nothing until they have been on the screen for `STOOD_MS`, because the person aimed at what was there
 * before. And a click counts only for the entry that lay under the pointer when it went down.
 */
export const createCalm = (): Calm => {
  const [pressed, setPressed] = createSignal(false);
  const [choosing, setChoosing] = createSignal(false);
  let deeds = 0;
  let aims = 0;
  /** Since when the entries of each area have been on the screen. */
  const seen = { list: 0, nav: 0 };
  const frames = { list: 0, nav: 0 };
  /** The person has scrolled the list since it changed. Until then it scrolls by itself, on its way to an earlier place. */
  let scrolls = false;
  const changed = (area: Area) => {
    if (area === "list") scrolls = false;
    cancelAnimationFrame(frames[area]);
    seen[area] = Number.POSITIVE_INFINITY;
    // The next frame draws them, which may take long. The one after it begins once they are drawn.
    frames[area] = requestAnimationFrame(() => {
      frames[area] = requestAnimationFrame(() => {
        seen[area] = performance.now() + PICTURE_MS;
      });
    });
  };

  onMount(() => {
    /** What lay under the pointer when it last went down, and whether that press counts. */
    let press: { on: string | null; counts: boolean } = { on: null, counts: true };
    /** Its `mousedown` is still to come. */
    let told = false;
    /** The first press of what may be a double click. */
    let first: MouseEvent | undefined;
    let release: ReturnType<typeof setTimeout> | undefined;
    const letGo = (wait = 0) => {
      clearTimeout(release);
      release = setTimeout(() => setPressed(false), wait);
    };
    const drop = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    let top = listColumn()?.scrollTop;
    // The place that Back or a reload leads to may be there only once the rest of the folder has come.
    const scrolled = () => {
      const now = listColumn()?.scrollTop;
      if (now === top) return;
      top = now;
      if (!scrolls) changed("list");
    };
    const down = (event: MouseEvent) => {
      deeds++;
      // The browser tells of a scroll only with the next frame, and a press can come before it.
      scrolled();
      // Beside the entries lies the scroll bar.
      if (event.target === listColumn()) scrolls = true;
      clearTimeout(release);
      setPressed(true);
      const second =
        first !== undefined &&
        event.timeStamp - first.timeStamp < DOUBLE_CLICK_MS &&
        Math.hypot(event.clientX - first.clientX, event.clientY - first.clientY) < DOUBLE_CLICK_PX;
      if (!second) first = event;
      const area = areaOf(event.target);
      // The time of the press itself: a busy page hears of it only later.
      press = { on: thingOf(event.target), counts: !area || first!.timeStamp - seen[area] >= STOOD_MS };
      if (!press.counts) drop(event);
    };
    /** After a drag, Safari tells of the next press only with `mousedown`. A second button is no press of its own. */
    const mouse = (event: MouseEvent) => {
      if (!told && !(event.buttons & (event.buttons - 1))) down(event);
      told = false;
      click(event);
    };
    // Until the click has come the list stays as it is, so that the click still finds what was pressed.
    const up = (event: PointerEvent) => {
      // A press that does not count has no `mousedown`. The one of a finger comes only now.
      if (event.pointerType === "mouse") told = false;
      letGo(event.pointerType === "mouse" ? 0 : CLICK_MS);
    };
    const click = (event: MouseEvent) => {
      // A key or a screen reader makes a click or opens a menu too, without a press.
      if (event.type === "click" ? event.detail === 0 : event.type === "contextmenu" && !pressed()) return;
      if (event.type === "click") letGo();
      if (!press.counts || thingOf(event.target) !== press.on) drop(event);
    };
    const key = (event: KeyboardEvent) => {
      deeds++;
      if (SCROLL_KEYS.includes(event.key) && areaOf(event.target) === "list") scrolls = true;
      if (!["Enter", " ", "F2", "ContextMenu", "F10"].includes(event.key) || !(event.target instanceof Element && entryOf(event.target)))
        return;
      // A key that is held down presses again and again: one press is one deed.
      if (event.repeat || event.timeStamp - seen.list < STOOD_MS) drop(event);
    };
    // An open menu holds the focus. Read once the focus has arrived, because it stands nowhere on its way.
    const menu = () => void setTimeout(() => setChoosing(!!document.activeElement?.closest("[role=menu]")));
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      // The page does not hear of every end: a drag or a menu of the browser may keep it, and a menu may just go away.
      if (pressed() && !event.buttons) letGo();
      if (choosing()) menu();
      if (areaOf(event.target) === "list") aims++;
    };
    const deed = () => void deeds++;
    const swipe = (event: Event) => {
      deeds++;
      if (areaOf(event.target) === "list") scrolls = true;
    };
    const ends = new AbortController();
    const on = <Name extends keyof WindowEventMap>(names: Name[], listener: (event: WindowEventMap[Name]) => void, passive = false) => {
      // On the window, before anything on the page answers.
      for (const name of names) window.addEventListener(name, listener, { capture: true, passive, signal: ends.signal });
    };
    on(["pointerdown"], (event) => {
      down(event);
      told = true;
    });
    on(["pointerup"], up);
    // So ends a finger that scrolls, and a drag: Safari says nothing else of it. No click comes.
    on(["pointercancel", "dragend"], () => {
      told = false;
      letGo();
    });
    on(["blur"], (event) => event.target === window && letGo());
    on(["mousedown"], mouse);
    on(["click", "auxclick", "dblclick", "contextmenu"], click);
    on(["keydown"], key);
    on(["input"], deed);
    on(["wheel", "touchmove"], swipe, true);
    on(["scroll"], scrolled, true);
    on(["pointermove"], move, true);
    // A focus that goes with its menu tells nobody, so what closes a menu looks too.
    on(["focusin", "focusout", "click", "keyup"], menu);
    onCleanup(() => {
      ends.abort();
      clearTimeout(release);
      cancelAnimationFrame(frames.list);
      cancelAnimationFrame(frames.nav);
    });
  });
  return {
    still: () => pressed() || choosing(),
    changed,
    since({ aim = false } = {}) {
      const looks = () => (aim ? `${aims} ${listColumn()?.scrollTop}` : "");
      const [done, looked] = [deeds, looks()];
      return () => deeds === done && looks() === looked;
    },
  };
};
