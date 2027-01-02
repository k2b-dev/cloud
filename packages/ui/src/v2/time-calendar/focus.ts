import { MODAL, POPOVER_OPEN } from "../../internal/top-layer";
import type { Calendar } from "./calendar";
import type { Clicks } from "./clicks";
import { isOpenedByPage, isShown } from "./layers";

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

const CLOSES = ["toggle", "close"] as const;
/** What stands in front of the page and gives the focus back when it closes. */
const LAYERS = `${POPOVER_OPEN}, ${MODAL}, [role=dialog], [role=alertdialog], [role=menu]`;

/**
 * Keeps the focus in the calendar when its element leaves the page: new events took it away or pushed it behind
 * "+n more", its week rolled away, or the picture is another one. The browser would give it to the page, and no key would
 * work any more. It watches the page itself, because an effect can run before the last change of the elements is there.
 * Someone who takes the focus elsewhere, also to nothing at all, keeps it there. When that goes away and gives the focus to
 * nobody, such as a question of the page whose event has moved meanwhile, the calendar has it again. So has one that the
 * page hid, once it appears.
 */
export const keepFocus = (root: HTMLElement, calendar: Calendar, clicks: Clicks) => {
  let held: Held | undefined;
  /** What of the page has the focus instead: a question, a menu, an open item. */
  let instead: Element | undefined;
  /** The question, the menu or the form around it. */
  let layer: Element | null = null;
  let stopWaiting: (() => void) | undefined;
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
  /** Where it goes after something else had it. A window that closed meanwhile could not give it back itself. */
  const comeBack = (from: Held) => {
    const back = from.window && from.window.dataset.kind !== "new" ? calendar.windowBack() : undefined;
    (nextOf(from) ?? back ?? clicks.nearest(from.id, from.day))?.focus({ preventScroll: true });
  };
  const isLost = () => !document.activeElement || document.activeElement === document.body;
  /**
   * What had the focus instead can be gone. Whoever opened it has the first word, so the calendar waits for one frame. What
   * is only hidden can still have the focus by then: the browser takes it away when it draws.
   */
  const ended = () => {
    if (!instead || stopWaiting || isShown(instead)) return;
    stopWaiting = calendar.clock.frame(() => {
      stopWaiting = undefined;
      // A hidden calendar has it back when it appears.
      const isFree = isLost() || document.activeElement === instead;
      if (held && instead && isFree && !isShown(instead) && !calendar.isHidden()) comeBack(held);
    });
  };
  /**
   * A window of the page that closes gives the focus back to where it came from. When that has left the page, it takes
   * whatever stands near, and the calendar knows better.
   */
  const strayed = (target: Element, from: Held) =>
    queueMicrotask(() => {
      if (document.activeElement === target && !from.element.isConnected && !calendar.isHidden()) comeBack(from);
    });
  const restore = (changes: readonly MutationRecord[]) => {
    if (instead) return isLost() ? ended() : undefined;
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
    if (isOpenedByPage(target)) return drop();
    const before = layer && held;
    hold(target);
    if (before && before.id !== undefined && before.id !== held?.id) strayed(target, before);
    if (instead) watch.disconnect();
    instead = undefined;
    layer = null;
    watch.observe(root, { childList: true, subtree: true });
  };
  const drop = () => {
    held = undefined;
    instead = undefined;
    layer = null;
    stopWaiting?.();
    stopWaiting = undefined;
    watch.disconnect();
  };
  const gone = () =>
    queueMicrotask(() => {
      restore(watch.takeRecords());
      // Another window of the browser is in front: the element still has it.
      if (!held || instead || document.activeElement === held.element) return;
      // Nobody left it: the page hides the calendar, or a question that is only opening locks it.
      if (isLost() && (calendar.isHidden() || held.element.closest("[inert]"))) return;
      drop();
    });
  const elsewhere = ({ target }: FocusEvent) => {
    if (!held || !(target instanceof Element) || root.contains(target)) return;
    const around = target.closest(LAYERS);
    // A dialog that the calendar itself stands in is its page.
    const next = around?.contains(root) ? null : around;
    if (layer && !next) strayed(target, held);
    instead = target;
    layer = next;
    watch.observe(document.body, { childList: true, subtree: true });
  };
  root.addEventListener("focusin", entered);
  root.addEventListener("focusout", gone);
  document.addEventListener("focusin", elsewhere);
  // A menu or a dialog can close without leaving the page.
  for (const type of CLOSES) document.addEventListener(type, ended, true);
  return {
    /** The page shows the calendar again. */
    appear() {
      // Something else that still shows had the focus last: someone left it for nothing.
      if (held && isLost() && !(instead && isShown(instead))) comeBack(held);
    },
    dispose() {
      drop();
      root.removeEventListener("focusin", entered);
      root.removeEventListener("focusout", gone);
      document.removeEventListener("focusin", elsewhere);
      for (const type of CLOSES) document.removeEventListener(type, ended, true);
    },
  };
};
