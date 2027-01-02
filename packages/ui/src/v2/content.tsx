import { Link } from "@k2b/ssr/nav";
import {
  createComputed,
  createContext,
  createEffect,
  createMemo,
  createSelector,
  createSignal,
  createUniqueId,
  DEV,
  For,
  Index,
  type JSX,
  mapArray,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  sharedConfig,
  splitProps,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { renderSafeMarkdown } from "../content/MarkdownView";
import { cellRenders, holdsCell } from "../internal/cell-input-watch";
import { escapeLeft, holdEscape, noteOpened } from "../internal/open-layers";
import { wireSegmentedGlide } from "../internal/segmented-glide";
import { signParts } from "../internal/words";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { announce } from "./announce";
import type { CollectionSelection } from "./behavior/collection-selection";
import { listRows } from "./behavior/list-keys";
import { useBehaviorMessages } from "./behavior/messages";
import { restPresses } from "./behavior/press-rest";
import { useTip } from "./behavior/tip";
import { announceBranch, announceText, type TreegridRow, treegridStep } from "./behavior/treegrid";
import {
  focusSoon,
  overflowsVertically,
  type RowsHandle,
  shows,
  useDrawnHeights,
  useVirtualPaging,
  useVirtualRows,
  type VirtualOptions,
  type VirtualPaging,
  virtualTailHeight,
} from "./behavior/virtual";
import { ActionButton, Button, CopyButton } from "./button";
import { holdsActions, widthOf } from "./cell-action-width";
import { ActionCell, type TableColumn } from "./cell-actions";
import { pairRules, watchPairs } from "./cell-pairs";
import { MarkCheck } from "./controls";
import { Failed } from "./failed";
import { GroupSums, type SumColumn, sumIds, sumPlace, sumRules } from "./group-sums";
import { holdsContent } from "./holds-content";
import { linkOr } from "./link";
import { linkAlone } from "./link-alone";
import { Avatar, custom, Dot, Icon, Mark, type MarkProps } from "./marks";
import { type MenuEntry, RowDeedsButton, RowsMenu, rowFocus } from "./menu";
import { noMemo } from "./no-memo";
import { PageLayer } from "./page-layer";
import { watchRowDeed } from "./row-deed";
import { carry } from "./row-drag";
import { keepRowFocus, useRowFocusLeft } from "./row-focus";
import { safeProps } from "./safe-props";
import { Empty, type EmptyProps, HeldValue, type LoadingProps, LoadingRows, LoadingStatus, PlaceholderRows } from "./states";
import { createTableColumns, PairGrip } from "./table-columns";
import type { TableEditor } from "./table-draft";
import { createTableEditing } from "./table-edit";
import { hasEditor } from "./table-edit-field";
import { createGroupFolds, type TableGroup, TableGroupRow, watchGroupHeads } from "./table-group";
import { type AnyLayoutColumn, type TableLayout, widthRange } from "./table-layout";
import { watchTableRoom } from "./table-room";
import { createCellSign } from "./table-sign";
import { tipText } from "./tips";
import type { TypeRole } from "./tokens";
import { useTreeMessages } from "./tree-messages";
import { type Action, type ColumnWidth, columnPx, draggable, type OnNavigate, type Person, type Status } from "./types";
import { useVirtualMessages } from "./virtual-messages";

// ── Text ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type TextProps = {
  /**
   * One of the four type roles. Without one, text takes the role of its place (13/20 in a pane, the role of the
   * sentence it stands in). (Named `type`, not `role`, so it never reads as an ARIA role.)
   */
  type?: TypeRole;
  /**
   * Emphasis is a weight, never a size: `strong` (600) stresses a word, `medium` (500) lets a state or an amount stand
   * out a little, such as "Receipt pending".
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
   * readable at 4.5:1 on the surface and on the app's tint: for what belongs to the app.
   */
  tone?: Status | "ai" | "draft" | "app";
  /**
   * The words lead to this page and keep the ink of the text (blue is only the main action). In a sentence they are
   * underlined. A link that stands alone, such as a fact or a name in a head, shows its line under the pointer and
   * with the focus. The place decides; only an element of the application says it itself (`data-link-alone`).
   */
  href?: string;
  onNavigate?: OnNavigate;
  /** With `href`: the page opens in a new tab, so a form beside the words keeps what was filled in (terms to accept). */
  newTab?: boolean;
  /**
   * The full words as a tooltip, for text its place may cut (a long title in a head): the same words, never a hint
   * of something else.
   */
  title?: string;
  /**
   * A symbol before the words, in the quiet tone and 6 px from them, such as the kind of a table or view in a list of
   * names: the symbol and its words are one thing, which a wrapping line never parts. Read once, when the Text is made.
   */
  icon?: string;
  /**
   * Words for a wide screen only, such as a count beside a head's actions: on the phone, where the title and the actions
   * need the line, they are not there. Never the only place of what a person needs. As `Button wideOnly`: server and
   * phone draw the same, the stylesheet chooses.
   */
  wideOnly?: boolean;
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
  // without an icon the words are the only child, as they always were: the server sets no markers in them (an icon is
  // read once, when the Text is made)
  const icon = props.icon;
  const words = resolveChildren(() => props.children);
  const content = icon === undefined ? words : () => [<Icon name={icon} tone="subtle" />, words()];
  return (
    <Dynamic
      component={linkOr(props.href, "span")}
      onNavigate={props.onNavigate}
      href={props.href}
      target={props.href && props.newTab ? "_blank" : undefined}
      rel={props.href && props.newTab ? "noopener" : undefined}
      title={props.title}
      class={`k2-text${props.type ? ` ${typeClass[props.type]}` : ""}${props.weight ? ` ${weightClass[props.weight]}` : ""}${props.muted ? " k2-muted" : ""}${props.href ? " k2-link" : ""}`}
      data-k2-part="Text"
      data-type={props.type}
      data-tone={props.tone}
      data-mono={props.mono ? "" : undefined}
      data-icon={icon ? "" : undefined}
      data-wide-only={props.wideOnly ? "" : undefined}
      data-links={linkAlone(words())}
    >
      {content()}
    </Dynamic>
  );
};

/**
 * A hit of a search inside words, such as the letters of a row's title that match what was searched: a quiet tint
 * of the app's colour behind them, the words keep their ink, weight and place. The app knows where its hits are and
 * puts each one in a `Hit`, as `<Row lines={[<>Holz<Hit>werk</Hit> Brandt</>]} />`.
 */
export type HitProps = {
  /** The words that match, such as "work" of "Woodwork". */
  children: JSX.Element;
};

export const Hit = (props: HitProps) => (
  <mark class="k2-hit" data-k2-part="Hit">
    {props.children}
  </mark>
);

export type VisuallyHiddenProps = {
  /** A page title when the visible navigation already names the page. Defaults to inline text. */
  as?: "span" | "h1";
  /** The words assistive technology reads; they take no room on screen. */
  children: JSX.Element;
};

/**
 * Words only for assistive technology: a screen reader reads them where they stand, and the screen shows nothing and
 * keeps its layout. For words that complete a name the screen gives by place, such as a count's unit, or a column head
 * whose column shows no words. Never a hiding place for an action or for words a sighted person needs; a control
 * names itself (`Button label`, `Check labelHidden`).
 */
export const VisuallyHidden = (props: VisuallyHiddenProps) =>
  props.as === "h1" ? (
    <h1 class="k2-hidden-text" data-k2-part="VisuallyHidden">
      {props.children}
    </h1>
  ) : (
    <span class="k2-hidden-text" data-k2-part="VisuallyHidden">
      {props.children}
    </span>
  );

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

export type MediaSplitProps = {
  /** A lead ImageButton and up to four thumbnails, or a single empty Preview. */
  media: JSX.Element;
  children: JSX.Element;
};

/** Pictures beside the description, stacked when the actual column is narrow. */
export const MediaSplit = (props: MediaSplitProps) => (
  <div class="k2-media-split" data-k2-part="MediaSplit">
    <div class="k2-media-layout">
      <div class="k2-media-images">{props.media}</div>
      <div class="k2-media-description">{props.children}</div>
    </div>
  </div>
);

export type SectionBodyProps = {
  children: JSX.Element;
  /** A related group begins a short distance below the previous one. */
  separate?: boolean;
};

/** Free content on the section's text edge. Controls that already carry an edge stand outside it. */
export const SectionBody = (props: SectionBodyProps) => (
  <div class="k2-section-body" data-k2-part="SectionBody" data-separate={props.separate ? "" : undefined}>
    {props.children}
  </div>
);

export type InlineProps = {
  children: JSX.Element;
  /**
   * The things wrap onto more lines (8 px apart) wherever the line stands, also in a field or a ported value, not only
   * in a column: for things that can be more than a line holds, such as picked chips and the button that adds one.
   */
  wrap?: boolean;
  /**
   * Things that are each a symbol with its words (`Text icon`), such as the tables a template makes: 14 px between
   * them, so each pair reads as one beside the 6 px inside it. Lines that wrap stay 8 px apart.
   */
  loose?: boolean;
  /** Related facts sit close together. A heading and its actions stand at opposite ends. */
  flow?: "facts" | "between";
};

/**
 * One line of things with the one fixed gap of 8 px (14 px `loose`). In a column it carries the text edge itself. In a column narrower
 * than 480 px it wraps onto more lines instead of cutting a thing; in a bar it flows together with the bar's end. With
 * nothing in it (`{open && <Chip/>}`) it draws nothing.
 */
export const Inline = (props: InlineProps) => {
  const content = resolveChildren(() => props.children);
  return (
    <Show when={holdsContent(content)}>
      <div
        class="k2-inline"
        data-k2-part="Inline"
        data-flow={props.flow}
        data-wrap={props.wrap || props.flow ? "" : undefined}
        data-loose={props.loose ? "" : undefined}
        data-links={linkAlone(content())}
      >
        {content()}
      </div>
    </Show>
  );
};

export type ToolsProps = {
  /** Accessible name of a group, such as the list and tile choices in a pane's head. */
  label?: string;
  /** Icon buttons and menus (`Button icon`, `Menu`), such as the deeds at the corner of a card. */
  children: JSX.Element;
};

/**
 * The small place of a card's or a ported markup's deeds: its buttons stand at the small control size (28 px, 44 px to
 * touch on a touch screen), as in a bar, without a bar's height, padding or line, so they fit a card's corner or a
 * column's head. With nothing in it (`<Show when={false}>`) it draws nothing.
 */
export const Tools = (props: ToolsProps) => {
  const deeds = resolveChildren(() => props.children);
  return (
    <Show when={holdsContent(deeds)}>
      <span
        // a named choice of views in a head is drawn as a segmented control (v2.css)
        ref={(element) => wireSegmentedGlide(element, () => element.matches(".k2-bar-end > .k2-tools[aria-label]"))}
        class="k2-tools"
        data-k2-part="Tools"
        role="group"
        aria-label={props.label}
      >
        {deeds()}
      </span>
    </Show>
  );
};

// ── Facts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type FactGridProps = {
  /** The app supplies localized labels, including the required marker and missing value. */
  groups: readonly { title: string; items: readonly { label: string; value: JSX.Element; required?: string; missing?: boolean }[] }[];
};

/** Named groups of short attributes in a wrapping definition grid. */
export const FactGrid = (props: FactGridProps) => (
  <div class="k2-fact-grid" data-k2-part="FactGrid">
    <For each={props.groups}>
      {(group) => (
        <div>
          <h4>{group.title}</h4>
          <dl>
            <For each={group.items}>
              {(item) => (
                <div data-missing={item.missing ? "" : undefined}>
                  <dt>
                    {item.label}
                    <Show when={item.required}>{(word) => <small>{word()}</small>}</Show>
                  </dt>
                  <dd>{item.value}</dd>
                </div>
              )}
            </For>
          </dl>
        </div>
      )}
    </For>
  </div>
);

/**
 * A value read sign by sign may break after each run of its signs, so an address breaks between its parts and never
 * inside a word. A part longer than its line still breaks within it (`overflow-wrap: anywhere`). `<wbr>` is no
 * character: the value is selected and copied as it is. Other content stays as it is.
 */
const signBreaks = (value: JSX.Element): JSX.Element => {
  const parts = typeof value === "string" ? signParts(value) : [];
  return parts.length < 2 ? value : parts.flatMap((part, index) => (index === 0 ? [part] : [<wbr />, part]));
};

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
   * A value to be read sign by sign, such as a token, a key, an ID or an address: monospace, a text breaks after its
   * signs (`/`, `.`, `?`, `_` …) instead of inside a word, and one click selects all of it for copying.
   */
  mono?: boolean;
  /** A person's own words, such as a customer's wish: a quote with a quiet line at its start. */
  quote?: boolean;
  /**
   * In a calculation (`Facts total`): how the amount goes into the sum, `"+"` or `"−"` (the minus sign, U+2212). It
   * stands quiet at the start of the amounts' column, the signs of all rows under each other, before an amount
   * written without one ("€100.00"). Assistive technology reads "plus" or "minus". A row without it keeps its place.
   */
  sign?: "+" | "−";
  /**
   * At the row's end: what belongs to this fact, such as a small ghost pencil that changes it
   * (`Button variant="ghost" icon="pencil"`), a text button that adds to it, an amount or a time. The ends of all rows
   * stand at the list's end edge, each value takes the room up to its own end, and the row keeps its height. Not with
   * `inline` or `total`.
   */
  end?: JSX.Element;
};

export type FactsProps = {
  /** The labels with their values, in their order. */
  items: readonly Fact[];
  /** A 3:2 picture or map beside the facts. Moves above them when either column would be narrower than 320 px. Not with inline. */
  media?: JSX.Element;
  /** All facts on one line, labels quiet before their values. */
  inline?: boolean;
  /**
   * One label column for every `Facts` of a record (116 px, 104 px on the phone; a longer label wraps), so the values
   * of several sections stand on one edge, such as "Details" and "Inputs". Without it the column takes its longest
   * label.
   */
  fixedLabels?: boolean;
  /**
   * A hairline between the rows (never under the last) and 40 px a row, for facts that each hold a list, such as what
   * a template makes: its tables, its views and its rules. Not with `inline`.
   */
  lines?: boolean;
  /**
   * The sum of the items, such as the gross amount under net and VAT: the last row, strong, under a line. Every value is
   * an amount then and stands at the end of one column, its digits under each other; the block is as wide as they need.
   * Not with `inline`.
   */
  total?: Pick<Fact, "label" | "value">;
  /** At the end of the inline line, such as "Print". */
  end?: JSX.Element;
  /**
   * The values are on their way: a quiet bar lies on each, while labels, hints and copy buttons (not yet usable) stay.
   * A value that is there (a refresh) keeps its exact room unseen under the bar, its lines, chips and wrapping; a value
   * not there yet (`""`, `undefined`) is a bar of one line. So nothing moves when they come. Assistive technology
   * hears "Loading…" at each value. Give the labels the values will have, and `copy` (an empty string is
   * enough) where a value will have it.
   */
  loading?: boolean;
};

/**
 * Values with their labels: label 12 quiet, value 13, 32 px a row, copy at the value. The label column is as wide as
 * the longest label, at least 80 px and at most 160 px.
 */
export const Facts = (props: FactsProps) => {
  const t = useUiMessages();
  // read once: the sum is told from the items by identity
  const total = createMemo(() => (props.inline ? undefined : props.total));
  const pairs = createMemo((): readonly Fact[] => {
    const sum = total();
    return sum ? [...props.items, sum] : props.items;
  });
  // end cells for the rows, only when a row has an end: a list without looks as before. Read from the
  // pairs, never from `props.items` again: its getter makes the values' JSX anew, which breaks hydration
  const ends = createMemo(() => !props.inline && !total() && pairs().some((item) => item.end !== undefined));
  // A list of pairs (dt, dd); a copy button stands inside its value, the end of an inline line beside the list.
  const list = (part?: string) => (
    <dl
      class="k2-facts"
      data-k2-part={part}
      data-inline={props.inline ? "" : undefined}
      data-fixed={props.fixedLabels && !props.inline ? "" : undefined}
      data-lines={props.lines && !props.inline ? "" : undefined}
      data-total={total() ? "" : undefined}
      data-ends={ends() ? "" : undefined}
      aria-busy={props.loading ? "true" : undefined}
    >
      <For each={pairs()}>
        {(item) => {
          const end = resolveChildren(() => item.end);
          return (
            <div class="k2-fact-pair" data-total={item === total() ? "" : undefined}>
              <dt>{item.label}</dt>
              <dd>
                {/* the value with its sign and copy button: a cell of its own beside the row's end in a list with ends,
                  no box of its own in one without */}
                <span class="k2-fact-main">
                  {/* the sign of a calculation's row: seen as "+" or "−", heard as its word */}
                  <Show when={item.sign}>
                    {(sign) => (
                      <span class="k2-fact-sign">
                        <span aria-hidden="true">{sign()}</span>
                        <span class="k2-hidden-text">{sign() === "+" ? t().plus : t().minus}</span>
                      </span>
                    )}
                  </Show>
                  <span class="k2-fact-value" data-mono={item.mono ? "" : undefined} data-quote={item.quote ? "" : undefined}>
                    <HeldValue loading={props.loading}>{item.mono ? signBreaks(item.value) : item.value}</HeldValue>
                    <Show when={item.hint}>
                      <small>{item.hint}</small>
                    </Show>
                  </span>
                  {/* while the value is on its way its copy button stands, not yet usable, so nothing moves when it comes */}
                  <Show when={!props.inline && (props.loading ? item.copy !== undefined : item.copy)}>
                    <CopyButton label={item.label} value={item.copy ?? ""} disabled={props.loading} />
                  </Show>
                </span>
                {/* every row of a list with ends has its end cell, empty or not, so the values stand on one track */}
                <Show when={ends()}>
                  <span class="k2-fact-end" data-link-alone={linkAlone(end())}>
                    {end()}
                  </span>
                </Show>
              </dd>
            </div>
          );
        }}
      </For>
    </dl>
  );
  const end = resolveChildren(() => props.end);
  const media = resolveChildren(() => !props.inline && props.media);
  return (
    <Show
      when={media()}
      fallback={
        <Show when={props.inline && holdsContent(end)} fallback={list("Facts")}>
          <div class="k2-facts-line" data-k2-part="Facts">
            {list()}
            <div class="k2-facts-end">{end()}</div>
          </div>
        </Show>
      }
    >
      <div class="k2-facts-media" data-k2-part="Facts">
        <div class="k2-facts-columns">
          <div class="k2-facts-picture">{media()}</div>
          {list()}
        </div>
      </div>
    </Show>
  );
};

// ── Row and List ─────────────────────────────────────────────────────────────────────────────────────────────────

// One floating preview per message list. Bind only the clipped words. The link still handles every way of opening
// the conversation, including middle click, and its accessible name includes the full sender, subject and state.
function messageHints() {
  const [shown, show] = createSignal<string>();
  const tip = useTip(() => ({ closeDelay: 150, onPayloadChange: (value) => show(String(value)) }), "visual");
  const fields = new Map<string, { preview: () => JSX.Element; unbind?: () => void }>();
  const observer = isServer
    ? undefined
    : new ResizeObserver((entries) => {
        for (const { target } of entries) {
          const field = fields.get(target.id);
          if (!field || !(target instanceof HTMLElement)) continue;
          if (target.clientWidth && target.scrollWidth > target.clientWidth + 1) {
            field.unbind ??= tip.bindTrigger(target, target.id);
          } else {
            field.unbind?.();
            field.unbind = undefined;
          }
        }
      });
  onCleanup(() => observer?.disconnect());
  return {
    watch(element: HTMLElement, preview: () => JSX.Element) {
      onMount(() => {
        const key = element.id;
        fields.set(key, { preview });
        observer?.observe(element);
        onCleanup(() => {
          observer?.unobserve(element);
          fields.get(key)?.unbind?.();
          fields.delete(key);
          if (untrack(shown) === key) show(undefined);
        });
      });
    },
    popup: () => (
      <tip.Popup class="k2-tip" data-k2-part="Popover" data-preview="" side="top" sideOffset={6} collisionPadding={8}>
        <Show when={shown()} keyed>
          {(id) => fields.get(id)?.preview()}
        </Show>
      </tip.Popup>
    ),
  };
}

/** What a List tells its rows about previews, its tab stop and selection. */
type ListScope = {
  /** The window already owns the list item and its set position. */
  virtual?: boolean;
  messages?: ReturnType<typeof messageHints>;
  walk?: {
    role: () => "option" | "treeitem";
    /** The row the Tab key enters the list on. */
    tabStop: (value: string) => boolean;
    /** A row is made: the first one is the tab stop until another is focused or chosen (server and client alike). */
    made: (value: string) => void;
    focused: (value: string) => void;
    selection: () => CollectionSelection | undefined;
    /** The row's level opens or closes (its arrow, → and ←). */
    expand: (value: string, now: boolean) => void;
    /** The rows are the results of a field that keeps the focus: each has an id for it, and one of them is marked. */
    result?: { id: (value: string) => string; marked: (value: string) => boolean };
  };
};
const ListContext = createContext<ListScope | undefined>();

/** Share one preview and a single observation of the visible fields between all the rows in a list. */
export function ListRows(props: { scope?: ListScope; messages?: boolean; from: () => HTMLDivElement | undefined; children: JSX.Element }) {
  const scope: ListScope = props.scope ?? { virtual: true };
  if (untrack(() => props.messages)) scope.messages = messageHints();
  return (
    <>
      <ListContext.Provider value={scope}>{props.children}</ListContext.Provider>
      <Show when={scope.messages}>{(hints) => <PageLayer from={props.from}>{hints().popup()}</PageLayer>}</Show>
    </>
  );
}
let warnedListRow = false;
/**
 * The hint of a row whose deeds a table holds (internal to `Table menu`): its link, or the row itself where it opens
 * nothing (it then takes the focus), names Shift+F10 and says how the deeds open.
 */
type RowDeedsState = { hint: string; open: () => boolean; pending: () => boolean };
const RowDeeds = createContext<RowDeedsState | undefined>();

