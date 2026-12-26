import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { coveredForEscape, standAbove } from "../../internal/open-layers";
import { Button } from "../button";
import { type Calendar, useCalendar } from "./calendar";
import { isSameEntry } from "./changes";
import { clamp, type Day, keyOfDay } from "./days";
import { type Entry, entryOrder, readEntry } from "./entries";
import { EntryLink } from "./entry";
import { entryMessages } from "./entry-messages";
import { eventTone, toneStyle } from "./tones";

/** The one small window that lies on the picture. */
export type SmallWindow =
  | {
      readonly kind: "card";
      readonly entry: Entry;
      /** Where the entry is drawn, asked again whenever something moves; nothing once it is gone. */
      readonly anchor: () => DOMRect | undefined;
      /** The pointer, so that the card of a long bar opens where it was clicked. */
      readonly x?: number;
      /** Stands beside its entry instead of below it. */
      readonly beside?: boolean;
    }
  | { readonly kind: "day"; readonly day: Day; readonly anchor: () => DOMRect | undefined };

/** Room to the edge of the page, and between a window and what it belongs to. */
const EDGE = 8;
const GAP = 6;
/** Something higher than this gets its card at its side. */
const TALL = 150;

type Own = { width: number; height: number };
const pageEnd = () => ({ right: document.documentElement.clientWidth - EDGE, bottom: window.innerHeight - EDGE });
/** The nearest place inside of the page. */
export const insidePage = ({ left, top }: { left: number; top: number }, own: Own) => {
  const { right, bottom } = pageEnd();
  return {
    left: Math.round(clamp(left, EDGE, Math.max(EDGE, right - own.width))),
    top: Math.round(clamp(top, EDGE, Math.max(EDGE, bottom - own.height))),
  };
};

/** Below what it belongs to, else above it, and at the side of something high; always inside of the page. */
export const placeOf = (shown: { kind?: SmallWindow["kind"]; beside?: boolean; x?: number }, anchor: DOMRect, own: Own) => {
  const { right, bottom } = pageEnd();
  const beside = () => (anchor.right + GAP + own.width <= right ? anchor.right + GAP : anchor.left - GAP - own.width);
  let left = anchor.left;
  let top: number;
  if (shown.kind === "day") {
    left = anchor.left - EDGE;
    top = anchor.top - EDGE;
  } else if (shown.beside || anchor.height > TALL) {
    left = beside();
    if (left < EDGE) left = clamp((shown.x ?? anchor.left) + 12, EDGE, right - own.width);
    top = anchor.top;
  } else {
    if (shown.x !== undefined) left = clamp(shown.x - 24, anchor.left, Math.max(anchor.left, anchor.right - 60));
    top = anchor.bottom + GAP;
    if (top + own.height > bottom) top = anchor.top - own.height - GAP;
    if (top < EDGE) {
      top = anchor.top;
      left = beside();
    }
  }
  return insidePage({ left, top }, own);
};

/**
 * Whether an Escape is for a small window of the calendar. What opened in front of it, such as a question of the page,
 * takes the key first, an input method needs it for itself, and while the page hides the calendar it means what shows instead.
 */
export const isEscapeFor = (event: KeyboardEvent, root: Element, calendar: Calendar): boolean =>
  event.key === "Escape" && !event.defaultPrevented && !isComposingKey(event) && !calendar.isHidden() && !coveredForEscape(root);

