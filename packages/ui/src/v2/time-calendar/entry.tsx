import { createMemo, For, type JSX, Show } from "solid-js";
import { Icon } from "../icon";
import { type Calendar, useCalendar } from "./calendar";
import { DAY_MINUTES } from "./days";
import type { Entry } from "./entries";
import { entryMessages } from "./entry-messages";
import { eventTone, toneOf, toneStyle } from "./tones";

/** Whether an entry has a ring that checks it off, and whether this reader may press it. */
export const hasRing = ({ event, task }: Entry): boolean => (task || event.done !== undefined) && !event.busy;
export const canCheck = (calendar: Calendar, entry: Entry): boolean =>
  hasRing(entry) && calendar.props.onCheck !== undefined && entry.event.can?.check !== false;

/** Whether this reader may move an entry or change its length. A task has none. */
export const canMove = ({ props }: Calendar, { event }: Entry): boolean =>
  props.onMove !== undefined && !event.busy && event.can?.move !== false;
export const canResize = ({ props }: Calendar, { event, task }: Entry): boolean =>
  props.onResize !== undefined && !task && !event.busy && event.can?.resize !== false;

/** A task whose time has come. One for a whole day has until that day is over. */
export const isOverdue = (calendar: Calendar, entry: Entry): boolean =>
  entry.task && !entry.event.done && (entry.allDay ? entry.to <= calendar.today() * DAY_MINUTES : entry.from <= calendar.now());

/** What a screen reader hears: title, time, place, and everything the picture says with a sign. */
export const entryName = (calendar: Calendar, entry: Entry): string => {
  const words = entryMessages(calendar.words().locale);
  const { done, busy, repeats, flag } = entry.event;
  return [
    calendar.words().name(entry),
    busy && words.onlyBusy,
    done && words.done,
    isOverdue(calendar, entry) && words.overdue,
    repeats && words.repeats,
    !busy && flag?.label,
  ]
    .filter(Boolean)
    .join(", ");
};

export type EntryLook = "bar" | "line" | "card" | "flat" | "block" | "due" | "row";

export type EntryLinkProps = {
  entry: Entry;
  look: EntryLook;
  /** Lines of a card's title, and whether its place shows. */
  lines?: number;
  place?: boolean;
  /** A block without room for the usual letters, and the widths a first picture shows it for (`HourSpot`). */
  tiny?: boolean;
  fits?: string;
  /** When it is, for a row of a list, which is always as high as its title needs. */
  when?: string;
  /** Days it covers here, and whether it goes on outside. */
  days?: number;
  before?: boolean;
  after?: boolean;
  /** Whether the Tab key stops here. */
  tab?: boolean;
  style?: JSX.CSSProperties;
};

/**
 * An entry as a link, so that a middle click opens a new tab, with the ring of a task beside it. `clicks.ts` knows it by
 * `data-entry` and does what a click means.
 */