export type ListProps = {
  /** The entries, each a `Row`. */
  children: JSX.Element;
  /** Three-line message links. In a tabular pane the subject shares its space with the preview. */
  messages?: boolean;
  /** A name for the list, for assistive technology. */
  label?: string;
  /**
   * The colour of the app the rows belong to, for the tint of the open row, such as rows of the files
   * app inside another app; the app of the page by default.
   */
  color?: string;
  /**
   * Rows at levels (`Row level`) drawn as a tree, such as a note's headings: a thin line per ancestor level beside the
   * rows of its subtree and a short elbow into each row; a line ends at the elbow of the last row of its subtree.
   * Drawing only: the order of the Tab key and what assistive technology hears (`aria-level`) stay as they are.
   */
  treeLines?: boolean;
  /**
   * The rows start and end at the edge of the content around the list, as a list set into a column of other content
   * does, such as who has access in a settings section; every face and mark leads at 22 px, on the phone too. Directly
   * in a `Section` that is where its title and its words stand. Without it a list draws its rows with the page's edge
   * and its faces at their own size.
   */
  flush?: boolean;
  /**
   * Every line of the rows stays on one line, cut with "…" at its end, as in a `VirtualList`: the title too, which
   * otherwise wraps in a row of one or two lines. Rows of a kind then keep one height, such as a long list of file
   * names or subjects. The full text still names the row; a link in a cut line keeps its whole focus ring.
   */
  cut?: boolean;
  /**
   * The keyboard walks the rows, such as a picker of categories; each `Row` then needs its `value`. The list is one
   * stop of the Tab key (the row last focused, else the first chosen, else the first): ↑ and ↓ move one row, Home and
   * End to the first and the last, Enter acts on the row (`onAction`, else what the row opens: `href` or `onOpen`). The
   * keys stay in the list that has the focus, so several lists on one page each keep their own. The list itself takes
   * the focus too and hands it to that row (`list.focus()`, a test's `getByRole("listbox").press("ArrowDown")`). Its
   * rows hold no controls of their own (`end`, `action`, `select`, `tick`): their words are what assistive technology
   * reads.
   */
  keys?: { onAction?: (value: string) => void };
  /**
   * Rows that open and close their level (`Row expanded`, with `Row level`): → opens a closed row and enters an open
   * one, ← closes an open row and goes to the row above it otherwise. The app shows a row's children while it is open.
   * Assistive technology hears the list as a tree (else as a list box). The keyboard walks the rows as with `keys`.
   */
  onExpandedChange?: (value: string, open: boolean) => void;
  /**
   * Rows to choose, the selection a `DataTable` takes (`createCollectionSelection`, its `ids` the values of the rows as
   * they show): a press chooses one row, Ctrl or Cmd adds or removes one, Shift a range; the arrows move the choice
   * along (with `checklist` they only move the focus, and a press adds or removes), Space chooses or lets go, Ctrl+A
   * chooses all of a `multiple` one and Escape lets all go. Chosen rows take the blue tint. Not with `Row select`. The
   * keyboard walks the rows as with `keys`.
   */
  selection?: CollectionSelection;
  /**
   * The rows are what a search found, and the focus stays in its field (`SearchHead`), which moves the mark: `marked` is
   * the `value` of the marked row. It takes the blue tint, comes into view and is the one assistive technology hears.
   * `id` names the list and each row `<id>-<value>`, for `results` of the field. The rows are no stops of the Tab key,
   * and a press on one leaves the focus in the field; a row with `href` stays a link that opens in a new tab too. Not with
   * `keys`, `onExpandedChange` or `selection`; the rows hold no controls of their own, as with `keys`.
   */
  results?: { id: string; marked?: string };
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
  // With no place held, the next one is read with the next frame's own layout. Read at once, it would lay out the whole
  // page a second time while it is first drawn: a list mounts with its page, and its rows come in right after (in WebKit
  // about 180 ms for Mail's mailbox, #5605).
  let frame = 0;
  const holdNextFrame = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      hold();
    });
  };
  const changed = (records: MutationRecord[]) => {
    if (!records.some((record) => [...record.addedNodes, ...record.removedNodes].some(isRow))) return;
    const place = [held?.place, held?.next, held?.previous].find((each) => each?.row.isConnected);
    if (!place) return holdNextFrame();
    const moved = place.row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.top;
    if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
    hold();
  };
  const rows = new MutationObserver(changed);
  rows.observe(list, { childList: true });
  scroller.addEventListener("scroll", hold, { passive: true });
  scroller.addEventListener("focusin", hold);
  holdNextFrame();
  onCleanup(() => {
    cancelAnimationFrame(frame);
    rows.disconnect();
    scroller.removeEventListener("scroll", hold);
    scroller.removeEventListener("focusin", hold);
  });
};

