import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show } from "solid-js";
import { Button } from "../actions/Button";
import { InlineGuidance } from "../feedback/InlineGuidance";
import { standAbovePopover } from "../internal/open-layers";
import { hidePopover, POPOVER_OPEN, showPopover } from "../internal/top-layer";
import { useUiMessages } from "../intl/messages";
import { Skeleton } from "../surfaces/Skeleton";
import type { CalendarEvent } from "./Calendar";
import { monthItems, normalizeEvents } from "./calendar-events";
import { useCalendarMessages } from "./calendar-messages";
import {
  type CalendarOwner,
  type CalendarStop,
  EventChip,
  eventHref,
  formatTime,
  ownerDateConfig,
  parseDate,
  placeCalendarPopover,
} from "./calendar-shared";

/** The full day's list, including events that were not part of the grid's snapshot. */
const DayEntries = (props: { owner: CalendarOwner; dayKey?: string; events: readonly CalendarEvent[] }) => {
  const messages = useCalendarMessages();
  const context = createMemo(() => ownerDateConfig(props.owner));
  const entries = createMemo(() =>
    monthItems(normalizeEvents(props.events, context())).filter((item) => !props.dayKey || item.days.has(props.dayKey)),
  );
  return (
    <Show when={entries().length} fallback={<p class="k2b-calendar-day-list__empty">{messages().calendarNothingPlanned}</p>}>
      <ul class="k2b-calendar-day-list__events">
        <For each={entries()}>
          {(item) => (
            <li>
              <EventChip
                event={item.event}
                owner={props.owner}
                href={eventHref(props.owner, item.event)}
                compact
                bar={item.bar}
                leadingTime={item.bar || item.event.allDay ? undefined : formatTime(item.event.sourceStartDate, context())}
                faces={1}
                linkCount
              />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
};

/** Mounted only inside an open list. Each opening owns its request and drops answers after cleanup. */
export const CalendarOverflowList = (props: { owner: CalendarOwner; dayKey: string; children: JSX.Element }) => {
  const messages = useCalendarMessages();
  const ui = useUiMessages();
  const [attempt, retry] = createSignal(0);
  const [state, setState] = createSignal<{ kind: "loading" } | { kind: "error" } | { kind: "ready"; events: CalendarEvent[] }>({
    kind: "loading",
  });
  createEffect(
    on([() => props.dayKey, () => props.owner.loadDay, attempt], ([key, load]) => {
      if (!load) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      setState({ kind: "loading" });
      void Promise.resolve()
        .then(() => load(key, controller.signal))
        .then(
          (events) => {
            if (!controller.signal.aborted) setState({ kind: "ready", events });
          },
          () => {
            if (!controller.signal.aborted) setState({ kind: "error" });
          },
        );
    }),
  );
  return (
    <Show when={props.owner.loadDay} fallback={props.children}>
      <Show when={state().kind === "loading"}>
        <InlineGuidance loading>{ui().loading}</InlineGuidance>
        <ul class="k2b-calendar-day-list__events" aria-hidden="true">
          <For each={[0, 1, 2]}>
            {() => (
              <li>
                <Skeleton class="k2b-calendar-day-list__skeleton" />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={state().kind === "error"}>
        <InlineGuidance tone="danger" role="alert">
          {messages().calendarDayLoadFailed}
          <Button variant="ghost" size="sm" onClick={() => retry((value) => value + 1)}>
            {ui().retry}
          </Button>
        </InlineGuidance>
      </Show>
      <Show
        when={(() => {
          const value = state();
          return value.kind === "ready" ? value.events : undefined;
        })()}
      >
        {(events) => <DayEntries owner={props.owner} events={events()} />}
      </Show>
    </Show>
  );
};

/** Shared native popover for a timed overlap or a day's entries with unknown times. */
export const CalendarOverflow = (props: {
  owner: CalendarOwner;
  dayKey: string;
  count: number;
  label: string;
  accessibleName: string;
  style?: JSX.CSSProperties;
  dayLevel?: boolean;
  tabIndex?: number;
  stop?: CalendarStop;
  children?: JSX.Element;
}) => {
  let button: HTMLButtonElement | undefined;
  let list: HTMLDivElement | undefined;
  const [open, setOpen] = createSignal(false);
  let pressedOpen = false;
  const reposition = () => {
    if (!list || !button) return;
    const rect = button.getBoundingClientRect();
    const width = list.offsetWidth;
    const end = getComputedStyle(button).direction === "rtl" ? rect.left : rect.right - width;
    placeCalendarPopover(new DOMRect(end, rect.top, width, rect.height), list);
  };
  createEffect(() => {
    if (!open() || !props.owner.loadDay || !list) return;
    const observer = new ResizeObserver(reposition);
    observer.observe(list);
    onCleanup(() => observer.disconnect());
  });
  const toggle = () => {
    const pressed = pressedOpen;
    pressedOpen = false;
    if (!list || !button) return;
    if (list.matches(POPOVER_OPEN)) {
      hidePopover(list);
      return;
    }
    if (pressed) return;
    showPopover(list);
    standAbovePopover(list);
    reposition();
    (list.querySelector<HTMLElement>("a,button,[tabindex]:not([tabindex='-1'])") ?? list).focus();
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        class="k2b-calendar-more"
        data-day-overflow={props.dayLevel ? props.dayKey : undefined}
        style={props.style}
        aria-label={props.accessibleName}
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        tabIndex={props.tabIndex}
        data-stop={props.stop?.id}
        data-col={props.stop?.column}
        data-minute={props.stop?.minute}
        onPointerDown={(event) => {
          event.stopPropagation();
          pressedOpen = list?.matches(POPOVER_OPEN) ?? false;
        }}
        onPointerCancel={() => {
          pressedOpen = false;
        }}
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
      >
        <bdi dir="ltr">+{props.count}</bdi>
      </button>
      <div
        ref={list}
        class="k2b-calendar-popover"
        popover="auto"
        role="dialog"
        tabIndex={-1}
        aria-label={props.label}
        data-kind="more"
        onBeforeToggle={(event) => {
          if (event.newState === "closed" && list?.contains(document.activeElement)) button?.focus({ preventScroll: true });
          setOpen(event.newState === "open");
        }}
      >
        <Show when={open()}>
          <div class="k2b-calendar-day-list">
            <div class="k2b-calendar-day-list__title">{props.label}</div>
            <CalendarOverflowList owner={props.owner} dayKey={props.dayKey}>
              {props.children ?? <DayEntries owner={props.owner} dayKey={props.dayKey} events={props.owner.events} />}
            </CalendarOverflowList>
          </div>
        </Show>
      </div>
    </>
  );
};

/** Unknown-time omissions belong beside the date, rather than in a guessed time window. */
export const CalendarDayOverflow = (props: {
  owner: CalendarOwner;
  dayKey: string;
  events?: readonly CalendarEvent[];
  tabIndex?: number;
  stop?: CalendarStop;
}) => {
  const messages = useCalendarMessages();
  const count = () => props.owner.omittedByDay?.[props.dayKey] ?? 0;
  const label = () =>
    parseDate(props.dayKey, ownerDateConfig(props.owner)).toLocaleDateString(ownerDateConfig(props.owner).locale ?? "en", {
      dateStyle: "full",
      timeZone: ownerDateConfig(props.owner).timeZone,
    });
  return (
    <Show when={Number.isInteger(count()) && count() > 0}>
      <CalendarOverflow
        owner={props.owner}
        dayKey={props.dayKey}
        count={count()}
        label={messages().calendarDayOverflowLabel({ count: count(), label: label() })}
        accessibleName={messages().calendarMoreEventsOn({ count: count(), label: label() })}
        dayLevel
        tabIndex={props.tabIndex}
        stop={props.stop}
      >
        {props.events ? <DayEntries owner={props.owner} events={props.events} /> : undefined}
      </CalendarOverflow>
    </Show>
  );
};
