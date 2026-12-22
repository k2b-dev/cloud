import { swapPage } from "@k2b/ssr/nav";
import { dates as calendar, type DateContext } from "@k2b/stdlib";
import type { JSX } from "solid-js";
import { createMemo, Show } from "solid-js";
import { cssColor } from "../internal/color";
import { AvatarFaces } from "../surfaces/AvatarStack";
import type { CalendarEvent, CalendarEventTimeChange, CalendarProps } from "./Calendar";
import type { NormalizedEvent } from "./calendar-events";
import { useCalendarMessages } from "./calendar-messages";

export type { NormalizedEvent } from "./calendar-events";
export { parseDate, validDate } from "./calendar-events";

/** A keyboard stop of the week grid. */
export type CalendarStop = { id: string; column: number; minute: number };

/** What the built-in views read from the props: they only ever link to built-in views. */
export type CalendarOwner = Omit<CalendarProps, "view" | "customViews" | "children"> & {
  /** The calendar's clock, which ticks every minute; an open entry in the past is overdue. */
  calendarNow?: () => Date;
  /** Without `onEventActivate`: opens the calendar's own detail of an entry beside the element that opened it. */
  openEventDetail?: (event: CalendarEvent, anchor: HTMLElement) => void;
};

/** Ends a drag of an entry at `next`: a copy when Alt was held and the owner copies (#922), else a move. */
export const dropEntry = (
  owner: Pick<CalendarOwner, "onEventDrop" | "onEventCopy">,
  event: CalendarEvent,
  next: CalendarEventTimeChange,
  copy: boolean,
): void => {
  if (copy && owner.onEventCopy) owner.onEventCopy(event, next);
  else owner.onEventDrop?.(event, next);
};