/** Rows one under the other; with `keys`, `onExpandedChange` or `selection`, rows the keyboard walks. (Drag comes with the behaviour layer.) */
export const List = (props: ListProps) => {
  let list: HTMLDivElement | undefined;
  // a press of the mouse or a finger that may focus the list itself, for the length of that press's task
  let pressed = false;
  // whether the keyboard walks the rows is the list's kind: it is read once
  const walks = untrack(() => props.keys !== undefined || props.onExpandedChange !== undefined || props.selection !== undefined);
  const finds = untrack(() => props.results !== undefined);
  const [stop, setStop] = createSignal<string>();
  let first: string | undefined;
  const rows = () => (list ? [...list.querySelectorAll<HTMLElement>(":scope > .k2-row[data-value]")] : []);
  const rowOf = (value: string) => list?.querySelector<HTMLElement>(`:scope > .k2-row[data-value="${CSS.escape(value)}"]`);
  const scope: ListScope =
    walks || finds
      ? {
          walk: {
            role: () => (props.onExpandedChange ? "treeitem" : "option"),
            tabStop: (value) => !finds && (props.selection?.focused() ?? stop() ?? first) === value,
            made: (value) => {
              first ??= value;
            },
            focused: (value) => {
              setStop(value);
              props.selection?.markFocused(value);
            },
            selection: () => props.selection,
            expand: (value, now) => props.onExpandedChange?.(value, now),
            result: finds
              ? { id: (value) => `${props.results?.id}-${value}`, marked: (value) => props.results?.marked === value }
              : undefined,
          },
        }
      : {};
  const messages = untrack(() => props.messages);
  const focusRow = (value: string) => {
    const row = rowOf(value);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  // Only the keys on a row itself, in this list: a list inside another keeps its own.
  const keyDown = (event: KeyboardEvent) => {
    if (!walks || event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
    const row = event.target;
    const value = row.dataset.value;
    if (row.parentElement !== list || value === undefined) return;
    // ↑ ↓ Home End, Space, Ctrl+A and Escape choose as in a DataTable
    if (props.selection?.keyDown(event, value)) return;
    const step = treegridStep(listRows(rows()), value, event);
    if (!step) return;
    event.preventDefault();
    if ("focus" in step) focusRow(step.focus);
    else if ("expand" in step) scope.walk?.expand(step.expand, true);
    else if ("collapse" in step) scope.walk?.expand(step.collapse, false);
    else if (props.keys?.onAction) props.keys.onAction(step.open);
    else row.querySelector<HTMLElement>(":scope > .k2-row-open")?.click();
  };
  const left = useRowFocusLeft();
  onMount(() => {
    if (!list) return;
    if (finds) {
      // the marked row is the place someone works on: it stays in view, also when the rows around it change
      const reveal = () => {
        const marked = props.results?.marked;
        if (marked !== undefined) rowOf(marked)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      };
      createEffect(on(() => props.results?.marked, reveal));
      const changed = new MutationObserver(reveal);
      changed.observe(list, { childList: true });
      onCleanup(() => changed.disconnect());
      return;
    }
    keepPlace(list);
    // a table's phone rows are the table's to hand on: it knows its data and its empty state
    const element = list;
    if (!element.closest(".k2-table-phone"))
      onCleanup(keepRowFocus(element, { rows: () => element.querySelectorAll<HTMLElement>(":scope > .k2-row"), left }));
    if (!walks) return;
    // The tab stop's row went (and the focus was elsewhere): the first chosen row, else the first row, takes its place,
    // so the Tab key still enters the list.
    const repair = () => {
      const all = rows();
      if (all.length === 0 || all.some((row) => row.tabIndex === 0)) return;
      const chosen = props.selection?.selected();
      const next = all.find((row) => chosen?.has(row.dataset.value!)) ?? all[0]!;
      setStop(next.dataset.value);
      props.selection?.markFocused(next.dataset.value!);
    };
    const watch = new MutationObserver(repair);
    watch.observe(list, { childList: true });
    onCleanup(() => watch.disconnect());
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useAriaPropsSupportedByRole: the keys move the focus between the rows, which take it themselves; aria-multiselectable stands only with the listbox or tree role
    <div
      ref={list}
      class="k2-list"
      data-k2-part="List"
      id={props.results?.id}
      data-results={finds ? "" : undefined}
      data-messages={messages ? "" : undefined}
      data-k2-owner={props.color ? "" : undefined}
      data-tree-lines={props.treeLines ? "" : undefined}
      data-flush={props.flush ? "" : undefined}
      data-cut={props.cut ? "" : undefined}
      style={custom({ "--k2-app": props.color })}
      role={props.onExpandedChange ? "tree" : walks || finds ? "listbox" : "list"}
      aria-multiselectable={walks && props.selection?.multiple ? "true" : undefined}
      aria-label={props.label}
      // The list itself takes the focus too, out of the order of the Tab key, and hands it on to its stop: a script's
      // `list.focus()` or a test's `getByRole("listbox").press("ArrowDown")` reaches the rows' keys, as on a menu. A
      // press of the mouse or a finger outside the rows (a group's head, a gap) hands it on without scrolling: the
      // keys work from the stop at once, and the place being read stays where it is.
      tabindex={walks ? -1 : undefined}
      onMouseDown={
        walks
          ? () => {
              pressed = true;
              setTimeout(() => {
                pressed = false;
              });
            }
          : finds
            ? // the field keeps the focus; the press still follows the row's link
              (event: MouseEvent) => event.preventDefault()
            : undefined
      }
      onFocus={
        walks
          ? (event: FocusEvent) => {
              if (!list || event.target !== list) return;
              const stop = list.querySelector<HTMLElement>(":scope > .k2-row[tabindex='0']");
              stop?.focus({ preventScroll: true });
              if (!pressed) stop?.scrollIntoView({ block: "nearest", inline: "nearest" });
            }
          : undefined
      }
      onKeyDown={walks ? keyDown : undefined}
    >
      <ListRows scope={scope} messages={messages} from={() => list}>
        {props.children}
      </ListRows>
    </div>
  );
};

export type RowLines = readonly [JSX.Element] | readonly [JSX.Element, JSX.Element] | readonly [JSX.Element, JSX.Element, JSX.Element];

/** A separate shortcut beside the main target of a table row or a media tile. */
export type RowAction = {
  icon: string;
  label: string;
  disabled?: boolean;
  /** Deletes, removes or revokes: red, in a table row and in the row of the phone. */
  danger?: boolean;
} & ({ href: string; onNavigate?: OnNavigate; pressed?: never } | { onClick: () => void; href?: never; pressed?: boolean });

type RowActionOf<T> = (row: T) => RowAction | undefined;

export type RowProps = {
  /**
   * One to three lines; the role follows the position: one line 40 px, two lines 52 px (the second quiet, 12 px),
   * three lines 72 px (the second a row, the third quiet). A row of three lines cuts each line with "…".
   */
  lines: RowLines;
  /**
   * In a three-line row, let the middle line wrap as ordinary row text, for example a note in a history.
   * The title and quiet last line still cut. `VirtualList` and `List cut` keep every line to one line.
   */
  wrapMiddle?: boolean;
  /** A quiet note after the title, such as a count or an address. */
  meta?: JSX.Element;
  /** The lead: a quiet symbol for what the row is … */
  icon?: string;
  /**
   * … in the data colour of what it belongs to, such as a date of a place in that place's green: the symbol alone,
   * without the tile of a `mark`, at least 3:1 to the surface in light and dark. Without it the symbol stays quiet.
   */
  iconColor?: string;
  /**
   * … the mark of the thing the row stands for (a base, a file with its thumbnail, a table): its symbol on a tint of
   * its colour, or its picture; 24 px, and 32 px in a list that shows pictures of its things (a mark with `image` or
   * `kind`); the row is then 44 px, on the phone 56 with a mark of 40. In a row of two or three lines among people (a
   * list of conversations) and in a `VirtualList` of two or three lines the face is 32 px at every width, a mark's and
   * a person's alike, and the row keeps its 52 or 72 px …
   */
  mark?: MarkProps;
  /** … or a person … */
  avatar?: Person;
  /**
   * … or the state of what the row stands for, as a dot, such as a run that failed (`bad`), waits (`warn`), went
   * well (`ok`) or runs now (`app`): for rows of runs and jobs, where a tile would say less. Its `label` names it
   * for assistive technology ("Failed"); where the word should show too, put it in the row's words.
   */
  state?: { status: Status | "app"; label: string };
  /**
   * A small symbol on the lead's bottom right, such as a pin on a pinned chat's face, in place of a mark beside the
   * name; its label names it for assistive technology and as its hint.
   */
  badge?: { icon: string; label: string };
  /** Unread: a dot leads and the first two lines turn 600. */
  unread?: boolean;
  /** In a List of messages: the accessible read state, its optional action, and a detail under the clipped sender. */
  message?: { state: string; toggle?: { label: string; disabled?: boolean; onClick: () => void }; detail?: string };
  /** The title in 600. */
  strong?: boolean;
  /** The open one (its detail is shown), in the tint of the app; like `current` of `Nav`, `Tabs` and `Table`. */
  current?: boolean;
  /**
   * The depth of the entry in a flat list, 1 to 6, such as the headings of a note: each level stands 20 px further
   * in (`--k2-level-step`, the step of `Table tree`), and in a `List` assistive technology hears it as
   * `aria-level`. Nothing folds, except in a `List` with `onExpandedChange` (`expanded`); for places that load as they
   * open, use a `Nav` group's `tree` or `Table tree`.
   */
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  /** The row's stable key in a `List` the keyboard walks (`keys`, `onExpandedChange`, `selection`). */
  value?: string;
  /**
   * The row opens a level of rows under it, and is open now, in a `List` with `onExpandedChange`; a row without it
   * opens nothing. The app shows the rows of its level while it is open.
   */
  expanded?: boolean;
  /**
   * The row can be chosen, such as for "10 selected" (pair it with `StatusRow selection`): a box in the lead, named
   * by the title, and the blue tint while `selected`, as `Table select` draws it. The box stands over the lead's
   * symbol, person or dot, in its place, so nothing moves when it shows: under the pointer and with the keyboard's
   * focus, on a chosen row and beside one in the same list, and on every row while `active` (a selection is under way;
   * pass it while anything is chosen). On a touch screen it shows only then. Space on the row chooses it or lets it go,
   * Shift+Down or Shift+Up chooses the next row as well. `range` is true for a choice with Shift (a click on the box or
   * Shift+arrow): the app sets every row from the anchor (the last one changed without Shift) up to this one to
   * `selected`. Shift+arrow reaches the next row that can be chosen among this row's siblings, so the rows stand side
   * by side (as `List` renders them). Open and selected combine: a selected row stays blue, and stays the open one.
   * `unavailable` gives the reason why its box cannot be chosen: as its tip (hover, keyboard focus, a tap) and its accessible description. The box
   * appears like every other selection box, selection keys skip it, and the row still opens. The app must remove
   * selected keys that become unavailable, and skip unavailable rows when applying a range.
   * With `mode: "row"`, the checkbox is always visible and covers the row. This replaces `onOpen` and `href`.
   * Put a named detail button in `end` to give it a separate target. A button, a menu or a link in the lines or the
   * marks keeps its own press too; every other place of the row chooses it.
   * With `mode: "tint"`, only the selection tint shows, without a box or selection keys; `aria-current` identifies
   * the row currently chosen for pairing. The application owns changing that choice, with no `onChange` here.
   */
  select?:
    | {
        selected: boolean;
        onChange: (selected: boolean, how: { range: boolean }) => void;
        active?: boolean;
        /** The box covers the row. Supply a separate Button in end to open details. */
        mode?: "row";
        unavailable?: string;
      }
    | { selected: boolean; mode: "tint"; onChange?: never; active?: never; unavailable?: never };
  /**
   * The row can be dragged with the pointer onto a place that takes it (`Nav` item `drop`), such as a mail onto a
   * folder: the place receives `data` (for a chosen row, the app may pass the whole selection), and `label` names
   * what is dragged. Not on a touch screen, where a long press opens the row's menu; give the same move a keyboard way
   * too (the row's menu, "Move").
   */
  drag?: { data: unknown; label: string };
  /**
   * A task: a round tick leads the row, named by the title, and ticks it off (Space with the keyboard); a row that is
   * `done` shows it filled and its title struck through and quiet. Nothing moves when it changes. It is the row's lead
   * (its symbol, mark or person give way) and it is not the box of a selection: a row with a tick takes no `select`.
   * `disabled`: the person may not tick it off (a reader, a blocked task); it shows its state, dimmed. `saving`: the
   * change is on its way; a ring turns around the face and a second press waits. Nothing moves between the states.
   */
  tick?: { done: boolean; onChange: (done: boolean) => void; disabled?: boolean; saving?: boolean };
  /** "You are next", in the blue tint. */
  yours?: boolean;
  /** A quiet time or date. In two-line rows without marks it aligns with a direct action. Otherwise it follows the title. */
  time?: JSX.Element;
  /** Bottom right on the third line. In a VirtualList use one Chip or Text alongside icons and a person. */
  marks?: JSX.Element;
  /**
   * States that belong to the entry and must be read whole, such as the checks of a domain: `Chip`s with colour,
   * symbol and word under the row's lines, on the text edge of its title. They wrap to further lines instead of being
   * cut, on the phone too; the row grows only when they are there (40, 52 and 72 px stay as they are without them).
   */
  states?: JSX.Element;
  /** The one deed of this entry. Two-line rows with a time and three-line rows keep its own column; other phone rows put it under the text (see `actionBeside`). */
  action?: Action;
  /**
   * The deed of a two-line row stands beside both lines at every width, in a column of its own, as in a row with a time;
   * without it the phone puts the deed under the text. For a list whose every row has a deed of one short word, such as
   * "Take": more rows fit, and a long text wraps beside the button.
   */
  actionBeside?: boolean;
  /** At the end: a few icon buttons, such as "Reply" and "More". The row keeps its height with them (52 or 72 px). */
  end?: JSX.Element;
  /** The id of the row's title, so a control in `end` can take the row's name with it (`aria-labelledby`). */
  titleId?: string;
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
  current?: boolean;
  describedBy?: string;
  onNavigate?: OnNavigate;
  onOpen?: () => void;
  /** The row around it takes the focus (a table's tree): the link leaves the tab order to the row. */
  rowFocus?: boolean;
  /** The row has a menu of deeds (`Table menu`): Shift+F10 on the link opens it, and this hint says so. */
  deeds?: string;
  children: JSX.Element;
}) => (
  <Show when={props.href !== undefined || props.onOpen} fallback={props.children}>
    <Show
      when={props.href !== undefined}
      fallback={
        <button
          type="button"
          class="k2-row-open"
          data-k2-slot="open"
          aria-current={props.current ? "true" : undefined}
          aria-describedby={props.describedBy}
          tabindex={props.rowFocus ? -1 : undefined}
          aria-keyshortcuts={props.deeds ? "Shift+F10" : undefined}
          aria-description={props.deeds}
          onClick={() => props.onOpen?.()}
        >
          {props.children}
        </button>
      }
    >
      <Link
        class="k2-row-open"
        data-k2-slot="open"
        aria-current={props.current ? "true" : undefined}
        aria-describedby={props.describedBy}
        href={props.href ?? ""}
        tabindex={props.rowFocus ? -1 : undefined}
        aria-keyshortcuts={props.deeds ? "Shift+F10" : undefined}
        aria-description={props.deeds}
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
/** Internal row callbacks also let virtual windows extend a selection across recycled rows. */
export const chooseInRange = new WeakMap<Element, (range: boolean) => void>();

/** One entry: from column edge to column edge, square, also when it opens something. */
export const Row = (incoming: RowProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const scope = useContext(ListContext);
  const inList = scope !== undefined && !scope.virtual;
  // in a list the keyboard walks: the row takes the focus itself, and its words are what assistive technology reads
  const walk = scope?.walk;
  const value = () => (walk ? props.value : undefined);
  untrack(() => {
    const own = props.value;
    if (walk && own !== undefined) walk.made(own);
    if (DEV && walk && !warnedListRow && (own === undefined || props.end !== undefined || props.action || props.select || props.tick)) {
      warnedListRow = true;
      console.warn(
        "Row: a row of a List with keys, onExpandedChange or selection needs a value and holds no controls (end, action, select, tick).",
      );
    }
  });
  const listChoice = () => {
    const key = value();
    if (walk?.result) return key !== undefined && walk.result.marked(key);
    const chosen = walk?.selection();
    return chosen && key !== undefined ? chosen.selected().has(key) : undefined;
  };
  const deeds = useContext(RowDeeds);
  // Parts passed as JSX are made once and read from here: reading a prop again would make its JSX again.
  const text = createMemo(() => props.lines);
  const lines = () => text().length;
  const title = resolveChildren(() => text()[0]);
  const second = resolveChildren(() => text()[1]);
  const third = resolveChildren(() => text()[2]);
  // a task's tick is its lead: such a row is ticked off, not chosen
  const selection = createMemo(() => (props.tick ? undefined : props.select));
  const chosen = () => {
    const select = selection();
    return select?.mode === "tint" ? undefined : select;
  };
  const paired = () => selection()?.mode === "tint" && selection()?.selected;
  const meta = resolveChildren(() => props.meta);
  const time = resolveChildren(() => props.time);
  const end = resolveChildren(() => props.end);
  const marks = resolveChildren(() => props.marks);
  const states = resolveChildren(() => props.states);
  const ownTitle = createUniqueId();
  const titleId = () => props.titleId ?? ownTitle;
  const message = () => (lines() === 3 && props.href !== undefined && props.message ? scope?.messages : undefined);
  const reason = createUniqueId();
  const whyNot = () => (chosen()?.unavailable !== undefined ? reason : undefined);
  // Shift held on the click that changes the box (read on the lead before the box changes)
  let shift = false;
  // Space on the row chooses it; Shift+Down or Shift+Up chooses the row beside it as well, as part of a range
  const keys = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    const select = chosen();
    if (!select || event.defaultPrevented) return;
    const row = event.currentTarget;
    // only the row's own link and its box: a "…", a deed or a field in the row keeps its keys
    const open = row.querySelector(":scope > .k2-row-open");
    if (event.target !== open && event.target !== row.querySelector(":scope > .k2-row-lead .k2-mark-input")) return;
    if (event.key === " " && event.target === open) {
      event.preventDefault();
      if (!event.repeat && select.unavailable === undefined) select.onChange(!select.selected, { range: event.shiftKey });
      return;
    }
    const step = event.key === "ArrowDown" ? "nextElementSibling" : event.key === "ArrowUp" ? "previousElementSibling" : undefined;
    if (!event.shiftKey || !step) return;
    let next = row[step];
    while (next && !(next.hasAttribute("data-select") && !next.hasAttribute("data-select-unavailable") && chooseInRange.has(next)))
      next = next[step];
    if (!next) return;
    event.preventDefault();
    chooseInRange.get(row)?.(false);
    chooseInRange.get(next)?.(true);
    next.querySelector<HTMLElement>(":scope > .k2-row-open, .k2-mark-input")?.focus();
  };
  // read in the row's own scope: the handlers below read it outside any owner, where an app's `drag={on ? … : …}` would
  // make a memo on every read that is never disposed
  const dragOf = createMemo(() => props.drag);
  // a dragged row carries its data to the places that take it (`Nav` item `drop`) and stays quiet in the list meanwhile
  const dragStart = (event: DragEvent & { currentTarget: HTMLDivElement }) => {
    const drag = dragOf();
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
  // a deed beside an amount (`data-time`, `data-beside`) goes below the text where the name gets too little room
  let element: HTMLDivElement | undefined;
  createEffect(() => {
    const row = element;
    if (!row) return;
    // the parts that come and go are watched anew
    marks();
    end();
    if (props.action && lines() > 1 && (time() !== undefined || props.actionBeside)) onCleanup(watchRowDeed(row));
    else row.removeAttribute("data-deed-below");
  });
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-level is set only with the listitem role, which supports it (ARIA 1.2).
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys act on the row's own link and box (Space chooses, Shift+arrow extends); the row takes no focus itself
    <div
      class="k2-row"
      data-k2-part="Row"
      id={value() !== undefined ? walk?.result?.id(value()!) : undefined}
      role={value() !== undefined ? walk?.role() : inList ? "listitem" : undefined}
      data-value={value()}
      // a row the keyboard walks is a stop of the walk; a row with deeds that opens nothing takes the focus itself, so the
      // keys reach its deeds
      tabindex={
        value() !== undefined ? (walk?.tabStop(value()!) ? 0 : -1) : deeds && props.href === undefined && !props.onOpen ? 0 : undefined
      }
      aria-selected={listChoice() === undefined ? undefined : listChoice() ? "true" : "false"}
      // a row the selection refuses stays in the walk and says that it cannot be chosen
      aria-disabled={value() !== undefined && walk?.selection()?.isDisabled(value()!) ? "true" : undefined}
      aria-expanded={
        value() !== undefined && walk?.role() === "treeitem" && props.expanded !== undefined
          ? props.expanded
            ? "true"
            : "false"
          : undefined
      }
      data-open={chosen()?.mode !== "row" && (props.href !== undefined || props.onOpen) ? "" : undefined}
      data-select-row={chosen()?.mode === "row" ? "" : undefined}
      data-lines={String(lines())}
      data-message={message() ? "" : undefined}
      data-level={level()}
      aria-level={inList && walk?.role() !== "option" ? level() : undefined}
      data-unread={props.unread ? "" : undefined}
      data-strong={props.strong ? "" : undefined}
      data-current={props.current ? "" : undefined}
      aria-current={props.current || paired() ? "true" : undefined}
      data-selected={selection()?.selected || listChoice() ? "" : undefined}
      data-select={chosen() ? "" : undefined}
      data-selecting={chosen()?.active ? "" : undefined}
      data-select-unavailable={chosen()?.unavailable !== undefined ? "" : undefined}
      aria-keyshortcuts={deeds && props.href === undefined && !props.onOpen ? "Shift+F10" : undefined}
      aria-description={deeds && props.href === undefined && !props.onOpen ? deeds.hint : undefined}
      data-menu-open={deeds?.open() ? "" : undefined}
      data-pending={deeds?.pending() ? "" : undefined}
      ref={(row) => {
        element = row;
        chooseInRange.set(row, (range) => {
          const select = chosen();
          if (!select || select.unavailable !== undefined) return;
          if (range || !select.selected) select.onChange(true, { range });
        });
        const key = value();
        if (key !== undefined) walk?.selection()?.register(key, row);
      }}
      onKeyDown={keys}
      onFocus={(event: FocusEvent & { currentTarget: HTMLDivElement }) => {
        const key = value();
        if (key !== undefined && event.target === event.currentTarget) walk?.focused(key);
      }}
      // A press on the row's own link (it lies over the row) gives the focus to the row, so the keys and the Tab key go
      // on from it; a control of its own inside the row keeps its focus.
      onFocusIn={(event: FocusEvent & { currentTarget: HTMLDivElement }) => {
        const target = event.target;
        if (value() === undefined || !(target instanceof HTMLElement)) return;
        if (target.parentElement === event.currentTarget && target.classList.contains("k2-row-open"))
          event.currentTarget.focus({ preventScroll: true });
      }}
      onClick={(event: MouseEvent) => {
        const key = value();
        const chooses = walk?.selection();
        if (chooses && key !== undefined) chooses.select(key, event);
        // assistive technology presses the result itself, not the link that lies over it
        if (walk?.result && event.target === event.currentTarget)
          (event.currentTarget as HTMLElement).querySelector<HTMLElement>(":scope > .k2-row-open")?.click();
      }}
      // a drag starts only from the mouse (a long press on a touch screen opens the row's menu), and only while the row
      // has `drag` now (it may come and go)
      onPointerDown={(event: PointerEvent & { currentTarget: HTMLDivElement }) => {
        event.currentTarget.draggable = !!dragOf() && event.pointerType === "mouse";
      }}
      onDragStart={dragStart}
      onDragEnd={dragEnd}
      data-yours={props.yours ? "" : undefined}
      data-done={props.tick?.done ? "" : undefined}
      // the box stands over the person or the mark, in their place, so the row's text never moves when it shows
      data-lead={
        props.tick || props.state || props.avatar || props.mark || props.icon || props.unread || props.badge || chosen() ? "" : undefined
      }
      data-avatar={props.avatar ? "" : undefined}
      data-mark={props.mark && !props.avatar ? "" : undefined}
      data-end-hover={props.endOnHover ? "" : undefined}
      data-time={holdsContent(time) ? "" : undefined}
      data-action={props.action ? (props.action.items ? "menu" : "direct") : undefined}
      data-beside={props.action && props.actionBeside ? "" : undefined}
      data-marks={holdsContent(marks) ? "" : undefined}
      data-states={holdsContent(states) ? "" : undefined}
      // a deed or an end beside the time: on one line both stand at the end, the time first
      data-end={holdsContent(end) || props.action ? "" : undefined}
    >
      {/* In a tree the arrow at the row's level folds its level open and shut, as in a Table tree, for the pointer and
          for touch; → and ← on the row do the same. A press on it chooses nothing. */}
      <Show when={value() !== undefined && walk?.role() === "treeitem"}>
        <span
          class="k2-tree-chev"
          aria-hidden="true"
          data-branch={props.expanded !== undefined ? "" : undefined}
          data-expanded={props.expanded ? "" : undefined}
          onClick={(event) => {
            const key = value();
            if (props.expanded === undefined || key === undefined) return;
            event.stopPropagation();
            walk?.expand(key, !props.expanded);
          }}
        >
          <Show when={props.expanded !== undefined}>
            <Icon name="chevron-right" />
          </Show>
        </span>
      </Show>
      {/* What opens the row lies over all of it and is named by the title; it holds no part of the row, so a link in
          the title stays a link of its own (no link inside a link). */}
      <Show when={chosen()?.mode !== "row" && (props.href !== undefined || props.onOpen)}>
        <Show
          when={props.href !== undefined}
          fallback={
            <button
              type="button"
              class="k2-row-open"
              tabindex={value() !== undefined ? -1 : undefined}
              data-k2-slot="open"
              aria-labelledby={titleId()}
              aria-describedby={whyNot()}
              aria-keyshortcuts={deeds ? "Shift+F10" : undefined}
              aria-description={deeds?.hint}
              draggable={props.drag ? false : undefined}
              onClick={() => props.onOpen?.()}
            />
          }
        >
          {/* The row's title names the link through aria-labelledby; holding the title would put a link of the title
              inside this one. */}
          <Link
            class="k2-row-open"
            data-k2-slot="open"
            draggable={props.drag ? false : undefined}
            tabindex={value() !== undefined ? -1 : undefined}
            href={props.href ?? ""}
            // a result is one option: its words name it, and the link over them would say its title twice
            aria-hidden={walk?.result ? "true" : undefined}
            aria-labelledby={message() ? `${titleId()} ${ownTitle}-subject ${ownTitle}-state` : titleId()}
            aria-describedby={whyNot()}
            aria-keyshortcuts={deeds ? "Shift+F10" : undefined}
            aria-description={
              message() && props.message?.detail ? [props.message.detail, deeds?.hint].filter(Boolean).join(" · ") : deeds?.hint
            }
            onNavigate={props.onNavigate}
            onClick={() => props.onOpen?.()}
          >
            <Show when={message()}>
              {(hints) => (
                <>
                  <span class="k2-hidden-text" id={`${ownTitle}-state`}>
                    {props.message?.state}
                  </span>
                  <span class="k2-row-l1">
                    <span
                      class="k2-row-title"
                      id={titleId()}
                      ref={(el) =>
                        hints().watch(el, () => (
                          <span class="k2-message-contact">
                            <Show when={props.avatar}>{(person) => <Avatar {...person()} decorative />}</Show>
                            <strong>{el.textContent}</strong>
                            <Show when={props.message?.detail}>{(detail) => <span>{detail()}</span>}</Show>
                          </span>
                        ))
                      }
                    >
                      {title()}
                    </span>
                    <Show when={holdsContent(meta)}>
                      <span class="k2-row-meta">{meta()}</span>
                    </Show>
                  </span>
                  <span class="k2-message-snippet">
                    <span class="k2-row-l2" id={`${ownTitle}-subject`} ref={(el) => hints().watch(el, () => el.textContent)}>
                      {second()}
                    </span>
                    <span class="k2-row-l3">{third()}</span>
                  </span>
                </>
              )}
            </Show>
          </Link>
        </Show>
      </Show>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the click only notes Shift for the box inside, whose own keys arrive here as a click too */}
      <span
        class="k2-row-lead"
        // the row's selection box stands here; row-focus.ts hands the focus on by this place (a tick names its own)
        data-k2-slot="select"
        data-color={props.icon && props.iconColor ? "" : undefined}
        style={props.icon ? custom({ "--k2-c": props.iconColor }) : undefined}
        onClick={(event) => {
          shift = event.shiftKey;
        }}
      >
        <Show
          when={props.tick}
          fallback={
            <Show
              when={props.state}
              fallback={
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
                              <Dot status="new" />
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
              }
            >
              {(state) => <Dot status={state().status} label={state().label} />}
            </Show>
          }
        >
          {(tick) => (
            // the native box lies over the round face: Space, forms and assistive technology work as usual; the face
            // keeps its check, so ticking it off only fills it
            <span class="k2-tick" data-k2-slot="tick">
              <input
                class="k2-mark-input"
                type="checkbox"
                aria-labelledby={titleId()}
                checked={tick().done}
                disabled={tick().disabled}
                aria-busy={tick().saving ? "true" : undefined}
                onChange={(event) => {
                  const box = event.currentTarget;
                  // while a change is on its way a second one waits
                  if (!tick().saving) tick().onChange(box.checked);
                  // the row shows what the app holds: a change it did not take (yet) springs back
                  box.checked = tick().done;
                }}
              />
              <span
                class="k2-tick-face"
                data-checked={tick().done ? "" : undefined}
                data-disabled={tick().disabled ? "" : undefined}
                data-saving={tick().saving ? "" : undefined}
              >
                <Icon name="check" />
              </span>
            </span>
          )}
        </Show>
        <Show when={props.badge}>
          {(badge) => (
            <span class="k2-row-badge" data-k2-tip={tipText(badge().label)}>
              <Icon name={badge().icon} label={badge().label} />
            </span>
          )}
        </Show>
        {/* the box stands over the symbol, the person or the dot (CSS shows one of them) */}
        <Show when={chosen()}>
          {(select) => (
            <MarkCheck
              labelledBy={titleId()}
              reasonId={reason}
              checked={select().selected}
              unavailable={select().unavailable}
              onChange={(on) => select().onChange(on, { range: shift })}
            />
          )}
        </Show>
      </span>
      <Show
        when={!message()}
        fallback={
          <Show when={props.message?.toggle} fallback={<span class="k2-message-read" aria-hidden="true" />}>
            {(toggle) => (
              <button
                type="button"
                class="k2-message-read"
                aria-label={toggle().label}
                disabled={toggle().disabled}
                onClick={() => toggle().onClick()}
              />
            )}
          </Show>
        }
      >
        <span class="k2-row-l1">
          <span class="k2-row-title" id={titleId()} data-link-alone={linkAlone(title())}>
            {title()}
          </span>
          <Show when={holdsContent(meta)}>
            <span class="k2-row-meta" data-link-alone={linkAlone(meta())}>
              {meta()}
            </span>
          </Show>
        </span>
        <Show when={lines() > 1}>
          <span class="k2-row-l2" data-wrap={lines() === 3 && props.wrapMiddle ? "" : undefined} data-link-alone={linkAlone(second())}>
            {second()}
          </span>
        </Show>
        <Show when={lines() > 2}>
          <span class="k2-row-l3" data-link-alone={linkAlone(third())}>
            {third()}
          </span>
        </Show>
      </Show>
      <Show when={holdsContent(time)}>
        <span class="k2-row-time" data-link-alone={linkAlone(time())}>
          {time()}
        </span>
      </Show>
      <Show when={holdsContent(end) || props.action}>
        <span class="k2-row-end" data-link-alone={linkAlone(end())}>
          {/* the deed is named by its words and then the row's title, so rows with the same deed are told apart */}
          <Show when={props.action}>{(action) => <ActionButton action={action()} about={titleId()} />}</Show>
          {end()}
        </span>
      </Show>
      <Show when={holdsContent(marks)}>
        <span class="k2-row-marks">{marks()}</span>
      </Show>
      <Show when={holdsContent(states)}>
        <span class="k2-row-states">{states()}</span>
      </Show>
    </div>
  );
};

// ── Table ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Two texts of a cell: the text itself and a quiet second one. In a table with column widths they stand beside each other
 * as soon as it is 80 px wider than its columns, and its rows are then as high as in any other table; else the second text
 * stands under the first. Put one fact in each: a cell holds at most two.
 */
export type CellLines = { lines: readonly [JSX.Element, JSX.Element] };

/** What a cell shows: one text, or two texts named as such (`{ lines: [first, second] }`). */
export type CellValue = JSX.Element | CellLines;

/**
 * The words of a cell where they are text (a string or a number, also in its lines or a list), else "": what decides
 * whether a person's name already stands in the cell. The same on the server and in the browser, as made elements
 * count as no text on both.
 */
const cellText = (value: CellValue): string => {
  const text = (part: unknown): string =>
    typeof part === "string" || typeof part === "number" ? String(part) : Array.isArray(part) ? part.map(text).join(" ") : "";
  return value !== null && typeof value === "object" && "lines" in value ? value.lines.map(text).join(" ") : text(value);
};

/**
 * The words of a text for comparing names: composed alike (NFC, so "José" typed either way is one word), split at
 * whatever is no letter, mark or digit (spaces of any kind, punctuation), and lowered without a locale, so the server
 * and every browser lower alike.
 */
const nameWords = (text: string): string[] =>
  text
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

/** Whether the person's whole name stands in the words, word for word: "Anna" is not in "Hanna Berg". */
const holdsName = (words: string, name: string): boolean => {
  const wanted = nameWords(name);
  const found = nameWords(words);
  if (!wanted.length) return false;
  for (let start = 0; start + wanted.length <= found.length; start += 1)
    if (wanted.every((word, offset) => found[start + offset] === word)) return true;
  return false;
};

export type Column<T, Id extends string = string> = {
  /** A required column stays visible even in a narrow personal layout. */
  hideable?: boolean;
  /** The head of the column. */
  title: string;
  /** What a cell shows: one text, or two texts named as such. Receives the app's current row object. */
  cell: (row: T) => CellValue;
  /** Numbers and amounts stand at the end, in tabular figures that line up; other columns keep proportional ones. */
  align?: "start" | "end";
  /**
   * A column that people can make wider or narrower: its minimum and default in px; `{ fixed }`: one width, no line to
   * drag. The column is exactly that wide; cut text never widens it. While two texts of a cell stand beside each other,
   * their column gets up to 160 px more, unless its width is `{ fixed }`. Without a width it is 200 px wide, and narrower
   * (down to 52 px) where the table has no room. The last column never gets narrower than 52 px.
   */
  width?: ColumnWidth;
  /**
   * A text column that wraps between words and is never cut; only a word wider than the column breaks inside it. The row
   * grows with its longest text, every other cell stays on its first line. Without a `rest` column, the first column
   * that wraps takes the free width, so its text needs few lines; its `width` is its least.
   */
  wrap?: boolean;
  /**
   * The column takes the free width. Name it when it is not the one that opens the row, such as a long message after a
   * time. Without it the first column that wraps takes the free width, else the first column that is not `{ fixed }`.
   * Its `width` is its least: where the table has less room than all widths together, it scrolls sideways instead of
   * squeezing the columns. One column per table.
   */
  rest?: boolean;
  /** Drops away on the phone (rule 7: columns drop, they do not shrink). */
  drop?: boolean;
  /** Show this supplementary column from this pane width in CSS pixels. Keep the primary and rest columns visible. */
  from?: number;
  /**
   * The counterpart of `from`: show this column only below this pane width in CSS pixels; at exactly this width it is
   * gone. With the same number in both, one of the two forms shows at every width. A column with both shows between
   * them, and none when `below` is not larger than `from`. A table that no pane holds counts as wide.
   */
  below?: number;
  /**
   * The rows can be sorted by this column: its head is pressed to sort. Give the address of the page sorted so
   * (`href`, which reload, back and links keep; with `onNavigate` it opens in place) or a deed (`onSort`). The app
   * decides the order a press leads to, such as the other direction when the column is the sorted one; `tableOrder` supplies
   * both the current direction and the next destination from a list query.
   */
  sort?: SortTarget;
  /** Name of a dateRange field in the query bound by Table filters. */
  filter?: string;
  /** A column that holds text holds no actions; see `ActionsColumn`. */
  actions?: undefined;
} & (
  | {
      /**
       * The cell leads with the thing's mark: a base's symbol in 24 px, a file's thumbnail or type in 32 (with them
       * every mark of the table), rule: each thing its mark.
       */
      mark?: (row: T) => MarkProps;
      /**
       * The cell leads with a person, such as the owner. Where the cell's words hold the name, the avatar is
       * decoration; where they do not (only a time, such as who changed a file and when), the avatar carries the name
       * for assistive technology. A row without one leads with nothing.
       */
      avatar?: (row: T) => Person | undefined;
      icon?: never;
    }
  | {
      /**
       * A small sign before the cell's word, such as the way of a payment: a Tabler icon name without the `ti-`
       * prefix, or `undefined` for a row without one. The sign is quiet and takes the tone of the cell's first word
       * (a toned `Text`, a `Chip` with coloured words, a danger `Button`; of the quiet chips only `warn` and `bad`
       * colour their words). It is decoration, so the word says the same; a cell without words shows none. Every row of the column keeps the sign's place, 22 px of its width, so
       * all words start on one line: declare a `width` that includes them. The head starts where the signs stand. Not
       * together with `mark` or `avatar`. The phone form draws the app's own lines: give the sign there with
       * `Text icon`, where a row without one leaves no gap.
       */
      icon?: (row: T) => string | undefined;
      mark?: never;
      avatar?: never;
    }
) &
  (
    | {
        /** One field of a keyed row. Give this column a stable id. */
        id: Id;
        editor: TableEditor<T>;
        readOnlyReason?: never;
      }
    // Keep the named read branch free of an editor key for contextual typing of number callbacks.
    | (({ id: Id } | { id?: never; editor?: never }) & {
        /** Why this entire column is read only, for example a computed value. The explanation appears once in its head. */
        readOnlyReason?: string;
      })
  );

/** Where pressing a column head leads: the address of the rows sorted by it, or a deed that sorts them in place. */
export type SortTarget = {
  /** The order of the rows currently on screen. */
  direction?: "ascending" | "descending";
  /** The requested direction until the new rows arrive. The arrow shows progress after 200 ms. */
  pending?: "ascending" | "descending";
  disabled?: boolean;
} & ({ href: string; onNavigate?: OnNavigate; onSort?: undefined } | { href?: undefined; onNavigate?: undefined; onSort: () => void });

/** Where an entry leads: a page (a real link, also before the page is live) or a deed in place. */
export type OpenTarget =
  | { href: string; onNavigate?: OnNavigate; onOpen?: () => void }
  | { href?: undefined; onNavigate?: undefined; onOpen: () => void };

type TableBase<T, Id extends string> = {
  /** A unique history key for the table’s own scroller. Use a different Pane.scrollKey for its surrounding column. */
  scrollKey?: string;
  /**
   * Declare columns in order, or share a personal layout with ColumnMenu. A column holds text (`cell`) or actions
   * (`actions`), never both. An action fills its part of the cell, and a click there never opens the row.
   */
  columns: readonly TableColumn<T, Id>[] | TableLayout<T, AnyLayoutColumn<T>>;
  /** Bind column filter buttons to the visible list with tableFilters({ query, state, onChange }). */
  filters?: (field: string) => JSX.Element;
  /**
   * `false`: a short table whose columns explain themselves, such as an order's positions, leaves out its column heads.
   * The rows start the table, the first without a line over it, and the column names stay for assistive technology.
   * Without a head nothing sorts, sizes or selects all rows: a sortable column shows no control, a column keeps its
   * `width` without a grip, and `select` keeps the boxes of the rows only. A table to sort or select in keeps its head.
   * The head stands on the grey ground, with and without groups; the head of a group stands on a lighter one.
   */
  head?: boolean;
  /** The rows. */
  rows: readonly T[];
  /** Window unbounded rows, keeping the native table and treegrid. Row height follows the declared line count. */
  virtual?: VirtualOptions & {
    lines?: 1 | 2;
    /**
     * How high the rows of the phone form stand (`phone`); 56 px by default, 68 px with `select.mode="row"`. The
     * loading rows and the place `restoreKey` keeps go by the same height.
     *
     * - A number is the exact height of every row, such as 76 for a third line. Each line stays one line, cut with "…".
     * - `"auto"`: each row is as high as its lines, which wrap, and at least the default height. Use it where a line
     *   may need two. The table measures the rows it draws; loading rows stand at the default height.
     */
    phoneRowHeight?: number | "auto";
  };
  /** The app's createInfinite continuation state; rows stay app-owned. */
  paging?: VirtualPaging;
  /**
   * The shape of the loading rows at the end of a windowed table while `paging` loads, as its rows have it: a lead
   * (`"avatar"` for rows that start with a person), a time, an action. Plain text lines by default.
   */
  loadingShape?: Pick<LoadingProps, "lead" | "time" | "action" | "end" | "marks">;
  /** Reveals a row by its `rowKey` from the app, such as a shortcut that moves to the next row (`RowsHandle`). */
  ref?: RowsHandle | ((handle: RowsHandle) => void);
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
   * Shortcuts at the end of a table or phone row, before its menu. The main link remains the row's target. With several,
   * pass one function per shortcut, such as open and delete: they stand side by side in one cell, and a row without one
   * of them keeps its place. With a mouse they show under the pointer and with the focus; on a touch screen they stay.
   * The phone form leaves out a link to the row's own target, which the whole row is there.
   */
  rowAction?: RowActionOf<T> | readonly RowActionOf<T>[];
  /**
   * The deeds of a row, such as "Rename" and "Move to trash". A "…" always stands at the end of a row that has some and
   * fills its cell; while its menu is open, the cell and the row keep the pointer's tint. With `menu` its column keeps
   * its room on every row, so nothing moves; leave `menu` out where no row has deeds, and the table has no such
   * column. A right-click or a long press on the row, and Shift+F10 or the menu key on the
   * row's focus, open the same menu; an entry's `key` (such as "F2" or "Delete") runs it there. The row's focus is its
   * link, or the row itself where it opens nothing. A field in a cell keeps the browser's menu and its keys, and a
   * control or an overlay in a cell keeps its keys. On the phone the rows work the same (`Row endOnHover`), and no
   * "…" stands there on a touch screen. All rows share one menu and one set of listeners, so a long table stays light.
   */
  menu?: (row: T) => readonly MenuEntry[];
  /**
   * On the phone, and in a pane narrower than 480 px or than the columns' declared widths with the rows' "…" (not
   * with `select` or `sticky`), each row becomes a row of two lines instead (rule 7): `time` stands top right, `marks` at the end of
   * the second line, such as the state of the entry as a chip. A `Tools` there with a worded button stands beside both
   * lines: leave out `time` and write it into the second line, or the two cover each other.
   */
  phone?: (row: T) => {
    lines: readonly [JSX.Element, JSX.Element];
    avatar?: Person;
    /** The thing's mark (a file's thumbnail, a base's symbol), as `Row mark`. */
    mark?: MarkProps;
    time?: JSX.Element;
    marks?: JSX.Element;
  };
  /**
   * While the rows load: the head stays and square placeholders hold the place of the rows, so nothing moves when they
   * come; `rows` (3 when not set) and `lines` (1 or 2) say how many and how high. With existing grouped rows,
   * the visible group heads and their row counts stay during later loads. A flat virtual table without expandable
   * rows keeps its window when the loading count matches the existing row count. Existing phone rows supply their lead,
   * time and marks. Extra loading rows repeat the last shape. A selection box replaces a person's avatar
   * and sits beside a product picture. It keeps its place even before the first page arrives.
   */
  loading?: boolean | { rows?: number; lines?: 1 | 2 };
  /** No rows and nothing loading: the empty state stands in place of the table, such as "No orders match this filter." */
  empty?: EmptyProps;
};

/** A table whose rows are told apart: selection, the open row and groups need the stable key of a row. */
type KeyedTable<T, Id extends string> = {
  /** A reason locks the whole row and remains visible even if no column has an editor. Links remain accessible. */
  readOnlyReason?: (row: T) => string | undefined;
  /** The stable key of a row. Matching rows keep their elements and row actions; changed objects rebuild cell contents. */
  rowKey: (row: T) => string;
  /**
   * A column of checkboxes selects rows. With `mode: "row"`, a press on the row selects it in both layouts.
   * Use `rowAction` to open details and `SelectionBar` or `StatusRow selection` for the selection.
   */
  select?: {
    /** Select on a press across the row. Supply rowAction for details. Replaces open in both layouts. */
    mode?: "row";
    selected: readonly string[];
    onChange: (keys: readonly string[]) => void;
    /** The name of the box of all rows and of one row, such as "All orders" and the row's title. */
    all: string;
    row: (row: T) => string;
    /** A reason why this row cannot be selected; select-all skips it. The app removes keys that become unavailable. */
    unavailable?: (row: T) => string | undefined;
  };
  /** The key of the open row, in the tint of the app. */
  current?: string;
  /** Rows of a group follow one another under a head of 36 px, the same in every table (no frame: it would cut the columns). */
  group?: (row: T) => TableGroup<NoInfer<Id>>;
  /**
   * `false`: the groups are only headings, such as the days of a list, and never fold. Their heads show the name, count,
   * summary and action without the arrow, the name on the text edge, and `collapsed` of a group has no effect. By
   * default a press on a head folds its group.
   */
  groupsFold?: boolean;
  /**
   * Rows in levels, such as folders and their files (not with `group`). The table is then a treegrid that also takes the
   * focus itself and hands it to its stop row (`table.focus()`, a test's `getByRole("treegrid").press("ArrowDown")`).
   */
  tree?: TableTree<T>;
  /** A row unfolds in place to show more of it, such as an article's stock per warehouse (not with `tree`); see `TableExpand`. */
  expand?: TableExpand<T>;
};

type PlainTable = {
  readOnlyReason?: undefined;
  rowKey?: undefined;
  select?: undefined;
  current?: undefined;
  group?: undefined;
  groupsFold?: undefined;
  tree?: undefined;
  expand?: undefined;
};

/**
 * A row that unfolds in place: one row at a time, its details under it across the whole row, as high as they are. A
 * chevron at the start of the row's first cell (on the phone at the row's end) opens and closes it; a row that opens
 * nothing else also unfolds on a press anywhere on it. Escape closes it and gives the focus back to its chevron. The
 * row keeps its place on the screen and the rows above it stay where they are; in a long table only the open row's
 * details are made.
 */
export type TableExpand<T> = {
  /** What stands under the open row; made only while the row is open. */
  content: (row: T) => JSX.Element;
  /** Whether a row has details; rows without them have no chevron. Every row by default. */
  when?: (row: T) => boolean;
  /** The key of the open row, or `undefined` while none is open. Leave the property out and the table keeps it itself. */
  open?: string;
  onOpenChange?: (key: string | undefined) => void;
};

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
  /** More children exist than are loaded; top-level continuation uses `paging`: `true` or how many. A placeholder tail loads them automatically. */
  more?: (row: T) => true | number | undefined;
  /** Loads the next page of a branch; the app adds its children. Top rows use `paging`. */
  loadMore?: (row: T, context: { signal: AbortSignal }) => Promise<unknown>;
};

