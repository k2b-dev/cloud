import { type Accessor, createSignal } from "solid-js";
import type { Entry } from "./entries";
import type { SmallWindow } from "./small-windows";

/** The one small window of the calendar and who may ask for it. `small-windows.tsx` draws it. */
export type CalendarWindows = {
  readonly window: Accessor<SmallWindow | undefined>;
  /** Shows a window instead of the one that is there. The focus goes into it and comes back to where it was. */
  openWindow: (shown: SmallWindow, back?: () => HTMLElement | undefined) => void;
  /**
   * Closes it. The focus that was in it goes to the title of the window for something new that stands behind it, or back to
   * where it came from. Whoever has it elsewhere meanwhile keeps it.
   */
  closeWindow: () => void;
  /** Puts it beside what it belongs to again, because that moved. */
  placeWindow: () => void;
  /** A window that shows says how it is placed, until the returned function runs. The one for something new can stand below another. */
  followWindow: (window: HTMLElement, place: () => void) => () => void;
  /** Entries that only a window knows, such as those of a day that loaded for its list. */
  lendEntries: (find: ((id: string) => Entry | undefined) | undefined) => void;
  lentEntry: (id: string) => Entry | undefined;
};

/**
 * `opening` runs before a window shows. Zooming comes to rest a moment after its last movement and may then change the
 * step, which closes every window, so it has to end before a new one opens.
 */
export const createWindows = (opening: () => void): CalendarWindows => {
  const [shown, setShown] = createSignal<SmallWindow>();
  const places = new Map<HTMLElement, () => void>();
  let lent: ((id: string) => Entry | undefined) | undefined;
  let goBack: (() => HTMLElement | undefined) | undefined;
  return {
    window: shown,
    openWindow(next, back) {
      opening();
      // A card that a list opened gives the focus back to where the list came from.
      if (back || !shown()) goBack = back;
      setShown(next);
    },
    closeWindow() {
      if (!shown()) return;
      const typing = [...places.keys()].find((window) => window.dataset.kind === "new");
      const active = document.activeElement ?? document.body;
      const goes = active === document.body || [...places.keys()].some((window) => window !== typing && window.contains(active));
      const back = goBack;
      const go = () => (typing?.querySelector<HTMLElement>(".k2-tcal-new-title") ?? back?.())?.focus({ preventScroll: true });
      setShown(undefined);
      if (!goes) return;
      go();
      // It can close because the picture is about to change, and what has the focus now then leaves with the old one.
      queueMicrotask(() => document.activeElement === document.body && go());
    },
    placeWindow() {
      for (const place of places.values()) place();
    },
    followWindow(window, place) {
      places.set(window, place);
      return () => places.delete(window);
    },
    lendEntries: (find) => {
      lent = find;
    },
    lentEntry: (id) => lent?.(id),
  };
};
