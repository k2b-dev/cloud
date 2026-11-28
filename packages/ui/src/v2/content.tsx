import { Link } from "@k2b/ssr/nav";
import {
  type Accessor,
  createComputed,
  createContext,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { renderSafeMarkdown } from "../content/MarkdownView";
import { useLocale } from "../intl/locale";
import { useBehaviorMessages } from "./behavior/messages";
import { useGrip } from "./behavior/resize";
import { announceBranch, announceText, type TreegridRow, treegridStep } from "./behavior/treegrid";
import { ActionButton, CopyButton } from "./button";
import { MarkCheck } from "./controls";
import { linkOr } from "./link";
import { Avatar, custom, Dot, Icon, Mark, type MarkProps } from "./marks";
import { carry } from "./row-drag";
import { Empty, type EmptyProps, Loading, LoadingStatus, PlaceholderValue } from "./states";
import type { TypeRole } from "./tokens";
import { useTreeMessages } from "./tree-messages";
import { type Action, type ColumnWidth, columnPx, draggable, type OnNavigate, type Person, type Status } from "./types";
import { createVirtualWindow, SERVER_ROWS } from "./virtual";

// ── Text ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type TextProps = {
  /**
   * One of the four type roles. Without one, text takes the role of its place (13/20 in a pane, the role of the
   * sentence it stands in). (Named `type`, not `role`, so it never reads as an ARIA role.)
   */
  type?: TypeRole;
  /**
   * Emphasis is a weight, never a size: `strong` (600) stresses a word, `medium` (500) lets a state or an amount stand
   * out a little, such as "Quittung offen".
   */
  weight?: "medium" | "strong";
  /** The muted ink, for a second voice beside the main text. */
  muted?: boolean;
  /**
   * Words read sign by sign, such as a route, a path or an ID: monospace, in the size of its place (as a `Facts`
   * value with `mono`).
   */
  mono?: boolean;
  /**
   * A colour of meaning, never decoration. `app` is the app's ink (the page's own accent with `Workspace accent`),
   * readable at 4.5:1 on the surface and on the app's tint: for what belongs to it, such as the hero's state.
   */
  tone?: Status | "ai" | "draft" | "app";
  /** The words lead to this page: they keep the ink of the text and are underlined (blue is only the main action). */
  href?: string;
  /**
   * The full words as a tooltip, for text its place may cut (a long title in a head): the same words, never a hint
   * of something else.
   */
  title?: string;
  /** The words. */
  children: JSX.Element;
};

const typeClass = { meta: "k2-t-meta", row: "k2-t-row", body: "k2-t-body", lead: "k2-t-lead" } as const;
const weightClass = { medium: "k2-medium", strong: "k2-strong" } as const;

/**
 * Text in one of the four type roles. Standing in the flow of a column (a pane, a band, a section, a group) it is a
 * block that carries the text edge itself; anywhere else (a bar, a row, a sentence) it runs inline, and in a bar it is
 * cut to one line with "…". The stylesheet decides by place, so text passed as data behaves the same.
 */
export const Text = (props: TextProps) => {
  // made once and read from here: reading `children` again would make its JSX again
  const words = resolveChildren(() => props.children);
  return (
    <Dynamic
      component={props.href ? "a" : "span"}
      href={props.href}
      class={`k2-text${props.type ? ` ${typeClass[props.type]}` : ""}${props.weight ? ` ${weightClass[props.weight]}` : ""}${props.muted ? " k2-muted" : ""}${props.href ? " k2-link" : ""}`}
      data-k2-part="Text"
      data-type={props.type}
      data-tone={props.tone}
      data-mono={props.mono ? "" : undefined}
      // the full words the app gives; a title (the lead of a head) may be cut where it has no room, so it says all of
      // its words on hover without them
      title={props.title ?? (props.type === "lead" && typeof words() === "string" ? String(words()) : undefined)}
    >
      {words()}
    </Dynamic>
  );
};

export type CutProps = {
  /** The words, such as an address or a file name. */
  text: string;
  /**
   * What stays whole at the end when the words have no room: an address keeps its domain ("@example.com"), a file
   * name its last letters and extension ("v12.3.pdf").
   */
  keep: "domain" | "extension";
};

/** How many characters at the end of `text` stay whole (see `CutProps.keep`). */
export const cutTail = (text: string, keep: CutProps["keep"]): number => {
  if (keep === "domain") {
    const at = text.lastIndexOf("@");
    return at > 0 ? text.length - at : 0;
  }
  const extension = /\.[\p{L}\p{N}]{1,8}$/u.exec(text);
  if (!extension) return 0;
  // the extension and a few letters before it (whole characters), so a version ("v12.3") survives the cut
  const before = Array.from(text.slice(0, text.length - extension[0].length))
    .slice(-6)
    .join("");
  return extension[0].length + before.length;
};

/**
 * Words cut in the middle where they have no room, so their end stays readable: "bob.lange-adr…@example.com",
 * "Angebot_Holzwerk…nal_v3.pdf". Their whole words show on hover. Use it for addresses and file names in a row,
 * a tile or a head; other text is cut at its end by the place it stands in.
 */
export const Cut = (props: CutProps) => {
  const split = () => props.text.length - cutTail(props.text, props.keep);
  const head = () => props.text.slice(0, split());
  return (
    <span class="k2-midcut" title={props.text}>
      {/* a start of a few letters is never cut: "…" would stand for nearly all of it */}
      <Show when={head()}>
        <span data-whole={Array.from(head()).length <= 4 ? "" : undefined}>{head()}</span>
      </Show>
      <Show when={split() < props.text.length}>
        <span>{props.text.slice(split())}</span>
      </Show>
    </span>
  );
};

/** The links reading text may carry; any other target shows as text. */
const proseLinks = ["https:", "http:", "mailto:"] as const;

export type ProseProps = {
  /**
   * Short text a person wrote, such as a comment: a heading is no larger than the text, and in Markdown a table shows
   * its rows as lines of text. Images show their words as always; links and inline code stay.
   */
  compact?: boolean;
} & (
  | {
      /**
       * Text in Markdown, such as a message. Raw HTML in it shows as text; links lead only to web pages and mail
       * addresses; images show their words, they load nothing.
       */
      markdown: string;
      children?: never;
    }
  | {
      markdown?: never;
      /** Reading text as elements, when it is not Markdown. */
      children: JSX.Element;
    }
);

/** Reading text: 14/22, a measure of 720 px, headings at 16 and 18. It carries the text edge itself. */
export const Prose = (props: ProseProps) => {
  const locale = useLocale();
  return (
    <Show
      when={props.markdown !== undefined}
      fallback={
        <div class="k2-prose" data-k2-part="Prose" data-k2-prose="" data-compact={props.compact ? "" : undefined}>
          {props.children}
        </div>
      }
    >
      <div
        class="k2-prose"
        data-k2-part="Prose"
        data-k2-prose=""
        data-compact={props.compact ? "" : undefined}
        innerHTML={renderSafeMarkdown(props.markdown ?? "", {
          locale: locale(),
          allowImages: false,
          allowTables: !props.compact,
          linkProtocols: proseLinks,
        })}
      />
    </Show>
  );
};

export type InlineProps = { children: JSX.Element };

/**
 * One line of things with the one fixed gap of 8 px. In a column it carries the text edge itself. In a column narrower
 * than 480 px it wraps onto more lines instead of cutting a thing; in a bar it flows together with the bar's end.
 */
export const Inline = (props: InlineProps) => (
  <div class="k2-inline" data-k2-part="Inline">
    {props.children}
  </div>
);

// ── Facts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type Fact = {
  /** The quiet label before the value. */
  label: string;
  /** The value: words, a `Chip` or a link. */
  value: JSX.Element;
  /** A quiet word under the value, such as "Standard". */
  hint?: string;
  /** Offers a copy button at the value; the text that is copied. */
  copy?: string;
  /**
   * A value to be read sign by sign, such as a token, a key or an ID: monospace, it breaks at any sign instead of
   * mid-word, and one click selects all of it for copying.
   */
  mono?: boolean;
};

export type FactsProps = {
  /** The labels with their values, in their order. */
  items: readonly Fact[];
  /** All facts on one line, labels quiet before their values. */
  inline?: boolean;
  /** At the end of the inline line, such as "Print". */
  end?: JSX.Element;
  /**
   * The values are on their way: a quiet bar lies on each, while labels, hints and copy buttons (not yet usable) stay.
   * A value that is there (a refresh) keeps its exact room unseen under the bar, its lines, chips and wrapping; a value
   * not there yet (`""`, `undefined`) is a bar of one line. So nothing moves when they come. Assistive technology
   * hears "Wird geladen…" at each value. Give the labels the values will have, and `copy` (an empty string is
   * enough) where a value will have it.
   */
  loading?: boolean;
};

/**
 * Values with their labels: label 12 quiet, value 13, 32 px a row, copy at the value. The label column is as wide as
 * the longest label, at least 80 px and at most 160 px.
 */