/** `Id` holds the ids of the columns, for the sums of a group. The table reads them from `columns`. */
export type TableProps<T, Id extends string = string> = TableBase<T, Id> & (KeyedTable<T, Id> | PlainTable);

/** Only sortable headings advertise a change of order. The current column shows its direction. */
const SortArrow = (props: { sorted?: "ascending" | "descending"; sortable?: boolean }) => (
  <Show when={props.sorted || props.sortable}>
    <Icon name={props.sorted ? (props.sorted === "descending" ? "arrow-down" : "arrow-up") : "arrows-sort"} />
  </Show>
);

/** Keep the same focusable heading through a request. Only its arrow reflects a slow change of order. */
const SortButton = (props: { title: string; target: SortTarget; sorted?: SortTarget["direction"] }) => {
  const [slow, setSlow] = createSignal(false);
  createEffect(() => {
    setSlow(false);
    if (!props.target.pending) return;
    const timer = setTimeout(() => setSlow(true), 200);
    onCleanup(() => clearTimeout(timer));
  });
  return (
    <Dynamic
      component={linkOr(props.target.href, "button")}
      type={props.target.href === undefined ? "button" : undefined}
      href={props.target.href}
      onNavigate={noMemo(() => (props.target.href !== undefined ? props.target.onNavigate : undefined))}
      onClick={() => props.target.onSort?.()}
      class="k2-th-sort"
      aria-busy={props.target.pending ? "true" : undefined}
      data-sorting={slow() ? "" : undefined}
    >
      <span>{props.title}</span>
      <SortArrow sortable sorted={slow() ? props.target.pending : props.sorted} />
    </Dynamic>
  );
};

/** Two lines only when they are named so: an array of two parts (a fragment) stays one line. */
const isPair = (value: CellValue): value is CellLines =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(typeof Node !== "undefined" && value instanceof Node) &&
  "lines" in value;

export type { TableGroup } from "./table-group";

/** Where a row stands in the tree: its level, its place among its siblings and whether it is an open branch. */
type TreePlace = { level: number; parent: string | null; position: number; size: number; branch: boolean; expanded: boolean };

/** The details of the open row (`Table expand`), right after it. */
type DetailItem = { detail: { key: string } };

type TableItem<T> = { group: TableGroup } | { row: T; index: number; tree?: TreePlace } | { more: MoreRow } | DetailItem;

/** The "Load more" row of a level: where it stands, how many are still to come, the size of its level. */
type MoreRow = { parent: string | null; level: number; count: true | number; position: number; size: number };

// The key of the "Weitere laden" row of a level; no row key starts with a word joiner.
const MORE_ROW = "\u2060more:";

/** The width of the column of the rows' "…" (`Table menu`), which its button fills. */
const ROW_MENU_PX = 44;

/**
 * A table's row on the phone: with deeds (`Table menu`) its end holds their "…" while the pointer is over it (`Row
 * endOnHover`; a touch screen draws none), and its link names Shift+F10; the table's one menu (`RowsMenu`) opens them
 * on a long press, the "…" and the keys. `ref` hands the row's element to the table.
 */
const PhoneRow = (props: RowProps & { shortcuts?: readonly RowAction[]; deeds?: RowDeedsState; ref?: (row: HTMLElement) => void }) => {
  const [own, row] = splitProps(props, ["shortcuts", "deeds", "ref"]);
  const end = resolveChildren(() => row.end);
  const element = resolveChildren(() => (
    <RowDeeds.Provider value={own.deeds}>
      <Row
        {...row}
        end={
          own.shortcuts?.length || own.deeds ? (
            <>
              {end()}
              <Index each={own.shortcuts}>{(action) => <Button {...action()} variant="ghost" />}</Index>
              <Show when={own.deeds}>
                <RowDeedsButton />
              </Show>
            </>
          ) : (
            end()
          )
        }
        endOnHover={!!own.deeds && !own.shortcuts?.length && !holdsContent(end)}
      />
    </RowDeeds.Provider>
  ));
  // the row's element, noted for as long as it shows (its owner is this effect's run)
  createEffect(() => {
    const found = element.toArray().find((node): node is HTMLElement => node instanceof HTMLElement);
    if (found) own.ref?.(found);
  });
  return <>{element()}</>;
};

/**
 * The chevron that unfolds a table's row (`Table expand`): a button of its own, which says whether the row is open and,
 * while it is, which details it shows; those take its name.
 */
const DetailChevron = (props: {
  rowKey: string;
  open: boolean;
  controls: string;
  /** The id of the row's name as it stands rendered (its first line), whatever its cell is made of. */
  name: string;
  words: string;
  onToggle: () => void;
}) => {
  const own = createUniqueId();
  const id = () => (props.open ? `${props.controls}-chevron` : own);
  // "Details of" from its own label, then the row's name: the details, which name themselves after the chevron and
  // the same name, read the label (a name reference does not follow another one)
  return (
    <button
      type="button"
      class="k2-row-expand"
      data-expand-key={props.rowKey}
      id={id()}
      aria-expanded={props.open ? "true" : "false"}
      aria-controls={props.open ? props.controls : undefined}
      aria-label={props.words}
      aria-labelledby={`${id()} ${props.name}`}
      onClick={() => props.onToggle()}
    >
      <Icon name="chevron-right" />
    </button>
  );
};

/**
 * Many like things in columns: head and group heads 36, one line between rows and between columns, the row under the
 * pointer one step stronger. It looks the same in every form (#7367). Long text stays on one line with "…" and a fixed
 * row height (variant a, decided 22.11.); a column with `wrap` breaks between words and is never cut, and its row grows
 * with it (#5767). With `select` or `sticky` it is the large table of Grids: one scroller for head and rows, and a sticky
 * first column.
 */