/** `data` keys the calendar writes as `data-*` attributes: camelCase letters and digits, none of the calendar's own. */
const DATA_KEY = /^[a-z][a-zA-Z0-9]*$/;
export const eventDataAttributes = (data: CalendarEvent["data"]): Record<string, string> => {
  const attributes: Record<string, string> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (!DATA_KEY.test(key) || key.startsWith("calendar") || typeof value !== "string") continue;
    attributes[`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] = value;
  }
  return attributes;
};

/** An open to-do or deadline whose time has passed. */
export const isOverdue = (event: CalendarEvent & { sourceStartDate?: Date; sourceEndDate?: Date }, now: Date | undefined): boolean => {
  if (event.checked !== false || !now) return false;
  const start = event.sourceStartDate?.getTime() ?? Number.NaN;
  const end = event.sourceEndDate?.getTime() ?? start;
  return Math.max(start, end) <= now.getTime();
};

export const ownerDateConfig = (owner: CalendarOwner): DateContext => ({
  ...owner.dateConfig,
  timeZone: owner.timeZone ?? owner.dateConfig?.timeZone,
  firstDayOfWeek: owner.firstDayOfWeek ?? owner.dateConfig?.firstDayOfWeek ?? owner.dateConfig?.weekStartsOn ?? 1,
});

export const formatTime = (date: Date, context?: DateContext): string => calendar.formatTime(date, context);

export const eventHref = (props: CalendarOwner, event: CalendarEvent): string | undefined => props.getEventHref?.(event) ?? event.href;

/** Places a calendar popover below its anchor when there is room and above it otherwise, inside the viewport. */
export const placeCalendarPopover = (anchor: Element | DOMRect, popover: HTMLElement): void => {
  const margin = 8;
  const gap = 4;
  const rect = anchor instanceof Element ? anchor.getBoundingClientRect() : anchor;
  const width = Math.min(popover.offsetWidth || 288, window.innerWidth - margin * 2);
  const height = popover.offsetHeight;
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  const roomBelow = window.innerHeight - rect.bottom - gap - margin;
  const above = height > roomBelow && rect.top - gap - margin > roomBelow;
  const top = above ? Math.max(margin, rect.top - height - gap) : Math.min(rect.bottom + gap, window.innerHeight - height - margin);
  popover.style.left = `${left}px`;
  popover.style.top = `${Math.max(margin, top)}px`;
};

/** Follows a calendar link the way the calendar's own links do: through the host's navigation when it has one. */
export const followCalendarHref = (owner: CalendarOwner, href: string): void => {
  if (owner.onNavigateHref) owner.onNavigateHref(href);
  else void swapPage(href);
};

export const EventChip = (props: {
  event: NormalizedEvent;
  owner: CalendarOwner;
  href?: string;
  compact?: boolean;
  fill?: boolean;
  moving?: boolean;
  /** The complete title and date range for the accessible description, for example with the dates a long event spans. */
  label?: string;
  /** A bar of a long event that goes on before or after the week row it sits in. */
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  /** Month view: an all-day or multi-day entry drawn as a bar. */
  bar?: boolean;
  /** Short dates at the torn ends of a bar, where it continues in another week row. */
  hintStart?: string;
  hintEnd?: string;
  /** Month view: the start time before the title. */
  leadingTime?: string;
  /** Day and week views: what is left of a running event, such as "27 min left". */
  remaining?: string;
  /** Day and week views: the calendar draws the event's checkbox beside the chip. */
  checkbox?: boolean;
  /** Day and week views with `dayHours`: the chip is a band, a deadline, or an all-day entry of a timeline. */
  timeline?: boolean;
  /** Text after the content, such as the time of a deadline. */
  trailing?: JSX.Element;
  /** Day and week views: the time as they write it, such as "10:30–11:15", shown whatever the length. */
  timeLabel?: string;
  /**
   * Day and week views: the end after `timeLabel`, such as "–11:15". The start, the end and what is left of a running
   * entry are then pieces of their own: a narrow band drops a piece whole instead of cutting a time inside its digits.
   */
  timeEnd?: string;
  /** Day view: a band tall enough shows its place below the time. */
  showLocation?: boolean;
  /** Week view: the grid's one tab stop decides which chip takes Tab. */
  tabIndex?: number;
  /** A keyboard stop of the week grid: its id, its day column, and its minute for moving between columns. */
  stop?: CalendarStop;
  /** Day and week views: Space on the chip checks the box the calendar draws beside it, as on the box itself. */
  onCheck?: () => void;
  onMovePointerDown?: (event: PointerEvent, onActivate: () => void) => void;
  /** Day and week views: the keys that move or lengthen the entry, as `aria-keyshortcuts` names them. */
  moveKeys?: string;
  /** What those keys do; true when a key changed the entry. */
  onMoveKey?: (event: KeyboardEvent) => boolean;
  /** How many faces of the attendees fit: up to three in a band, one in the day list, none by default. */
  faces?: number;
  /** Shows how many links the entry has, where there is room beside the title or time. */
  linkCount?: boolean;
}): JSX.Element => {
  const messages = useCalendarMessages();
  const dateConfig = createMemo(() => ownerDateConfig(props.owner));
  const color = () => props.event.color ?? "blue";
  const selected = () => Boolean(props.owner.selectedEventId) && props.owner.selectedEventId === props.event.id;
  const accent = () => cssColor(props.event.colorHex);
  const style = () => (accent() ? { "--k2b-calendar-accent": accent() } : undefined);
  const activate = (anchor: HTMLElement) => {
    if (props.owner.onEventActivate) props.owner.onEventActivate(props.event);
    else props.owner.openEventDetail?.(props.event, anchor);
  };
  const isInteractive = () => Boolean(props.owner.onEventActivate ?? props.owner.openEventDetail);
  const done = () => props.event.checked === true;
  const overdue = () => isOverdue(props.event, props.owner.calendarNow?.());
  const attendees = () => props.event.attendees ?? [];
  const links = () => props.event.links ?? [];
  const shownFaces = () => (props.faces ? attendees().slice(0, props.faces) : []);
  const durationHours = () => (props.event.endDate.getTime() - props.event.startDate.getTime()) / 3_600_000;
  const short = () => Boolean(props.fill && !props.event.allDay && durationHours() < 0.75);
  const showTime = () => (props.timeLabel ? !props.event.allDay : !props.event.allDay && !props.compact && durationHours() >= 0.75);
  const showLocation = () =>
    Boolean(props.event.location && (props.showLocation ?? (!props.compact && !props.timeLabel && durationHours() >= 1.25)));
  const showDescription = () =>
    Boolean(
      props.event.description?.trim() && props.fill && !props.timeLabel && !props.event.allDay && !props.compact && durationHours() >= 1.5,
    );
  const timeLabel = () =>
    props.timeLabel ?? `${formatTime(props.event.startDate, dateConfig())} - ${formatTime(props.event.endDate, dateConfig())}`;
  const accessibleDescription = () => {
    const label = props.label
      ? props.label
      : props.event.allDay
        ? props.event.title
        : props.event.endDate.getTime() <= props.event.startDate.getTime()
          ? // A deadline is a moment, not a span: it names one time.
            `${props.event.title}, ${formatTime(props.event.startDate, dateConfig())}`
          : messages().calendarEventTime({
              title: props.event.title,
              start: formatTime(props.event.startDate, dateConfig()),
              end: formatTime(props.event.endDate, dateConfig()),
            });
    return [
      label,
      props.remaining,
      done() ? messages().calendarStateDone : overdue() ? messages().calendarStateOverdue : undefined,
      attendees().length ? messages().calendarPeopleCount({ count: attendees().length }) : undefined,
      links().length ? messages().calendarLinkCount({ count: links().length }) : undefined,
      props.event.accessibleDetail,
    ]
      .filter(Boolean)
      .join(", ");
  };
  const renderedEvent = () =>
    props.owner.renderEvent?.(props.event, {
      compact: props.compact ?? false,
      fill: props.fill ?? false,
      start: props.event.startDate,
      end: props.event.endDate,
      allDay: props.event.allDay ?? false,
      durationHours: durationHours(),
      timeLabel: `${timeLabel()}${props.timeEnd ?? ""}`,
      leadingTime: props.leadingTime,
      remaining: props.remaining,
      checkbox: props.checkbox ?? false,
      timeline: props.timeline ?? false,
    });
  // Faces and the link count only take room the title and time leave; they carry no text of their own.
  const icon = () => (props.event.icon ? <i class={`k2b-calendar-event__icon ${props.event.icon}`} aria-hidden="true" /> : undefined);
  const metaText = () => (
    <>
      <Show when={showTime()}>
        <Show when={props.timeEnd} fallback={timeLabel()}>
          {/* a zero-width space: a place to wrap before the start, so a band too narrow for it shows no time */}
          {"​"}
          <span class="k2b-calendar-event__piece">{timeLabel()}</span>
          <span class="k2b-calendar-event__piece">{props.timeEnd}</span>
        </Show>
      </Show>
      <Show when={props.remaining}>
        <span class="k2b-calendar-event__remaining" classList={{ "k2b-calendar-event__piece": Boolean(props.timeEnd) }}>
          {showTime() ? ` · ${props.remaining}` : props.remaining}
        </span>
      </Show>
    </>
  );
  const hasExtras = () => shownFaces().length > 0 || Boolean(props.linkCount && links().length > 0);
  const extras = () =>
    hasExtras() ? (
      <span class="k2b-calendar-event__extras" aria-hidden="true">
        <Show when={shownFaces().length > 0}>
          <AvatarFaces people={shownFaces()} total={(props.faces ?? 0) > 1 ? attendees().length : undefined} max={props.faces} />
        </Show>
        <Show when={props.linkCount && links().length > 0}>
          <span class="k2b-calendar-event__links">
            <i class="ti ti-link" />
            {links().length}
          </span>
        </Show>
      </span>
    ) : undefined;
  const defaultContent = (
    <>
      {/* The icon leads the entry: before the month view's start time, else inside the title, which a band wraps. */}
      <Show when={props.leadingTime}>
        {icon()}
        <span class="k2b-calendar-event__time">{props.leadingTime}</span>
      </Show>
      <span class="k2b-calendar-event__title">
        <Show when={!props.leadingTime}>{icon()}</Show>
        {props.event.title}
      </span>
      <Show
        when={hasExtras()}
        fallback={
          <Show when={showTime() || props.remaining}>
            <span class="k2b-calendar-event__meta" data-pieces={props.timeEnd ? "" : undefined}>
              {metaText()}
            </span>
          </Show>
        }
      >
        <span class="k2b-calendar-event__row">
          <Show when={showTime() || props.remaining}>
            <span class="k2b-calendar-event__meta" data-pieces={props.timeEnd ? "" : undefined}>
              {metaText()}
            </span>
          </Show>
          {extras()}
        </span>
      </Show>
      <Show when={showLocation()}>
        <span class="k2b-calendar-event__meta">{props.event.location}</span>
      </Show>
      <Show when={showDescription()}>
        <span class="k2b-calendar-event__description">{props.event.description}</span>
      </Show>
    </>
  );
  const content = () => (
    <>
      <Show when={props.hintStart}>
        <span class="k2b-calendar-event__hint" data-edge="start" aria-hidden="true">
          {props.hintStart}
        </span>
      </Show>
      {renderedEvent() ?? defaultContent}
      <Show when={props.hintEnd}>
        <span class="k2b-calendar-event__hint" data-edge="end" aria-hidden="true">
          {props.hintEnd}
        </span>
      </Show>
      {props.trailing}
    </>
  );
  const isActionable = () => isInteractive() || Boolean(props.onMovePointerDown);
  let suppressClickUntil = 0;
  const onClick = (event: MouseEvent) => {
    if (performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!isInteractive() || props.owner.eventActivation === "double") return;
    // A link with a modifier or another button still opens where the reader asked, such as in a new tab.
    if (props.href && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    event.stopPropagation();
    activate(event.currentTarget as HTMLElement);
  };
  const onDoubleClick = (event: MouseEvent) => {
    if (!isInteractive() || props.owner.eventActivation !== "double") return;
    event.preventDefault();
    event.stopPropagation();
    activate(event.currentTarget as HTMLElement);
  };
  /** Space on an entry with a box checks it; Enter still opens the entry. Alt with an arrow moves it where it can. */
  const onCheckKeyDown = (event: KeyboardEvent) => {
    if (props.moveKeys && props.onMoveKey?.(event)) return true;
    if (event.key !== " " || !props.onCheck || event.altKey || event.ctrlKey || event.metaKey) return false;
    event.preventDefault();
    props.onCheck();
    return true;
  };
  const onButtonKeyDown = (event: KeyboardEvent) => {
    if (onCheckKeyDown(event) || !isInteractive() || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    activate(event.currentTarget as HTMLElement);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (props.onMovePointerDown) event.stopPropagation();
    props.onMovePointerDown?.(event, () => {
      suppressClickUntil = performance.now() + 400;
    });
  };
  const attributes = () => ({
    class: "k2b-calendar-event",
    "data-calendar-event": "",
    "data-color": accent() ? undefined : color(),
    "data-selected": selected() ? "true" : undefined,
    "data-compact": props.compact ? "true" : undefined,
    "data-fill": props.fill ? "true" : undefined,
    "data-short": short() ? "true" : undefined,
    "data-moving": props.moving ? "true" : undefined,
    "data-continues-before": props.continuesBefore ? "true" : undefined,
    "data-continues-after": props.continuesAfter ? "true" : undefined,
    "data-bar": props.bar ? "true" : undefined,
    "data-display": props.event.display,
    "data-done": done() ? "true" : undefined,
    "data-overdue": overdue() ? "true" : undefined,
    ...eventDataAttributes(props.event.data),
    "data-stop": props.stop?.id,
    "data-col": props.stop?.column,
    "data-minute": props.stop?.minute,
    "aria-keyshortcuts": props.moveKeys,
    "data-move-entry": props.moveKeys ? props.event.id : undefined,
    style: style(),
    // Visible content names the entry, including custom content and its actual time format. The full range and
    // nonvisual state supplement it as a description instead of replacing that name (WCAG 2.5.3).
    "aria-description": accessibleDescription(),
  });

  return props.href ? (
    <a
      {...attributes()}
      href={props.href}
      data-interactive={isInteractive() ? "true" : undefined}
      tabIndex={props.tabIndex}
      draggable={props.onMovePointerDown ? false : undefined}
      onClick={onClick}
      onDblClick={onDoubleClick}
      onDragStart={props.onMovePointerDown ? (event) => event.preventDefault() : undefined}
      onPointerDown={onPointerDown}
      onKeyDown={onCheckKeyDown}
    >
      {content()}
    </a>
  ) : isActionable() ? (
    <button
      {...attributes()}
      type="button"
      data-interactive="true"
      tabIndex={props.tabIndex}
      onClick={onClick}
      onDblClick={onDoubleClick}
      onPointerDown={onPointerDown}
      onKeyDown={onButtonKeyDown}
    >
      {content()}
    </button>
  ) : (
    <div {...attributes()} role="group" tabIndex={props.tabIndex} onKeyDown={onCheckKeyDown}>
      {content()}
    </div>
  );
};

let measureContext: CanvasRenderingContext2D | null | undefined;
/** The width of a text in a font, from a canvas, so a bar can tell whether its title leaves room for a date hint. */
export const textWidth = (text: string, font: string): number => {
  measureContext ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!measureContext) return Number.POSITIVE_INFINITY;
  measureContext.font = font;
  return measureContext.measureText(text).width;
};
