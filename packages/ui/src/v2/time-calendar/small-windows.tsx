import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { standAbove } from "../../internal/open-layers";
import { Button } from "../button";
import { useCalendar } from "./calendar";
import { isSameEntry } from "./changes";
import { clamp, type Day, keyOfDay } from "./days";
import { type Entry, entryOrder, readEntry } from "./entries";
import { EntryLink } from "./entry";
import { entryMessages } from "./entry-messages";
import { isInFront, isShown, onceCovered, onceHidden } from "./layers";
import { eventTone, toneStyle } from "./tones";
import { type DayAnswer, NO_ANSWER } from "./windows";

/** The one small window that lies on the picture. */
export type SmallWindow = {
  /** Where it was pressed. The window opens there when what it belongs to has left the picture before the button was let go. */
  readonly pressed?: DOMRect;
} & (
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
  | { readonly kind: "day"; readonly day: Day; readonly anchor: () => DOMRect | undefined }
);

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
export const isEscapeFor = (event: KeyboardEvent, root: Element): boolean =>
  event.key === "Escape" && !event.defaultPrevented && !isComposingKey(event) && isShown(root) && isInFront(root);

/** The surface: above everything on the page, beside what it belongs to, and closed by what people expect to close it. */
const Surface = (props: { shown: SmallWindow; label: string; focus?: () => HTMLElement | undefined; children: JSX.Element }) => {
  const calendar = useCalendar();
  let root!: HTMLDivElement;
  onMount(() => {
    root.showPopover();
    onCleanup(standAbove(root, () => root.matches(":popover-open") && isShown(root)));
    let placed = false;
    const place = () => {
      const anchor = props.shown.anchor() ?? (placed ? undefined : props.shown.pressed);
      if (!anchor && !placed) return calendar.closeWindow();
      placed = true;
      const own = { width: root.offsetWidth, height: root.offsetHeight };
      const { left, top } = root.style;
      // What it belongs to is not drawn any more, because it rolled away or new data took it: the window stays where it was,
      // but still inside of a page that got smaller.
      const at = anchor
        ? placeOf(props.shown, anchor, own)
        : insidePage({ left: Number.parseFloat(left), top: Number.parseFloat(top) }, own);
      root.style.left = `${at.left}px`;
      root.style.top = `${at.top}px`;
    };
    const enter = () => (props.focus?.() ?? root).focus({ preventScroll: true });
    // First, so that a window that finds no place gives it back like any other.
    enter();
    // Before it is placed, so that one that finds no place counts as open when it closes.
    onCleanup(calendar.followWindow(root, place));
    place();
    const grown = new ResizeObserver(place);
    grown.observe(root);
    const stop = new AbortController();
    // The click that closes it counts for what lies below as well, so nothing is held back here.
    const outside = (event: Event) => {
      if (event.target instanceof Element && !root.contains(event.target) && !event.target.closest("[data-k2-toaster]"))
        calendar.closeWindow({ back: false });
    };
    document.addEventListener("pointerdown", outside, { capture: true, signal: stop.signal });
    const escape = (event: KeyboardEvent) => {
      if (!isEscapeFor(event, root)) return;
      event.preventDefault();
      calendar.closeWindow();
    };
    document.addEventListener("keydown", escape, { signal: stop.signal });
    window.addEventListener("resize", place, { signal: stop.signal });
    window.addEventListener("blur", () => calendar.closeWindow(), { signal: stop.signal });
    // Something around the calendar scrolls. Its own views say themselves what scrolling means.
    document.addEventListener(
      "scroll",
      (event) => {
        if (event.target instanceof Node && !root.contains(event.target)) place();
      },
      { capture: true, passive: true, signal: stop.signal },
    );
    onCleanup(onceHidden(calendar.clock, root, () => calendar.closeWindow()));
    onCleanup(
      onceCovered(root, () => {
        root.hidePopover();
        root.showPopover();
        enter();
        place();
      }),
    );
    const uncover = calendar.cover(root);
    onCleanup(() => {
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
        <div ref={button} class="k2-tcal-window-foot" data-opens={entry().id}>
          <Button href={event().href}>{calendar.words().messages.open}</Button>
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
  const omitted = createMemo(() => calendar.props.omitted?.[key] ?? 0);
  const isHere = (entry: Entry | undefined) => !!entry && entry.first <= day && entry.until >= day;
  /**
   * What the application says about this day, as one text: how many events it left out, which events it has, and those of
   * this day. An event that comes or goes anywhere counts as well, because it can be one of the rest before or after that.
   * Only what the application says counts, and not a change that someone makes here.
   */
  const told = createMemo(() => {
    const { events, timeZone } = calendar.props;
    if (!omitted()) return "";
    const [{ get }, changed] = [calendar.index(), calendar.changed()];
    const here = events.filter((event) => isHere(changed.has(event.id) ? readEntry(event, calendar.zone()) : get(event.id)));
    return JSON.stringify([omitted(), timeZone, events.map(({ id }) => id).sort(), here]);
  });
  /** The newest answer. Whoever asks for it gives up the request before, so it is never older than what it takes the place of. */
  const [said, setSaid] = createSignal<DayAnswer>(NO_ANSWER);
  const given = createMemo<ReadonlySet<string>>(() => new Set(calendar.props.events.map((event) => event.id)));
  /** The events that the application took away since the last answer came. The next one says whether they are still there. */
  const taken = createMemo(
    on([given, said], ([given, answer], before, last: ReadonlySet<string> = new Set()) => {
      if (!before || answer !== before[1]) return new Set<string>();
      const gone = [...before[0]].filter((id) => !given.has(id));
      return gone.length > 0 ? new Set([...last, ...gone]) : last;
    }),
  );
  const [state, setState] = createSignal<"ready" | "loading" | "failed">("ready");
  let list!: HTMLDivElement;
  const surface = () => list.closest<HTMLElement>(".k2-tcal-window")!;
  const firstEntry = () => list.querySelector<HTMLElement>("[data-entry]") ?? undefined;
  let request: AbortController | undefined;
  const load = () => {
    const from = calendar.props.loadDay;
    request?.abort();
    if (!from || !omitted()) {
      setSaid(NO_ANSWER);
      return setState("ready");
    }
    const mine = new AbortController();
    request = mine;
    setState("loading");
    // `then` on a promise of its own, so that an error thrown at once ends the same way as a refused answer
    let call = 0;
    Promise.resolve()
      .then(() => {
        if (mine.signal.aborted) return [];
        call = calendar.ask();
        return from(key, mine.signal);
      })
      .then(
        (events) => {
          if (mine.signal.aborted) return;
          setSaid({ call, events: new Map(events.map((event) => [event.id, event])) });
          setState("ready");
        },
        () => !mine.signal.aborted && setState("failed"),
      );
  };
  onMount(() => surface().addEventListener("keydown", keys));
  // The one rule: an answer counts when it was asked for after the application last said something about this day. What
  // stands there stays until the new one is here, and the list says that it loads.
  createEffect(on(told, load));
  onCleanup(() => request?.abort());
  const retry = () => {
    // The button goes away while it loads, and the focus would go with it.
    (firstEntry() ?? surface()).focus({ preventScroll: true });
    if (state() === "failed") load();
    else calendar.retry();
  };
  /** What only the answer knows, with the changes that are on their way. */
  const rest = createMemo(() => {
    const more = new Map<string, Entry>();
    for (const [id, event] of said().events) {
      if (given().has(id) || taken().has(id)) continue;
      const entry = readEntry(calendar.changedRest().get(id) ?? event, calendar.zone());
      if (entry && isHere(entry)) more.set(id, entry);
    }
    return more;
  });
  // The calendar decides about everything it has, also about a ring that is only being saved.
  const entries = createMemo(() => {
    const known = calendar.index().day(day);
    const more = [...rest().values()];
    if (more.length === 0) return known;
    // A new entry gives way to the application's own event for it, which the answer can hold before `events` does.
    const isThere = (entry: Entry) => calendar.isMade(entry.id) && more.some((one) => isSameEntry(entry, one));
    return [...known.filter((entry) => !isThere(entry)), ...more].sort(entryOrder(calendar.words().locale));
  });
  onMount(() => calendar.lend({ said, rest }));
  onCleanup(() => calendar.lend(undefined));
  const ids = createMemo(() => entries().map((entry) => entry.id));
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
        <Show
          when={omitted() > 0 && said() === NO_ANSWER}
          fallback={
            <Show when={state() === "ready" && entries().length === 0 && !missing()}>
              <p>{entryMessages(calendar.words().locale).noEvents}</p>
            </Show>
          }
        >
          {/* Without `loadDay` nobody can say which ones they are, only that they are there. */}
          <Show when={!calendar.props.loadDay}>
            <p>{t().more({ count: omitted() })}</p>
          </Show>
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
  const close = () => calendar.closeWindow();
  // Someone chose another step: what it belonged to is gone. Another size, other hours or another first day of the week can
  // lead to another picture as well, but its event and its day are still there, so it stays and finds them in that one.
  createEffect(on(calendar.chosen, close, { defer: true }));
  let cancel = () => {};
  createEffect(
    on(
      [calendar.handle, calendar.picture, calendar.from, calendar.size],
      () => {
        calendar.placeWindow();
        cancel();
        // The view may draw what comes into the picture a frame later.
        cancel = calendar.clock.frame(() => {
          cancel = calendar.clock.frame(calendar.placeWindow);
        });
      },
      { defer: true },
    ),
  );
  onCleanup(() => cancel());
  // One that opened while the picture still rolls goes along; a new movement closes it.
  createEffect(() => {
    if (calendar.window()) onCleanup(calendar.closeOnRoll(close));
  });
  // An entry that new data took away takes its card along. One from the list of a day was never in the calendar.
  // Not deferred: `on` would then not know at the first change what stood there before.
  createEffect(
    on(calendar.index, (_index, before) => {
      const shown = untrack(calendar.window);
      if (shown?.kind === "card" && before?.get(shown.entry.id) && !calendar.entry(shown.entry.id)) close();
      else calendar.placeWindow();
    }),
  );
  return (
    <Show when={calendar.window()} keyed>
      {(shown) => (shown.kind === "card" ? <Card shown={shown} /> : <DayList shown={shown} />)}
    </Show>
  );
};
