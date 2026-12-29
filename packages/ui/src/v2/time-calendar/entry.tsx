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
  hasRing(entry) && calendar.props.onCheck !== undefined && entry.event.can?.check !== false && !calendar.isMade(entry.id);

/** Lies over whole days. A task keeps its ring instead. */
const isBar = ({ bar, task }: Entry): boolean => bar && !task;

/** Whether this reader may move an entry or change its length. A task has none. */
export const canMove = ({ props, isMade }: Calendar, { id, event }: Entry): boolean =>
  props.onMove !== undefined && !event.busy && event.can?.move !== false && !isMade(id);
export const canResize = ({ props, isMade }: Calendar, { id, event, task }: Entry): boolean =>
  props.onResize !== undefined && !task && !event.busy && event.can?.resize !== false && !isMade(id);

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
    calendar.isMade(entry.id) && words.saving,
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
  /** When it is, for a row of a list, which is always as high as its title needs. */
  when?: string;
  /** A block without room for the usual letters, and the widths a first picture shows it for (`HourSpot`). */
  tiny?: boolean;
  /** A task whose words stand above its line, because the day ends below it. */
  above?: boolean;
  fits?: string;
  /** Days it covers here, and whether it goes on outside. */
  days?: number;
  before?: boolean;
  after?: boolean;
  /** Only the first picture: the title may turn out to have one line, which the style sheet cuts with dots. */
  first?: boolean;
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
  const overdue = createMemo(() => isOverdue(calendar, props.entry));
  // A block has its title, time and place below each other as well, and one row for all of them with 0 lines.
  const block = () => props.look === "block";
  const title = () => props.entry.title || calendar.words().messages.untitled;
  // A week holds hundreds of entries, so the parts of one are drawn together instead of each listening by itself.
  const shown = createMemo(
    () => ({
      entry: props.entry,
      look: props.look,
      lines: props.lines,
      place: props.place,
      after: props.after,
      when: props.when,
      first: props.first,
      words: calendar.words(),
    }),
    undefined,
    {
      equals: (a, b) =>
        a.entry === b.entry &&
        a.look === b.look &&
        a.lines === b.lines &&
        a.place === b.place &&
        a.after === b.after &&
        a.when === b.when &&
        a.first === b.first &&
        a.words === b.words,
    },
  );
  const parts = createMemo(() => {
    const { entry, look, lines, place, after, when, first, words } = shown();
    const { event, from, clockEnd, allDay, last } = entry;
    const { busy, icon, repeats } = event;
    const [card, block, row, bar] = [look === "card", look === "block", look === "row", isBar(entry)];
    // A row says its time in front, and a bar in it behind its name. Without a time the place for it stays free.
    const said = row && (when !== undefined || !bar) ? <span class="k2-tcal-time">{when}</span> : undefined;
    const [dots, flag] = busy ? [] : [event.dots, event.flag];
    const time = card && clockEnd !== undefined ? words.times(from, clockEnd) : words.time(from);
    const where = (card || block || row) && place && !busy ? event.lines?.[0] : undefined;
    const isDotted = look === "line" || (row && !bar);
    const mark = hasRing(entry) ? <i class="k2-tcal-ring" /> : isDotted ? <i class="k2-tcal-dot" /> : undefined;
    const before = !allDay && (look === "line" || look === "flat") ? <span class="k2-tcal-time">{time}</span> : bar ? undefined : said;
    const sign = busy ? <Icon name="lock" /> : icon ? <Icon name={icon} /> : undefined;
    const titleLines = card || block ? lines : undefined;
    const text = entry.title || words.messages.untitled;
    const name = (
      <span class="k2-tcal-title" data-lines={titleLines} data-line={first && card ? text : undefined}>
        {text}
      </span>
    );
    const signs = (repeats || dots?.length || flag) && (
      <span class="k2-tcal-signs">
        <Show when={repeats}>
          <Icon name="repeat" />
        </Show>
        <For each={dots?.slice(0, 3)}>{(color) => <i class="k2-tcal-dot k2-tcal-tone" style={toneStyle(toneOf(color))} />}</For>
        <Show when={flag}>
          {(flag) => <i class="ti ti-flag-3 k2-icon k2-tcal-flag" data-high={flag().high ? "" : undefined} aria-hidden="true" />}
        </Show>
      </span>
    );
    const below = card ? (
      <span class="k2-tcal-time">{time}</span>
    ) : block ? (
      <BlockTime entry={entry} flat={!lines} />
    ) : bar ? (
      said
    ) : undefined;
    const spot = where ? <span class="k2-tcal-place">{where}</span> : undefined;
    const until =
      look === "bar" && after ? <span class="k2-tcal-until">{words.messages.until({ day: words.shortDate(last) })}</span> : undefined;
    return [mark, before, sign, name, row && spot, signs, below, !row && spot, until];
  });
  const name = createMemo(() => entryName(calendar, props.entry));
  const href = () => (props.entry.event.busy ? undefined : props.entry.event.href);
  // Nothing can be put down in the list and in the year, so nothing there says that it can be picked up.
  const movable = createMemo(() => !["list", "year"].includes(calendar.view()) && canMove(calendar, props.entry));
  // The list of a day has rows of one length, so nothing is pulled there.
  const grips = createMemo(
    () => props.style !== undefined && (props.look === "bar" || props.look === "block") && canResize(calendar, props.entry),
  );
  return (
    <>
      <a
        class="k2-tcal-entry k2-tcal-tone"
        data-entry={props.entry.id}
        data-look={props.look}
        data-before={props.before ? "" : undefined}
        data-after={props.after ? "" : undefined}
        data-bar={props.look === "row" && isBar(props.entry) ? "" : undefined}
        data-flat={block() && !props.lines ? "" : undefined}
        data-tiny={props.tiny ? "" : undefined}
        data-above={props.above ? "" : undefined}
        data-fits={props.fits}
        data-all-day={props.entry.allDay ? "" : undefined}
        data-days={props.after ? props.days : undefined}
        data-done={props.entry.event.done ? "" : undefined}
        data-overdue={overdue() ? "" : undefined}
        data-open={calendar.isOpen(props.entry.id) ? "" : undefined}
        data-carried={calendar.carried(props.entry.id)}
        data-movable={movable() ? "" : undefined}
        data-saving={calendar.isMade(props.entry.id) ? "" : undefined}
        href={href()}
        role={href() === undefined ? "button" : undefined}
        aria-label={name()}
        tabindex={props.tab ? 0 : -1}
        draggable="false"
        style={{ ...toneStyle(eventTone(props.entry.event)), ...props.style }}
      >
        {parts()}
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
          aria-checked={props.entry.event.done ? "true" : "false"}
          aria-label={entryMessages(calendar.words().locale).check({ title: title() })}
          tabindex="-1"
          style={{
            top: props.style?.top,
            left: props.style?.left,
            "--tcal-fits": props.style?.["--tcal-fits"],
            // Never beyond its own block, because what lies there belongs to another entry.
            height: block() && props.style?.height ? `min(20px, ${props.style.height})` : undefined,
          }}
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