/** The surface: above everything on the page, beside what it belongs to, and closed by what people expect to close it. */
const Surface = (props: { shown: SmallWindow; label: string; focus?: () => HTMLElement | undefined; children: JSX.Element }) => {
  const calendar = useCalendar();
  let root!: HTMLDivElement;
  onMount(() => {
    root.showPopover();
    onCleanup(standAbove(root, () => root.matches(":popover-open")));
    let placed = false;
    const place = () => {
      const anchor = props.shown.anchor();
      // What it belongs to rolled so far away that it is not drawn any more: the window stays where it was.
      if (!anchor) return placed ? undefined : calendar.closeWindow();
      placed = true;
      const at = placeOf(props.shown, anchor, { width: root.offsetWidth, height: root.offsetHeight });
      root.style.left = `${at.left}px`;
      root.style.top = `${at.top}px`;
    };
    place();
    (props.focus?.() ?? root).focus({ preventScroll: true });
    calendar.followWindow(place);
    const grown = new ResizeObserver(place);
    grown.observe(root);
    const stop = new AbortController();
    // The click that closes it counts for what lies below as well, so nothing is held back here.
    const outside = (event: Event) => {
      if (event.target instanceof Element && !root.contains(event.target) && !event.target.closest("[data-k2-toaster]"))
        calendar.closeWindow();
    };
    document.addEventListener("pointerdown", outside, { capture: true, signal: stop.signal });
    const escape = (event: KeyboardEvent) => {
      if (!isEscapeFor(event, root, calendar)) return;
      event.preventDefault();
      calendar.closeWindow(true);
    };
    document.addEventListener("keydown", escape, { signal: stop.signal });
    window.addEventListener("resize", place, { signal: stop.signal });
    window.addEventListener("blur", () => calendar.closeWindow(true), { signal: stop.signal });
    // Something around the calendar scrolls. Its own views say themselves what scrolling means.
    document.addEventListener(
      "scroll",
      (event) => {
        if (event.target instanceof Node && !root.contains(event.target)) place();
      },
      { capture: true, passive: true, signal: stop.signal },
    );
    const uncover = calendar.cover(root);
    onCleanup(() => {
      calendar.followWindow(undefined);
      grown.disconnect();
      stop.abort();
      uncover();
    });
  });
  return (
    <div
      ref={root}
      class="k2-tcal-window"
      popover="manual"
      role="dialog"
      aria-label={props.label}
      data-kind={props.shown.kind}
      tabindex="-1"
    >
      {props.children}
    </div>
  );
};

const Card = (props: { shown: Extract<SmallWindow, { kind: "card" }> }) => {
  const calendar = useCalendar();
  let button: HTMLDivElement | undefined;
  // New data can change the entry while its card is open, or take it away.
  const entry = createMemo((last: Entry) => calendar.entry(props.shown.entry.id) ?? last, props.shown.entry);
  const event = () => entry().event;
  const title = () => entry().title || calendar.words().messages.untitled;
  const saving = () => calendar.isMade(entry().id);
  const opens = () => !event().busy && !saving() && (calendar.props.onOpen !== undefined || event().href !== undefined);
  return (
    <Surface shown={props.shown} label={title()} focus={() => button?.querySelector<HTMLElement>("a, button") ?? undefined}>
      <h4>
        <i class="k2-tcal-dot k2-tcal-tone" style={toneStyle(eventTone(event()))} />
        <span>{title()}</span>
      </h4>
      <p>{calendar.words().when(entry())}</p>
      <Show when={event().busy ? entryMessages(calendar.words().locale).onlyBusy : event().lines?.[0]}>{(line) => <p>{line()}</p>}</Show>
      <Show when={saving()}>
        <p role="status">{entryMessages(calendar.words().locale).saving}</p>
      </Show>
      <Show when={opens()}>
        <div ref={button} class="k2-tcal-window-foot">
          <Button
            href={event().href}
            onNavigate={
              calendar.props.onOpen
                ? () => {
                    calendar.closeWindow(true);
                    calendar.props.onOpen?.(event());
                  }
                : undefined
            }
            onClick={() => {
              if (event().href !== undefined) return;
              calendar.closeWindow(true);
              calendar.props.onOpen?.(event());
            }}
          >
            {calendar.words().messages.open}
          </Button>
        </div>
      </Show>
    </Surface>
  );
};

