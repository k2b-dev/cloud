import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { standAbove } from "../../internal/open-layers";
import { Button } from "../button";
import { useCalendar } from "./calendar";
import { clamp, type Day, keyOfDay } from "./days";
import { type Entry, entryOrder, readEntry } from "./entries";
import { EntryLink } from "./entry";
import { entryMessages } from "./entry-messages";
import { eventTone, toneStyle } from "./tones";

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

const placeOf = (shown: SmallWindow, anchor: DOMRect, own: { width: number; height: number }) => {
  const [right, bottom] = [document.documentElement.clientWidth - EDGE, window.innerHeight - EDGE];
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
  return {
    left: Math.round(clamp(left, EDGE, Math.max(EDGE, right - own.width))),
    top: Math.round(clamp(top, EDGE, Math.max(EDGE, bottom - own.height))),
  };
};

/** The surface: above everything on the page, beside what it belongs to, and closed by what people expect to close it. */
const Surface = (props: { shown: SmallWindow; label: string; focus?: () => HTMLElement | undefined; children: JSX.Element }) => {
  const calendar = useCalendar();
  let root!: HTMLDivElement;
  onMount(() => {
    root.showPopover();
    onCleanup(standAbove(root, () => root.matches(":popover-open")));
    let placed = false;
    const place = () => {
      const anchor = props.shown.anchor() ?? (placed ? undefined : props.shown.pressed);
      // What it belongs to rolled so far away that it is not drawn any more: the window stays where it was.
      if (!anchor) return placed ? undefined : calendar.closeWindow(true);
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
      if (event.key !== "Escape" || event.defaultPrevented) return;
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
  const entry = createMemo((last: Entry) => calendar.index().get(props.shown.entry.id) ?? last, props.shown.entry);
  const event = () => entry().event;
  const title = () => entry().title || calendar.words().messages.untitled;
  const opens = () => !event().busy && (calendar.props.onOpen !== undefined || event().href !== undefined);
  return (
    <Surface shown={props.shown} label={title()} focus={() => button?.querySelector<HTMLElement>("a, button") ?? undefined}>
      <h4>
        <i class="k2-tcal-dot k2-tcal-tone" style={toneStyle(eventTone(event()))} />
        <span>{title()}</span>
      </h4>
      <p>{calendar.words().when(entry())}</p>
      <Show when={event().busy ? entryMessages(calendar.words().locale).onlyBusy : event().lines?.[0]}>{(line) => <p>{line()}</p>}</Show>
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
  const omitted = createMemo(() => calendar.props.omitted?.[key] ?? 0);
  /** What `loadDay` said, and which of the calls it answers. */
  const [answer, setAnswer] = createSignal<{ readonly entries: readonly Entry[]; readonly call: number }>();
  let calls = 0;
  const given = createMemo<ReadonlySet<string>>(() => new Set(calendar.props.events.map((event) => event.id)));
  /** The events that the application took away, each with the last call before that: only a later answer knows about it. */
  const taken = createMemo(
    on(given, (given, before, last: ReadonlyMap<string, number> = new Map()) => {
      const gone = [...(before ?? [])].filter((id) => !given.has(id));
      return gone.length > 0 ? new Map([...last, ...gone.map((id) => [id, calls] as const)]) : last;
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
    if (!from || !omitted()) return setState("ready");
    const mine = new AbortController();
    request = mine;
    setState("loading");
    // `then` on a promise of its own, so that an error thrown at once ends the same way as a refused answer
    let call = 0;
    Promise.resolve()
      .then(() => {
        if (mine.signal.aborted) return [];
        call = ++calls;
        return from(key, mine.signal);
      })
      .then(
        (events) => {
          if (mine.signal.aborted) return;
          setAnswer({ entries: events.flatMap((event) => readEntry(event, calendar.zone()) ?? []), call });
          setState("ready");
        },
        () => !mine.signal.aborted && setState("failed"),
      );
  };
  onMount(() => {
    load();
    surface().addEventListener("keydown", keys);
  });
  // Another count: something of the rest is gone, or came to it. An event of this day or of the answer that the application
  // took away can be deleted, or it is only left out now, also with the same count. Only a new answer knows.
  // Not deferred: `on` would then not know at the first change what stood there before.
  createEffect(
    on([omitted, given, calendar.index] as const, ([count, now], before) => {
      if (!before) return;
      const [had, were, index] = before;
      const known = [...index.day(day), ...(answer()?.entries ?? [])];
      if (count !== had || known.some(({ id }) => were.has(id) && !now.has(id))) load();
    }),
  );
  onCleanup(() => request?.abort());
  const retry = () => {
    // The button goes away while it loads, and the focus would go with it.
    (firstEntry() ?? surface()).focus({ preventScroll: true });
    if (state() === "failed") load();
    else calendar.retry();
  };
  /**
   * What only the answer knows. The calendar cannot tell when such an event goes away, unless the count of the rest changes.
   * One that the application took away waits for the next answer.
   */
  const rest = createMemo(() => {
    const loaded = answer();
    if (!loaded || !omitted()) return [];
    return loaded.entries.filter(({ id }) => !given().has(id) && (taken().get(id) ?? -1) < loaded.call);
  });
  // The calendar decides about everything it has, also about a ring that is only being saved.
  const entries = createMemo(() => {
    const { day: known, get } = calendar.index();
    const more = rest().filter((entry) => !get(entry.id) && entry.first <= day && entry.until >= day);
    return more.length > 0 ? [...known(day), ...more].sort(entryOrder(calendar.words().locale)) : known(day);
  });
  createEffect(() => calendar.lendEntries(rest()));
  onCleanup(() => calendar.lendEntries([]));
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
  // The focus goes back, unless someone has taken it out of the window already, such as to the slider.
  const close = () => calendar.closeWindow(!!document.activeElement?.closest(".k2-tcal-window"));
  // Another picture or another step: what it belonged to is gone.
  createEffect(on([calendar.picture, calendar.step], close, { defer: true }));
  // One that opened while the picture still rolls goes along; a new movement closes it.
  createEffect(() => {
    if (calendar.window()) onCleanup(calendar.closeOnRoll(close));
  });
  // An entry that new data took away takes its card along. One from the list of a day was never in the calendar.
  // Not deferred: `on` would then not know at the first change what stood there before.
  createEffect(
    on(calendar.index, (index, before) => {
      const shown = untrack(calendar.window);
      if (shown?.kind === "card" && before?.get(shown.entry.id) && !index.get(shown.entry.id)) calendar.closeWindow(true);
      else calendar.placeWindow();
    }),
  );
  return (
    <Show when={calendar.window()} keyed>
      {(shown) => (shown.kind === "card" ? <Card shown={shown} /> : <DayList shown={shown} />)}
    </Show>
  );
};