export const EntryLink = (props: EntryLinkProps) => {
  const calendar = useCalendar();
  const event = () => props.entry.event;
  const card = () => props.look === "card";
  const row = () => props.look === "row";
  const bar = () => props.entry.bar && !props.entry.task;
  const overdue = createMemo(() => isOverdue(calendar, props.entry));
  const ring = createMemo(() => hasRing(props.entry));
  const href = () => (event().busy ? undefined : event().href);
  const time = () => {
    const { from, clockEnd } = props.entry;
    const words = calendar.words();
    return card() && clockEnd !== undefined ? words.times(from, clockEnd) : words.time(from);
  };
  // A block has its title, time and place below each other as well, and one row for all of them with 0 lines.
  const block = () => props.look === "block";
  const tone = () => toneStyle(eventTone(event()));
  const title = () => props.entry.title || calendar.words().messages.untitled;
  const day = () => `${calendar.words().shortDate(props.entry.last)}`;
  const tab = () => (props.tab ? 0 : -1);
  const movable = createMemo(() => canMove(calendar, props.entry));
  // The list of a day has rows of one length, so nothing is pulled there.
  const grips = createMemo(() => props.style !== undefined && (props.look === "bar" || block()) && canResize(calendar, props.entry));
  return (
    <>
      <a
        class="k2-tcal-entry k2-tcal-tone"
        data-entry={props.entry.id}
        data-look={props.look}
        data-before={props.before ? "" : undefined}
        data-after={props.after ? "" : undefined}
        data-flat={block() && !props.lines ? "" : undefined}
        data-tiny={props.tiny ? "" : undefined}
        data-fits={props.fits}
        data-bar={row() && bar() ? "" : undefined}
        data-all-day={props.entry.allDay ? "" : undefined}
        data-days={props.after ? props.days : undefined}
        data-done={event().done ? "" : undefined}
        data-overdue={overdue() ? "" : undefined}
        data-open={calendar.isOpen(props.entry.id) ? "" : undefined}
        data-carried={calendar.carried(props.entry.id)}
        data-movable={movable() ? "" : undefined}
        href={href()}
        role={href() === undefined ? "button" : undefined}
        aria-label={entryName(calendar, props.entry)}
        tabindex={tab()}
        draggable="false"
        style={{ ...tone(), ...props.style }}
      >
        <Show when={ring()} fallback={(props.look === "line" || (row() && !bar())) && <i class="k2-tcal-dot" />}>
          <i class="k2-tcal-ring" />
        </Show>
        <Show when={!props.entry.allDay && (props.look === "line" || props.look === "flat")}>
          <span class="k2-tcal-time">{time()}</span>
        </Show>
        <Show when={row() && !bar() && props.when}>{(when) => <span class="k2-tcal-time">{when()}</span>}</Show>
        <Show when={event().busy}>
          <Icon name="lock" />
        </Show>
        <Show when={!event().busy && event().icon}>{(icon) => <Icon name={icon()} />}</Show>
        <span class="k2-tcal-title" data-lines={card() || block() ? props.lines : undefined}>
          {title()}
        </span>
        <Show when={event().repeats || (!event().busy && (event().dots?.length || event().flag))}>
          <span class="k2-tcal-signs">
            <Show when={event().repeats}>
              <Icon name="repeat" />
            </Show>
            <Show when={!event().busy}>
              <For each={event().dots?.slice(0, 3)}>
                {(color) => <i class="k2-tcal-dot k2-tcal-tone" style={toneStyle(toneOf(color))} />}
              </For>
              <Show when={event().flag}>
                {(flag) => <i class="ti ti-flag-3 k2-icon k2-tcal-flag" data-high={flag().high ? "" : undefined} aria-hidden="true" />}
              </Show>
            </Show>
          </span>
        </Show>
        <Show when={card()}>
          <span class="k2-tcal-time">{time()}</span>
          <Show when={props.place && !event().busy && event().lines?.[0]}>{(place) => <span class="k2-tcal-place">{place()}</span>}</Show>
        </Show>
        <Show when={block()}>
          <BlockTime entry={props.entry} flat={!props.lines} />
          <Show when={props.place && event().lines?.[0]}>{(place) => <span class="k2-tcal-place">{place()}</span>}</Show>
        </Show>
        <Show when={row() && bar() && props.when}>{(when) => <span class="k2-tcal-time">{when()}</span>}</Show>
        <Show when={props.look === "bar" && props.after}>
          <span class="k2-tcal-until">{calendar.words().messages.until({ day: day() })}</span>
        </Show>
        <Show when={grips() && !props.before}>
          <i class="k2-tcal-grip" data-grip="start" />
        </Show>
        <Show when={grips() && !props.after}>
          <i class="k2-tcal-grip" data-grip="end" />
        </Show>
      </a>
      <Show when={canCheck(calendar, props.entry)}>
        <button
          type="button"
          class="k2-tcal-check"
          role="checkbox"
          data-check={props.entry.id}
          data-fits={props.fits}
          aria-checked={event().done ? "true" : "false"}
          aria-label={entryMessages(calendar.words().locale).check({ title: title() })}
          tabindex="-1"
          style={{ top: props.style?.top, left: props.style?.left }}
        />
      </Show>
    </>
  );
};

/** Both ends, or only the beginning where that is too wide. The style sheet knows the width. */
const BlockTime = (props: { entry: Entry; flat: boolean }) => {
  const calendar = useCalendar();
  const from = () => calendar.words().time(props.entry.from);
  const both = () => (props.entry.clockEnd === undefined ? from() : calendar.words().times(props.entry.from, props.entry.clockEnd));
  return (
    <span class="k2-tcal-time">
      <span class="k2-tcal-long">{props.flat ? from() : both()}</span>
      <span class="k2-tcal-short">{calendar.words().narrowTime(props.entry.from)}</span>
    </span>
  );
};
