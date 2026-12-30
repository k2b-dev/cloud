import { type Accessor, createMemo, createSignal } from "solid-js";
import type { Day } from "./days";
import type { Entry } from "./entries";
import type { SmallWindow } from "./small-windows";
import type { TimeCalendarEvent } from "./types";

/** What `loadDay` said last for the open list and its day, and the number of the request that it answers. */
export type DayAnswer = { readonly call: number; readonly day?: Day; readonly events: ReadonlyMap<string, TimeCalendarEvent> };
/** What the open list of a day knows and the calendar does not. */
export type Lent = {
  readonly said: Accessor<DayAnswer>;
  /** The entries that only the list has, as it shows them. */
  readonly rest: Accessor<ReadonlyMap<string, Entry>>;
};

/** The one small window of the calendar and who may ask for it. `small-windows.tsx` draws it. */
export type CalendarWindows = {
  readonly window: Accessor<SmallWindow | undefined>;
  /** Shows a window instead of the one that is there. The focus goes into it and comes back to where it was. */
  openWindow: (shown: SmallWindow, back?: () => HTMLElement | undefined) => void;
  /**
   * The one way to close it, whatever the reason. The focus that was in it goes to the title of the window for something
   * new that stands behind it, or back to where it came from. Who went on to something else keeps it there. After a click
   * elsewhere (`back: false`) the browser gives it to what was clicked, unless that window waits behind it.
   */
  closeWindow: (options?: { back: boolean }) => void;
  /** Where the last one gives the focus back to, for one that closed while the page hid everything. */
  windowBack: () => HTMLElement | undefined;
  /** Puts it beside what it belongs to again, because that moved. */
  placeWindow: () => void;
  /** A window that shows says how it is placed, until the returned function runs. The one for something new can stand below another. */
  followWindow: (window: HTMLElement, place: () => void) => () => void;
  /** The open list of a day says with it what it loaded, and with nothing that it closed. */
  lend: (lent: Lent | undefined) => void;
  readonly lent: Lent;
  /** Every request for a day gets the next number, so that anyone can tell whether an answer is newer than something else. */
  ask: () => number;
  /** The number of the last request. */
  asked: () => number;
};

/** Before the first answer, and while the calendar knows the whole day. */
export const NO_ANSWER: DayAnswer = { call: 0, events: new Map() };
const NO_ENTRIES: ReadonlyMap<string, Entry> = new Map();
const NOTHING: Lent = { said: () => NO_ANSWER, rest: () => NO_ENTRIES };

/**
 * `opening` runs before a window shows. Zooming comes to rest a moment after its last movement and may then change the
 * step, which closes every window, so it has to end before a new one opens.
 */
export const createWindows = (opening: () => void): CalendarWindows => {
  const [shown, setShown] = createSignal<SmallWindow>();
  const places = new Map<HTMLElement, () => void>();
  const [lent, setLent] = createSignal(NOTHING);
  let calls = 0;
  let goBack: (() => HTMLElement | undefined) | undefined;
  return {
    window: shown,
    openWindow(next, back) {
      opening();
      // A card that a list opened gives the focus back to where the list came from.
      if (back || !shown()) goBack = back;
      setShown(next);
    },
    closeWindow({ back } = { back: true }) {
      if (!shown()) return;
      const typing = [...places.keys()].find((window) => window.dataset.kind === "new");
      const active = document.activeElement ?? document.body;
      const inside = [...places.keys()].some((window) => window !== typing && window.contains(active));
      const find = goBack;
      const go = () => (typing?.querySelector<HTMLElement>(".k2-tcal-new-title") ?? find?.())?.focus({ preventScroll: true });
      setShown(undefined);
      if (typing ? !inside && active !== document.body : !inside || !back) return;
      go();
      // Another picture is only being built, or what has the focus now leaves with the old one.
      queueMicrotask(() => !shown() && document.activeElement === document.body && go());
    },
    windowBack: () => goBack?.(),
    placeWindow() {
      for (const place of places.values()) place();
    },
    followWindow(window, place) {
      places.set(window, place);
      return () => places.delete(window);
    },
    lend: (next) => {
      setLent(next ?? NOTHING);
    },
    lent: { said: createMemo(() => lent().said()), rest: createMemo(() => lent().rest()) },
    ask: () => ++calls,
    asked: () => calls,
  };
};
