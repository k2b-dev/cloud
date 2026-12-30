import type { Calendar } from "./calendar";
import type { Clicks } from "./clicks";

/** What has the focus, and how to find it or its day again once its element is gone. */
type Held = {
  readonly element: HTMLElement;
  /** The small window around it. */
  readonly window: HTMLElement | null;
  readonly id: string | undefined;
  readonly day: string | undefined;
  /** In a list: the entries that come after it. */
  readonly after: readonly string[];
};

/**
 * Keeps the focus in the calendar when its element leaves the page: new events took it away or pushed it behind
 * "+n more", its week rolled away, or the picture is another one. The browser would give it to the page, and no key would
 * work any more. It watches the page itself, because an effect can run before the last change of the elements is there.
 * Someone who takes the focus elsewhere, also to nothing at all, keeps it there. A calendar that the page hides loses the
 * focus as well, and has it again when it appears, unless something else got it meanwhile.
 */
export const keepFocus = (root: HTMLElement, calendar: Calendar, clicks: Clicks) => {
  let held: Held | undefined;
  const entriesOf = (window: HTMLElement) => [...window.querySelectorAll<HTMLElement>("[data-entry]")];
  const hold = (element: HTMLElement) => {
    const { entry, check, more } = element.dataset;
    const window = element.closest<HTMLElement>("[popover]");
    const [id, all] = [entry ?? check, window ? entriesOf(window).map((one) => one.dataset.entry!) : []];
    held = {
      element,
      window,
      id,
      day: more ?? element.closest<HTMLElement>("[data-day]")?.dataset.day,
      after: id === undefined ? [] : all.slice(all.indexOf(id) + 1),
    };
  };
  const nextOf = ({ element, window, id, day, after }: Held): HTMLElement | undefined => {
    // It only changed its place among the others.
    if (element.isConnected) return element;
    // Whoever closes a window knows where the focus belongs.
    if (window && !window.isConnected) return undefined;
    if (!window) return clicks.nearest(id, day);
    const there = new Map(entriesOf(window).map((entry) => [entry.dataset.entry, entry]));
    const next = [id, ...after].find((one) => there.has(one));
    return there.get(next) ?? window;
  };
  const restore = (changes: readonly MutationRecord[]) => {
    // What comes after it in a list can change while it stands.
    if (held?.window && document.activeElement === held.element) hold(held.element);
    if (!held || document.activeElement !== document.body) return;
    const { element } = held;
    const left = !element.isConnected || changes.some(({ removedNodes }) => [...removedNodes].some((node) => node.contains(element)));
    if (left) nextOf(held)?.focus({ preventScroll: true });
  };
  const watch = new MutationObserver(restore);
  const entered = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) return;
    hold(target);
    watch.observe(root, { childList: true, subtree: true });
  };
  const drop = () => {
    held = undefined;
    watch.disconnect();
  };
  const gone = () =>
    queueMicrotask(() => {
      restore(watch.takeRecords());
      // Another window of the browser is in front: the element still has it.
      if (!held || document.activeElement === held.element) return;
      if (document.activeElement === document.body && calendar.isHidden()) return;
      drop();
    });
  const elsewhere = ({ target }: FocusEvent) => {
    if (target instanceof Node && !root.contains(target)) drop();
  };
  root.addEventListener("focusin", entered);
  root.addEventListener("focusout", gone);
  document.addEventListener("focusin", elsewhere);
  return {
    /** The page shows the calendar again. */
    appear() {
      if (!held || document.activeElement !== document.body) return;
      // A window that closed meanwhile could not give the focus to something that did not show.
      const back = held.window && held.window.dataset.kind !== "new" ? calendar.windowBack() : undefined;
      (nextOf(held) ?? back ?? clicks.nearest(held.id, held.day))?.focus({ preventScroll: true });
    },
    dispose() {
      drop();
      root.removeEventListener("focusin", entered);
      root.removeEventListener("focusout", gone);
      document.removeEventListener("focusin", elsewhere);
    },
  };
};