/** All entries of a day. What the calendar has not received yet is asked for here, and the list says how that goes. */
const DayList = (props: { shown: Extract<SmallWindow, { kind: "day" }> }) => {
  const calendar = useCalendar();
  const t = () => calendar.words().messages;
  const day = props.shown.day;
  const key = keyOfDay(day);
  const [answer, setAnswer] = createSignal<readonly Entry[]>();
  const [state, setState] = createSignal<"ready" | "loading" | "failed">("ready");
  let list!: HTMLDivElement;
  const surface = () => list.closest<HTMLElement>(".k2-tcal-window")!;
  const firstEntry = () => list.querySelector<HTMLElement>("[data-entry]") ?? undefined;
  let request: AbortController | undefined;
  const load = () => {
    const from = calendar.props.loadDay;
    if (!from || !(calendar.props.omitted?.[key] ?? 0)) return;
    request?.abort();
    const mine = new AbortController();
    request = mine;
    setState("loading");
    // `then` on a promise of its own, so that an error thrown at once ends the same way as a refused answer
    Promise.resolve()
      .then(() => from(key, mine.signal))
      .then(
        (events) => {
          if (mine.signal.aborted) return;
          setAnswer(events.flatMap((event) => readEntry(event, calendar.zone()) ?? []));
          setState("ready");
        },
        () => !mine.signal.aborted && setState("failed"),
      );
  };
  onMount(() => {
    load();
    surface().addEventListener("keydown", keys);
    list.addEventListener("focusin", ({ target }) => {
      focused = (target as HTMLElement).dataset.entry;
    });
  });
  onCleanup(() => request?.abort());
  const retry = () => {
    // The button goes away while it loads, and the focus would go with it.
    (firstEntry() ?? surface()).focus({ preventScroll: true });
    if (state() === "failed") load();
    else calendar.retry();
  };
  const entries = createMemo(() => {
    const known = calendar.index().day(day);
    const more = answer()?.filter((entry) => entry.first <= day && entry.until >= day);
    if (!more) return known;
    // The answer is the whole day. What changed since, such as a ring, is in the calendar already.
    const changed = calendar.changed();
    const ids = new Set(more.map((entry) => entry.id));
    const now = more.map((entry) => {
      const newer = changed.get(entry.id);
      return calendar.index().get(entry.id) ?? (newer && readEntry(newer, calendar.zone())) ?? entry;
    });
    // A new entry gives way to the application's own event for it, which the answer can hold before `events` does.
    const isThere = (entry: Entry) => ids.has(entry.id) || (calendar.isMade(entry.id) && more.some((one) => isSameEntry(entry, one)));
    return [...now, ...known.filter((entry) => !isThere(entry))].sort(entryOrder(calendar.words().locale));
  });
  calendar.lendEntries((id) => entries().find((entry) => entry.id === id));
  onCleanup(() => calendar.lendEntries(undefined));
  const ids = createMemo(() => entries().map((entry) => entry.id));
  // New entries can take the focused one out for a moment and put it back at its place, and the browser forgets the focus.
  let focused: string | undefined;
  createEffect(
    on(
      ids,
      () => {
        if (document.activeElement !== document.body) return;
        const same = [...list.querySelectorAll<HTMLElement>("[data-entry]")].find((one) => one.dataset.entry === focused);
        (same ?? surface()).focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
  const title = () => calendar.words().date(day, { weekday: "long", year: false });
  const missing = () => !calendar.isLoaded(day);
  const keys = (event: KeyboardEvent) => {
    const all = [...list.querySelectorAll<HTMLElement>("[data-entry]")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = {
      ArrowDown: Math.min(at + 1, all.length - 1),
      ArrowUp: at < 0 ? all.length - 1 : Math.max(at - 1, 0),
      Home: 0,
      End: all.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    all[to]?.focus();
  };
  return (
    <Surface shown={props.shown} label={title()} focus={firstEntry}>
      <h4>{title()}</h4>
      <div ref={list} class="k2-tcal-window-list">
        <For each={ids()}>
          {(id) => {
            const entry = createMemo((last: Entry | undefined) => entries().find((one) => one.id === id) ?? last);
            return (
              <Show when={entry()}>
                {(one) => (
                  <div class="k2-tcal-window-row">
                    <EntryLink entry={one()} look={one().bar && !one().task ? "bar" : "line"} tab />
                  </div>
                )}
              </Show>
            );
          }}
        </For>
        <Show when={state() === "ready" && entries().length === 0 && !missing()}>
          <p>{entryMessages(calendar.words().locale).noEvents}</p>
        </Show>
      </div>
      <Show when={state() === "loading" || (missing() && calendar.loading() === "loading")}>
        <p role="status">{t().loading}</p>
      </Show>
      <Show when={state() === "failed" || (state() === "ready" && missing() && calendar.loading() === "failed")}>
        <p role="alert">
          {entryMessages(calendar.words().locale).dayNotLoaded}{" "}
          <button type="button" onClick={retry}>
            {t().retry}
          </button>
        </p>
      </Show>
    </Surface>
  );
};

/** Draws the small window of the calendar, whichever view is in the picture. */
export const SmallWindows = () => {
  const calendar = useCalendar();
  // Another picture or another step: what it belonged to is gone.
  createEffect(on([calendar.picture, calendar.step], () => calendar.closeWindow(), { defer: true }));
  // One that opened while the picture still rolls goes along; a new movement closes it.
  createEffect(() => {
    if (calendar.window()) onCleanup(calendar.closeOnRoll(() => calendar.closeWindow()));
  });
  // An entry that new data took away takes its card along. One from the list of a day was never in the calendar.
  createEffect(
    on(
      calendar.index,
      (index, before) => {
        const shown = untrack(calendar.window);
        if (shown?.kind === "card" && before?.get(shown.entry.id) && !calendar.entry(shown.entry.id)) calendar.closeWindow(true);
        else calendar.placeWindow();
      },
      { defer: true },
    ),
  );
  return (
    <Show when={calendar.window()} keyed>
      {(shown) => (shown.kind === "card" ? <Card shown={shown} /> : <DayList shown={shown} />)}
    </Show>
  );
};
