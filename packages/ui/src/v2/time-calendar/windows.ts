import { type Accessor, createSignal } from "solid-js";
import type { Entry } from "./entries";
import type { SmallWindow } from "./small-windows";

/** The one small window of the calendar and who may ask for it. `small-windows.tsx` draws it. */
export type CalendarWindows = {
  readonly window: Accessor<SmallWindow | undefined>;
  /** Shows a window instead of the one that is there. The focus goes into it and comes back to where it was. */
  openWindow: (shown: SmallWindow, back?: () => HTMLElement | undefined) => void;
  /** Closes it; `back` gives the focus back, which a click elsewhere does not want. */
  closeWindow: (back?: boolean) => void;
  /** Puts it beside what it belongs to again, because that moved. */
  placeWindow: () => void;
  /** A window that shows says how it is placed, until the returned function runs. The one for something new can stand below another. */
  followWindow: (place: () => void) => () => void;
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
  const places = new Set<() => void>();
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
    closeWindow(back = false) {
      if (!shown()) return;
      setShown(undefined);
      if (back) goBack?.()?.focus({ preventScroll: true });
    },
    placeWindow() {
      for (const place of places) place();
    },
    followWindow(place) {
      places.add(place);
      return () => places.delete(place);
    },
    lendEntries: (find) => {
      lent = find;
    },
    lentEntry: (id) => lent?.(id),
  };
};