export const Facts = (props: FactsProps) => {
  // A list of pairs (dt, dd); a copy button stands inside its value, the end of an inline line beside the list.
  const list = (part?: string) => (
    <dl class="k2-facts" data-k2-part={part} data-inline={props.inline ? "" : undefined} aria-busy={props.loading ? "true" : undefined}>
      <For each={props.items}>
        {(item) => (
          <div class="k2-fact-pair">
            <dt>{item.label}</dt>
            <dd>
              <span class="k2-fact-value" data-mono={item.mono ? "" : undefined}>
                <Show when={!props.loading} fallback={<PlaceholderValue>{item.value}</PlaceholderValue>}>
                  {item.value}
                </Show>
                <Show when={item.hint}>
                  <small>{item.hint}</small>
                </Show>
              </span>
              {/* while the value is on its way its copy button stands, not yet usable, so nothing moves when it comes */}
              <Show when={!props.inline && (props.loading ? item.copy !== undefined : item.copy)}>
                <CopyButton label={item.label} value={item.copy ?? ""} disabled={props.loading} />
              </Show>
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
  const end = resolveChildren(() => props.end);
  return (
    <Show when={props.inline && end() !== undefined} fallback={list("Facts")}>
      <div class="k2-facts-line" data-k2-part="Facts">
        {list()}
        <div class="k2-facts-end">{end()}</div>
      </div>
    </Show>
  );
};

// ── Row and List ─────────────────────────────────────────────────────────────────────────────────────────────────

const ListContext = createContext(false);
/** Where a row of a list of items stands in the whole list, for assistive technology ("3 of 1,000"). */
const ListItemContext = createContext<{ index: () => number; size: () => number }>();

/** A list of a few rows, written out. */
type WrittenList = {
  /** The entries, each a `Row`. */
  children: JSX.Element;
  items?: never;
  rowKey?: never;
  row?: never;
  total?: never;
  controller?: never;
  group?: never;
};

/** The group of an item in a list of items: its stable key, its words and a quiet count. */
export type ListGroup = { key: string; label: string; count?: string };

/** What an app may ask of a list of items: a row that is not in the page now, such as the row to give the focus back to. */
export type ListController = {
  /** Brings the item with this key into view and gives back its row; null for a key the list does not hold. Call it from
   * an event or `onMount`: inside a reactive batch or effect the new rows are not in the page yet. */
  reveal: (key: string) => HTMLElement | null;
};

/**
 * A list of items that can grow without end, such as conversations: only the rows in view and a margin around them
 * are in the page (see `createVirtualWindow`), the server renders the first rows, and each row says where it stands.
 */
type ItemList<T> = {
  /** All loaded items, in order. */
  items: readonly T[];
  /** The stable key of an item. */
  rowKey: (item: T) => string;
  /**
   * The `Row` of an item, made once per key while it is in the page. `item` reads the item now: a new object with the
   * same key (a refresh, a page more, a memo that maps the items anew) keeps the row, its focus and what runs in it,
   * and only what reads `item()` follows (review of #4211).
   */
  row: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
  /**
   * The group an item belongs to, such as its day: items of one group follow one another, and a head stands before
   * the first of them (its words in 600 and a quiet count, no band, no line).
   */
  group?: (item: T) => ListGroup;
  /** Receives the list's controller once it is in the page (see `ListController`). */
  controller?: (list: ListController) => void;
  /** How many items the whole list has, when more than are loaded; the rows count against it. */
  total?: number;
  children?: never;
};

export type ListProps<T = unknown> = (WrittenList | ItemList<T>) & {
  /** A name for the list, for assistive technology. */
  label?: string;
  /**
   * The colour of the app the rows belong to, for the tint of the open row, such as rows of the files
   * app inside another app; the app of the page by default.
   */
  color?: string;
};

/**
 * Rows that come or go above the place someone works on (a new mail on top) leave that place where it was: the
 * focused row, else the first visible one, keeps its distance to the top of the column. When that row goes itself,
 * the row after it takes its place, else the row before it keeps its own. Browsers with CSS scroll anchoring already
 * hold the place, so nothing moves twice there; Safari ships none. At the very top nothing is held, so a new row shows
 * up there. (As v1's `MailConversationList`.)
 */
const keepPlace = (list: HTMLElement) => {
  const scroller = list.closest<HTMLElement>(".k2-scroll");
  if (!scroller || typeof MutationObserver === "undefined") return;
  type Place = { row: HTMLElement; top: number };
  let held: { place: Place; next?: Place; previous?: Place } | null = null;
  const isRow = (node: Node | null): node is HTMLElement => node instanceof HTMLElement && node.matches(".k2-row");
  const hold = () => {
    const view = scroller.getBoundingClientRect();
    const placeOf = (row: HTMLElement): Place => ({ row, top: row.getBoundingClientRect().top - view.top });
    const visible = (row: HTMLElement) => {
      const box = row.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    };
    const focused = document.activeElement?.closest<HTMLElement>(".k2-row");
    const row =
      scroller.scrollTop <= 0
        ? undefined
        : focused && focused.parentElement === list && visible(focused)
          ? focused
          : Array.from(list.children).find((each) => isRow(each) && each.getBoundingClientRect().top >= view.top);
    if (!row || !isRow(row)) {
      held = null;
      return;
    }
    const next = row.nextElementSibling;
    const previous = row.previousElementSibling;
    held = {
      place: placeOf(row),
      // the row after it would take its place, the row before it keeps its own
      next: isRow(next) ? { row: next, top: placeOf(row).top } : undefined,
      previous: isRow(previous) ? placeOf(previous) : undefined,
    };
  };
  const changed = (records: MutationRecord[]) => {
    if (!records.some((record) => [...record.addedNodes, ...record.removedNodes].some(isRow))) return;
    const place = [held?.place, held?.next, held?.previous].find((each) => each?.row.isConnected);
    if (place) {
      const moved = place.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.top;
      if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
    }
    hold();
  };
  const rows = new MutationObserver(changed);
  rows.observe(list, { childList: true });
  scroller.addEventListener("scroll", hold, { passive: true });
  scroller.addEventListener("focusin", hold);
  hold();
  onCleanup(() => {
    rows.disconnect();
    scroller.removeEventListener("scroll", hold);
    scroller.removeEventListener("focusin", hold);
  });
};

/**
 * Rows one under the other: written out (`children`), or made from `items` with `row`, which keeps only the rows in
 * view in the page, so a list of any length stays fast. (Selection, keyboard and drag come with the behaviour layer.)
 */
export const List = <T,>(props: ListProps<T>) => {
  let list: HTMLDivElement | undefined;
  const items = () => props.items;
  onMount(() => {
    if (list) keepPlace(list);
  });
  return (
    <Show
      when={items()}
      fallback={
        <div
          ref={list}
          class="k2-list"
          data-k2-part="List"
          data-k2-owner={props.color ? "" : undefined}
          style={custom({ "--k2-app": props.color })}
          role="list"
          aria-label={props.label}
        >
          <ListContext.Provider value={true}>{props.children}</ListContext.Provider>
        </div>
      }
    >
      {(loaded) => <ItemRows {...(props as ItemList<T> & { label?: string; color?: string })} items={loaded()} />}
    </Show>
  );
};

/** The rows of a list of items, in a window (see `List`). */
const ItemRows = <T,>(props: ItemList<T> & { label?: string; color?: string }) => {
  let list: HTMLDivElement | undefined;
  // What stands in the list: the rows, each group's head before its first row. A row's entry keeps its object while its
  // key stays, and hands a new object of its item on to the row (`item()`): a refresh or a page more, whose items are
  // new objects with the same keys, makes no row anew, so its focus and what runs in it stay (review of #4211).
  type RowEntry = { key: string; item: Accessor<T>; put: (item: T) => void };
  type Entry = { key: string; head: ListGroup } | RowEntry;
  let made = new Map<string, Entry>();
  const at = new Map<string, number>();
  const entries = createMemo(() => {
    const kept = made;
    made = new Map();
    at.clear();
    const out: Entry[] = [];
    let last: string | undefined;
    props.items.forEach((item, index) => {
      const group = props.group?.(item);
      if (group && group.key !== last) {
        const key = `group:${group.key}`;
        const before = kept.get(key);
        const head =
          before && "head" in before && before.head.label === group.label && before.head.count === group.count
            ? before
            : { key, head: group };
        made.set(key, head);
        out.push(head);
      }
      last = group?.key;
      const key = `row:${props.rowKey(item)}`;
      const before = kept.get(key);
      let row: RowEntry;
      if (before && "item" in before) {
        before.put(item);
        row = before;
      } else {
        const [now, put] = createSignal(item);
        row = { key, item: now, put: (next) => put(() => next) };
      }
      made.set(key, row);
      at.set(key, index);
      out.push(row);
    });
    return out;
  });
  const view = createVirtualWindow({ items: entries, key: (entry: Entry) => entry.key });
  onMount(() => {
    if (!list) return;
    // the window keeps the reading place itself, around changes of the items only (see `createVirtualWindow`)
    view.mount(list);
    props.controller?.({ reveal: (key) => view.reveal(`row:${key}`) });
  });
  const size = () => Math.max(props.total ?? 0, props.items.length);
  return (
    <div
      ref={list}
      class="k2-list"
      data-k2-part="List"
      data-virtual=""
      data-k2-owner={props.color ? "" : undefined}
      role="list"
      aria-label={props.label}
      style={custom({ "--k2-app": props.color, "--k2-before": `${view.before()}px`, "--k2-after": `${view.after()}px` })}
    >
      <ListContext.Provider value={true}>
        <For each={view.shown()}>
          {(entry) => {
            if ("head" in entry) {
              // a head is no entry of the list: it names the rows after it, as the group rows of a table on the phone
              const head = (
                <div class="k2-list-head" role="presentation">
                  <span>{entry.head.label}</span>
                  <Show when={entry.head.count}>
                    <span class="k2-list-head-count">{entry.head.count}</span>
                  </Show>
                </div>
              );
              if (typeof Element !== "undefined" && head instanceof Element) view.observe(head, entry);
              return head;
            }
            const index = () => (entries(), at.get(entry.key) ?? -1);
            const node = <ListItemContext.Provider value={{ index, size }}>{props.row(entry.item, index)}</ListItemContext.Provider>;
            const element = resolveChildren(() => node)
              .toArray()
              .find((part): part is Element => typeof Element !== "undefined" && part instanceof Element);
            if (element) view.observe(element, entry);
            return node;
          }}
        </For>
      </ListContext.Provider>
    </div>
  );
};

export type RowLines = readonly [JSX.Element] | readonly [JSX.Element, JSX.Element] | readonly [JSX.Element, JSX.Element, JSX.Element];

export type RowProps = {
  /**
   * One to three lines; the role follows the position: one line 40 px, two lines 52 px (the second quiet, 12 px),
   * three lines 72 px (the second a row, the third quiet). A row of three lines cuts each line with "…".
   */
  lines: RowLines;
  /** A quiet note after the title, such as a count or an address. */
  meta?: JSX.Element;
  /** The lead: a quiet symbol for what the row is … */
  icon?: string;
  /**
   * … the mark of the thing the row stands for (a base, a file with its thumbnail, a table): its symbol on a tint of
   * its colour, or its picture; 24 px in a row of one line, 32 px in a row of two or three …
   */
  mark?: MarkProps;
  /** … or a person. */
  avatar?: Person;
  /**
   * A small symbol on the lead's bottom right, such as a pin on a pinned chat's face, in place of a mark beside the
   * name; its label names it for assistive technology and as its hint.
   */
  badge?: { icon: string; label: string };
  /** Unread: a dot leads and the first two lines turn 600. */
  unread?: boolean;
  /** The title in 600. */
  strong?: boolean;
  /** The open one (its detail is shown), in the tint of the app; like `current` of `Nav`, `Tabs` and `Table`. */
  current?: boolean;
  /**
   * The depth of the entry in a flat list, 1 to 6, such as the headings of a note: each level stands 20 px further
   * in (`--k2-level-step`, the step of `Table tree`), and in a `List` assistive technology hears it as
   * `aria-level`. Nothing folds; for places that open and close, use a `Nav` group's `tree` or `Table tree`.
   */
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  /**
   * The row can be chosen, such as for "10 ausgewählt" (pair it with `StatusRow selection`): a box in the lead, named
   * by the title, and the blue tint while `selected`, as `Table select` draws it. The box stands over the lead's
   * symbol, person or dot, in its place, so nothing moves when it shows: under the pointer and with the keyboard's
   * focus, on a chosen row and beside one in the same list, and on every row while `active` (a selection is under way;
   * pass it while anything is chosen). On a touch screen it shows only then. Space on the row chooses it or lets it go,
   * Shift+Down or Shift+Up chooses the next row as well. `range` is true for a choice with Shift (a click on the box or
   * Shift+arrow): the app sets every row from the anchor (the last one changed without Shift) up to this one to
   * `selected`. Shift+arrow reaches the next row that can be chosen among this row's siblings, so the rows stand side
   * by side (as `List` renders them). Open and selected combine: a selected row stays blue, and stays the open one.
   */
  select?: { selected: boolean; onChange: (selected: boolean, how: { range: boolean }) => void; active?: boolean };
  /**
   * The row can be dragged with the pointer onto a place that takes it (`Nav` item `drop`), such as a mail onto a
   * folder: the place receives `data` (for a chosen row, the app may pass the whole selection), and `label` names
   * what is dragged. Not on a touch screen, where a long press opens the row's menu; give the same move a keyboard way
   * too (the row's menu, "Verschieben").
   */
  drag?: { data: unknown; label: string };
  /** "You are next", in the blue tint. */
  yours?: boolean;
  /** Top right, quiet: a time or a date. */
  time?: JSX.Element;
  /** Bottom right on the third line: chips, icons, people. */
  marks?: JSX.Element;
  /** The one deed of this entry, a framed button at the end; on the phone it moves under the text. */
  action?: Action;
  /** At the end: a few icon buttons, such as "Reply" and "More". The row keeps its height with them (52 or 72 px). */
  end?: JSX.Element;
  /**
   * The end shows only while the pointer is over the row or the focus is in it (its place stays, so nothing moves); a
   * list of many rows then carries no "…" on each. On a touch screen it is not drawn (the second line takes its
   * column): give the row the same deeds through `Menu.Context` (a long press), or reach them where the entry opens.
   */
  endOnHover?: boolean;
  /** The row opens this link … */
  href?: string;
  /** … in place on a plain click, while the link still opens in a new tab (see `OnNavigate`) … */
  onNavigate?: OnNavigate;
  /** … or calls this. */
  onOpen?: () => void;
};

/**
 * What opens an entry: the title becomes a link or a button, stretched over the whole entry. It is never the entry
 * itself, so buttons and links inside the entry stay buttons and links of their own (no control inside a control).
 */
export const RowOpen = (props: {
  href?: string;
  onNavigate?: OnNavigate;
  onOpen?: () => void;
  /** The row around it takes the focus (a table's tree): the link leaves the tab order to the row. */
  rowFocus?: boolean;
  children: JSX.Element;
}) => (
  <Show when={props.href !== undefined || props.onOpen} fallback={props.children}>
    <Show
      when={props.href !== undefined}
      fallback={
        <button type="button" class="k2-row-open" tabindex={props.rowFocus ? -1 : undefined} onClick={() => props.onOpen?.()}>
          {props.children}
        </button>
      }
    >
      <Link
        class="k2-row-open"
        href={props.href ?? ""}
        tabindex={props.rowFocus ? -1 : undefined}
        onNavigate={props.onNavigate}
        onClick={() => props.onOpen?.()}
      >
        {props.children}
      </Link>
    </Show>
  </Show>
);

// What a row that can be chosen does when Shift+arrow reaches it from its neighbour: it is chosen as part of a range.
// The neighbour is the next row that can be chosen among the row's siblings, so the rows of a list stand side by side
// (as `List` renders them, also in a list the app windows itself).
const chooseInRange = new WeakMap<Element, () => void>();

/** One entry: from column edge to column edge, square, also when it opens something. */
export const Row = (props: RowProps) => {
  const inList = useContext(ListContext);
  const place = useContext(ListItemContext);
  // Parts passed as JSX are made once and read from here: reading a prop again would make its JSX again.
  const text = createMemo(() => props.lines);
  const lines = () => text().length;
  // a row of three lines cuts each line with "…", a row of two its second line: a cut line of words says all on hover
  const cut = (index: number) => {
    const line = text()[index];
    const cuts = lines() === 3 || (lines() === 2 && index === 1);
    return cuts && typeof line === "string" && line.trim() ? line : undefined;
  };
  const meta = resolveChildren(() => props.meta);
  const time = resolveChildren(() => props.time);
  const end = resolveChildren(() => props.end);
  const marks = resolveChildren(() => props.marks);
  const title = createUniqueId();
  // Shift held on the click that changes the box (read on the lead before the box changes)
  let shift = false;
  // Space on the row chooses it; Shift+Down or Shift+Up chooses the row beside it as well, as part of a range
  const keys = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const select = props.select;
    if (!select || event.defaultPrevented) return;
    const row = event.currentTarget;
    // only the row's own link and its box: a "…", a deed or a field in the row keeps its keys
    const open = row.querySelector(":scope > .k2-row-open");
    if (event.target !== open && event.target !== row.querySelector(":scope > .k2-row-lead .k2-mark-input")) return;
    if (event.key === " " && event.target === open) {
      event.preventDefault();
      if (!event.repeat) select.onChange(!select.selected, { range: event.shiftKey });
      return;
    }
    if (!event.shiftKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    const step = event.key === "ArrowDown" ? "nextElementSibling" : "previousElementSibling";
    let next = row[step];
    while (next && !(next.hasAttribute("data-select") && chooseInRange.has(next))) next = next[step];
    if (!next) return;
    event.preventDefault();
    if (!select.selected) select.onChange(true, { range: false });
    chooseInRange.get(next)?.();
    next.querySelector<HTMLElement>(":scope > .k2-row-open, .k2-mark-input")?.focus();
  };
  // a dragged row carries its data to the places that take it (`Nav` item `drop`) and stays quiet in the list meanwhile
  const dragStart = (event: DragEvent & { currentTarget: HTMLDivElement }) => {
    const drag = props.drag;
    if (!drag) return;
    // a type of its own: a drop into a field (a reply) takes nothing, where text would paste the row's name
    event.dataTransfer?.setData("application/x-k2-row", drag.label);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
    carry(drag.data);
    event.currentTarget.setAttribute("data-dragging", "");
  };
  const dragEnd = (event: DragEvent & { currentTarget: HTMLDivElement }) => {
    carry();
    event.currentTarget.removeAttribute("data-dragging");
    event.currentTarget.draggable = false;
  };
  // a level outside 1..6 (a heading level 0 or 7 from data) stands at the edge and says nothing
  const level = () => {
    const given = props.level;
    return given !== undefined && Number.isInteger(given) && given >= 1 && given <= 6 ? given : undefined;
  };
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-level and the place in the list are set only with the listitem role, which supports them (ARIA 1.2)
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys act on the row's own link and box (Space chooses, Shift+arrow extends); the row takes no focus itself
    <div
      class="k2-row"
      data-k2-part="Row"
      role={inList ? "listitem" : undefined}
      // in a list of items only some rows are in the page: each says where it stands in the whole list
      aria-posinset={place ? place.index() + 1 : undefined}
      aria-setsize={place ? place.size() : undefined}
      data-open={props.href !== undefined || props.onOpen ? "" : undefined}
      data-lines={String(lines())}
      data-level={level()}
      aria-level={inList ? level() : undefined}
      data-unread={props.unread ? "" : undefined}
      data-strong={props.strong ? "" : undefined}
      data-current={props.current ? "" : undefined}
      aria-current={props.current ? "true" : undefined}
      data-selected={props.select?.selected ? "" : undefined}
      data-select={props.select ? "" : undefined}
      data-selecting={props.select?.active ? "" : undefined}
      ref={(row) => chooseInRange.set(row, () => props.select?.onChange(true, { range: true }))}
      onKeyDown={keys}
      // a drag starts only from the mouse (a long press on a touch screen opens the row's menu), and only while the row
      // has `drag` now (it may come and go)
      onPointerDown={(event: PointerEvent & { currentTarget: HTMLDivElement }) => {
        event.currentTarget.draggable = !!props.drag && event.pointerType === "mouse";
      }}
      onDragStart={dragStart}
      onDragEnd={dragEnd}
      data-yours={props.yours ? "" : undefined}
      // the box stands over the person or the mark, in their place, so the row's text never moves when it shows
      data-avatar={props.avatar ? "" : undefined}
      data-mark={props.mark && !props.avatar ? "" : undefined}
      data-end-hover={props.endOnHover ? "" : undefined}
      data-time={time() !== undefined ? "" : undefined}
      data-action={props.action ? "" : undefined}
      // a deed or an end beside the time: on one line both stand at the end, the time first
      data-end={end() !== undefined || props.action ? "" : undefined}
    >
      {/* What opens the row lies over all of it and is named by the title; it holds no part of the row, so a link in
          the title stays a link of its own (no link inside a link). */}
      <Show when={props.href !== undefined || props.onOpen}>
        <Show
          when={props.href !== undefined}
          fallback={
            <button
              type="button"
              class="k2-row-open"
              aria-labelledby={title}
              draggable={props.drag ? false : undefined}
              onClick={() => props.onOpen?.()}
            />
          }
        >
          {/* The row's title names the link through aria-labelledby; holding the title would put a link of the title
              inside this one. */}
          <Link
            class="k2-row-open"
            draggable={props.drag ? false : undefined}
            href={props.href ?? ""}
            aria-labelledby={title}
            onNavigate={props.onNavigate}
            onClick={() => props.onOpen?.()}
          />
        </Show>
      </Show>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the click only notes Shift for the box inside, whose own keys arrive here as a click too */}
      <span
        class="k2-row-lead"
        onClick={(event) => {
          shift = event.shiftKey;
        }}
      >
        <Show
          when={props.avatar}
          fallback={
            <Show
              when={props.mark}
              fallback={
                <Show
                  when={props.icon}
                  fallback={
                    <Show when={props.unread}>
                      <Dot status="ok" />
                    </Show>
                  }
                >
                  {(name) => <Icon name={name()} />}
                </Show>
              }
            >
              {(mark) => <Mark {...mark()} />}
            </Show>
          }
        >
          {(person) => <Avatar {...person()} />}
        </Show>
        <Show when={props.badge}>
          {(badge) => (
            <span class="k2-row-badge" title={badge().label}>
              <Icon name={badge().icon} label={badge().label} />
            </span>
          )}
        </Show>
        {/* the box stands over the symbol, the person or the dot (CSS shows one of them) */}
        <Show when={props.select}>
          {(select) => (
            <MarkCheck labelledBy={title} checked={select().selected} onChange={(on) => select().onChange(on, { range: shift })} />
          )}
        </Show>
      </span>
      <span class="k2-row-l1">
        <span class="k2-row-title" id={title} title={cut(0)}>
          {text()[0]}
        </span>
        <Show when={meta() !== undefined}>
          <span class="k2-row-meta">{meta()}</span>
        </Show>
      </span>
      <Show when={lines() > 1}>
        <span class="k2-row-l2" title={cut(1)}>
          {text()[1]}
        </span>
      </Show>
      <Show when={lines() > 2}>
        <span class="k2-row-l3" title={cut(2)}>
          {text()[2]}
        </span>
      </Show>
      <Show when={time() !== undefined}>
        <span class="k2-row-time">{time()}</span>
      </Show>
      <Show when={end() !== undefined || props.action}>
        <span class="k2-row-end">
          {/* the deed is named by its words and then the row's title, so rows with the same deed are told apart */}
          <Show when={props.action}>{(action) => <ActionButton action={action()} about={title} />}</Show>
          {end()}
        </span>
      </Show>
      <Show when={marks() !== undefined}>
        <span class="k2-row-marks">{marks()}</span>
      </Show>
    </div>
  );
};

// ── Table ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Two lines of a cell: the line itself and a quiet second line under it. */
export type CellLines = { lines: readonly [JSX.Element, JSX.Element] };

/** What a cell shows: one line, or two lines named as such (`{ lines: [first, second] }`). */
export type CellValue = JSX.Element | CellLines;

export type Column<T> = {
  /** The head of the column. */
  title: string;
  /** What a cell shows: one line, or two lines named as such. */
  cell: (row: T) => CellValue;
  /** Numbers and amounts stand at the end. */
  align?: "start" | "end";
  /**
   * A column that can be dragged wider or narrower: its minimum and default in px; `{ fixed }`: one width, no grip. The
   * column is exactly that wide; cut text never widens it.
   */
  width?: ColumnWidth;
  /** A text column that may wrap to at most three lines; the row grows, every other cell stays on its first line. */
  wrap?: boolean;
  /** Drops away on the phone (rule 7: columns drop, they do not shrink). */
  drop?: boolean;
  /**
   * The rows can be sorted by this column: its head is pressed to sort. Give the address of the page sorted so
   * (`href`, which reload, back and links keep; with `onNavigate` it opens in place) or a deed (`onSort`). The app
   * decides the order a press leads to, such as the other direction when the column is the sorted one; the table's
   * `sort` says which column that is now.
   */
  sort?: SortTarget;
};

/** Where pressing a column head leads: the address of the rows sorted by it, or a deed that sorts them in place. */
export type SortTarget =
  | { href: string; onNavigate?: OnNavigate; onSort?: undefined }
  | { href?: undefined; onNavigate?: undefined; onSort: () => void };

/** Where an entry leads: a page (a real link, also before the page is live) or a deed in place. */
export type OpenTarget =
  | { href: string; onNavigate?: OnNavigate; onOpen?: () => void }
  | { href?: undefined; onNavigate?: undefined; onOpen: () => void };

type TableBase<T> = {
  /** The columns, in order; see `Column`. */
  columns: readonly Column<T>[];
  /** The rows. */
  rows: readonly T[];
  /** A name for the table, for assistive technology. */
  label?: string;
  /**
   * The colour of the app the rows belong to, for the tint of the open row, such as rows of the files
   * app inside another app; the app of the page by default.
   */
  color?: string;
  /** The first column (and the box column) stays while the table scrolls sideways; an edge shows behind it. */
  sticky?: boolean;
  /** The column the rows are sorted by now: an arrow in its head and darker words (a column's `sort` makes it pressable). */
  sort?: { column: number; direction: "ascending" | "descending" };
  /** What a row opens, on the desktop and on the phone: its first cell is the link or button. */
  open?: (row: T) => OpenTarget;
  /**
   * On the phone each row becomes a row of two lines instead (rule 7): `time` stands top right, `marks` at the end of
   * the second line, such as the state of the entry as a chip; `end` holds the row's deeds (as `Row end`), such as its
   * "…": what a column of deeds offers on the desktop.
   */
  phone?: (row: T) => {
    lines: readonly [JSX.Element, JSX.Element];
    avatar?: Person;
    /** The thing's mark (a file's thumbnail, a base's symbol), as `Row mark`. */
    mark?: MarkProps;
    time?: JSX.Element;
    marks?: JSX.Element;
    end?: JSX.Element;
  };
  /**
   * While the rows load: the head stays and square placeholders hold the place of the rows, so nothing moves when they
   * come; `rows` (3 when not set) and `lines` (1 or 2) say how many and how high.
   */
  loading?: boolean | { rows?: number; lines?: 1 | 2 };
  /** No rows and nothing loading: the empty state stands in place of the table, such as "Keine Aufträge mit diesem Filter." */
  empty?: EmptyProps;
};

/** A table whose rows are told apart: selection, the open row and groups need the stable key of a row. */
type KeyedTable<T> = {
  /** The stable key of a row. */
  rowKey: (row: T) => string;
  /**
   * A large table (Grids): a box column to select rows. The status row shows what can be done with them
   * (`StatusRow selection`).
   */
  select?: {
    selected: readonly string[];
    onChange: (keys: readonly string[]) => void;
    /** The name of the box of all rows and of one row, such as "Alle Aufträge" and the row's title. */
    all: string;
    row: (row: T) => string;
  };
  /** The key of the open row, in the tint of the app. */
  current?: string;
  /** Rows of a group follow one another under a tinted group row of 36 px (no frame: it would cut the columns). */
  group?: (row: T) => TableGroup;
  /** Rows in levels, such as folders and their files (not with `group`). */
  tree?: TableTree<T>;
};

type PlainTable = { rowKey?: undefined; select?: undefined; current?: undefined; group?: undefined; tree?: undefined };

/**
 * Rows in levels: `rows` are the top level, a row's children stand under it, one level further in, while it is open.
 * The arrow in the first cell, or Right and Left on the row, opens and closes it without opening the row; Up, Down,
 * Home and End move between rows, Enter opens the row (the table is one stop for Tab). On the phone only the top
 * level shows; its rows open as pages.
 */
export type TableTree<T> = {
  /** The children loaded so far; `undefined` while they are not loaded. */
  children: (row: T) => readonly T[] | undefined;
  /** The row has children, also before they load. */
  branch: (row: T) => boolean;
  /** The keys of the open rows. Leave out and the table keeps them itself, starting with the way to `current`. */
  expanded?: readonly string[];
  onExpandedChange?: (expanded: string[]) => void;
  /**
   * Loads the children of a branch without children the first time it opens; the app then gives them through
   * `children`. While it runs the arrow turns; a rejection shows a red mark, and opening the row again tries again.
   */
  load?: (row: T, context: { signal: AbortSignal }) => Promise<unknown>;
  /** More children exist than are loaded (`null`: more top rows): `true` or how many; a last row "Weitere laden" follows. */
  more?: (row: T | null) => true | number | undefined;
  /** Loads the next page of the children of `row` (`null`: of the top level); the app adds them. */
  loadMore?: (row: T | null) => Promise<unknown>;
};

export type TableProps<T> = TableBase<T> & (KeyedTable<T> | PlainTable);

/** The arrow of the sorted column, after its words: up for ascending, down for descending. */
const SortArrow = (props: { sorted?: "ascending" | "descending" }) => (
  <Show when={props.sorted}>{(sorted) => <Icon name={sorted() === "descending" ? "arrow-down" : "arrow-up"} />}</Show>
);

/**
 * The grip at the start of a column head: it moves the width of the column before it (`useGrip`). A column is at
 * most as wide as the table's visible width; the table scrolls sideways when its columns need more.
 */
const ColumnGrip = (props: { label: string; width: { min: number; default: number }; value: number; onChange: (px: number) => void }) => {
  const grip = useGrip({
    label: () => props.label,
    value: () => props.value,
    onChange: (px) => props.onChange(px),
    min: () => props.width.min,
    reset: () => props.width.default,
    direction: () => 1,
    measure: (element) => {
      const head = element.parentElement?.previousElementSibling;
      const scroller = element.closest(".k2-table-scroll");
      const now = head?.getBoundingClientRect().width;
      if (!now || !scroller) return undefined;
      return { now, max: scroller.clientWidth };
    },
    // the table's visible width and every column head
    observe: (element) => {
      const scroller = element.closest(".k2-table-scroll");
      const heads = element.parentElement?.parentElement?.children ?? [];
      return scroller ? [scroller, ...heads] : [...heads];
    },
  });
  return <span class="k2-cgrip" {...grip} />;
};

/** Two lines only when they are named so: an array of two parts (a fragment) stays one line. */
const isPair = (value: CellValue): value is CellLines =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(typeof Node !== "undefined" && value instanceof Node) &&
  "lines" in value;

/**
 * A group of rows: its key, its head (such as a state chip), quiet figures after it, and the count for the phone.
 * The head is made where it stands (the table and the phone list each make their own), so it is a function.
 */
export type TableGroup = { key: string; head: () => JSX.Element; meta?: string; count?: string };

/** Where a row stands in the tree: its level, its place among its siblings and whether it is an open branch. */
type TreePlace = { level: number; parent: string | null; position: number; size: number; branch: boolean; expanded: boolean };

type TableItem<T> = { group: TableGroup } | { row: T; index: number; tree?: TreePlace } | { more: MoreRow };
const groupOf = <T,>(item: TableItem<T>) => ("group" in item ? item.group : undefined);
const rowOf = <T,>(item: TableItem<T>) => ("row" in item ? item : undefined);

/** The "Weitere laden" row of a level: where it stands, how many are still to come, the size of its level. */
type MoreRow = { parent: string | null; level: number; count: true | number; position: number; size: number };

// The key of the "Weitere laden" row of a level; no row key starts with a word joiner.
const MORE_ROW = "\u2060more:";

/**
 * Many like things in columns: head 36, a line under every row, none between columns. Long text stays on one line
 * with "…" and a fixed row height (variant a, decided 22.11.); `wrap` lets one text column take three lines. With
 * `select` or `sticky` it is the large table of Grids: one scroller for head and rows, a sticky head and first column,
 * rows and cells under the pointer, groups as tinted rows.
 */
export const Table = <T,>(props: TableProps<T>) => {
  const t = useTreeMessages();
  const said = useBehaviorMessages();
  const grid = () => props.select !== undefined || props.sticky === true;
  // A touch on the head gives its column grips a target of a fingertip until a touch or a click lands elsewhere; a tap
  // beside a title before that stays the title's (v2.css).
  let head: HTMLTableSectionElement | undefined;
  const [touched, setTouched] = createSignal(false);
  let stopAway: (() => void) | undefined;
  const touchHead = (event: PointerEvent) => {
    if (event.pointerType !== "touch" || touched()) return;
    setTouched(true);
    const away = (next: PointerEvent) => {
      if (next.target instanceof Node && head?.contains(next.target)) return;
      setTouched(false);
      stopAway?.();
    };
    document.addEventListener("pointerdown", away, true);
    stopAway = () => {
      document.removeEventListener("pointerdown", away, true);
      stopAway = undefined;
    };
  };
  onCleanup(() => stopAway?.());
  // a focus in the head shows its grips; the head's own focus events say so, which a focus in the body never reaches
  const [headFocused, setHeadFocused] = createSignal(false);
  const leaveHead = (event: FocusEvent) => {
    if (!(event.relatedTarget instanceof Node && head?.contains(event.relatedTarget))) setHeadFocused(false);
  };
  const sized = () => grid() || props.columns.some((column) => column.width);
  /** The width of column `index` when it can be dragged, else nothing. */
  const dragWidth = (index: number) => {
    const width = props.columns[index]?.width;
    return draggable(width) ? width : undefined;
  };
  const key = (row: T, index: number) => props.rowKey?.(row) ?? String(index);

  // ── Rows in levels (`tree`) ──
  // the keys from the top down to the parent of the open row, so the way to it starts open
  const wayTo = (target: string | undefined): string[] => {
    const tree = props.tree;
    if (!tree || target === undefined) return [];
    const walk = (list: readonly T[]): string[] | undefined => {
      for (const [index, row] of list.entries()) {
        const rowKey = key(row, index);
        if (rowKey === target) return [];
        const below = walk(tree.children(row) ?? []);
        if (below) return [rowKey, ...below];
      }
      return undefined;
    };
    return walk(props.rows) ?? [];
  };
  const [ownExpanded, setOwnExpanded] = createSignal<readonly string[]>(untrack(() => props.tree?.expanded ?? wayTo(props.current)));
  const expanded = () => props.tree?.expanded ?? ownExpanded();
  const setExpanded = (next: string[]) => {
    // a row whose state changes is drawn anew; the focus it had stays on it
    const kept = body?.contains(document.activeElement) ? focused() : undefined;
    if (props.tree?.expanded === undefined) setOwnExpanded(next);
    props.tree?.onExpandedChange?.(next);
    if (kept !== undefined)
      requestAnimationFrame(() => {
        if (focusLost()) focusRow(kept);
      });
  };
  const [busy, setBusy] = createSignal<readonly string[]>([]);
  const [failed, setFailed] = createSignal<readonly string[]>([]);
  const loads = new Map<string, AbortController>();
  onCleanup(() => loads.forEach((load) => load.abort()));

  // What shows, in reading order: the rows, the children of open rows under them, and a "Weitere laden" row after a
  // level that has more. Without `tree`, the rows themselves.
  const flat = createMemo((): ({ row: T; tree?: TreePlace } | { more: MoreRow })[] => {
    const tree = props.tree;
    if (!tree) return props.rows.map((row) => ({ row }));
    const open = new Set(expanded());
    const out: ({ row: T; tree: TreePlace } | { more: MoreRow })[] = [];
    const walk = (list: readonly T[], parent: T | null, parentKey: string | null, level: number) => {
      const more = tree.loadMore ? tree.more?.(parent) : undefined;
      // a level that pages says its whole size: the loaded rows and those still to come, -1 while nobody knows it
      const size = more === undefined ? list.length : more === true ? -1 : list.length + more;
      list.forEach((row, index) => {
        const rowKey = key(row, index);
        const branch = tree.branch(row);
        const isOpen = branch && open.has(rowKey) && tree.children(row) !== undefined;
        out.push({ row, tree: { level, parent: parentKey, position: index + 1, size, branch, expanded: isOpen } });
        if (isOpen) walk(tree.children(row) ?? [], row, rowKey, level + 1);
      });
      if (more !== undefined) out.push({ more: { parent: parentKey, level, count: more, position: list.length + 1, size } });
    };
    walk(props.rows, null, null, 1);
    return out;
  });
  const shownRows = createMemo(() => flat().flatMap((entry) => ("row" in entry ? [entry] : [])));
  // Every cell is made once: what `cell` returns is placed, never rendered a second time. In a tree, the cells of a row
  // stay while rows open and close around it; all its shown rows stand in the page (the keys of a tree move between
  // them). A table without a tree keeps only the rows in view (see `firstCells` and the window below).
  let made = new Map<T, CellValue[]>();
  let madeFor: readonly Column<T>[] | undefined;
  const values = createMemo(() => {
    const columns = props.columns;
    if (!props.tree) return [];
    const before = madeFor === columns ? made : new Map<T, CellValue[]>();
    const next = new Map<T, CellValue[]>();
    const list = shownRows().map((entry) => {
      const cells = before.get(entry.row) ?? columns.map((column) => column.cell(entry.row));
      next.set(entry.row, cells);
      return cells;
    });
    made = next;
    madeFor = columns;
    return list;
  });
  /** The made cells of a row: in a tree by the row itself (its place moves), else those of the first page or new ones. */
  const cellsOf = (item: { row: T; index: number }): CellValue[] => {
    if (props.tree) {
      const list = values();
      return made.get(item.row) ?? list[item.index]!;
    }
    return firstCells().get(item.row) ?? props.columns.map((column) => column.cell(item.row));
  };
  // the shape of the placeholders while the rows load
  const loading = () => {
    const shape = props.loading;
    return shape === true ? { rows: 3, lines: 1 as const } : shape ? { rows: shape.rows ?? 3, lines: shape.lines ?? 1 } : undefined;
  };
  const empty = () => (loading() || props.rows.length > 0 ? undefined : props.empty);
  // the row object of each key of the tree now, so an item made once reads the newest one
  const rowsByKey = createMemo(() => {
    const out = new Map<string, T>();
    for (const entry of flat()) if ("row" in entry && entry.tree) out.set(key(entry.row, 0), entry.row);
    return out;
  });
  const treeItem = (rowKey: string, row: T, index: number, tree: TreePlace): TableItem<T> => ({
    get row() {
      return rowsByKey().get(rowKey) ?? row;
    },
    index,
    tree,
  });
  // What stands in the table: the rows, each group's head before its first row, and a "Weitere laden" row after a level
  // of a tree that has more. An entry keeps its object while its row (at its place, or by its key in a tree) or its
  // group stays, so new rows (a page more) make no row of the window anew (review of #4211), and a tree's `tr` stays.
  let lastItems = new Map<string, TableItem<T>>();
  const items = createMemo((): TableItem<T>[] => {
    const out: TableItem<T>[] = [];
    let last: string | undefined;
    let index = 0;
    const kept = new Map<string, TableItem<T>>();
    for (const entry of flat()) {
      if ("more" in entry) {
        const moreKey = `${MORE_ROW}${entry.more.parent ?? ""}`;
        const before = lastItems.get(moreKey);
        const same =
          before &&
          "more" in before &&
          (Object.keys(entry.more) as (keyof MoreRow)[]).every((name) => before.more[name] === entry.more[name]);
        const item = same ? before : { more: entry.more };
        kept.set(moreKey, item);
        out.push(item);
        continue;
      }
      const row = entry.row;
      const group = props.tree ? undefined : props.group?.(row);
      if (group && group.key !== last) {
        const before = lastItems.get(`group:${group.key}`);
        const head =
          before && "group" in before && before.group.meta === group.meta && before.group.count === group.count ? before : { group };
        kept.set(`group:${group.key}`, head);
        out.push(head);
      }
      last = group?.key;
      const place = entry.tree;
      if (place) {
        const rowKey = key(row, index);
        const before = lastItems.get(rowKey);
        // A row keeps its element (and the focus in it) for as long as its key stays, also when the app hands a new
        // object for it (a refetch): the item reads its row by key, its place from `places`.
        const item = before && "row" in before ? before : treeItem(rowKey, row, index, place);
        kept.set(rowKey, item);
        out.push(item);
      } else {
        const before = lastItems.get(`row:${key(row, index)}`);
        const item = before && "row" in before && before.row === row && before.index === index ? before : { row, index };
        kept.set(`row:${key(row, index)}`, item);
        out.push(item);
      }
      index += 1;
    }
    lastItems = kept;
    return out;
  });
  // A table without a tree makes the cells of its first page before the table, on the server and in the browser alike,
  // so hydration finds them in the same order, and they live with the table (they also say whether rows have two lines).
  // The first page is the entries the server sends, group heads counted (`SERVER_ROWS`): a cell made for a row it did
  // not send would be a node hydration cannot find. A row further down makes its cells when it comes into the page and
  // lets them go with it, so a row that comes back makes them anew and shows what they read now.
  const firstCells = createMemo(
    () =>
      new Map(
        props.tree
          ? []
          : items()
              .slice(0, SERVER_ROWS)
              .flatMap((item) => ("row" in item ? [[item.row, props.columns.map((column) => column.cell(item.row))] as const] : [])),
      ),
  );
  const lines = () =>
    loading()?.lines === 2 || (props.tree ? values() : [...firstCells().values()]).some((cells) => cells.some(isPair)) ? "2" : "1";
  // A table of any length keeps only the rows in view in the page (see `createVirtualWindow`); its head stays. A tree
  // keeps all its shown rows, as its keys move the focus between them.
  const itemKey = (item: TableItem<T>) =>
    "group" in item
      ? `group:${item.group.key}`
      : "more" in item
        ? `${MORE_ROW}${item.more.parent ?? ""}`
        : `row:${key(item.row, item.index)}`;
  const view = createVirtualWindow({ items: () => (loading() || props.tree ? [] : items()), key: itemKey });
  // where each row of the tree stands now, by its key
  const places = createMemo(() => {
    const out = new Map<string, TreePlace>();
    for (const entry of flat()) if ("row" in entry && entry.tree) out.set(key(entry.row, 0), entry.tree);
    return out;
  });
  const treeRows = createMemo((): TreegridRow[] =>
    flat().flatMap((item): TreegridRow[] => {
      if ("more" in item)
        return [
          { key: `${MORE_ROW}${item.more.parent ?? ""}`, level: item.more.level, parent: item.more.parent, branch: false, expanded: false },
        ];
      const place = item.tree;
      if (!place) return [];
      const rowKey = key(item.row, 0);
      return [
        {
          key: rowKey,
          level: place.level,
          parent: place.parent,
          branch: place.branch,
          expanded: place.expanded,
          busy: busy().includes(rowKey),
        },
      ];
    }),
  );
  // the one row Tab reaches: the last focused, else the open one, else the first
  const [focused, setFocused] = createSignal<string>();
  const rowKeys = createMemo(() => new Set(treeRows().map((row) => row.key)));
  const tabStop = createMemo(() => {
    const has = (rowKey: string | undefined) => rowKey !== undefined && rowKeys().has(rowKey);
    const last = focused();
    return has(last) ? last : has(props.current) ? props.current : treeRows()[0]?.key;
  });
  // each row asks whether it is the stop; a move of the stop updates two rows, not all of them
  const isTabStop = createSelector(tabStop);
  let body: HTMLTableSectionElement | undefined;
  onMount(() => {
    if (body) view.mount(body);
  });
  // The focus a moved row lost goes to the page itself; a focus anywhere else is where the person went meanwhile.
  const focusLost = () => document.activeElement === null || document.activeElement === document.body;
  // the element of each row of the tree, by its key
  const rowElements = new Map<string, HTMLElement>();
  const rowRef = (rowKey: string) => (element: HTMLElement) => {
    rowElements.set(rowKey, element);
    onCleanup(() => {
      if (rowElements.get(rowKey) === element) rowElements.delete(rowKey);
    });
  };
  const focusRow = (rowKey: string) => {
    setFocused(rowKey);
    rowElements.get(rowKey)?.focus();
  };
  // New rows from the app (a refetch, another order) move row elements; a moved element loses the focus. The focused
  // key is noted before the rows change and gets the focus back once they are drawn.
  createComputed(
    on(
      flat,
      () => {
        const kept = body?.contains(document.activeElement) ? focused() : undefined;
        if (kept === undefined) return;
        requestAnimationFrame(() => {
          if (focusLost()) focusRow(kept);
        });
      },
      { defer: true },
    ),
  );
  const rowLabel = (element: Element | null | undefined) =>
    element?.querySelector(":scope > td:not([data-select]) .k2-cell-line")?.textContent?.trim() ?? "";
  const expand = (rowKey: string, label: string) => {
    const tree = props.tree;
    const entry = shownRows().find((shown, index) => key(shown.row, index) === rowKey);
    if (!tree || !entry || busy().includes(rowKey)) return;
    if (tree.children(entry.row) !== undefined || !tree.load) {
      setExpanded([...expanded().filter((other) => other !== rowKey), rowKey]);
      return;
    }
    const load = new AbortController();
    loads.set(rowKey, load);
    setBusy([...busy(), rowKey]);
    setFailed(failed().filter((other) => other !== rowKey));
    announceBranch(said(), "loading", label);
    const settle = (ok: boolean) => {
      if (load.signal.aborted) return;
      loads.delete(rowKey);
      setBusy(busy().filter((other) => other !== rowKey));
      if (ok) setExpanded([...expanded().filter((other) => other !== rowKey), rowKey]);
      else {
        setFailed([...failed(), rowKey]);
        announceBranch(said(), "load-failed", label);
      }
    };
    tree.load(entry.row, { signal: load.signal }).then(
      () => settle(true),
      () => settle(false),
    );
  };
  const collapse = (rowKey: string) => {
    // closing a row that is still loading stops the load
    loads.get(rowKey)?.abort();
    loads.delete(rowKey);
    setBusy(busy().filter((other) => other !== rowKey));
    setExpanded(expanded().filter((other) => other !== rowKey));
  };
  const toggleOpen = (rowKey: string, label: string) =>
    expanded().includes(rowKey) || busy().includes(rowKey) ? collapse(rowKey) : expand(rowKey, label);
  const [loadingMore, setLoadingMore] = createSignal<readonly string[]>([]);
  const [failedMore, setFailedMore] = createSignal<readonly string[]>([]);
  const loadMore = (more: { parent: string | null }) => {
    const tree = props.tree;
    const moreKey = `${MORE_ROW}${more.parent ?? ""}`;
    if (!tree?.loadMore || loadingMore().includes(moreKey)) return;
    const parent = more.parent === null ? null : (shownRows().find((shown, index) => key(shown.row, index) === more.parent)?.row ?? null);
    const before = treeRows().findIndex((row) => row.key === moreKey);
    // Whether the person waits on this row: only then does the focus follow the rows that come.
    const row = rowElements.get(moreKey);
    const waiting = row !== undefined && document.activeElement === row;
    const stillWaiting = () => {
      const active = document.activeElement;
      return active === row || active === null || active === document.body;
    };
    setLoadingMore([...loadingMore(), moreKey]);
    setFailedMore(failedMore().filter((other) => other !== moreKey));
    const settle = (ok: boolean) => {
      setLoadingMore(loadingMore().filter((other) => other !== moreKey));
      if (!ok) {
        setFailedMore([...failedMore(), moreKey]);
        announceText(t().loadMoreFailed);
        return;
      }
      // the focus goes on to the first row that came, which stands where the "Weitere laden" row stood
      const next = treeRows()[before];
      if (next && waiting && stillWaiting()) focusRow(next.key);
    };
    tree.loadMore(more.parent === null ? null : parent).then(
      () => settle(true),
      () => settle(false),
    );
  };
  const treeKey = (event: KeyboardEvent & { currentTarget: HTMLTableRowElement }, rowKey: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === " " && props.select && !rowKey.startsWith(MORE_ROW)) {
      event.preventDefault();
      toggle(rowKey, !props.select.selected.includes(rowKey));
      return;
    }
    const step = treegridStep(treeRows(), rowKey, event);
    if (!step) return;
    event.preventDefault();
    if ("focus" in step) focusRow(step.focus);
    else if ("expand" in step) expand(step.expand, rowLabel(event.currentTarget));
    else if ("collapse" in step) collapse(step.collapse);
    else if (rowKey.startsWith(MORE_ROW)) loadMore({ parent: rowKey === MORE_ROW ? null : rowKey.slice(MORE_ROW.length) });
    else event.currentTarget.querySelector<HTMLElement>(".k2-row-open")?.click();
  };
  const selected = (row: T, index: number) => props.select?.selected.includes(key(row, index)) ?? false;
  // A click anywhere on a row that opens something opens it, unless it was meant for a control in the row.
  const openRow = (event: MouseEvent & { currentTarget: HTMLTableRowElement }) => {
    // A control in the row, and a menu or popover that opened from one, keeps its click: choosing an entry in a row's
    // menu must not also open the row (the menu may stand elsewhere in the page, but its click still reaches the row
    // through the component tree). A dialog or popover the whole table stands in is no such control: its rows open.
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("a, button, input, label, select, textarea, [role=menu], [popover]");
    if (control && !control.contains(event.currentTarget)) return;
    const open = event.currentTarget.querySelector<HTMLElement>(".k2-row-open");
    if (!open || event.altKey) return;
    // With Ctrl, Cmd or Shift a link opens elsewhere, as on the link itself. A click handed on loses that in WebKit,
    // which follows it in this tab, so the row opens the link's address in a new tab itself.
    if (open instanceof HTMLAnchorElement && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      window.open(open.href, "_blank", "noopener");
      return;
    }
    // a plain click is handed on to the link or button, which decides (`onNavigate`, `onOpen`, or the browser)
    open.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: event.detail }));
  };
  const all = (): boolean | "mixed" => {
    const count = props.select?.selected.length ?? 0;
    return count === 0 ? false : count === shownRows().length ? true : "mixed";
  };
  const toggle = (rowKey: string, on: boolean) => {
    const select = props.select;
    if (!select) return;
    select.onChange(on ? [...select.selected, rowKey] : select.selected.filter((selectedKey) => selectedKey !== rowKey));
  };
  const span = () => props.columns.length + (props.select ? 1 : 0);
  // The widths the grips gave columns, by index; a column keeps its default until then.
  const [sizes, setSizes] = createSignal<Readonly<Record<number, number>>>({});
  const columnWidth = (index: number) => {
    const width = props.columns[index]?.width;
    return sizes()[index] ?? (width ? columnPx(width) : undefined);
  };
  // In a small table with widths one column takes the rest of the row: here the last one. With the decided grow default
  // (#4391) it is the growing column: one named `grow`, else one without a `width`, else the widest that is neither a
  // number nor a column that may drop. That column never takes less than its floor: its own `min`, else the narrowest
  // `min` of the others. Where the other columns take more, the table grows and scrolls sideways, so the growing column
  // never stands at 0 px with its words gone (break-ui of #4291 with #4210).
  const restFloor = () => {
    if (!sized() || grid()) return undefined;
    const last = props.columns.at(-1);
    const others = props.columns.slice(0, -1);
    // a fixed column's least is its fixed width (#4227)
    const least = (width: ColumnWidth | undefined) => (width === undefined ? undefined : "fixed" in width ? width.fixed : width.min);
    const mins = others.map((column) => least(column.width)).filter((min): min is number => min !== undefined);
    const floor = least(last?.width) ?? (mins.length > 0 ? Math.min(...mins) : undefined);
    if (floor === undefined) return undefined;
    return others.reduce((sum, _, index) => sum + (columnWidth(index) ?? 0), floor);
  };
  const sizeOf = (px: number | undefined) => (px === undefined ? undefined : { width: `${px}px` });
  // The sticky first data column stands after the box column (44 px).
  const stickyLeft = () => (props.select ? "44px" : "0px");
  const firstSticky = (index: number) => (props.sticky && index === 0 ? "last" : undefined);

  const cell = (column: Column<T>, value: CellValue, target?: OpenTarget, inTree = false) => {
    // Every line of a cell is a block of its own: cut with "…" in a sized table, wrapped in a small one.
    const line = (content: JSX.Element, second = false) => (
      <span class="k2-cell-line" data-wrap={!second && column.wrap ? "" : undefined} data-second={second ? "" : undefined}>
        {content}
      </span>
    );
    const first = (content: JSX.Element) =>
      line(
        target ? (
          <RowOpen href={target.href} onNavigate={target.onNavigate} onOpen={target.onOpen} rowFocus={inTree}>
            {content}
          </RowOpen>
        ) : (
          content
        ),
      );
    return isPair(value) ? [first(value.lines[0]), line(value.lines[1], true)] : first(value);
  };

  const table = () => (
    <>
      <div
        class="k2-table-scroll"
        data-k2-part="Table"
        data-k2-owner={props.color ? "" : undefined}
        style={custom({ "--k2-app": props.color })}
        data-grid={grid() ? "" : undefined}
        data-wrap={props.columns.some((column) => column.wrap) ? "" : undefined}
      >
        {/* said outside the table, which is busy while its rows load */}
        <Show when={loading()}>
          <LoadingStatus />
        </Show>
        <table
          class="k2-table"
          data-lines={lines()}
          data-sized={sized() ? "" : undefined}
          data-grid={grid() ? "" : undefined}
          style={custom({ "--k2-table-min": restFloor() === undefined ? undefined : `${restFloor()}px` })}
          aria-label={props.label}
          aria-busy={loading() ? "true" : undefined}
          // only the rows in view are in the page: the table says how many it has (its head is the first); a tree has
          // all its shown rows in the page
          aria-rowcount={loading() || props.tree ? undefined : items().length + 1}
          role={props.tree ? "treegrid" : undefined}
          data-tree={props.tree ? "" : undefined}
        >
          <Show when={sized()}>
            <colgroup>
              <Show when={props.select}>
                <col style={{ width: "44px" }} />
              </Show>
              {/* every column is its default wide; in a small table the last one takes the rest of the row */}
              <For each={props.columns}>
                {(column, index) => <col style={grid() || index() < props.columns.length - 1 ? sizeOf(columnWidth(index())) : undefined} />}
              </For>
            </colgroup>
          </Show>
          <thead
            ref={head}
            data-touched={touched() ? "" : undefined}
            data-focused={headFocused() ? "" : undefined}
            onPointerDown={touchHead}
            onFocusIn={() => setHeadFocused(true)}
            onFocusOut={leaveHead}
          >
            <tr>
              <Show when={props.select}>
                {(select) => (
                  <th scope="col" data-select="" data-sticky={props.sticky ? "" : undefined}>
                    <MarkCheck
                      label={select().all}
                      checked={all()}
                      onChange={(on) => select().onChange(on ? shownRows().map((entry, index) => key(entry.row, index)) : [])}
                    />
                  </th>
                )}
              </Show>
              <For each={props.columns}>
                {(column, index) => (
                  <th
                    scope="col"
                    data-align={column.align}
                    data-drop={column.drop ? "" : undefined}
                    data-sticky={firstSticky(index())}
                    style={firstSticky(index()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
                    aria-sort={props.sort?.column === index() ? props.sort.direction : undefined}
                  >
                    {/* a grip after a column that can be dragged; a fixed one keeps its width */}
                    <Show when={index() > 0 && dragWidth(index() - 1)}>
                      {(width) => (
                        <ColumnGrip
                          label={props.columns[index() - 1]?.title ?? ""}
                          width={width()}
                          value={columnWidth(index() - 1) ?? width().default}
                          onChange={(px) => setSizes((sizes) => ({ ...sizes, [index() - 1]: px }))}
                        />
                      )}
                    </Show>
                    <Show
                      when={column.sort}
                      fallback={
                        // the words in a box of their own, cut with "…" there: a head with a grip lets the grip stand out
                        <span class="k2-th-label">
                          {column.title}
                          <SortArrow sorted={props.sort?.column === index() ? props.sort.direction : undefined} />
                        </span>
                      }
                    >
                      {(target) => (
                        // the head itself is the link or button; `aria-sort` on the cell says the order
                        <Dynamic
                          component={linkOr(target().href, "button")}
                          type={target().href === undefined ? "button" : undefined}
                          href={target().href}
                          onNavigate={target().href !== undefined ? target().onNavigate : undefined}
                          onClick={() => target().onSort?.()}
                          class="k2-th-sort"
                        >
                          {column.title}
                          <SortArrow sorted={props.sort?.column === index() ? props.sort.direction : undefined} />
                        </Dynamic>
                      )}
                    </Show>
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody ref={body}>
            <Show when={loading()}>
              {(shape) => (
                <For each={Array.from({ length: shape().rows }, (_, index) => index)}>
                  {() => (
                    <tr data-loading="" aria-hidden="true">
                      <Show when={props.select}>
                        {/* the placeholder of the box stands where the box will stand */}
                        <td data-select="" data-sticky={props.sticky ? "" : undefined}>
                          <span class="k2-skel" data-box="" />
                        </td>
                      </Show>
                      <For each={props.columns}>
                        {(column, columnIndex) => (
                          <td
                            data-align={column.align}
                            data-drop={column.drop ? "" : undefined}
                            data-sticky={firstSticky(columnIndex())}
                            style={firstSticky(columnIndex()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
                          >
                            <span class="k2-cell-line">
                              <span class="k2-skel" />
                            </span>
                            <Show when={shape().lines === 2}>
                              <span class="k2-cell-line" data-second="">
                                <span class="k2-skel" />
                              </span>
                            </Show>
                          </td>
                        )}
                      </For>
                    </tr>
                  )}
                </For>
              )}
            </Show>
            {/* the rows before and after those in the page hold their place */}
            <Show when={view.before() > 0}>
              <tr data-spacer="" aria-hidden="true">
                <td colSpan={span()} style={custom({ "--k2-space": `${view.before()}px` })} />
              </tr>
            </Show>
            {/* a tree has all its shown rows in the page; any other table the rows of its window */}
            <For each={props.tree ? (loading() ? [] : items()) : view.shown()}>
              {(item) => {
                const rowIndex = () => (props.tree ? undefined : view.indexOf(item) + 2);
                const node =
                  "group" in item ? (
                    <tr data-group="" aria-rowindex={rowIndex()}>
                      <td colSpan={span()}>
                        <span class="k2-group-row">
                          {item.group.head()}
                          <Show when={item.group.meta}>
                            <span class="k2-group-row-meta">{item.group.meta}</span>
                          </Show>
                        </span>
                      </td>
                    </tr>
                  ) : "more" in item ? (
                    (() => {
                      const moreKey = `${MORE_ROW}${item.more.parent ?? ""}`;
                      return (
                        <tr
                          ref={rowRef(moreKey)}
                          data-tree-row=""
                          data-more=""
                          data-open=""
                          data-failed={failedMore().includes(moreKey) ? "" : undefined}
                          tabindex={isTabStop(moreKey) ? 0 : -1}
                          aria-level={item.more.level}
                          aria-posinset={item.more.position}
                          aria-setsize={item.more.size}
                          aria-busy={loadingMore().includes(moreKey) ? "true" : undefined}
                          onKeyDown={(event) => treeKey(event, moreKey)}
                          onFocusIn={() => setFocused(moreKey)}
                          onClick={() => loadMore(item.more)}
                          style={custom({ "--k2-tree-level": String(item.more.level) })}
                        >
                          <td colSpan={span()} data-tree-cell="">
                            <span
                              class="k2-tree-chev"
                              data-loading={loadingMore().includes(moreKey) ? "" : undefined}
                              data-failed={failedMore().includes(moreKey) ? "" : undefined}
                              aria-hidden="true"
                            >
                              <Icon name="loader-2" />
                              <Icon name="alert-circle" />
                            </span>
                            <span class="k2-cell-line">
                              {failedMore().includes(moreKey)
                                ? t().loadMoreFailed
                                : t().loadMore({ count: item.more.count === true ? undefined : item.more.count })}
                            </span>
                          </td>
                        </tr>
                      );
                    })()
                  ) : (
                    (() => {
                      // read again when the row's object changes (a refetch hands a new one for the same key)
                      const target = createMemo(() => props.open?.(item.row));
                      const rowKey = key(item.row, item.index);
                      // in a tree: the row's place now, read by its key (the element stays while the row stays)
                      const inTree = item.tree !== undefined;
                      const at = () => places().get(rowKey) ?? item.tree;
                      // outside a tree a row's cells are made once for this showing of the row (see `firstCells`)
                      const cells = inTree ? undefined : cellsOf(item);
                      return (
                        <tr
                          aria-rowindex={rowIndex()}
                          data-open={target() ? "" : undefined}
                          data-selected={props.select && selected(item.row, item.index) ? "" : undefined}
                          aria-current={props.current !== undefined && props.current === rowKey ? "true" : undefined}
                          onClick={openRow}
                          data-tree-row={inTree ? "" : undefined}
                          ref={inTree ? rowRef(rowKey) : undefined}
                          tabindex={inTree ? (isTabStop(rowKey) ? 0 : -1) : undefined}
                          aria-level={at()?.level}
                          aria-posinset={at()?.position}
                          aria-setsize={at()?.size}
                          aria-expanded={at()?.branch ? (at()?.expanded ? "true" : "false") : undefined}
                          aria-selected={inTree && props.select ? (selected(item.row, item.index) ? "true" : "false") : undefined}
                          aria-busy={inTree && busy().includes(rowKey) ? "true" : undefined}
                          onKeyDown={inTree ? (event) => treeKey(event, rowKey) : undefined}
                          onFocusIn={inTree ? () => setFocused(rowKey) : undefined}
                          style={inTree ? custom({ "--k2-tree-level": String(at()?.level ?? 1) }) : undefined}
                        >
                          <Show when={props.select}>
                            {(select) => (
                              <td data-select="" data-sticky={props.sticky ? "" : undefined}>
                                <MarkCheck
                                  label={select().row(item.row)}
                                  checked={selected(item.row, item.index)}
                                  onChange={(on) => toggle(rowKey, on)}
                                  // in a tree the row takes the focus and Space selects it
                                  focusable={inTree ? false : undefined}
                                />
                              </td>
                            )}
                          </Show>
                          <For each={props.columns}>
                            {(column, columnIndex) => (
                              <td
                                data-align={column.align}
                                data-drop={column.drop ? "" : undefined}
                                data-sticky={firstSticky(columnIndex())}
                                data-tree-cell={inTree && columnIndex() === 0 ? "" : undefined}
                                style={firstSticky(columnIndex()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
                              >
                                <Show when={inTree && columnIndex() === 0 ? at() : undefined}>
                                  {(at) => (
                                    // the arrow folds the row open and shut; Right and Left on the row do the same
                                    <span
                                      class="k2-tree-chev"
                                      aria-hidden="true"
                                      data-branch={at().branch ? "" : undefined}
                                      data-expanded={at().expanded ? "" : undefined}
                                      data-loading={busy().includes(rowKey) ? "" : undefined}
                                      data-failed={failed().includes(rowKey) && !busy().includes(rowKey) ? "" : undefined}
                                      onClick={(event) => {
                                        if (!at().branch) return;
                                        event.stopPropagation();
                                        toggleOpen(rowKey, rowLabel(event.currentTarget.closest("tr")));
                                      }}
                                    >
                                      <Show when={at().branch}>
                                        <Icon name="chevron-right" />
                                        <Icon name="loader-2" />
                                        <Icon name="alert-circle" />
                                      </Show>
                                    </span>
                                  )}
                                </Show>
                                {cell(column, (cells ?? cellsOf(item))[columnIndex()]!, columnIndex() === 0 ? target() : undefined, inTree)}
                              </td>
                            )}
                          </For>
                        </tr>
                      );
                    })()
                  );
                if (!props.tree && typeof Element !== "undefined" && node instanceof Element) view.observe(node, item);
                return node;
              }}
            </For>
            <Show when={view.after() > 0}>
              <tr data-spacer="" aria-hidden="true">
                <td colSpan={span()} style={custom({ "--k2-space": `${view.after()}px` })} />
              </tr>
            </Show>
          </tbody>
        </table>
      </div>
      <Show when={props.phone}>
        {(phone) => (
          <div class="k2-table-phone">
            {/* while the rows load, the phone shows rows of placeholders of two lines, not an empty list */}
            <Show when={!loading()} fallback={<Loading rows={loading()?.rows} lines={2} />}>
              <List
                label={props.label}
                color={props.color}
                // a tree shows its top level on the phone; its rows open as pages
                items={items().filter(
                  (item) =>
                    ("row" in item
                      ? item.tree
                        ? (places().get(key(item.row, item.index))?.level ?? 1)
                        : 1
                      : "more" in item
                        ? item.more.level
                        : 1) === 1,
                )}
                rowKey={itemKey}
                row={(entry) => {
                  // an entry's key says what it is (a head, a "Weitere laden" or a row); what it holds follows `entry()`
                  const first = entry();
                  if ("group" in first) {
                    const group = () => groupOf(entry()) ?? first.group;
                    return (
                      <div class="k2-bar" role="presentation">
                        <div class="k2-bar-start">
                          {group().head()}
                          <Show when={group().count ?? group().meta}>
                            <span class="k2-t-meta">{group().count ?? group().meta}</span>
                          </Show>
                        </div>
                      </div>
                    );
                  }
                  if ("more" in first) {
                    const more = () => {
                      const now = entry();
                      return "more" in now ? now.more : first.more;
                    };
                    const count = () => {
                      const left = more().count;
                      return left === true ? undefined : left;
                    };
                    return (
                      <div class="k2-bar" role="presentation">
                        <div class="k2-bar-start">
                          <ActionButton
                            action={{
                              label: t().loadMore({ count: count() }),
                              onClick: () => loadMore(more()),
                            }}
                            variant="text"
                          />
                        </div>
                      </div>
                    );
                  }
                  const item = () => rowOf(entry()) ?? first;
                  // read again when the row's object changes (a refetch hands a new one for the same key)
                  const form = createMemo(() => phone()(item().row));
                  const target = createMemo(() => props.open?.(item().row));
                  // a row says its place among the rows of the table: the heads of its groups are no rows
                  const place = { index: () => item().index, size: () => props.rows.length };
                  return (
                    <ListItemContext.Provider value={place}>
                      <Row
                        lines={form().lines}
                        // with a selection the box takes the face's place, as before: the phone's boxes always show
                        avatar={props.select ? undefined : form().avatar}
                        mark={props.select ? undefined : form().mark}
                        time={form().time}
                        marks={form().marks}
                        end={form().end}
                        strong
                        href={target()?.href}
                        onNavigate={target()?.onNavigate}
                        onOpen={target()?.onOpen}
                        current={props.current !== undefined && props.current === key(item().row, item().index)}
                        select={
                          props.select
                            ? {
                                selected: selected(item().row, item().index),
                                onChange: (on) => toggle(key(item().row, item().index), on),
                                // the phone's rows show their box always, as the table's boxes do
                                active: true,
                              }
                            : undefined
                        }
                      />
                    </ListItemContext.Provider>
                  );
                }}
              />
            </Show>
          </div>
        )}
      </Show>
    </>
  );

  return (
    <Show when={empty()} fallback={table()}>
      {(state) => <Empty {...state()} />}
    </Show>
  );
};