export function Table<T, Id extends string = string>(incoming: TableProps<T, Id>): JSX.Element;
export function Table<T>(incoming: TableProps<T>) {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const virtualWords = useVirtualMessages();
  // Inline JSX configuration getters may create computations; evaluate them under this component’s owner.
  const continuation = createMemo(() => props.paging);
  const virtual = createMemo(() => props.virtual);
  const selection = createMemo(() => props.select);
  const selectRow = createMemo(() => selection()?.mode === "row");
  const source = createMemo(() => props.columns);
  const layout = createMemo(() => {
    const list = source();
    return "visible" in list ? list : undefined;
  });
  const personal = createTableColumns<T>(
    layout,
    () => {
      const list = source();
      return "visible" in list ? [] : list;
    },
    () => (selection() ? 1 : 0),
    () => reserved(),
    (): ReadonlySet<number> | undefined => (pairable() ? pairs().at : undefined),
  );
  const columns = personal.columns;
  /** The place of the column that names and opens the row: the first one that holds text. */
  const lead = createMemo(() =>
    Math.max(
      0,
      columns().findIndex((column) => !holdsActions(column)),
    ),
  );
  /** A column's declared width, for a page whose tables have no script of their own (table-attach.ts). */
  const declared = (column: TableColumn<T>) => {
    const width = widthOf(column);
    return { min: draggable(width) ? width.min : undefined, px: width && columnPx(width) };
  };
  const sortDirection = (column: TableColumn<T>, index: number) =>
    column.sort?.direction ?? (props.sort?.column === index ? props.sort.direction : undefined);
  const treeConfig = createMemo(() => props.tree);
  // a row that unfolds (`expand`); a tree's rows unfold into their children instead
  const expandConfig = createMemo(() => (props.tree ? undefined : props.expand));
  const pageRows = () => props.rows;
  // A new options object for the same mode must not reconnect the scrollport and replay an old position on append.
  const virtualized = createMemo(() => virtual() !== undefined || (!treeConfig() && continuation() !== undefined));
  // The phone form (a column narrower than 480 px or than the table's columns, `fitPx`) stands in the server's markup beside the table, so the first
  // picture is right at any width. In the browser its rows are built only once it shows: a wide table would build
  // about ten hidden elements a row for it (#4942). Its frame is always there, so the stylesheet still knows the table
  // has a phone form; a hydrating page keeps what the server sent.
  // `undefined`: the table does not know yet which form shows. Only the layout says it, so the table asks right after it
  // mounted, and its rows come in the same step (#7625).
  const [phoneShown, setPhoneShown] = createSignal<boolean | undefined>(
    isServer || sharedConfig.context !== undefined || typeof ResizeObserver === "undefined" || undefined,
  );
  // That question lays out the page. An empty frame would make it shorter than it is, and the browser would pull back a
  // column that somebody had scrolled already. So until the answer the frame is higher than any list; no paint shows it.
  // Its margin takes the height back: text below would move away with it, and a browser that follows that text too.
  const phoneRoom = (sign = "") => (phoneShown() === undefined ? `${sign}1000000px` : undefined);
  const watchPhone = (element: HTMLElement) => {
    if (untrack(phoneShown)) return;
    // A width, not only a box: the document of a behavior test has no layout and gives every element an empty box.
    const shows = () => element.offsetWidth > 0;
    onMount(() => {
      const now = shows();
      setPhoneShown(now);
      if (now) return;
      // it reports before the paint that shows the form: a column that gets narrow, a tab or a dialog that opens
      const observer = new ResizeObserver(() => {
        if (!shows()) return;
        setPhoneShown(true);
        observer.disconnect();
      });
      observer.observe(element);
      onCleanup(() => observer.disconnect());
    });
  };
  const t = useTreeMessages();
  const ui = useUiMessages();
  const left = useRowFocusLeft();
  const said = useBehaviorMessages();
  const grid = () => selection() !== undefined || props.sticky === true;
  let head: HTMLTableSectionElement | undefined;
  const sized = () => !!layout() || grid() || columns().some((column) => widthOf(column));
  const key = (row: T, index: number) => props.rowKey?.(row) ?? String(index);

  // ── Rows in levels (`tree`) ──
  // the keys from the top down to the parent of the open row, so the way to it starts open
  const wayTo = (target: string | undefined): string[] => {
    const tree = treeConfig();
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
    return walk(pageRows()) ?? [];
  };
  const [ownExpanded, setOwnExpanded] = createSignal<readonly string[]>(untrack(() => treeConfig()?.expanded ?? wayTo(props.current)));
  const expanded = () => treeConfig()?.expanded ?? ownExpanded();
  const setExpanded = (next: string[]) => {
    // a row whose state changes is drawn anew; the focus it had stays on it
    const kept = body?.contains(document.activeElement) ? focused() : undefined;
    if (treeConfig()?.expanded === undefined) setOwnExpanded(next);
    treeConfig()?.onExpandedChange?.(next);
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
  // A repeated key shows its first row only. Drawing, selection, places and the keys all read this one list.
  let warnedDuplicate = false;
  const flat = createMemo((): ({ row: T; tree?: TreePlace } | { more: MoreRow })[] => {
    const tree = treeConfig();
    const seen = new Set<string>();
    const first = (row: T) => {
      const rowKey = props.rowKey?.(row);
      if (rowKey === undefined) return true;
      if (seen.has(rowKey)) {
        if (DEV && !warnedDuplicate) {
          warnedDuplicate = true;
          console.warn(`Table: duplicate rowKey "${rowKey}". Row keys must be unique.`);
        }
        return false;
      }
      seen.add(rowKey);
      return true;
    };
    if (!tree) return pageRows().flatMap((row) => (first(row) ? [{ row }] : []));
    const open = new Set(expanded());
    const out: ({ row: T; tree: TreePlace } | { more: MoreRow })[] = [];
    const walk = (list: readonly T[], parent: T | null, parentKey: string | null, level: number) => {
      const more = parent === null ? (continuation()?.hasMore() ? true : undefined) : tree.loadMore ? tree.more?.(parent) : undefined;
      const shown: TreePlace[] = [];
      list.forEach((row, index) => {
        if (!first(row)) return;
        const rowKey = key(row, index);
        const branch = tree.branch(row);
        const isOpen = branch && open.has(rowKey) && tree.children(row) !== undefined;
        const place = { level, parent: parentKey, position: shown.length + 1, size: 0, branch, expanded: isOpen };
        shown.push(place);
        out.push({ row, tree: place });
        if (isOpen) walk(tree.children(row) ?? [], row, rowKey, level + 1);
      });
      // a level that pages says its whole size: the loaded rows and those still to come, -1 while nobody knows it
      const size = more === undefined ? shown.length : more === true ? -1 : shown.length + more;
      for (const place of shown) place.size = size;
      if (more !== undefined) out.push({ more: { parent: parentKey, level, count: more, position: shown.length + 1, size } });
    };
    walk(pageRows(), null, null, 1);
    return out;
  });
  const shownRows = createMemo(() => flat().flatMap((entry) => ("row" in entry ? [entry] : [])));
  // the shape of the placeholders while the rows load
  const loading = () => {
    const shape = props.loading;
    return shape === true ? { rows: 3, lines: 1 as const } : shape ? { rows: shape.rows ?? 3, lines: shape.lines ?? 1 } : undefined;
  };
  // Keep the window and its spacers when the placeholders replace the same number of rows.
  // Drawing every placeholder as well as the window's tail would count offscreen rows twice.
  const retainingRows = () => {
    const shape = loading();
    return (
      !!shape &&
      !props.tree &&
      props.rows.length > 0 &&
      (!!props.group || (virtualized() && !expandConfig() && shape.rows === props.rows.length))
    );
  };
  // A thing's picture stays beside its box. A person's avatar gives way to it.
  const PhonePlaceholder = (shape: { form?: ReturnType<NonNullable<TableProps<T>["phone"]>> }) => {
    const time = resolveChildren(() => shape.form?.time);
    const marks = resolveChildren(() => shape.form?.marks);
    return (
      <PlaceholderRows
        rows={1}
        lines={2}
        lead={shape.form?.avatar && !selection() ? "avatar" : shape.form?.mark ? "mark" : undefined}
        selection={!!selection()}
        time={holdsContent(time)}
        marks={holdsContent(marks) ? marks : false}
      />
    );
  };
  const empty = () => (loading() || flat().length > 0 || continuation()?.hasMore() ? undefined : props.empty);
  // The row object of each key now, so an item made once reads the newest one.
  const rowsByKey = createMemo(() => {
    const out = new Map<string, T>();
    for (const [index, entry] of shownRows().entries()) out.set(key(entry.row, index), entry.row);
    return out;
  });
  const rowIndices = createMemo(() => new Map(shownRows().map((entry, index) => [key(entry.row, index), index])));
  // ── The row that unfolds (`expand`) ──
  const [ownOpenRow, setOwnOpenRow] = createSignal<string>();
  const expandable = (row: T) => expandConfig()?.when?.(row) ?? true;
  /** The key of the open row, while that row shows and has details. */
  const openKey = createMemo(() => {
    const config = expandConfig();
    if (!config || props.rowKey === undefined) return undefined;
    const open = "open" in config ? config.open : ownOpenRow();
    const row = open === undefined ? undefined : rowsByKey().get(open);
    return row !== undefined && expandable(row) ? open : undefined;
  });
  const setOpenKey = (next: string | undefined) => {
    const config = expandConfig();
    if (!config) return;
    if (!("open" in config)) setOwnOpenRow(next);
    config.onOpenChange?.(next);
  };
  // the one details' place, on the desktop and on the phone; the open row's chevron controls it
  const detailId = createUniqueId();
  const phoneDetailId = createUniqueId();
  // How high the open row's details are, measured where they stand; until then a row's height three times over.
  const [detailHeights, setDetailHeights] = createSignal<{ desktop?: number; phone?: number }>({});
  createComputed(on(openKey, () => setDetailHeights({}), { defer: true }));
  /**
   * Room under the table that holds the place when details close or shrink at the end of the scroll: without it the
   * scroller would lose that height, the browser would pull its offset back, and the open row and the rows above it
   * would move down. The room goes as far as the person scrolls up, so nothing above it ever moves.
   */
  const [endRoom, setEndRoom] = createSignal(0);
  let roomScroller: Element | undefined;
  // the page's own scroller tells its scrolls to the window, not to its element
  const scrollsOf = (scroller: Element): Element | Window =>
    scroller === document.scrollingElement || scroller === document.documentElement ? window : scroller;
  const trimRoom = () => {
    const scroller = roomScroller;
    if (!scroller) return;
    const room = untrack(endRoom);
    const needed = Math.max(0, Math.ceil(scroller.scrollTop + scroller.clientHeight - (scroller.scrollHeight - room)));
    if (needed < room) setEndRoom(needed);
    if (needed > 0) return;
    scrollsOf(scroller).removeEventListener("scroll", trimRoom);
    roomScroller = undefined;
  };
  const keepRoom = (scroller: Element, height: number) => {
    setEndRoom((room) => room + height);
    if (roomScroller !== scroller) {
      if (roomScroller) scrollsOf(roomScroller).removeEventListener("scroll", trimRoom);
      roomScroller = scroller;
      scrollsOf(scroller).addEventListener("scroll", trimRoom, { passive: true });
    }
    requestAnimationFrame(trimRoom);
  };
  onCleanup(() => {
    if (roomScroller) scrollsOf(roomScroller).removeEventListener("scroll", trimRoom);
  });
  // The box that scrolls the element now: a box that may scroll but does not overflow (a table that only scrolls
  // sideways, a pane that is still short) leaves the scroll to the boxes around it.
  const scrollerOf = (element: Element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      if (/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) && overflowsVertically(parent)) return parent;
    return document.scrollingElement ?? undefined;
  };
  const measureDetail = (where: "desktop" | "phone") => (element: HTMLElement) => {
    if (typeof ResizeObserver === "undefined") return;
    // The list takes the height in the next frame, never inside the observer's delivery: the spacers it then changes
    // would resize boxes the list observes above the details, and those would stay undelivered. The details stand in
    // the flow meanwhile, so the rows after them are already where they belong.
    let frame = 0;
    // Details that shrink at the end of the scroll let the browser pull its offset back. The scroll that pull makes
    // comes before the observer in the same frame, so both look: when the details are lower than they were and the
    // offset went back, the room takes the lost height and the offset goes back to where it was, before the paint.
    // The box that scrolls them can change while they grow or shrink (a short pane begins to overflow), so the
    // observer asks again each time, after it looked with the box it had.
    let scroller: Element | undefined;
    let lastTop = 0;
    let lastHeight: number | undefined;
    const look = () => {
      if (!scroller || element.getClientRects().length === 0) return;
      const seen = element.getBoundingClientRect().height;
      // A list that became shorter than its view lets the offset fall further than the room first makes up (the
      // scroll height never goes below the view), so the room takes what is still missing in a second step.
      if (lastHeight !== undefined && seen < lastHeight - 0.5)
        for (let step = 0; step < 2 && scroller.scrollTop < lastTop - 0.5; step++) {
          keepRoom(scroller, lastTop - scroller.scrollTop);
          scroller.scrollTop = lastTop;
        }
      lastHeight = seen;
      lastTop = scroller.scrollTop;
    };
    const observer = new ResizeObserver(() => {
      look();
      const owner = element.getClientRects().length > 0 ? scrollerOf(element) : scroller;
      if (owner !== scroller) {
        if (scroller) scrollsOf(scroller).removeEventListener("scroll", look);
        scroller = owner;
        if (scroller) {
          scrollsOf(scroller).addEventListener("scroll", look, { passive: true });
          lastTop = scroller.scrollTop;
        }
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (element.getClientRects().length === 0) return;
        const height = Math.round(element.getBoundingClientRect().height);
        if (untrack(detailHeights)[where] !== height) setDetailHeights((heights) => ({ ...heights, [where]: height }));
      });
    });
    observer.observe(element);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      if (scroller) scrollsOf(scroller).removeEventListener("scroll", look);
    });
  };
  // the own name's id of each phone row, by its key: its title carries it while the row is not open
  const phoneNames = new Map<string, string>();
  const nameRow = (rowKey: string, id: string) => {
    phoneNames.set(rowKey, id);
    onCleanup(() => {
      if (phoneNames.get(rowKey) === id) phoneNames.delete(rowKey);
    });
  };
  // the form on the screen: the phone list or the table
  const phoneForm = () => (phoneBody?.getClientRects().length ?? 0) > 0;
  // A row's chevron, while the row unfolds; a row that went, that has no details now, or a table without `expand` has none.
  const chevronOf = (rowKey: string, phone: boolean) => {
    const row = rowsByKey().get(rowKey);
    if (!expandConfig() || row === undefined || !expandable(row)) return undefined;
    return (phone ? phoneBody : body)?.querySelector<HTMLElement>(`.k2-row-expand[data-expand-key="${CSS.escape(rowKey)}"]`) ?? undefined;
  };
  // Where the open row stood among the rows, kept while it is open: once it is gone, its place still says which rows
  // came after it.
  // When the details go, they keep the end's room. A focus that was in them stays with their row while the row stays:
  // on its chevron while it still unfolds (the app closed it), else on the row itself (it has no details now). A row
  // that went hands its focus on by the rule for rows that go, not here. Read before the details leave the page.
  createComputed(
    on(
      openKey,
      (_, before) => {
        if (isServer || before === undefined) return;
        const phone = phoneForm();
        const item = document.getElementById(phone ? phoneDetailId : detailId)?.closest("tr, .k2-row-detail-item");
        if (!item || item.getClientRects().length === 0) return;
        const scroller = scrollerOf(item);
        if (scroller) keepRoom(scroller, item.getBoundingClientRect().height);
        if (!item.contains(document.activeElement) || !rowsByKey().has(before)) return;
        queueMicrotask(() => {
          if (!document.activeElement || document.activeElement === document.body) focusStayingRow(before, phone);
        });
      },
      { defer: true },
    ),
  );
  /**
   * The row of a key as it stands now: a refetch or a change to `tree` can make it again, so it is never an element
   * kept from before. On the desktop by its element, on the phone by its title, which always carries its name's id.
   */
  const rowNow = (rowKey: string, phone: boolean) => {
    if (!phone) return rowElements.get(rowKey);
    const id = openKey() === rowKey ? `${phoneDetailId}-name` : phoneNames.get(rowKey);
    return (id && document.getElementById(id)?.closest<HTMLElement>(".k2-row")) || undefined;
  };
  /**
   * A row that stays takes the focus on its chevron while it unfolds, else on its own link or button in the Tab order,
   * else itself. Each step counts only when the focus arrived (a control can be disabled or hidden). A virtual window
   * can hold focused details without their row: the row is brought into the window first and looked up again, and
   * once more in the next frame, only while the focus is still nowhere (a focus set meanwhile stays).
   */
  /** Focuses a drawn row as a row that stays takes it: its chevron, its link or button, else the row. */
  const focusRowNow = (rowKey: string, phone: boolean, scroll = true) => {
    const arrived = (element: HTMLElement | undefined, scroll: boolean) => {
      element?.focus({ preventScroll: !scroll });
      return element !== undefined && document.activeElement === element;
    };
    if (arrived(chevronOf(rowKey, phone), scroll)) return true;
    const row = rowNow(rowKey, phone);
    if (!row?.isConnected) return false;
    if (arrived(row.querySelector<HTMLElement>(".k2-row-open:not([tabindex='-1'])") ?? undefined, false)) return true;
    if (!row.hasAttribute("tabindex")) row.tabIndex = -1;
    return arrived(row, false);
  };
  const focusStayingRow = (rowKey: string, phone: boolean) => {
    const attempt = () => focusRowNow(rowKey, phone);
    if (attempt()) return;
    const item = lastItems.get(rowKey);
    const index = item && (phone ? phonePositions() : itemPositions()).get(item);
    if (index === undefined) return;
    (phone ? phoneWindow : windowed).scrollToIndex(index);
    if (attempt()) return;
    requestAnimationFrame(() => {
      if (focusLost()) attempt();
    });
  };
  /**
   * The open row's details. A new object for the row (a refetch) makes them again, as it makes its cells, and so ends
   * their own state; a focus in them that went with the old details goes to the row (its chevron). Read before the new
   * details replace the old.
   */
  const detailContent = (rowKey: string, phone: boolean, row: () => T | undefined) => {
    let made = false;
    return (
      <Show when={row()} keyed>
        {(open) => {
          const region = made ? document.getElementById(phone ? phoneDetailId : detailId) : null;
          const focused = region ? document.activeElement : null;
          const was = region && focused && region.contains(focused) ? focused : undefined;
          made = true;
          if (was)
            queueMicrotask(() => {
              const lost = !document.activeElement || document.activeElement === document.body;
              if (!was.isConnected && lost) focusStayingRow(rowKey, phone);
            });
          return expandConfig()?.content(open);
        }}
      </Show>
    );
  };
  let lastDetail: DetailItem | undefined;
  const toggleDetail = (rowKey: string) => setOpenKey(openKey() === rowKey ? undefined : rowKey);
  /**
   * Escape in the open row or in its details closes them, and the focus goes back to the row's chevron. A control in
   * the row or its details that takes Escape itself (an open menu, a field that clears) keeps it.
   */
  const inOpenRow = ({ target }: Event) =>
    openKey() !== undefined &&
    target instanceof Element &&
    (target.closest(".k2-row-detail") ?? target.closest("tr, .k2-row")?.querySelector(".k2-row-expand[aria-expanded='true']")) != null;
  createEffect(() => {
    if (openKey() !== undefined) for (const rows of [body, phoneBody]) if (rows) noteOpened(rows);
  });
  const holdInOpenRow = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (event.key === "Escape" && inOpenRow(event)) holdEscape(event.currentTarget);
  };
  const closeOnEscape = (event: KeyboardEvent & { currentTarget: HTMLElement }, phone = false) => {
    const open = openKey();
    if (open === undefined || !inOpenRow(event) || !escapeLeft(event, event.currentTarget)) return;
    event.preventDefault();
    setOpenKey(undefined);
    focusStayingRow(open, phone);
  };
  // A press that ends a selection of the row's words, or that something else took, unfolds nothing.
  const pressUnfolds = (event: MouseEvent, row: Element) => {
    if (event.defaultPrevented) return false;
    const chosen = getSelection();
    return !chosen || chosen.isCollapsed || !(row.contains(chosen.anchorNode) || row.contains(chosen.focusNode));
  };
  // On the phone a press anywhere on a row that opens nothing else unfolds it, as on the desktop (`openRow`).
  const unfoldPhoneRow = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("a, button, input, label, select, textarea, [role=menu], [popover], .k2-row-detail")) return;
    const row = event.target.closest(".k2-row");
    if (!row || row.querySelector(".k2-row-open") || !pressUnfolds(event, row)) return;
    row.querySelector<HTMLElement>(".k2-row-expand")?.click();
  };
  const folds = createGroupFolds(() => props.groupsFold !== false);
  const rowGroups = createMemo(() => {
    const out = new Map<T, TableGroup>();
    if (!treeConfig() && props.group)
      for (const entry of shownRows()) {
        const group = props.group(entry.row);
        if (group) out.set(entry.row, group);
      }
    return out;
  });
  const groupsByKey = createMemo(() => {
    const out = new Map<string, TableGroup>();
    for (const group of rowGroups().values()) if (!out.has(group.key)) out.set(group.key, group);
    return out;
  });
  const keyedItem = (rowKey: string, row: T, index: number, tree?: TreePlace): TableItem<T> => ({
    get row() {
      return rowsByKey().get(rowKey) ?? row;
    },
    get index() {
      return rowIndices().get(rowKey) ?? index;
    },
    tree,
  });
  // Keyed entries keep their identity across refreshes and moves, so their mounted rows stay.
  let body: HTMLTableSectionElement | undefined;
  let phoneBody: HTMLDivElement | undefined;
  let phoneEnd: HTMLDivElement | undefined;
  let moreRow: HTMLTableRowElement | undefined;
  let lastItems = new Map<string, TableItem<T>>();
  let lastGroups = new Map<string, { group: TableGroup }[]>();
  const items = createMemo((previous: TableItem<T>[] | undefined): TableItem<T>[] => {
    // insertBefore moves existing keyed elements but browsers can blur their focused descendant. Restore only
    // that surviving control, and only if focus fell back to the body rather than moving to another control.
    const active = !isServer && props.rowKey ? document.activeElement : undefined;
    if (!isServer && active instanceof HTMLElement && (body?.contains(active) || phoneBody?.contains(active)))
      queueMicrotask(() => {
        if (active.isConnected && document.activeElement === document.body) active.focus({ preventScroll: true });
      });
    const out: TableItem<T>[] = [];
    let last: string | undefined;
    let index = 0;
    const kept = new Map<string, TableItem<T>>();
    const keptGroups = new Map<string, { group: TableGroup }[]>();
    const open = openKey();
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
      const rowKey = key(row, index);
      const group = rowGroups().get(row);
      if (group && group.key !== last) {
        // Separate runs of the same group keep separate heads. Group and row keys have independent namespaces.
        const heads = keptGroups.get(group.key) ?? [];
        const item = lastGroups.get(group.key)?.[heads.length] ?? {
          get group() {
            return groupsByKey().get(group.key) ?? group;
          },
        };
        heads.push(item);
        keptGroups.set(group.key, heads);
        out.push(item);
      }
      last = group?.key;
      if (group && folds.collapsed(group)) {
        index += 1;
        continue;
      }
      const place = entry.tree;
      if (props.rowKey) {
        const before = lastItems.get(rowKey);
        // A row keeps its element (and the focus in it) for as long as its key stays, also when the app hands a new
        // object for it (a refetch): the item reads its row by key, its place from `places`.
        const item =
          before && "row" in before && (before.tree === undefined) === (place === undefined)
            ? before
            : keyedItem(rowKey, row, index, place);
        kept.set(rowKey, item);
        out.push(item);
        if (rowKey === open) {
          // the details keep their element while the same row stays open
          const detail: DetailItem = lastDetail?.detail.key === rowKey ? lastDetail : { detail: { key: rowKey } };
          lastDetail = detail;
          out.push(detail);
        }
      } else {
        const before = lastItems.get(rowKey);
        const item = before && "row" in before && before.row === row && before.index === index ? before : { row, index };
        kept.set(rowKey, item);
        out.push(item);
      }
      index += 1;
    }
    // WebKit can move the scroll position as Solid reorders table rows, even with overflow-anchor
    // disabled. Only hold the offset for a permutation of the current result. The virtual window
    // handles its own offset, and a filter or a collapsed group must still be free to shorten the list.
    if (body && !virtualized() && previous?.length === out.length && out.some((item, index) => item !== previous[index])) {
      const keyed = props.rowKey !== undefined;
      const identity = (item: TableItem<T>) => (!keyed && "row" in item ? item.row : item);
      const prior = new Set(previous.map(identity));
      if (out.every((item) => prior.delete(identity(item)))) {
        const list = phoneForm() && phoneBody ? phoneBody : body;
        const view = scrollerOf(list);
        const offset = view?.scrollTop;
        if (view && offset)
          queueMicrotask(() => {
            if (list.isConnected && view.scrollTop !== offset) view.scrollTop = offset;
          });
      }
    }
    lastItems = kept;
    lastGroups = keptGroups;
    return out;
  });
  const cellsFor = (row: () => T) => {
    const cells = mapArray(columns, (column) =>
      createMemo(() => {
        if (process.env.NODE_ENV !== "production" && DEV) cellRenders();
        return holdsActions(column) ? undefined : column.cell(row());
      }),
    );
    return createMemo(() => cells().map((cell) => cell()));
  };
  // Non-virtual tables inspect every cell to determine their line count. Keep those same cells for rendering;
  // mapArray owns their computations until the keyed item leaves, including when tree rows move around it.
  const made = mapArray(
    () => (virtualized() ? [] : items().filter((item) => "row" in item)),
    (item) => ({ item, cells: cellsFor(createMemo(() => item.row)) }),
  );
  const values = createMemo(() => new Map(made().map(({ item, cells }) => [item, cells()])));
  const lines = createMemo(() =>
    virtual()?.lines === 2 || loading()?.lines === 2 || [...values().values()].some((row) => row.some(isPair)) ? "2" : "1",
  );
  // Whether the two texts of a cell can stand beside each other (cell-pairs.ts): not where text wraps, no column declares
  // a width, the rows stand in levels or a whole row is chosen.
  const pairable = createMemo(
    () =>
      lines() === "2" &&
      !treeConfig() &&
      !selectRow() &&
      columns().some((column) => column.width) &&
      !columns().some((column) => column.wrap),
  );
  const beside = watchPairs(
    () => (virtualized() ? scroller() : undefined),
    () => pairRule(),
  );
  // a cut text of two shows in full under the pointer: the tip finds the words (pair-hint.ts)
  createEffect(() => lines() === "2" && tipText());
  /** The table was not seen yet: the server's picture has to fit both forms. */
  const eitherForm = () => pairable() && beside() === undefined;
  /** A height of the window that holds `rows` rows; in the server's picture the rule adds what these are higher under each other. */
  const roomOf = (px: number, rows: () => number) => (eitherForm() ? `calc(${px}px + ${rows()} * var(--k2-pair-more, 0px))` : `${px}px`);
  // where each row of the tree stands now, by its key
  const places = createMemo(() => {
    const out = new Map<string, TreePlace>();
    for (const entry of shownRows()) if (entry.tree) out.set(key(entry.row, 0), entry.tree);
    return out;
  });
  const [desktopRoot, setDesktopRoot] = createSignal<HTMLElement>();
  const [phoneRoot, setPhoneRoot] = createSignal<HTMLElement>();
  // the deeds of the rows (`menu`): the table's one menu (`RowsMenu`) knows a row by its key, finds its deeds in the
  // rows now and the elements that show it (the table's row, the phone's row) in `shownAs`
  const [tableRoot, setTableRoot] = createSignal<HTMLElement>();
  const [menuOpen, setMenuOpen] = createSignal<string>();
  const [runningRows, setRunningRows] = createSignal<ReadonlySet<string>>(new Set());
  const keyOfElement = new WeakMap<Element, string>();
  const shownAs = new Map<string, Set<HTMLElement>>();
  /** Notes an element that shows the row of `rowKey`, until its owner goes. */
  const showsRow = (rowKey: string, element: HTMLElement) => {
    keyOfElement.set(element, rowKey);
    const elements = shownAs.get(rowKey) ?? new Set<HTMLElement>();
    elements.add(element);
    shownAs.set(rowKey, elements);
    onCleanup(() => {
      elements.delete(element);
      if (!elements.size && shownAs.get(rowKey) === elements) shownAs.delete(rowKey);
    });
  };
  const deedsOf = (rowKey: string) => {
    const row = rowsByKey().get(rowKey);
    return row === undefined ? undefined : props.menu?.(row);
  };
  const elementOf = (rowKey: string) => {
    const elements = [...(shownAs.get(rowKey) ?? [])];
    return elements.find((element) => element.getClientRects().length) ?? elements[0];
  };
  /** The row of this table an element stands in; none in a table or a menu area inside one, which keeps its presses. */
  const rowOf = (element: Element) => {
    for (let at: Element | null = element; at; at = at.parentElement) {
      const rowKey = keyOfElement.get(at);
      if (rowKey !== undefined) return at instanceof HTMLElement ? { key: rowKey, element: at } : undefined;
      if (at.hasAttribute("data-k2-context")) return undefined;
    }
  };
  const [loadingMore, setLoadingMore] = createSignal<readonly string[]>([]);
  const [failedMore, setFailedMore] = createSignal<readonly string[]>([]);
  const paging = useVirtualPaging({
    rows: () => props.rows,
    key: (row, index) => key(row, index),
    restoring: () => Boolean((desktopRoot() && windowed.restoring()) || (phoneRoot() && phoneWindow.restoring())),
    paging: continuation,
    loaded: (count) => virtualWords().loaded({ count }),
    folded: (row, index) => Boolean(props.group) && !lastItems.has(key(row, index)),
    focus: (rowKey, scroll) => {
      const phone = phoneForm();
      if (props.group && !lastItems.has(rowKey)) {
        const row = rowsByKey().get(rowKey);
        const group = row !== undefined && rowGroups().get(row);
        if (!group || !folds.collapsed(group)) return;
        const head = lastGroups.get(group.key)?.at(-1);
        const index = head && (phone ? phonePositions() : itemPositions()).get(head);
        if (index === undefined) return;
        const button = (phone ? phoneBody : body)?.querySelector<HTMLButtonElement>(
          `[data-virtual-index="${index}"][data-group] .k2-group-toggle`,
        );
        button?.focus({ preventScroll: true });
      } else if (scroll && shows(rowNow(rowKey, phone))) handle.reveal(rowKey);
      else focusRowNow(rowKey, phone, false);
    },
  });
  const moreFailed = (more: { parent: string | null }) =>
    more.parent === null ? paging.failed() : failedMore().includes(`${MORE_ROW}${more.parent}`);
  // Keep the virtual window and the drawn row on one pitch in either layout.
  const phoneRowHeight = () => {
    const own = virtual()?.phoneRowHeight;
    return typeof own === "number" && own > 0 ? own : selectRow() ? 68 : 56;
  };
  /** The phone's rows stand as high as their lines, at least `phoneRowHeight`, and the window measures them. */
  const phoneMeasured = () => virtual()?.phoneRowHeight === "auto";
  // Until the table was seen its rows count as low as they can be, so the first picture has enough of them for both forms.
  const rowHeight = createMemo(() =>
    selectRow() ? 68 : lines() === "2" && !(pairable() && (beside() ?? true)) ? 52 : columns().some((column) => column.mark) ? 44 : 40,
  );
  // a level's row of more keeps the room it held while loading when its load fails, so the rows below it stay where
  // they are; the table's own tail has nothing below it and takes the status height
  const moreHeight = (more: MoreRow, phone = false) =>
    virtualTailHeight(phone ? phoneRowHeight() : rowHeight(), more.parent !== null ? false : moreFailed(more));
  const itemHeight = (item: TableItem<T>) =>
    "more" in item
      ? moreHeight(item.more)
      : "group" in item
        ? 36
        : "detail" in item
          ? (detailHeights().desktop ?? 3 * rowHeight())
          : rowHeight();
  // Rows and group heads the window places by what they drew (useDrawnHeights): cells wrap in a narrow table.
  const measures = (item: TableItem<T>) => "row" in item || "group" in item;
  const { height: placedHeight, measure: measureDrawn } = useDrawnHeights<TableItem<T>>({
    root: desktopRoot,
    rows: ":scope > tr[data-virtual-index]:not([data-loading])",
    items,
    estimate: itemHeight,
    measures,
    enabled: virtualized,
    scroller: scrollerOf,
  });
  /**
   * The window's names for the items, which a stored place keeps (a reload or Back comes back to the same row, not to
   * an offset that rows of other heights fill now): a row by its key, a group's head by its key and run, the details by
   * their row, a level's "more" by its parent.
   */
  const itemKeys = createMemo(() => {
    const runs = new Map<string, number>();
    return items().map((item) => {
      if ("row" in item) return `row:${key(item.row, item.index)}`;
      if ("detail" in item) return `detail:${item.detail.key}`;
      if ("more" in item) return `${MORE_ROW}${item.more.parent ?? ""}`;
      const run = runs.get(item.group.key) ?? 0;
      runs.set(item.group.key, run + 1);
      return `group:${item.group.key}:${run}`;
    });
  });
  const editing = createTableEditing<T>({
    keyed: () => !!props.rowKey,
    columns,
    schema: () => layout()?.columns() ?? columns(),
    row: (id) => rowsByKey().get(id),
    readOnlyReason: (row) => props.readOnlyReason?.(row),
    rowIds: () => (phoneForm() ? phoneItems() : items()).flatMap((item) => ("row" in item ? [key(item.row, item.index)] : [])),
    phone: phoneForm,
    element: rowNow,
    reveal: (id, phone) => {
      if (!virtualized() || rowNow(id, phone)?.isConnected) return;
      const item = lastItems.get(id);
      const index = item && (phone ? phonePositions() : itemPositions()).get(item);
      if (index !== undefined) (phone ? phoneWindow : windowed).scrollToIndex(index);
    },
  });
  const windowed = useVirtualRows({
    count: () => items().length,
    editing: editing.keep,
    key: (index) => itemKeys()[index],
    height: (index) => placedHeight(items()[index]!),
    measure: measureDrawn,
    endHeight: () => (!treeConfig() && continuation()?.hasMore() ? virtualTailHeight(rowHeight(), paging.failed()) : 0),
    root: desktopRoot,
    initialKey: () => (virtual()?.initialKey === undefined ? undefined : `row:${virtual()?.initialKey}`),
    paging: continuation,
    enabled: virtualized,
    observe: () => treeConfig() !== undefined && (treeConfig()?.loadMore !== undefined || continuation() !== undefined),
    sticky: (index) => "group" in items()[index]!,
    restoreKey: () => virtual()?.restoreKey,
    more: () =>
      treeConfig()
        ? morePositions().some(
            (item) => item.start + item.height > windowed.startsAt() && item.start <= windowed.approaching() && !moreFailed(item.more),
          )
        : (continuation()?.hasMore() ?? false),
    failed: () => paging.failed() || (treeConfig() ? failedMore().length > 0 : false),
    loading: () => paging.waiting() || Boolean(continuation()?.loadingMore()) || loadingMore().length > 0,
    load: () => {
      if (treeConfig()) {
        const next = morePositions().find(
          (item) => item.start + item.height > windowed.startsAt() && item.start <= windowed.approaching() && !moreFailed(item.more),
        );
        if (next) loadMore(next.more);
      } else void paging.load();
    },
  });
  const itemPositions = createMemo(() => new Map(items().map((item, index) => [item, index])));
  const morePositions = createMemo(() => {
    let start = 0;
    const out: { more: MoreRow; start: number; height: number }[] = [];
    for (const item of items()) {
      if ("more" in item) out.push({ more: item.more, start, height: itemHeight(item) });
      start += placedHeight(item);
    }
    return out;
  });
  const visibleItems = createMemo(() => windowed.indices().map((index) => items()[index]!));
  // The cells of the rows in the window are made here, before the columns are drawn, so their widths know in the server's
  // picture too which of them hold two texts.
  const windowCells = createMemo(
    mapArray(
      () => (virtualized() && (!loading() || retainingRows()) ? visibleItems().filter((item) => "row" in item) : []),
      (item) => ({ item, cells: cellsFor(createMemo(() => item.row)) }),
    ),
  );
  /**
   * The cells of a row that the window draws. A row and its cells come and go with the same window, so a row asks once and
   * does not follow the window: else every row in view would work again at each scroll step (#7645).
   */
  const cellsInWindow = (item: TableItem<T>) => untrack(windowCells).find((drawn) => drawn.item === item)?.cells;
  // The columns that hold two texts, as the first rows show it. It stays so while the columns stay: another order, a filter
  // or a later row moves no column. Only a table that can stand them beside each other asks, and only until a row has them.
  const pairs = createMemo<{ of: string; at: ReadonlySet<number> }>(
    (known) => {
      if (!pairable()) return known;
      const of = JSON.stringify(columns().map((column) => column.id ?? column.title));
      if (known.at.size > 0 && known.of === of) return known;
      const rows = virtualized() ? windowCells().map(({ cells }) => cells()) : [...values().values()];
      const at = new Set(rows.flatMap((row) => row.flatMap((value, index) => (isPair(value) ? [index] : []))));
      return at.size === 0 && known.at.size === 0 ? known : { of, at };
    },
    { of: "", at: new Set() },
  );
  // rows that came into the window are measured once they stand
  createEffect(() => {
    windowed.indices();
    untrack(measureDrawn);
  });
  const phoneItems = createMemo(() =>
    items().filter(
      (item) =>
        ("row" in item ? (item.tree ? (places().get(key(item.row, item.index))?.level ?? 1) : 1) : "more" in item ? item.more.level : 1) ===
        1,
    ),
  );
  const phoneItemHeight = (item: TableItem<T>) =>
    "more" in item
      ? moreHeight(item.more, true)
      : "group" in item
        ? 36
        : "detail" in item
          ? (detailHeights().phone ?? 3 * phoneRowHeight())
          : phoneRowHeight();
  const phoneDrawn = useDrawnHeights<TableItem<T>>({
    root: phoneRoot,
    rows: ":scope > .k2-list > [data-virtual-index]",
    items: phoneItems,
    estimate: phoneItemHeight,
    measures,
    enabled: () => virtualized() && phoneMeasured(),
    scroller: scrollerOf,
  });
  // placeholders hold the heights of the rows they stand for, so they say nothing new
  const measurePhone = () => {
    if (!retainingRows()) phoneDrawn.measure();
  };
  const phoneMoreStart = createMemo(() => {
    let start = 0;
    for (const item of phoneItems()) {
      if ("more" in item) return start;
      start += phoneDrawn.height(item);
    }
    return Number.POSITIVE_INFINITY;
  });
  const phonePositions = createMemo(() => new Map(phoneItems().map((item, index) => [item, index])));
  // Like VirtualList, count the whole sequence, including group headings and open details, even outside the window.
  const phonePosition = (item: TableItem<T>) => {
    const index = phonePositions().get(item);
    return index === undefined ? undefined : index + 1;
  };
  const phoneSize = () => (continuation()?.hasMore() ? -1 : phoneItems().length);
  const phoneWindow = useVirtualRows({
    count: () => phoneItems().length,
    editing: editing.keep,
    key: (index) => {
      const item = phoneItems()[index];
      return item && itemKeys()[itemPositions().get(item)!];
    },
    initialKey: () => (virtual()?.initialKey === undefined ? undefined : `row:${virtual()?.initialKey}`),
    paging: continuation,
    height: (index) => phoneDrawn.height(phoneItems()[index]!),
    measure: measurePhone,
    endHeight: () => (!treeConfig() && continuation()?.hasMore() ? virtualTailHeight(phoneRowHeight(), paging.failed()) : 0),
    root: phoneRoot,
    enabled: virtualized,
    observe: () => treeConfig() !== undefined && (treeConfig()?.loadMore !== undefined || continuation() !== undefined),
    sticky: (index) => "group" in phoneItems()[index]!,
    restoreKey: () => {
      const key = virtual()?.restoreKey;
      return key ? `${key}:phone` : undefined;
    },
    more: () =>
      treeConfig()
        ? morePositions().some(
            (item) =>
              item.more.parent === null &&
              phoneMoreStart() + moreHeight(item.more, true) > phoneWindow.startsAt() &&
              phoneMoreStart() <= phoneWindow.approaching() &&
              !paging.failed(),
          )
        : (continuation()?.hasMore() ?? false),
    failed: () => paging.failed(),
    loading: () => paging.waiting() || Boolean(continuation()?.loadingMore()) || loadingMore().length > 0,
    load: () => {
      if (treeConfig()) {
        const next = morePositions().find(
          (item) =>
            item.more.parent === null &&
            phoneMoreStart() + moreHeight(item.more, true) > phoneWindow.startsAt() &&
            phoneMoreStart() <= phoneWindow.approaching() &&
            !moreFailed(item.more),
        );
        if (next) loadMore(next.more);
      } else void paging.load();
    },
  });
  // rows that came into the window, or took the place of their placeholders, are measured once they stand
  createEffect(() => {
    phoneWindow.indices();
    retainingRows();
    untrack(measurePhone);
  });
  // The app's way to a row by its key: into view first (in a window, from wherever it is), then the focus as a row that
  // stays takes it.
  // A reveal while a windowed table is hidden (behind an open entry on the phone) waits until a form of it shows, and
  // then takes the focus only if it has not gone elsewhere: to a control in view.
  let whenShown: string | undefined;
  const shown = () => windowed.ready() || phoneWindow.ready();
  createEffect(() => {
    if (!shown() || whenShown === undefined) return;
    const rowKey = whenShown;
    whenShown = undefined;
    const now = document.activeElement;
    if (!now || now === document.body || now.getClientRects().length === 0) handle.reveal(rowKey);
  });
  const handle: RowsHandle = {
    reveal: (rowKey) => {
      if (isServer || !rowsByKey().has(rowKey)) return false;
      whenShown = virtualized() && !shown() ? rowKey : undefined;
      if (whenShown) {
        windowed.prepareReveal();
        phoneWindow.prepareReveal();
        return true;
      }
      // again in the next frame when the row is not drawn yet: rows that came in the same update may move the view
      focusSoon(() => {
        const phone = phoneForm();
        const row = rowNow(rowKey, phone);
        if (!row?.isConnected) {
          // the places first: they bring the items of rows that came in this same update
          const positions = phone ? phonePositions() : itemPositions();
          const item = lastItems.get(rowKey);
          const index = item && positions.get(item);
          if (virtualized() && index !== undefined) (phone ? phoneWindow : windowed).scrollToIndex(index);
          return false;
        }
        // its window item, which keeps it below a sticky group head (its scroll margin); the focus then does not scroll:
        // WebKit brings a focused element into view only at its next rendering update, and would pull a scroll made
        // before it back to the row (#6053)
        (phone ? phoneWindow : windowed).revealRow(row.closest<HTMLElement>("[data-virtual-index]") ?? row);
        return focusRowNow(rowKey, phone, false);
      });
      return true;
    },
  };
  if (typeof props.ref === "function") props.ref(handle);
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
  // The focus a moved row lost goes to the page itself; a focus anywhere else is where the person went meanwhile.
  const focusLost = () => document.activeElement === null || document.activeElement === document.body;
  // the element of each row, by its key
  const rowElements = new Map<string, HTMLElement>();
  const rowRef = (rowKey: string) => (element: HTMLElement) => {
    rowElements.set(rowKey, element);
    onCleanup(() => {
      if (rowElements.get(rowKey) === element) rowElements.delete(rowKey);
    });
  };
  const focusRow = (rowKey: string) => {
    setFocused(rowKey);
    if (virtualized()) {
      const index = items().findIndex((item) =>
        "row" in item ? key(item.row, item.index) === rowKey : "more" in item && `${MORE_ROW}${item.more.parent ?? ""}` === rowKey,
      );
      if (index >= 0) windowed.scrollToIndex(index);
    }
    rowElements.get(rowKey)?.focus();
  };
  // a press of the mouse or a finger that focuses the table itself, for the length of that press's task
  let pressed = false;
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
    const tree = treeConfig();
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
  const loadMore = (more: { parent: string | null }, retry = false) => {
    const tree = treeConfig();
    const parentKey = more.parent;
    const moreKey = `${MORE_ROW}${parentKey ?? ""}`;
    if (loadingMore().length > 0 || continuation()?.loadingMore()) return;
    if (parentKey === null) {
      const count = props.rows.length;
      const index = treeRows().findIndex((row) => row.key === moreKey);
      const waiting = () =>
        focused() === moreKey && (rowElements.get(moreKey)?.contains(document.activeElement) || document.activeElement === document.body);
      void (retry ? paging.retry() : paging.load())?.then(() => {
        const next = treeRows()[index];
        if (props.rows.length > count && next && waiting()) focusRow(next.key);
      });
      return;
    }
    if (!tree?.loadMore) return;
    const parent = rowsByKey().get(parentKey);
    if (parent === undefined) return;
    const request = new AbortController();
    loads.set(moreKey, request);
    const countBefore = tree.children(parent)?.length ?? 0;
    const silent = windowed.restoring() || phoneWindow.restoring();
    const before = treeRows().findIndex((row) => row.key === moreKey);
    // Whether the person waits on this row: only then does the focus follow the rows that come.
    const stillWaiting = () => {
      const active = document.activeElement;
      const row = rowElements.get(moreKey);
      return focused() === moreKey && (row?.contains(active) || active === null || active === document.body);
    };
    setLoadingMore([...loadingMore(), moreKey]);
    setFailedMore(failedMore().filter((other) => other !== moreKey));
    const settle = (ok: boolean) => {
      if (request.signal.aborted) return;
      loads.delete(moreKey);
      const currentParent = rowsByKey().get(parentKey) ?? parent;
      const countAfter = tree.children(currentParent)?.length ?? 0;
      if (ok && tree.more?.(currentParent) !== undefined && countAfter <= countBefore) ok = false;
      if (!ok) {
        // Mark failure before releasing the slot: the prefetch effect must never retry it automatically.
        setFailedMore([...failedMore(), moreKey]);
        setLoadingMore(loadingMore().filter((other) => other !== moreKey));
        announceText(t().loadMoreFailed);
        return;
      }
      setLoadingMore(loadingMore().filter((other) => other !== moreKey));
      if (!silent && !windowed.restoring() && !phoneWindow.restoring())
        announce(virtualWords().loaded({ count: Math.max(0, countAfter - countBefore) }));
      // the focus goes on to the first row that came, which stands where the "Weitere laden" row stood
      const next = treeRows()[before];
      if (next && stillWaiting()) focusRow(next.key);
    };
    Promise.resolve()
      .then(() => tree.loadMore?.(parent, { signal: request.signal }))
      .then(
        () => settle(true),
        () => settle(false),
      );
  };
  createEffect(() => {
    if (!treeConfig() || (!treeConfig()?.loadMore && !continuation())) return;
    loadingMore();
    continuation()?.loadingMore();
    paging.waiting();
    const next = morePositions().find(
      (item) =>
        !moreFailed(item.more) &&
        ((windowed.ready() && item.start + item.height > windowed.startsAt() && item.start <= windowed.approaching()) ||
          (phoneWindow.ready() &&
            item.more.parent === null &&
            phoneMoreStart() + moreHeight(item.more, true) > phoneWindow.startsAt() &&
            phoneMoreStart() <= phoneWindow.approaching())),
    );
    if (next) untrack(() => loadMore(next.more));
  });
  const virtualKey = (event: KeyboardEvent, phone = false) => {
    if (
      !virtualized() ||
      event.defaultPrevented ||
      (treeConfig() && !phone) ||
      !(event.target instanceof HTMLElement) ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    if (event.target.closest("input:not(.k2-mark-input), textarea, select, [role=menu], [contenteditable=true]")) return;
    const row = event.target.closest<HTMLElement>("[data-virtual-index]");
    if (!row) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    const list = phone ? phoneItems() : items();
    let index = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : Number(row.dataset.virtualIndex) + step;
    const extend = phone && step !== 0 && event.shiftKey;
    const skipped = (item: TableItem<T>) => !("row" in item) || (extend && selection()?.unavailable?.(item.row) !== undefined);
    while (list[index] && skipped(list[index]!)) index += event.key === "End" ? -1 : step || 1;
    if (index < 0 || index >= list.length) return;
    event.preventDefault();
    const at = () => (phone ? phoneBody : body)?.querySelector<HTMLElement>(`[data-virtual-index="${index}"]`);
    // Let the row's scroll margin clear the headings. Only a jump outside the window needs the virtualizer first.
    let target = at();
    const jumped = !target;
    if (target) target.scrollIntoView({ block: "nearest" });
    else {
      (phone ? phoneWindow : windowed).scrollToIndex(index);
      target = at();
    }
    if (extend) {
      const current = row.querySelector(".k2-row");
      const next = target?.querySelector(".k2-row");
      if (current && next) {
        chooseInRange.get(current)?.(false);
        chooseInRange.get(next)?.(true);
      }
    }
    // the row's focus (its link, or the row), never its "…"; a row without either gives its box or a control
    (target && (rowFocus(target) ?? target.querySelector<HTMLElement>("button:not([tabindex='-1']), a[href], input")))?.focus({
      preventScroll: true,
    });
    // The window restores its own offset in a microtask, after the jump and again after the focus. Only then can the
    // new row move out from under the headings.
    if (jumped && target) queueMicrotask(() => target?.isConnected && target.scrollIntoView({ block: "nearest" }));
  };
  const treeKey = (event: KeyboardEvent & { currentTarget: HTMLTableRowElement }, rowKey: string) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === " " && selection() && !rowKey.startsWith(MORE_ROW)) {
      event.preventDefault();
      toggle(rowKey, !selection()?.selected.includes(rowKey));
      return;
    }
    const step = treegridStep(treeRows(), rowKey, event);
    if (!step) return;
    event.preventDefault();
    if ("focus" in step) focusRow(step.focus);
    else if ("expand" in step) expand(step.expand, rowLabel(event.currentTarget));
    else if ("collapse" in step) collapse(step.collapse);
    else if (rowKey.startsWith(MORE_ROW)) loadMore({ parent: rowKey === MORE_ROW ? null : rowKey.slice(MORE_ROW.length) }, true);
    else event.currentTarget.querySelector<HTMLElement>(".k2-row-open")?.click();
  };
  // one answer for every list of columns, so an app that builds its columns anew with each state keeps a rest that runs
  const hasActions = createMemo(() => columns().some(holdsActions));
  // A press that begins in a cell of actions or on the "…" and ends on another cell gives its click to the row.
  let pressedAction = false;
  createEffect(() => {
    const element = tableRoot();
    if (!element || !(props.menu || hasActions())) return;
    const pressing = (event: PointerEvent) => {
      const cell = event.target instanceof Element ? event.target.closest("td[data-actions], td[data-row-menu]:has(> button)") : null;
      pressedAction = cell !== null;
    };
    element.addEventListener("pointerdown", pressing, true);
    onCleanup(() => element.removeEventListener("pointerdown", pressing, true));
  });
  createEffect(() => {
    const element = tableRoot();
    if (element && hasActions()) {
      onCleanup(restPresses(element, { of: (part) => rowOf(part)?.key, has: (rowKey) => rowsByKey().has(rowKey) }));
    }
  });
  const selected = (row: T, index: number) => selection()?.selected.includes(key(row, index)) ?? false;
  // A click anywhere on a row that opens something opens it, unless it was meant for a control in the row.
  const openRow = (event: MouseEvent & { currentTarget: HTMLTableRowElement }) => {
    // A control in the row, and a menu or popover that opened from one, keeps its click: choosing an entry in a row's
    // menu must not also open the row (the menu may stand elsewhere in the page, but its click still reaches the row
    // through the component tree). A dialog or popover the whole table stands in is no such control: its rows open.
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("a, button, input, label, select, textarea, [role=menu], [popover]");
    if (control && !control.contains(event.currentTarget)) return;
    // a cell of actions never opens the row, also between two of them and where a press began in one and ended elsewhere
    if (event.target.closest("td[data-actions]") || (pressedAction && event.target === event.currentTarget)) return;
    if (selectRow()) {
      if (event.type === "click" && event.button === 0 && !event.defaultPrevented && !event.altKey)
        event.currentTarget.querySelector<HTMLInputElement>(":scope > td[data-select] .k2-mark-input")?.click();
      return;
    }
    // a row that opens nothing else unfolds (`expand`)
    const open =
      event.currentTarget.querySelector<HTMLElement>(".k2-row-open") ??
      (pressUnfolds(event, event.currentTarget) ? event.currentTarget.querySelector<HTMLElement>(".k2-row-expand") : null);
    if (!open || event.altKey || event.defaultPrevented) return;
    if (event.type === "auxclick" && (event.button !== 1 || !(open instanceof HTMLAnchorElement))) return;
    // With Ctrl, Cmd or Shift a link opens elsewhere, as on the link itself. A click handed on loses that in WebKit,
    // which follows it in this tab, so the row opens the link's address in a new tab itself.
    if (open instanceof HTMLAnchorElement && (event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault();
      window.open(open.href, "_blank", "noopener");
      return;
    }
    // a plain click is handed on to the link or button, which decides (`onNavigate`, `onOpen`, or the browser)
    open.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: event.detail }));
  };
  const eligibleKeys = createMemo(
    () =>
      new Set(
        selection()
          ? shownRows().flatMap((entry, index) => (selection()?.unavailable?.(entry.row) === undefined ? [key(entry.row, index)] : []))
          : [],
      ),
  );
  const all = (): boolean | "mixed" => {
    const eligible = eligibleKeys();
    const chosen = new Set(selection()?.selected);
    if (chosen.size === 0) return false;
    const whole = [...eligible].every((rowKey) => chosen.has(rowKey));
    return whole && chosen.size === eligible.size && !continuation()?.hasMore() ? true : "mixed";
  };
  const toggleAll = () => {
    const select = selection();
    if (!select) return;
    const eligible = [...eligibleKeys()];
    const chosen = new Set(select.selected);
    // with no row to choose (an empty filter, only unavailable rows) it clears what is still selected
    if (eligible.length > 0 || chosen.size > 0) select.onChange(eligible.every((rowKey) => chosen.has(rowKey)) ? [] : eligible);
  };
  const toggle = (rowKey: string, on: boolean) => {
    const select = selection();
    if (!select || !eligibleKeys().has(rowKey)) return;
    select.onChange(on ? [...select.selected, rowKey] : select.selected.filter((selectedKey) => selectedKey !== rowKey));
  };
  const actions = createMemo((): readonly RowActionOf<T>[] => {
    const given = props.rowAction;
    return !given ? [] : typeof given === "function" ? [given] : given;
  });
  const actionWidth = () => {
    const count = actions().length;
    if (count === 0) return 0;
    if (selectRow()) return 52 * count + 16;
    // at the row's end the last symbol stands on the table's edge, so the column holds that room too
    return 28 * count + (props.menu ? 8 : 16);
  };
  /** The phone row is the link to its own target: a shortcut there would say it twice. */
  const phoneActions = (row: T) => {
    const target = selectRow() ? undefined : props.open?.(row);
    return actions().flatMap((action) => {
      const one = action(row);
      return one && !(one.href !== undefined && one.href === target?.href) ? [one] : [];
    });
  };
  const selectionWidth = () => (!selection() ? 0 : selectRow() ? 56 : 44);
  const reserved = () => selectionWidth() + actionWidth() + (props.menu ? ROW_MENU_PX : 0);
  const span = () => columns().length + (selection() ? 1 : 0) + (props.menu ? 1 : 0) + (actions().length > 0 ? 1 : 0);
  // The columns the width can hide, in the words of the rule that hides them: `from` or `drop`. `span` counts every
  // column on both sides of the wire, so a column of no width takes the place of one that is gone (`data-spare`).
  const spares = createMemo(() =>
    columns().flatMap((column) => {
      const from = personal.from(column);
      const below = personal.below(column);
      // with `below`, `from` stands for `drop` too (`createTableColumns`), so the column takes one place, not two
      return [
        ...(from ? [String(from)] : []),
        ...(below ? [`below-${below}`] : []),
        ...(!layout() && column.drop && !below ? ["drop"] : []),
      ];
    }),
  );
  // A table with a phone form also takes it where its pane is narrower than its declared columns, not only below
  // 480 px: between the two it would scroll sideways and cut its last columns, which no check of the page's width
  // sees (#6117). The width is the columns' declared defaults with the rows' "…", never what a grip or a kept width
  // made, so a drag never flips the table into rows. An element cannot ask its own width, so the table asks its pane
  // (`k2-pane`, as the 480 px rule does) through a rule made per table, on the server too, so the first picture is
  // already right. A grid table (`select`, `sticky`) keeps scrolling sideways; a table without widths always fits.
  const fitId = createUniqueId();
  const fitPx = () => {
    if (props.phone && layout()) return 660;
    if (!props.phone || grid() || !sized()) return undefined;
    // Columns with `from` join only a wider table. One with `below` counts only in a pane narrower than its number.
    const narrow = columns().flatMap((column) => {
      const width = widthOf(column);
      return width && !column.from ? [{ px: columnPx(width), below: widthRange(column).below ?? Number.POSITIVE_INFINITY }] : [];
    });
    const reserved = actionWidth() + (props.menu ? ROW_MENU_PX : 0);
    // the widest pane that is still narrower than the columns it would show
    const px = Math.max(
      ...[Number.POSITIVE_INFINITY, ...narrow.map((column) => column.below)].map((limit) =>
        Math.min(
          limit,
          narrow.reduce((sum, column) => (column.below >= limit ? sum + column.px : sum), reserved),
        ),
      ),
    );
    return px > 480 ? px : undefined;
  };
  // The phone form's rules of the 480 px block (v2.css, "Narrow column"), for this table: the same selectors and weight,
  // so the rules that outweigh them there outweigh them here (table-fit.render.test.tsx compares both).
  const fitRule = (px: number) => {
    const scroll = `.k2-table-scroll:where([data-k2-fit="${fitId}"])`;
    return (
      `@container k2-pane (width < ${px}px) { ` +
      `.k2-ui .k2-scroll:has(> ${scroll}) > .k2-bar:where([data-status-row]), ` +
      `.k2-ui .k2-slot:where(:not([data-over-search])):has(+ .k2-scroll > ${scroll}) > .k2-bar:last-child, ` +
      `.k2-ui .k2-slot:where(:not([data-over-search])):has(+ .k2-scroll > ${scroll}) > .k2-fbar:last-child, ` +
      `.k2-ui .k2-slot[data-pair]:has(+ .k2-scroll > ${scroll}) > .k2-fbar, ` +
      `.k2-ui [data-k2-column] > .k2-slot:is([data-block], [data-slot="status"]) + .k2-scroll[data-filters]:has(> ${scroll}) > .k2-filters > .k2-fbar, ` +
      `.k2-ui [data-k2-column] > .k2-scroll[data-filters]:first-child:has(> ${scroll}) > .k2-filters > .k2-fbar { border-bottom: var(--k2-hairline); } ` +
      `.k2-ui ${scroll}:has(+ .k2-table-phone) { display: none; } ` +
      `.k2-ui .k2-table-phone[data-k2-fit="${fitId}"] { display: flex; flex-direction: column; min-width: 0; } }`
    );
  };
  // Two texts of a cell stand beside each other from a width of the table on, by a rule made per table as well.
  const pairRule = createMemo(() =>
    pairable()
      ? pairRules(
          fitId,
          personal.sized(),
          reserved(),
          layout() !== undefined,
          columns().some((column) => column.mark),
        )
      : undefined,
  );
  // The sums that heads of groups show below their columns, in the columns of this table now.
  const summed = createMemo(() => {
    const ids = new Set([...groupsByKey().values()].flatMap(sumIds));
    return new Set(
      ids.size ? columns().flatMap((column, index) => (!holdsActions(column) && column.id && ids.has(column.id) ? [index] : [])) : [],
    );
  });
  const sumRule = createMemo(() => {
    const places = summed();
    if (!places.size) return undefined;
    return sumRules(
      fitId,
      personal.sized(),
      places,
      selectionWidth(),
      reserved() - selectionWidth(),
      layout() !== undefined,
      props.sticky === true,
    );
  });
  const sumColumns = createMemo((): SumColumn[] => columns().map((column) => (holdsActions(column) ? { title: column.title } : column)));
  // Keep the first sticky column clear of the select-all target, including its touch padding.
  const stickyLeft = () => `${selectionWidth()}px`;
  const firstSticky = (index: number) => (props.sticky && index === 0 ? "last" : undefined);

  /**
   * The first text of a cell is one element: it moves into the wrapper of two texts and out again, so its link stays the
   * same and keeps the focus. Solid puts the new content where the old one stands at that moment. If the element were in
   * its wrapper by then, Solid would put the wrapper into itself (#7658), so a drawn element moves one step later.
   */
  const moved = (element: JSX.Element): JSX.Element => {
    if (isServer || sharedConfig.context || !(element instanceof Element) || !element.parentNode) return element;
    const [placed, setPlaced] = createSignal<Element>();
    createEffect(() => setPlaced(element));
    // a browser takes the focus from an element that moves
    const active = document.activeElement;
    if (active instanceof HTMLElement && element.contains(active))
      queueMicrotask(() => {
        if (active.isConnected && focusLost()) active.focus({ preventScroll: true });
      });
    return <>{placed()}</>;
  };
  const cell = (
    column: Column<T>,
    value: () => CellValue,
    target: () => OpenTarget | undefined,
    row: () => T,
    inTree = false,
    nameId?: () => string | undefined,
  ) => {
    // the sign before the word; its column keeps its place also where a row has none
    const sign =
      column.icon &&
      createCellSign(
        () => {
          const current = value();
          return isPair(current) ? current.lines[0] : current;
        },
        () => column.icon?.(row()),
      );
    const { first, second } = cellLines(
      column,
      value,
      target,
      row,
      inTree,
      nameId,
      props.menu && !inTree ? t().deedsHint : undefined,
      sign,
    );
    // two texts stand in one place of their own, which decides how they stand to each other, as beside a lead
    const pair = () => isPair(value());
    // one question for the place and the second text: a table asks it in every cell that scrolls into view
    if (!column.mark && !column.avatar)
      return (
        <Show when={pair()} fallback={moved(first)}>
          <span class="k2-cell-lead">
            <span class="k2-cell-lines" data-pair="" data-k2-tip="">
              {moved(first)}
              {second()}
            </span>
          </span>
        </Show>
      );
    // a cell that leads with the thing's mark or a person: the lead beside its lines, the lines cut as before
    const mark = createMemo(() => column.mark?.(row()));
    const person = createMemo(() => column.avatar?.(row()));
    // the avatar is decoration where the cell's words already hold the person's name; else it carries the name for
    // assistive technology, so "heute, 09:42" in a column of changes still says who changed it (#5364)
    const named = createMemo(() => {
      const name = person()?.name;
      return !!name && holdsName(cellText(value()), name);
    });
    return (
      <Show when={Boolean(mark() || person() || pair())} fallback={moved(first)}>
        <span class="k2-cell-lead">
          <Show when={mark()} fallback={<Show when={person()}>{(person) => <Avatar {...person()} decorative={named()} />}</Show>}>
            {(mark) => <Mark {...mark()} />}
          </Show>
          <span class="k2-cell-lines" data-pair={pair() ? "" : undefined} data-k2-tip={pair() ? "" : undefined}>
            {moved(first)}
            <Show when={pair()}>{second()}</Show>
          </span>
        </span>
      </Show>
    );
  };
  const cellLines = (
    column: Column<T>,
    value: () => CellValue,
    target: () => OpenTarget | undefined,
    row: () => T,
    inTree = false,
    nameId?: () => string | undefined,
    deeds?: string,
    sign?: ReturnType<typeof createCellSign>,
  ) => {
    // Every line of a cell is a block of its own: cut with "…" in a sized table, wrapped in a small one.
    const line = (made: () => JSX.Element, second = false) => {
      const content = resolveChildren(made);
      // two elements: without a sign the content is the line's only child, and Solid can move a drawn text into the row's
      // link (#7658); beside a sign it cannot, so the text moves one step later there (`linked` below)
      const shown =
        sign && !second ? (
          <span
            class="k2-cell-line"
            id={nameId?.()}
            data-wrap={column.wrap ? "" : undefined}
            data-name={column === columns()[lead()] ? "" : undefined}
            data-cell-sign=""
            data-cell-lead={sign.leads() ? "" : undefined}
            data-cell-control={sign.alone() ? "" : undefined}
            data-link-alone={linkAlone(content())}
            ref={(element) => sign.watch(element)}
          >
            <Show when={sign.icon()}>
              {(name) => (
                <span class="k2-cell-sign" data-tone={sign.tone()}>
                  <Icon name={name()} />
                </span>
              )}
            </Show>
            {content()}
          </span>
        ) : (
          <span
            class="k2-cell-line"
            id={second ? undefined : nameId?.()}
            data-wrap={!second && column.wrap ? "" : undefined}
            data-second={second ? "" : undefined}
            // the first column names the row, in every table and whatever its rows do
            data-name={!second && column === columns()[lead()] ? "" : undefined}
            data-cell-sign={column.icon ? "" : undefined}
            data-link-alone={linkAlone(content())}
          >
            {content()}
          </span>
        );
      if (process.env.NODE_ENV !== "production" && DEV)
        untrack(() =>
          holdsCell(shown, {
            table: props,
            name: "Table",
            label: props.label,
            column: column.title,
            keyed: props.rowKey !== undefined,
            row: props.rowKey?.(row()) ?? row(),
          }),
        );
      return shown;
    };
    const firstValue = () => {
      const current = value();
      return isPair(current) ? current.lines[0] : current;
    };
    const secondValue = () => {
      const current = value();
      return isPair(current) ? current.lines[1] : undefined;
    };
    const firstElement = (): JSX.Element => {
      const current = value();
      return isPair(current) ? current.lines[0] : current;
    };
    // beside a sign the content is not the line's only child, so Solid cannot move a drawn element into the row's link
    // while it still counts it as the line's (#7658): there it moves one step later, as the line itself does
    const linked = (): JSX.Element => (sign ? resolveChildren(firstElement).toArray().map(moved) : firstElement());
    return {
      first: line(() => (
        <Show when={target() !== undefined} fallback={firstValue()}>
          <RowOpen href={target()?.href} onNavigate={target()?.onNavigate} onOpen={target()?.onOpen} rowFocus={inTree} deeds={deeds}>
            {linked()}
          </RowOpen>
        </Show>
      )),
      second: () => line(secondValue, true),
    };
  };

  // Both the first load and later grouped loads use the same cell skeletons.
  /** The last row of all, which draws no line; a row outside the window is not there to be counted. */
  const ends = (index: number | undefined, list: readonly TableItem<T>[]) => index === list.length - 1 && !continuation()?.hasMore();
  const loadingRow = (index?: number) => (
    <tr data-loading="" data-virtual-index={virtualized() ? index : undefined} aria-hidden="true">
      <Show when={selection()}>
        {/* the placeholder of the box stands where the box will stand */}
        <td data-select="" data-sticky={props.sticky ? "" : undefined}>
          <span class="k2-skel" data-box="" />
        </td>
      </Show>
      <For each={columns()}>
        {(column, columnIndex) => (
          <td
            data-align={column.align}
            data-drop={!layout() && column.drop ? "" : undefined}
            data-from={personal.from(column)}
            data-below={personal.below(column)}
            data-sticky={firstSticky(columnIndex())}
            style={firstSticky(columnIndex()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
          >
            <Show when={!holdsActions(column)}>
              <span class="k2-cell-line" data-cell-sign={column.icon ? "" : undefined}>
                <span class="k2-skel" />
              </span>
              <Show when={lines() === "2"}>
                <span class="k2-cell-line" data-second="" data-under="" data-cell-sign={column.icon ? "" : undefined}>
                  <span class="k2-skel" />
                </span>
              </Show>
            </Show>
          </td>
        )}
      </For>
      <Show when={actions().length > 0}>
        <td data-row-action="" />
      </Show>
      <Show when={props.menu}>
        <td data-row-menu="" />
      </Show>
    </tr>
  );

  // A row's focus goes to its neighbour when the row goes, on the desktop and on the phone. Watched from the element
  // the table stands in, which outlives the table when it turns into its empty state; that state then takes the focus.
  let frame: HTMLDivElement | undefined;
  let emptied: HTMLElement | undefined;
  type RowMark = { phone: boolean; order: TableItem<T>[]; index: number };
  onMount(() => {
    const scope = (frame ?? emptied)?.parentElement;
    if (!scope) return;
    // a row is its key, or without `rowKey` its object: a place would name another row once one before it went
    const keyOf = (item: TableItem<T> | undefined): unknown =>
      item && "row" in item ? (props.rowKey ? key(item.row, item.index) : item.row) : undefined;
    onCleanup(
      keepRowFocus<RowMark>(scope, {
        rows: () => [
          ...(body?.querySelectorAll<HTMLElement>(":scope > tr:not(.k2-virtual-gap, [data-loading], [data-more], [data-group])") ?? []),
          // on the phone the open row's details are an item of their own beside the rows, and go with their row
          ...(phoneBody?.querySelectorAll<HTMLElement>(":scope > .k2-list > :is(.k2-row, .k2-virtual-item, .k2-row-detail-item)") ?? []),
        ],
        left,
        home: (parent) => (emptied?.isConnected ? emptied : parent?.closest<HTMLElement>("table, .k2-list")),
        // a windowed table keeps its focused row however far it scrolled: the neighbour comes from the data
        data: {
          mark: (row) => {
            if (!virtualized()) return undefined;
            const phone = row.tagName !== "TR";
            const index = Number(row.dataset.virtualIndex);
            return Number.isInteger(index) ? { phone, order: phone ? phoneItems() : items(), index } : undefined;
          },
          neighbour: ({ phone, order, index }) => {
            const current = phone ? phoneItems() : items();
            const now = new Map<unknown, number>();
            current.forEach((item, at) => {
              const each = keyOf(item);
              if (each !== undefined) now.set(each, at);
            });
            // the data holds no row: the table says so
            if (now.size === 0) return null;
            const find = (from: number, step: 1 | -1) => {
              for (let place = from; place >= 0 && place < order.length; place += step) {
                const each = keyOf(order[place]);
                const found = each === undefined ? undefined : now.get(each);
                if (found !== undefined) return found;
              }
            };
            // No row of before is left: the data came again as new objects (a refresh of a table without `rowKey`).
            // The row at the same place takes the focus, and nothing is said, since rows remain.
            const near = (from: number, step: 1 | -1) => {
              for (let place = from; place >= 0 && place < current.length; place += step) {
                const item = current[place];
                if (item && "row" in item) return place;
              }
            };
            const same = Math.min(index, current.length - 1);
            const next = find(index + 1, 1) ?? find(index - 1, -1) ?? near(same, 1) ?? near(same, -1);
            if (next === undefined) return null;
            (phone ? phoneWindow : windowed).scrollToIndex(next);
            return (phone ? phoneBody : body)?.querySelector<HTMLElement>(`[data-virtual-index="${next}"]`) ?? undefined;
          },
        },
      }),
    );
  });

  // A large table (windowed, or `sticky`) in a pane's column under a record's head: where it scrolls its rows itself
  // (pane-table-share.ts), the head gives way to its rows as they scroll, on a wide screen down to its line
  // (pane-head-shrink.ts), on the phone all the way (pane-head-away.ts). The head can come later than the table, so only
  // the table's place decides here; loaded only for such a table. It follows the table's scroller as it stands: an empty
  // state takes its place and gives the head back whole.
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  createEffect(() => {
    const place = scroller();
    if (!place) return;
    const room = watchTableRoom(place);
    createEffect(() => {
      if (!props.group) return;
      visibleItems();
      room.rows();
    });
    onCleanup(room.stop);
  });
  createEffect(() => {
    const model = layout();
    const element = scroller();
    if (!model || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      // Match the container query, including fractional widths and scrollbars. While the phone
      // list replaces the table its hidden scroller has no width, so ask the parent instead.
      const here = entries.find((entry) => entry.target === element);
      const parent = entries.find((entry) => entry.target === element.parentElement);
      if (here?.contentRect.width) model.measure(here.contentRect.width);
      else if (!element.getClientRects().length) model.measure(parent?.contentRect.width ?? element.parentElement?.clientWidth ?? 0);
    });
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    onCleanup(() => observer.disconnect());
  });
  // the kind alone: rows that change must not start the modules anew, which would take the rows' offset with them
  const large = createMemo(() => (empty() ? undefined : virtualized() ? "virtual" : grid() ? "grid" : undefined));
  createEffect(() => {
    const rows = scroller();
    if (!rows || !large()) return;
    const column = rows.parentElement;
    const pane = column?.parentElement;
    if (!column?.matches(".k2-scroll") || !pane?.matches(".k2-pane")) return;
    let stop: (() => void) | undefined;
    let gone = false;
    void import("./pane-table-share").then(({ watchTableShare }) => {
      if (!gone) stop = watchTableShare(pane, column, rows, (phone) => (phone ? phoneWindow : windowed));
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });

  /** The one cell of a group's head: its name, and its sums below the columns they belong to. */
  const GroupHead = (head: { group: TableGroup }) => {
    const place = createMemo(() => (summed().size ? sumPlace(head.group, sumColumns()) : undefined));
    return (
      <td colSpan={span()} data-sums={place() ? (props.sticky ? "held" : "") : undefined} style={place()}>
        <TableGroupRow group={head.group} folds={folds} held={retainingRows()} />
        <Show when={place()}>
          <GroupSums
            group={head.group}
            columns={sumColumns()}
            before={selection() ? [selectionWidth()] : []}
            after={[...(actions().length ? [actionWidth()] : []), ...(props.menu ? [ROW_MENU_PX] : [])]}
            held={retainingRows()}
          />
        </Show>
      </td>
    );
  };

  const table = () => (
    <>
      <div
        ref={(element) => {
          frame = element;
          setScroller(element);
        }}
        class="k2-table-scroll"
        data-scroll-preserve={props.scrollKey}
        data-k2-part="Table"
        data-layout={layout() ? "" : undefined}
        // its columns without a width share the room, which they measure in the table's own width
        data-shares={personal.shared() ? "" : undefined}
        data-pairs={pairable() ? "" : undefined}
        data-k2-owner={props.color ? "" : undefined}
        style={custom({ "--k2-app": props.color, "--k2-table-own": personal.shared() })}
        data-phone={props.phone ? "" : undefined}
        data-k2-fit={fitPx() === undefined ? undefined : fitId}
        data-grid={grid() ? "" : undefined}
        data-wrap={columns().some((column) => column.wrap) ? "" : undefined}
        data-virtual={virtualized() ? "" : undefined}
        data-grouped={props.group && !treeConfig() ? "" : undefined}
      >
        {/* said outside the table, which is busy while its rows load */}
        <Show when={loading()}>
          <LoadingStatus />
        </Show>
        <table
          ref={setTableRoot}
          class="k2-table"
          data-steps={personal.ruled() ? fitId : undefined}
          data-layout={layout()?.key ?? (layout() ? "" : undefined)}
          data-reserved={reserved()}
          data-preferences={layout() ? JSON.stringify(layout()?.value()) : undefined}
          data-lines={lines()}
          data-pairs={pairable() ? fitId : undefined}
          data-sums={sumRule() ? fitId : undefined}
          data-select-row={selectRow() ? "" : undefined}
          data-sized={sized() ? "" : undefined}
          data-grid={grid() ? "" : undefined}
          // a column that leads with the thing's mark makes every row 44 px, as the mockup's lists
          data-marks={columns().some((column) => column.mark) ? "" : undefined}
          style={personal.ruled() ? undefined : custom(personal.widths())}
          aria-label={props.label}
          aria-busy={loading() ? "true" : undefined}
          aria-rowcount={virtualized() ? (continuation()?.hasMore() || morePositions().length > 0 ? -1 : items().length + 1) : undefined}
          role={treeConfig() ? "treegrid" : undefined}
          data-tree={treeConfig() ? "" : undefined}
          // A treegrid takes the focus itself too, out of the order of the Tab key, and hands it to its stop row: a
          // script's `table.focus()` or a test's `getByRole("treegrid").press("ArrowDown")` reaches the rows' keys. A
          // press on the table outside its rows (a column head) hands it on without scrolling. The handlers stand
          // always and ask for the tree when they run: a signal read for a handler here would make the table again.
          tabindex={treeConfig() ? -1 : undefined}
          onMouseDown={() => {
            pressed = true;
            setTimeout(() => {
              pressed = false;
            });
          }}
          onFocus={(event: FocusEvent) => {
            const stop = tabStop();
            if (!treeConfig() || event.target !== event.currentTarget || stop === undefined) return;
            // a press outside the rows hands on without scrolling, to a stop in the window: the place being read stays
            if (pressed) rowElements.get(stop)?.focus({ preventScroll: true });
            else focusRow(stop);
          }}
        >
          <colgroup>
            <Show when={selection()}>
              <col style={{ width: `${selectionWidth()}px` }} />
            </Show>
            {/* the table's own style or its rules give each column its width (table-distribution.ts) */}
            <For each={columns()}>
              {(column, index) => (
                <col
                  data-column={personal.sized()[index()]?.id}
                  data-min={declared(column).min}
                  data-default={declared(column).px}
                  data-exact={holdsActions(column) ? "" : undefined}
                  data-rest={personal.sized()[index()]?.rest ? "" : undefined}
                  data-pair={pairable() && pairs().at.has(index()) ? "" : undefined}
                  // a column that drops leaves its width too, so the cells after it keep theirs
                  data-drop={!layout() && column.drop ? "" : undefined}
                  data-from={personal.from(column)}
                  data-below={personal.below(column)}
                  style={{ width: `var(--k2-preview, var(--k2-col-${index()}, auto))` }}
                />
              )}
            </For>
            <Show when={actions().length > 0}>
              <col data-row-action="" style={{ width: `${actionWidth()}px` }} />
            </Show>
            <Show when={props.menu}>
              <col data-row-menu="" />
            </Show>
            <For each={spares()}>{(spare) => <col data-spare={spare} />}</For>
          </colgroup>
          <thead ref={head} data-hidden={props.head === false ? "" : undefined}>
            <tr>
              <Show when={selection()}>
                {(select) => (
                  <th
                    scope="col"
                    data-select=""
                    data-sticky={props.sticky ? "" : undefined}
                    onChange={(event) => {
                      if (event.target instanceof HTMLInputElement) {
                        event.target.indeterminate = all() === "mixed";
                        event.target.checked = all() === true;
                      }
                    }}
                  >
                    {/* without a head no box selects all rows: a box no one sees would still take the focus */}
                    <Show when={props.head !== false} fallback={<span class="k2-hidden-text">{select().all}</span>}>
                      <MarkCheck
                        label={select().all}
                        checked={all()}
                        disabled={noMemo(() => shownRows().length > 0 && eligibleKeys().size === 0 && select().selected.length === 0)}
                        onChange={toggleAll}
                      />
                    </Show>
                  </th>
                )}
              </Show>
              <For each={columns()}>
                {(column, index) => (
                  <th
                    scope="col"
                    data-align={column.align}
                    data-filter={props.head !== false && column.filter ? "" : undefined}
                    data-edit-column={hasEditor(column) ? column.id : undefined}
                    data-drop={!layout() && column.drop ? "" : undefined}
                    data-from={personal.from(column)}
                    data-below={personal.below(column)}
                    data-after-grip={personal.after(index()) ? "" : undefined}
                    data-sticky={firstSticky(index())}
                    style={firstSticky(index()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
                    aria-sort={sortDirection(column, index())}
                  >
                    {/* without a head the column's name is only for assistive technology: no grip, no sort */}
                    <Show when={props.head !== false} fallback={<span class="k2-hidden-text">{column.title}</span>}>
                      <Show
                        when={column.sort?.disabled ? undefined : column.sort}
                        fallback={
                          <>
                            <span class={holdsActions(column) && column.actions.symbols ? "k2-hidden-text" : "k2-th-title"}>
                              {column.title}
                            </span>
                            <SortArrow sorted={sortDirection(column, index())} />
                          </>
                        }
                      >
                        {(target) => <SortButton title={column.title} target={target()} sorted={sortDirection(column, index())} />}
                      </Show>
                      <Show when={editing.lockText(column.readOnlyReason)}>{(why) => <editing.Lock reason={why()} />}</Show>
                      <Show when={column.filter}>
                        {(name) => {
                          if (!props.filters) throw new TypeError("Column.filter needs Table filters bound to the list query.");
                          return props.filters(name());
                        }}
                      </Show>
                      {/* The line after a column that moves, while the next one moves too. It stands at the end of the head, so
                          it comes last here too: the Tab key goes from the heading to its line to the next heading. */}
                      <Show when={personal.pair(index())}>{(pair) => <PairGrip pair={pair()} index={index()} />}</Show>
                    </Show>
                  </th>
                )}
              </For>
              {/* This narrow column has no visible title. Give each action the same header context as the other cells. */}
              <Show when={actions().length > 0}>
                <th scope="col" data-row-action="">
                  <span class="k2-hidden-text">{ui().actions}</span>
                </th>
              </Show>
              <Show when={props.menu}>
                <td data-row-menu="" />
              </Show>
            </tr>
          </thead>
          <tbody
            ref={(element) => {
              body = element;
              setDesktopRoot(element);
              watchGroupHeads(element, () => Boolean(props.group && !treeConfig()), visibleItems);
              onCleanup(() => {
                if (body === element) {
                  body = undefined;
                  setDesktopRoot(undefined);
                }
              });
            }}
            on:keydown={holdInOpenRow}
            onKeyDown={(event) => {
              closeOnEscape(event);
              virtualKey(event);
            }}
          >
            <Show when={windowed.previousFailed()}>
              <tr>
                <td colSpan={span()}>
                  <Failed quiet text={virtualWords().failed} onRetry={windowed.retryPrevious} />
                </td>
              </tr>
            </Show>
            <Show when={!retainingRows() && loading()}>
              {(shape) => <For each={Array.from({ length: shape().rows }, (_, index) => index)}>{() => loadingRow()}</For>}
            </Show>
            <For each={loading() && !retainingRows() ? [] : visibleItems()}>
              {(item) => (
                <>
                  {/* Empty spacers need only height. */}
                  <Show when={windowed.gap(itemPositions().get(item) ?? 0) > 0}>
                    <tr class="k2-virtual-gap" aria-hidden="true">
                      <td style={{ height: `${windowed.gap(itemPositions().get(item) ?? 0)}px` }} />
                    </tr>
                  </Show>
                  {untrack(() =>
                    "group" in item ? (
                      <tr
                        data-group=""
                        data-virtual-index={itemPositions().get(item)}
                        aria-rowindex={virtualized() ? (itemPositions().get(item) ?? 0) + 2 : undefined}
                      >
                        {/* while the rows load again the head is the old result's: its place stays, its words go
                            under a bar and out of reach */}
                        <GroupHead group={item.group} />
                      </tr>
                    ) : "detail" in item ? (
                      (() => {
                        const row = createMemo(() => rowsByKey().get(item.detail.key));
                        return (
                          <tr
                            data-detail=""
                            data-virtual-index={virtualized() ? itemPositions().get(item) : undefined}
                            data-last={virtualized() && ends(itemPositions().get(item), items()) ? "" : undefined}
                            aria-rowindex={virtualized() ? (itemPositions().get(item) ?? 0) + 2 : undefined}
                            ref={measureDetail("desktop")}
                          >
                            <td colSpan={span()}>
                              <div
                                class="k2-row-detail"
                                id={detailId}
                                role="region"
                                aria-labelledby={`${detailId}-chevron ${detailId}-name`}
                              >
                                {detailContent(item.detail.key, false, row)}
                              </div>
                            </td>
                          </tr>
                        );
                      })()
                    ) : "more" in item ? (
                      (() => {
                        const moreKey = `${MORE_ROW}${item.more.parent ?? ""}`;
                        return (
                          <tr
                            ref={rowRef(moreKey)}
                            data-more=""
                            data-tree-row=""
                            data-virtual-index={itemPositions().get(item)}
                            data-failed={moreFailed(item.more) ? "" : undefined}
                            tabindex={isTabStop(moreKey) ? 0 : -1}
                            aria-level={item.more.level}
                            aria-posinset={item.more.position}
                            aria-setsize={item.more.size}
                            aria-rowindex={(itemPositions().get(item) ?? 0) + 2}
                            aria-busy={
                              loadingMore().includes(moreKey) || (item.more.parent === null && continuation()?.loadingMore())
                                ? "true"
                                : undefined
                            }
                            onKeyDown={(event) => treeKey(event, moreKey)}
                            onFocusIn={() => setFocused(moreKey)}
                          >
                            <td colSpan={span()} style={{ height: `${windowed.size(itemPositions().get(item) ?? 0)}px` }}>
                              <Show when={moreFailed(item.more)} fallback={<LoadingRows rows={3} lines={lines() === "2" ? 2 : 1} />}>
                                <Failed text={virtualWords().failed} onRetry={() => loadMore(item.more, true)} />
                              </Show>
                            </td>
                          </tr>
                        );
                      })()
                    ) : (
                      (() => {
                        // read again when the row's object changes (a refetch hands a new one for the same key)
                        const current = createMemo(() => item.row);
                        const target = createMemo(() => (selectRow() ? undefined : props.open?.(current())));
                        const selectLabel = createMemo(() => selection()?.row(current()));
                        const unavailable = createMemo(() => selection()?.unavailable?.(current()));
                        const reason = createUniqueId();
                        // Paging or virtual can change while the keyed row stays mounted. Dispose the old mode's
                        // cell computations and read the current mode's cache without retaining the initial choice.
                        // A row on its way out of the window keeps the cells it had.
                        const rowCells = createMemo<() => CellValue[]>((before) =>
                          virtualized() ? (cellsInWindow(item) ?? before ?? cellsFor(current)) : () => values().get(item)!,
                        );
                        const rowKey = key(current(), item.index);
                        // in a tree: the row's place now, read by its key (the element stays while the row stays)
                        const inTree = item.tree !== undefined;
                        const at = () => places().get(rowKey) ?? item.tree;
                        // the row has deeds (`menu`): its "…", and the table's one menu knows its row (`RowsMenu`)
                        const deeds = createMemo(() => !!props.menu?.(current())?.length);
                        // a row with deeds and no link takes the focus itself, as a tree's row does, and says how they open
                        const ownFocus = () => deeds() && (inTree || !target());
                        const unfolds = createMemo(() => expandConfig() !== undefined && !inTree && expandable(current()));
                        const unfolded = () => openKey() === rowKey;
                        // the first line of the first cell names the row's chevron (`expand`), as it stands rendered; the
                        // open row's line also names its details, which cannot follow the chevron's own aria-labelledby
                        const ownName = createUniqueId();
                        const nameId = () => (unfolded() ? `${detailId}-name` : ownName);
                        return (
                          <Show when={!retainingRows()} fallback={loadingRow(itemPositions().get(item))}>
                            <tr
                              data-virtual-index={virtualized() ? itemPositions().get(item) : undefined}
                              data-last={virtualized() && ends(itemPositions().get(item), items()) ? "" : undefined}
                              aria-rowindex={virtualized() ? (itemPositions().get(item) ?? 0) + 2 : undefined}
                              data-open={target() || unfolds() ? "" : undefined}
                              data-select-row={selectRow() ? "" : undefined}
                              data-select-unavailable={unavailable() !== undefined ? "" : undefined}
                              data-unfolded={unfolded() ? "" : undefined}
                              data-selected={selection() && selected(current(), item.index) ? "" : undefined}
                              aria-current={props.current !== undefined && props.current === rowKey ? "true" : undefined}
                              onClick={openRow}
                              onAuxClick={openRow}
                              data-tree-row={inTree ? "" : undefined}
                              ref={(element) => {
                                // also without a menu: the rest of a press asks which row an action stands in
                                keyOfElement.set(element, rowKey);
                                if (props.menu) showsRow(rowKey, element);
                                rowRef(rowKey)(element);
                              }}
                              data-menu-open={menuOpen() === rowKey ? "" : undefined}
                              data-pending={runningRows().has(rowKey) ? "" : undefined}
                              tabindex={inTree ? (isTabStop(rowKey) ? 0 : -1) : ownFocus() ? 0 : undefined}
                              aria-level={at()?.level}
                              aria-posinset={at()?.position}
                              aria-setsize={at()?.size}
                              aria-expanded={at()?.branch ? (at()?.expanded ? "true" : "false") : undefined}
                              aria-selected={inTree && selection() ? (selected(current(), item.index) ? "true" : "false") : undefined}
                              aria-busy={inTree && busy().includes(rowKey) ? "true" : undefined}
                              aria-describedby={inTree && unavailable() !== undefined ? reason : undefined}
                              aria-keyshortcuts={ownFocus() ? "Shift+F10" : undefined}
                              aria-description={ownFocus() ? t().deedsHint : undefined}
                              onKeyDown={inTree ? (event) => treeKey(event, rowKey) : undefined}
                              onFocusIn={inTree ? () => setFocused(rowKey) : undefined}
                              style={inTree ? custom({ "--k2-tree-level": String(at()?.level ?? 1) }) : undefined}
                            >
                              <Show when={selection()}>
                                <td data-select="" data-k2-slot="select" data-sticky={props.sticky ? "" : undefined}>
                                  <MarkCheck
                                    label={selectLabel() ?? ""}
                                    checked={selected(current(), item.index)}
                                    unavailable={unavailable()}
                                    reasonId={reason}
                                    onChange={(on) => toggle(rowKey, on)}
                                    // in a tree the row takes the focus and Space selects it
                                    focusable={inTree ? false : undefined}
                                  />
                                </td>
                              </Show>
                              <For each={columns()}>
                                {(column, columnIndex) => {
                                  let actionsIn: HTMLTableCellElement | undefined;
                                  return (
                                    <td
                                      ref={(element) => {
                                        if (holdsActions(column)) actionsIn = element;
                                      }}
                                      data-align={column.align}
                                      data-edit-column={hasEditor(column) ? column.id : undefined}
                                      data-drop={!layout() && column.drop ? "" : undefined}
                                      data-from={personal.from(column)}
                                      data-below={personal.below(column)}
                                      data-sticky={firstSticky(columnIndex())}
                                      data-actions={holdsActions(column) ? (column.actions.words ? "words" : "symbols") : undefined}
                                      data-tree-cell={inTree && columnIndex() === lead() ? "" : undefined}
                                      data-expand-cell={unfolds() && columnIndex() === lead() ? "" : undefined}
                                      style={firstSticky(columnIndex()) ? custom({ "--k2-sticky-left": stickyLeft() }) : undefined}
                                    >
                                      <Show when={unfolds() && columnIndex() === lead()}>
                                        <DetailChevron
                                          rowKey={rowKey}
                                          open={unfolded()}
                                          controls={detailId}
                                          name={nameId()}
                                          words={t().rowDetails}
                                          onToggle={() => toggleDetail(rowKey)}
                                        />
                                      </Show>
                                      <Show when={inTree && columnIndex() === lead() ? at() : undefined}>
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
                                      {holdsActions(column) ? (
                                        <ActionCell column={column} row={current} cell={() => actionsIn} />
                                      ) : (
                                        <>
                                          {cell(
                                            column,
                                            () => rowCells()()[columnIndex()]!,
                                            () => (columnIndex() === lead() ? target() : undefined),
                                            current,
                                            inTree,
                                            () => (columnIndex() === lead() && unfolds() ? nameId() : undefined),
                                          )}
                                          <Show when={hasEditor(column) || (columnIndex() === lead() && editing.hasAction(current()))}>
                                            <editing.CellAction
                                              row={current()}
                                              rowId={rowKey}
                                              column={column}
                                              first={columnIndex() === lead()}
                                            />
                                          </Show>
                                        </>
                                      )}
                                    </td>
                                  );
                                }}
                              </For>
                              <Show when={actions().length > 0}>
                                <td data-row-action="">
                                  <span class="k2-row-actions">
                                    <Index each={actions()}>
                                      {(action) => (
                                        <Show when={action()(current())} fallback={<span />}>
                                          {(one) => <Button {...one()} variant="ghost" />}
                                        </Show>
                                      )}
                                    </Index>
                                  </span>
                                </td>
                              </Show>
                              <Show when={props.menu}>
                                <td data-row-menu="">
                                  <Show when={deeds()}>
                                    <RowDeedsButton cell />
                                  </Show>
                                </td>
                              </Show>
                            </tr>
                          </Show>
                        );
                      })()
                    ),
                  )}
                </>
              )}
            </For>
            <Show when={(!loading() || retainingRows()) && windowed.tail() > 0}>
              <tr class="k2-virtual-gap" aria-hidden="true">
                <td
                  style={{
                    height: roomOf(
                      windowed.tail(),
                      () =>
                        items()
                          .slice(visibleItems().length)
                          .filter((item) => "row" in item).length,
                    ),
                  }}
                />
              </tr>
            </Show>
            <Show when={!treeConfig() && continuation()?.hasMore()}>
              <tr
                ref={moreRow}
                data-more=""
                data-virtual-index={items().length}
                aria-busy={continuation()?.loadingMore() ? "true" : undefined}
              >
                <td colSpan={span()} style={{ height: roomOf(windowed.size(items().length), () => (paging.failed() ? 0 : 3)) }}>
                  <Show when={paging.failed()} fallback={<LoadingRows {...props.loadingShape} rows={3} lines={virtual()?.lines ?? 1} />}>
                    <Failed text={virtualWords().failed} onRetry={() => void paging.retry(moreRow)} />
                  </Show>
                </td>
              </tr>
            </Show>
          </tbody>
        </table>
        <Show when={endRoom() > 0 && !phoneForm()}>
          <div class="k2-table-room" aria-hidden="true" style={{ height: `${endRoom()}px` }} />
        </Show>
        {/* inside the scroller, so no `:first-child` or `:last-child` of the column around the table counts it */}
        <Show when={personal.ruled()}>
          <style data-k2-rule="">{personal.rules(fitId)}</style>
        </Show>
        <Show when={fitPx()}>{(px) => <style data-k2-rule="">{fitRule(px())}</style>}</Show>
        <Show when={pairRule()}>{(rule) => <style data-k2-rule="">{rule()}</style>}</Show>
        <Show when={sumRule()}>{(rule) => <style data-k2-rule="">{rule()}</style>}</Show>
      </div>
      <Show when={props.phone}>
        {(phone) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: delegates linear navigation from the nested list row controls.
          <div
            class={retainingRows() ? "k2-table-phone k2-loading" : "k2-table-phone"}
            on:keydown={holdInOpenRow}
            onKeyDown={(event) => {
              closeOnEscape(event, true);
              virtualKey(event, true);
            }}
            onClick={unfoldPhoneRow}
            data-k2-fit={fitPx() === undefined ? undefined : fitId}
            data-virtual={virtualized() ? "" : undefined}
            data-grouped={props.group && !treeConfig() ? "" : undefined}
            style={custom({
              "min-height": phoneRoom(),
              "margin-bottom": phoneRoom("-"),
              "--k2-phone-row": virtualized() && virtual()?.phoneRowHeight ? `${phoneRowHeight()}px` : undefined,
            })}
            ref={(element) => {
              phoneBody = element;
              setPhoneRoot(element);
              watchGroupHeads(
                element,
                () => Boolean(props.group && !treeConfig() && phoneShown()),
                () => {
                  phoneWindow.indices();
                  phoneItems();
                },
              );
              onCleanup(() => {
                if (phoneBody === element) {
                  phoneBody = undefined;
                  setPhoneRoot(undefined);
                }
              });
              watchPhone(element);
            }}
          >
            <Show when={phoneShown()}>
              <Show when={phoneWindow.previousFailed()}>
                <Failed text={virtualWords().failed} onRetry={phoneWindow.retryPrevious} />
              </Show>
              <Show when={retainingRows()}>
                <LoadingStatus />
              </Show>
              <Show
                when={!loading() || retainingRows()}
                fallback={
                  <Show when={props.rows.length > 0} fallback={<LoadingRows rows={loading()?.rows} lines={2} selection={!!selection()} />}>
                    <div class="k2-list k2-loading" data-k2-part="Loading">
                      <LoadingStatus />
                      <For each={Array.from({ length: Math.max(0, loading()?.rows ?? 0) })}>
                        {(_, index) => {
                          const form = createMemo(() => {
                            const rows = props.rows;
                            return rows.length ? phone()(rows[Math.min(index(), rows.length - 1)]!) : undefined;
                          });
                          return <PhonePlaceholder form={form()} />;
                        }}
                      </For>
                    </div>
                  </Show>
                }
              >
                <List label={props.label} color={props.color}>
                  {/* a tree shows its top level on the phone; its rows open as pages */}
                  <For each={phoneWindow.indices().map((index) => phoneItems()[index]!)}>
                    {(item) => (
                      <>
                        {/* In WebKit, inserting a spacer before a retained row detaches its checkbox.
                            Leave the focused element mounted and reserve the gap on the row itself. */}
                        <Show when={!("row" in item) && phoneWindow.gap(phonePositions().get(item) ?? 0) > 0}>
                          <div
                            class="k2-virtual-gap"
                            aria-hidden="true"
                            style={{ height: `${phoneWindow.gap(phonePositions().get(item) ?? 0)}px` }}
                          />
                        </Show>
                        {untrack(() =>
                          "group" in item ? (
                            <div
                              class="k2-bar"
                              role="listitem"
                              aria-posinset={virtualized() ? phonePosition(item) : undefined}
                              aria-setsize={virtualized() ? phoneSize() : undefined}
                              data-group=""
                              data-virtual-index={virtualized() ? phonePositions().get(item) : undefined}
                            >
                              <TableGroupRow group={item.group} folds={folds} held={retainingRows()} />
                            </div>
                          ) : "detail" in item ? (
                            (() => {
                              const row = createMemo(() => rowsByKey().get(item.detail.key));
                              return (
                                <div
                                  class="k2-row-detail-item"
                                  role="listitem"
                                  aria-posinset={virtualized() ? phonePosition(item) : undefined}
                                  aria-setsize={virtualized() ? phoneSize() : undefined}
                                  data-virtual-index={virtualized() ? phonePositions().get(item) : undefined}
                                  data-last={virtualized() && ends(phonePositions().get(item), phoneItems()) ? "" : undefined}
                                  ref={measureDetail("phone")}
                                >
                                  <div
                                    class="k2-row-detail"
                                    id={phoneDetailId}
                                    role="region"
                                    aria-labelledby={`${phoneDetailId}-chevron ${phoneDetailId}-name`}
                                  >
                                    {detailContent(item.detail.key, true, row)}
                                  </div>
                                </div>
                              );
                            })()
                          ) : "more" in item ? (
                            <div
                              class="k2-virtual-end"
                              role="listitem"
                              aria-posinset={item.more.position}
                              aria-setsize={item.more.size}
                              data-virtual-index={phonePositions().get(item)}
                              style={{ "min-height": `${phoneWindow.size(phonePositions().get(item) ?? 0)}px` }}
                            >
                              <Show when={moreFailed(item.more)} fallback={<LoadingRows rows={3} lines={2} selection={!!selection()} />}>
                                <Failed text={virtualWords().failed} onRetry={() => loadMore(item.more, true)} />
                              </Show>
                            </div>
                          ) : (
                            (() => {
                              // read again when the row's object changes (a refetch hands a new one for the same key)
                              const current = createMemo(() => item.row);
                              const form = createMemo(() => phone()(current()));
                              const target = createMemo(() => (selectRow() ? undefined : props.open?.(current())));
                              const unfolds = createMemo(() => expandConfig() !== undefined && !item.tree && expandable(current()));
                              // the row's title names its chevron (`expand`), as it stands rendered, and the open row's its details
                              const ownName = createUniqueId();
                              nameRow(
                                untrack(() => key(current(), item.index)),
                                ownName,
                              );
                              const nameId = () => (openKey() === key(current(), item.index) ? `${phoneDetailId}-name` : ownName);
                              const row = () => (
                                <Show when={!retainingRows()} fallback={<PhonePlaceholder form={form()} />}>
                                  <PhoneRow
                                    shortcuts={phoneActions(current())}
                                    deeds={
                                      props.menu?.(current())?.length
                                        ? {
                                            hint: t().deedsHint,
                                            open: () => menuOpen() === key(current(), item.index),
                                            pending: () => runningRows().has(key(current(), item.index)),
                                          }
                                        : undefined
                                    }
                                    ref={(element) => {
                                      if (props.menu) showsRow(key(current(), item.index), element);
                                    }}
                                    lines={form().lines}
                                    avatar={selection() ? undefined : form().avatar}
                                    mark={form().mark}
                                    time={form().time}
                                    marks={form().marks}
                                    titleId={nameId()}
                                    end={
                                      editing.hasAction(current()) || unfolds() ? (
                                        <>
                                          <Show when={editing.hasAction(current())}>
                                            <editing.PhoneAction row={current()} rowId={key(current(), item.index)} />
                                          </Show>
                                          <Show when={unfolds()}>
                                            <DetailChevron
                                              rowKey={key(current(), item.index)}
                                              open={openKey() === key(current(), item.index)}
                                              controls={phoneDetailId}
                                              name={nameId()}
                                              words={t().rowDetails}
                                              onToggle={() => toggleDetail(key(current(), item.index))}
                                            />
                                          </Show>
                                        </>
                                      ) : undefined
                                    }
                                    href={target()?.href}
                                    onNavigate={target()?.onNavigate}
                                    onOpen={target()?.onOpen}
                                    current={props.current !== undefined && props.current === key(current(), item.index)}
                                    select={
                                      selection()
                                        ? {
                                            mode: selection()?.mode,
                                            selected: selected(current(), item.index),
                                            unavailable: selection()?.unavailable?.(current()),
                                            onChange: (on) => toggle(key(current(), item.index), on),
                                            // the phone's rows show their box always, as the table's boxes do
                                            active: true,
                                          }
                                        : undefined
                                    }
                                  />
                                </Show>
                              );
                              return (
                                <Show when={virtualized()} fallback={row()}>
                                  <ListContext.Provider value={undefined}>
                                    <div
                                      class="k2-virtual-item"
                                      role="listitem"
                                      data-virtual-index={phonePositions().get(item)}
                                      data-last={ends(phonePositions().get(item), phoneItems()) ? "" : undefined}
                                      aria-posinset={item.tree ? places().get(key(current(), item.index))?.position : phonePosition(item)}
                                      aria-setsize={item.tree ? places().get(key(current(), item.index))?.size : phoneSize()}
                                      data-row-height={phoneMeasured() ? "auto" : undefined}
                                      style={{
                                        // a measured row is as high as its lines; its placeholder keeps that height
                                        height:
                                          phoneMeasured() && !retainingRows()
                                            ? undefined
                                            : `${phoneMeasured() ? phoneDrawn.height(item) : phoneRowHeight()}px`,
                                        "margin-top": `${phoneWindow.gap(phonePositions().get(item) ?? 0)}px`,
                                      }}
                                    >
                                      {row()}
                                    </div>
                                  </ListContext.Provider>
                                </Show>
                              );
                            })()
                          ),
                        )}
                      </>
                    )}
                  </For>
                  <Show when={phoneWindow.tail() > 0}>
                    <div class="k2-virtual-gap" aria-hidden="true" style={{ height: `${phoneWindow.tail()}px` }} />
                  </Show>
                  <Show when={!treeConfig() && continuation()?.hasMore()}>
                    <div
                      ref={phoneEnd}
                      class="k2-virtual-end"
                      role="listitem"
                      data-virtual-index={phoneItems().length}
                      style={{ "min-height": `${phoneWindow.size(phoneItems().length)}px` }}
                    >
                      <Show
                        when={paging.failed()}
                        fallback={<LoadingRows {...props.loadingShape} rows={3} lines={2} selection={!!selection()} />}
                      >
                        <Failed text={virtualWords().failed} onRetry={() => void paging.retry(phoneEnd)} />
                      </Show>
                    </div>
                  </Show>
                </List>
                <Show when={endRoom() > 0 && phoneForm()}>
                  <div class="k2-table-room" aria-hidden="true" style={{ height: `${endRoom()}px` }} />
                </Show>
              </Show>
            </Show>
          </div>
        )}
      </Show>
      <editing.Layer />
      <Show when={props.menu}>
        <RowsMenu
          areas={[tableRoot(), phoneRoot()].filter((area) => area !== undefined)}
          rowOf={rowOf}
          deedsOf={deedsOf}
          elementOf={elementOf}
          onOpen={setMenuOpen}
          onPending={setRunningRows}
          failed={(deed) => said().deedFailed({ deed })}
        />
      </Show>
    </>
  );

  // The head's box goes with the table: while something is selected, the empty state offers to clear it, after its own
  // way out.
  const clearing = (state: EmptyProps): Pick<EmptyProps, "action" | "secondary"> => {
    const select = selection();
    if (!select || select.selected.length === 0) return {};
    const clear = {
      label: t().clearSelection,
      onClick: () => {
        const place = document.activeElement?.closest<HTMLElement>('[data-k2-part="Empty"]');
        select.onChange([]);
        // the button goes with the selection: the focus stays in the state, on its own way out or on the state itself
        queueMicrotask(() => {
          if (!place?.isConnected || !focusLost()) return;
          const way = place.querySelector<HTMLElement>("a[href], button:not(:disabled)");
          if (!way) place.tabIndex = -1;
          (way ?? place).focus({ preventScroll: true });
        });
      },
    };
    return state.action ? { secondary: clear } : { action: clear };
  };
  return (
    <Show when={empty()} fallback={table()}>
      {(state) => {
        const node = <Empty {...state()} {...clearing(state())} />;
        if (!isServer && node instanceof HTMLElement) emptied = node;
        return node;
      }}
    </Show>
  );
}
