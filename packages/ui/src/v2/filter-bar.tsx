import { listenPopState, navigate } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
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
import { isServer } from "solid-js/web";
import { useLocale } from "../intl/locale";
import { useListbox } from "./behavior/lists";
import { useDialog } from "./behavior/overlays";
import { usePopover } from "./behavior/popover";
import { Button } from "./button";
import { Check, Field, Input } from "./controls";
import { DatePicker } from "./date-picker";
import { type FilterHold, holdFilters } from "./filter-hold";
import { type FilterMessages, filterMessagesOf, useFilterMessages } from "./filter-messages";
import { holdsContent } from "./holds-content";
import { linkAlone } from "./link-alone";
import {
  type choiceTree,
  type DateRangeField,
  LIST_QUERY_NO_GROUP,
  type ListQuery,
  type ListQueryField,
  type ListQueryOption,
  type ListQueryState,
  type LookupItem,
  type NumberRange,
  type PeriodValue,
  type SavedListView,
  type TimeRangeField,
  type ViewStore,
} from "./list-query";
import { Lookup } from "./lookup";
import { Icon } from "./marks";
import { ActionMenu, GroupingMenu, Menu, type MenuEntry, type MenuItem, type MenuSection } from "./menu";
import { noMemo } from "./no-memo";
import { Dialog } from "./overlays";
import { periodCalendar } from "./period";
import { usePeriodMessages } from "./period-messages";
import { formatPeriodLabel, PeriodPanel, PeriodPanelContent } from "./period-picker";
import { phoneQuery, usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { listenForSearch } from "./search-shortcut";
import { QuietState } from "./states";
import { ListControlsContext, useStatusToolbar } from "./status-toolbar";
import { tipText } from "./tips";
import { useToast } from "./toast";

// ── Reading a state ────────────────────────────────────────────────────────────────────────────────────────────

type Fields = Record<string, ListQueryField>;

/** One part of a statement: plain grammar, or a value in the app's ink. */
type Part = { text: string; value?: boolean; missing?: boolean };

const isRange = (value: unknown): value is NumberRange =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !("kind" in value);
const isPeriod = (value: unknown): value is PeriodValue =>
  typeof value === "object" && value !== null && "kind" in value && (value.kind === "preset" || value.kind === "range");
const periodValue = (value: unknown): PeriodValue | undefined => (isPeriod(value) ? value : undefined);
const dateField = (definition: ListQueryField | undefined) => (definition?.kind === "dateRange" ? definition : undefined);
const codes = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : typeof value === "string" ? [value] : [];

/** The URL text of a value, in the address format of `defineListQuery`; `undefined` clears the field. */
const encode = (definition: ListQueryField, value: unknown): string | undefined => {
  switch (definition.kind) {
    case "choice":
    case "lookup": {
      const list = codes(value);
      return list.length ? list.join(",") : undefined;
    }
    case "numberRange":
      return isRange(value) && (value.min !== undefined || value.max !== undefined) ? `${value.min ?? ""}..${value.max ?? ""}` : undefined;
    case "dateRange":
    case "timeRange":
      if (!isPeriod(value)) return undefined;
      if (value.kind === "preset") return value.preset;
      return value.from || value.to ? `${value.from ?? ""}..${value.to ?? ""}` : undefined;
    case "bool":
      return typeof value === "boolean" ? (value ? "yes" : "no") : undefined;
    case "text":
      return typeof value === "string" && value.trim() ? value.trim() : undefined;
  }
};

const labelOf = (options: readonly ListQueryOption[], code: string) => options.find((option) => option.value === code)?.label ?? code;

/** "A", "A oder B", "A, B oder C", and above three values "A, B oder 2 weitere". */
const listParts = (labels: readonly { text: string; missing?: boolean }[], t: FilterMessages): Part[] => {
  const shown = labels.length > 3 ? labels.slice(0, 2) : labels;
  const parts: Part[] = [];
  shown.forEach((label, index) => {
    if (index > 0) parts.push({ text: index === shown.length - 1 && labels.length <= 3 ? ` ${t.or} ` : ", " });
    parts.push({ text: label.text, value: true, missing: label.missing });
  });
  if (labels.length > 3) parts.push({ text: ` ${t.or} ` }, { text: t.moreValues({ count: labels.length - 2 }), value: true });
  return parts;
};

const choiceParts = (options: readonly ListQueryOption[], values: readonly string[], t: FilterMessages): Part[] =>
  listParts(
    values.map((code) => ({ text: labelOf(options, code) })),
    t,
  );

type Formats = { locale: string; number: (value: number) => string; minute: (text: string) => string };

/**
 * The wall time of a moment in a time zone, as a datetime field holds it ("2026-11-24T09:00"), and back: the zone is
 * explicit, so the server and every browser read the same minute the same way.
 */
const wallTime = (moment: number, timeZone: string): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(moment))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
};
/**
 * The moment of a wall time in a zone, or `undefined` when the wall time does not exist there (the clocks jump over
 * it in spring). A wall time that exists twice (the clocks go back in autumn) means its first occurrence; an editor
 * keeps the instant of a bound that was not changed, so this rule only applies to a time that was typed.
 */
const fromWallTime = (wall: string, timeZone: string): number | undefined => {
  const guess = Date.parse(`${wall}:00Z`);
  if (Number.isNaN(guess)) return undefined;
  const offset = (moment: number) => Date.parse(`${wallTime(moment, timeZone)}:00Z`) - moment;
  const halfDay = 12 * 60 * 60 * 1000;
  // the zone's offsets half a day before and after: around a change of the clocks they differ
  const candidates = [guess - offset(guess - halfDay), guess - offset(guess + halfDay)]
    .filter((moment) => wallTime(moment, timeZone) === wall)
    .sort((a, b) => a - b);
  return candidates[0];
};

const useFormats = (timeZone: () => string): (() => Formats) => {
  const locale = useLocale();
  return createMemo(() => {
    const number = new Intl.NumberFormat(locale());
    const minute = new Intl.DateTimeFormat(locale(), {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: timeZone(),
    });
    return {
      locale: locale(),
      number: (value: number) => number.format(value),
      minute: (text: string) => {
        const date = new Date(text.replace(/Z$/, ":00Z"));
        return Number.isNaN(date.getTime()) ? text : minute.format(date);
      },
    };
  });
};

/** The value words of a field, without its name: "Eingeliefert oder Fotografiert", "ab 500 €". */
const valueParts = (
  definition: ListQueryField,
  value: unknown,
  t: FilterMessages,
  format: Formats,
  names: ReadonlyMap<string, LookupItem>,
): Part[] => {
  switch (definition.kind) {
    case "choice":
      return choiceParts(definition.options, codes(value), t);
    case "lookup":
      return listParts(
        codes(value).map((code) => {
          const named = names.get(code);
          return named ? { text: named.label } : { text: code, missing: true };
        }),
        t,
      );
    case "numberRange": {
      if (!isRange(value)) return [];
      const unit = definition.unit ? ` ${definition.unit}` : "";
      const show = (amount: number) => `${format.number(amount)}${unit}`;
      if (value.min !== undefined && value.min === value.max) return [{ text: t.is + " " + show(value.min), value: true }];
      if (value.min !== undefined && value.max !== undefined)
        return [{ text: t.between({ min: show(value.min), max: show(value.max) }), value: true }];
      if (value.min !== undefined) return [{ text: `${t.from} ${show(value.min)}`, value: true }];
      if (value.max !== undefined) return [{ text: `${t.upTo} ${show(value.max)}`, value: true }];
      return [];
    }
    case "dateRange": {
      if (!isPeriod(value)) return [];
      const { today, max } = periodCalendar(definition);
      const text = formatPeriodLabel(value, definition.presets, format.locale, today, t, max);
      return [{ text, value: true }];
    }
    case "timeRange": {
      if (!isPeriod(value)) return [];
      if (value.kind === "preset") return [{ text: labelOf(definition.presets, value.preset), value: true }];
      const show = format.minute;
      if (value.from && value.to) {
        return [
          { text: value.from === value.to ? show(value.from) : t.between({ min: show(value.from), max: show(value.to) }), value: true },
        ];
      }
      if (value.from) return [{ text: `${t.from} ${show(value.from)}`, value: true }];
      if (value.to) return [{ text: `${t.upTo} ${show(value.to)}`, value: true }];
      return [];
    }
    case "bool":
      return typeof value === "boolean" ? [{ text: value ? definition.labels.yes : definition.labels.no, value: true }] : [];
    case "text":
      return typeof value === "string" ? [{ text: value, value: true }] : [];
  }
};

/** Whether a field's sentence says "ist" before its values; ranges and periods carry their own words. */
const saysIs = (definition: ListQueryField) =>
  definition.kind === "choice" || definition.kind === "lookup" || definition.kind === "bool" || definition.kind === "text";

/** The whole statement: "Status ist Eingeliefert oder Fotografiert", "Preis ab 500 €", "Zeitraum letzte 15 Minuten". */
const statementParts = (definition: ListQueryField, values: Part[], t: FilterMessages): Part[] => [
  { text: `${definition.label} ` },
  ...(saysIs(definition) ? [{ text: `${definition.op ?? t.is} ` }] : definition.op ? [{ text: `${definition.op} ` }] : []),
  ...values,
];

const plain = (parts: readonly Part[]) => parts.map((part) => part.text).join("");

/**
 * The chosen values of a choice in the words of its statement, for a page that offers its filters in a menu of its own
 * (`statements="only"`): "New or Paid", and above three values "New, Paid or 2 more". Empty without a value.
 */
export const choiceWords = (field: { readonly options: readonly ListQueryOption[] }, values: readonly string[], locale: string): string =>
  plain(choiceParts(field.options, values, filterMessagesOf(locale)));

// ── The address ────────────────────────────────────────────────────────────────────────────────────────────────

/** The query parameters of a state, without the view it started from: two states are equal when these are. */
const stateText = <F extends Fields, S extends string, G extends string>(query: ListQuery<F, S, G>, state: ListQueryState<F, S, G>) => {
  const params = query.serialize(state);
  params.delete("view");
  return params.toString();
};

/**
 * The state after one change of the address, or `undefined` when the address cannot hold it. `parse` reports every
 * part it had to drop, a value it does not accept or a query over the 2,000 characters a link carries (then it falls
 * back to the default state); any report refuses the change, so a list never silently loses its filters. The change
 * goes through the address text because the editors hold values of any field; `set` gives the same guarantee for
 * code that knows its field's type.
 */
const follow = <F extends Fields, S extends string, G extends string>(
  query: ListQuery<F, S, G>,
  state: ListQueryState<F, S, G>,
  edit: (params: URLSearchParams) => void,
): ListQueryState<F, S, G> | undefined => {
  const params = query.serialize(state);
  edit(params);
  const { state: next, issues } = query.parse(params);
  return issues.length > 0 ? undefined : next;
};

const isPhone = () => !isServer && matchMedia(phoneQuery).matches;

/** A column and the filter bar read one confirmed query. The caller owns navigation, as with tableOrder. */
export function tableFilters<F extends Fields, S extends string, G extends string>(options: {
  query: ListQuery<F, S, G>;
  state: Accessor<ListQueryState<F, S, G>>;
  onChange: (next: ListQueryState<F, S, G>) => void;
}) {
  return (key: string) => {
    const definition = dateField(options.query.fields[key]);
    if (!definition) throw new TypeError(`Column.filter "${key}" must name a dateRange field in the list query.`);
    const locale = useLocale();
    const words = useFilterMessages();
    const period = usePeriodMessages();
    const calendar = createMemo(() => periodCalendar(definition));
    const filters = (): Readonly<Record<string, unknown>> => options.state().filters;
    const value = () => periodValue(filters()[key]);
    const label = createMemo(() => {
      const { today, max } = calendar();
      const current = formatPeriodLabel(value(), definition.presets, locale(), today, words(), max);
      return period().filter({ label: definition.label, value: current });
    });
    const change = (proposed: PeriodValue) => {
      const text = encode(definition, proposed);
      return text === undefined ? undefined : follow(options.query, options.state(), (params) => params.set(key, text));
    };
    const remove = () => options.onChange(options.query.clear(options.state(), key));
    const removable = () => value() && encode(definition, value()) !== encode(definition, definition.required);
    return (
      <PeriodPanel
        {...definition}
        value={value()}
        possible={(proposed) => change(proposed) !== undefined}
        onChange={(proposed) => {
          const next = change(proposed);
          if (next) options.onChange(next);
        }}
        onRemove={removable() ? remove : undefined}
        trigger={(Trigger) => (
          <Trigger class="k2-th-filter" aria-label={label()} data-k2-tip={tipText()} data-active={value() ? "" : undefined}>
            <Icon name="filter" />
          </Trigger>
        )}
      />
    );
  };
}

// ── FilterBar ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Where saved views come from and go to; leave it out and the bar offers no saving. */
export type FilterBarViews = {
  /**
   * The stores the app offers, in the order the dialog lists them. A store the person may not write appears only when
   * another can be written (it is named, locked, with the reason). With one writable store the dialog asks no scope.
   */
  stores: readonly ViewStore[];
  /**
   * The view the state started from, when it is a saved one or one in code (`scope` undefined): its name, the query
   * it holds (renaming keeps it; updating replaces it with the state shown) and its store.
   */
  current?: { key: string; label: string; query: string; scope?: ViewStore["scope"] };
  /** After a save, an update, a rename or a delete: the app lists its views again (tabs) and opens the saved one. */
  onSaved?: (view: SavedListView, store: ViewStore) => void;
  onRemoved?: (key: string, store: ViewStore) => void;
};

export type FilterBarProps<F extends Fields, S extends string, G extends string> = {
  /** The declaration from `defineListQuery`, the same one the server parses the address with. */
  query: ListQuery<F, S, G>;
  /**
   * Nothing to filter now: the list could not be loaded, or there is none to show (a folder the person may not read).
   * The bar keeps its place, unseen and out of reach (`inert`), so the head does not move when the list comes and the
   * bar shows again.
   */
  off?: boolean;
  /** The state the server parsed from the address; the bar is controlled. */
  state: ListQueryState<F, S, G>;
  /** Use "manual" when the application commits the address after loading and handles Back and Forward. */
  history?: "manual" | "replace" | "push";
  /** Requested state. In manual mode this is the only effect of a change. */
  onChange: (state: ListQueryState<F, S, G>) => void;
  /** The state of the current view, which "Zurücksetzen" returns to; the empty query (`query.reset()`) by default. */
  base?: ListQueryState<F, S, G>;
  /** A Tabler icon per field, before its name in "+ Filter" and the phone sheet. */
  icons?: Partial<Record<keyof F & string, string>>;
  /** Counts per value of the fields declared with `counts`, from the server, counted with the other filters. */
  counts?: Partial<Record<keyof F & string, Readonly<Record<string, number>>>>;
  /**
   * Names of lookup values per field, which the server resolved (`resolve`) for the codes of the address, so the first
   * picture shows names. Per field, because two lookups may use the same code for different things.
   */
  names?: Partial<Record<keyof F & string, readonly LookupItem[]>>;
  /**
   * The time zone points in time (`timeRange`) are read and entered in, such as the person's own ("Europe/Berlin");
   * "UTC" by default. Give the same zone on the server and in the browser, so the first picture and the island agree.
   */
  timeZone?: string;
  /** Saved views; without it there is no "Ansicht ▾" and no saving. */
  views?: FilterBarViews;
  /**
   * What the list shows, such as "9 Artikel": the phone sheet's button reads "9 Artikel zeigen". With a `quiet` field
   * at its value it names the scope too ("41 offen"), since no statement says it.
   */
  results?: string;
  /** Name the result in the phone sheet only when a separate status row already shows the count. */
  sheetResults?: string;
  /** Suppress the last count while the current query is pending or failed. */
  resultsState?: "loading" | "error";
  /**
   * A quick way into a filter that matters now, such as a pressable `Chip` "● 2 fehlgeschlagen" (the old status chip
   * of a head). With `search` and `statements="below"` it is in sight at every width. In every other form it can be
   * hidden, depending on the width of the window, so use that form when it must stay in sight on a phone.
   * It stands: with `statements="below"` in the search line, below 768 px of the bar's own width after the filter
   * button, where the search field gives room first and then the words are cut with "…"; with `search` alone or with
   * `fields` after the search field, with active filters in a row below it on a wide window; without `search` at the
   * start of the bar's end; in a toolbar in front of its other controls. With `statements="below"`, a
   * `ListOrder sort={false}` here keeps a grouping button in the search line; it can share an `Inline` with a short
   * result count.
   */
  quick?: JSX.Element;
  /**
   * Quiet words about the list that are no filter, such as where a document's numbers come from: "Aus Aufträge ·
   * nächste Nr. A-1043 · geändert von Mira". They follow the filters: in the head's row while nothing is set, after the
   * statements once one is; cut with "…" where the row is short, gone where under ten signs are left, not on the phone.
   * Words only, since they may be cut: a link that belongs to them ("Vorlage bearbeiten") stands whole in `end`.
   */
  note?: string;
  /**
   * At the end of the bar, after `results` in quiet words: how the list shows, such as its `ListOrder` and a choice
   * of list or grid. With it the bar is the one status row of its list (52 px), so the page head keeps at most two
   * rows (head, then this bar); while entries are selected a `StatusRow selection` takes its place at the same
   * height. On the phone it leaves; the sheet holds sort and group there.
   */
  end?: JSX.Element;
  /**
   * How the list shows beside its order, each a choice of one: "Darstellung" (Liste, Raster), "Farbe" (nach Tag, nach
   * Status). On the desktop each stands as a menu after `end`, named by its chosen value; on the phone they join sort
   * and grouping in one menu "Ansicht" at the bar's end, so nothing of how the list shows is out of reach.
   */
  display?: readonly MenuSection[];
} & (
  | {
      /** A search Input up to 420 px wide. Applied filters wrap below it. On phones a funnel opens the sheet. Excludes `variant="toolbar"`. */
      search: JSX.Element;
      variant?: never;
      compact?: never;
      statements?: never;
      /** Fields kept as worded buttons alongside search, including unset fields, with the usual editors. */
      fields?: readonly (keyof F & string)[];
      onOpenChange?: never;
    }
  | {
      /** A single row of search, Filter and display choices. Only active conditions take room below. */
      statements: "below";
      search: JSX.Element;
      fields?: never;
      variant?: never;
      compact?: never;
      onOpenChange?: never;
    }
  | {
      /**
       * Only what is set, for a page that offers its filters elsewhere, such as in the head of a calendar: the statements,
       * Reset and `results`, without a search and without a button that adds a filter. At every width
       * they are parts of the page's own row, a flex box that wraps, so the page can put words of its own beside them.
       * With nothing set the bar is empty. The page says to assistive technology how many matches there are
       * (`announce`), because a row that comes and goes is no live region. `results=""` keeps the room of a count that is
       * not known yet.
       */
      statements: "only";
      /** An editor of the bar opens or closes. The page keeps the bar while one is open, also when nothing is set any more. */
      onOpenChange?: (open: boolean) => void;
      search?: undefined;
      fields?: never;
      variant?: never;
      compact?: never;
      quick?: never;
      note?: never;
      end?: never;
      display?: never;
      views?: never;
    }
  | {
      /** A row without `search` inside a host toolbar. The host supplies the frame and edge padding. */
      variant: "toolbar";
      /** Keep the phone's filter icon and sheet after `end` even on wide screens, for example in a narrow split pane. */
      compact?: boolean;
      search?: undefined;
      fields?: never;
      statements?: never;
      onOpenChange?: never;
    }
  | {
      /** Without a compact override the host may switch between the standard bar and a toolbar. */
      variant?: "toolbar";
      compact?: never;
      search?: undefined;
      fields?: never;
      statements?: never;
      onOpenChange?: never;
    }
);

/** A list bar gives its order either a permanent shortcut or a quiet place at the end of the line. */
const OrderPlace = createContext<Accessor<"quiet" | "shortcut" | undefined>>();

/**
 * The filters of a list as readable statements under its head: "Status ist Eingeliefert oder Fotografiert", "und",
 * "Preis ab 500 €". Each statement opens its editor; "+ Filter" adds one, "Zurücksetzen" returns to the view, "Ansicht
 * ▾" saves. From 1024 px the statements flow and wrap between whole statements; on the phone the bar is one line that
 * scrolls sideways and every tap opens the filter sheet. The bar filters nothing itself: it writes the address and
 * tells the app, which loads the list on the server.
 */
export const FilterBar = <F extends Fields, S extends string, G extends string>(incoming: FilterBarProps<F, S, G>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useFilterMessages();
  const phone = usePhone();
  const period = usePeriodMessages();
  const timeZone = () => props.timeZone ?? "UTC";
  const format = useFormats(timeZone);
  const fields = createMemo(() => Object.entries(props.query.fields));
  const filters = (): Readonly<Record<string, unknown>> => props.state.filters;
  const search = resolveChildren(() => props.search);
  const below = () => props.statements === "below";
  const only = () => props.statements === "only";
  // Use the container's actual CSS layout for the editors as well, including narrow panes on a wide screen.
  const compact = () => {
    if (props.variant === "toolbar") return props.compact || phone();
    return below() ? Boolean(root?.querySelector(".k2-fbar-fold")?.getClientRects().length) : isPhone();
  };
  const focusToolbarFilter = () =>
    root?.querySelector<HTMLElement>(compact() ? ".k2-fbar-phone-filter button" : ".k2-fbar-add button")?.focus();
  createEffect(() => {
    if (search() !== undefined) listenForSearch();
  });
  const base = () => props.base ?? props.query.reset();
  // whether the state differs from its view, with its order and grouping: what a saved view holds
  const changed = createMemo(() => stateText(props.query, props.state) !== stateText(props.query, base()));
  // whether the filters differ from the view's: the order and the grouping are choices of how the list shows, no filter,
  // so they bring no "Zurücksetzen" and keep the bar quiet; "Zurücksetzen" keeps them (coordinator 29.11., W3)
  const ordered = (state: ListQueryState<F, S, G>) => ({
    ...state,
    ...(search() !== undefined ? { search: base().search } : {}),
    sort: base().sort,
    group: base().group,
  });
  const filtersChanged = createMemo(() => stateText(props.query, ordered(props.state)) !== stateText(props.query, base()));
  // Names of lookup codes, per field and code: two lookups may use the same code for different things. A list that
  // brings nothing new leaves the map as it is, so nothing that reads it runs again.
  const nameKey = (field: string, code: string) => `${field}\u0000${code}`;
  const given: Readonly<Record<string, readonly LookupItem[] | undefined>> = props.names ?? {};
  const [names, setNames] = createSignal<ReadonlyMap<string, LookupItem>>(
    new Map(Object.entries(given).flatMap(([field, items]) => (items ?? []).map((item) => [nameKey(field, item.value), item] as const))),
  );
  const remember = (field: string, items: readonly LookupItem[]) =>
    setNames((before) => {
      const fresh = items.filter((item) => {
        const known = before.get(nameKey(field, item.value));
        return !known || known.label !== item.label || known.meta !== item.meta;
      });
      if (fresh.length === 0) return before;
      const next = new Map(before);
      for (const item of fresh) next.set(nameKey(field, item.value), item);
      return next;
    });
  /** The names of one field, by code. */
  const namesOf = (field: string): ReadonlyMap<string, LookupItem> =>
    new Map([...names()].flatMap(([key, item]) => (key.startsWith(`${field}\u0000`) ? [[item.value, item] as const] : [])));

  const isDefault = (key: string, definition: ListQueryField) =>
    definition.required !== undefined && encode(definition, filters()[key]) === encode(definition, definition.required);
  // A field is active when the state holds a value; a required field always is, unless it is `quiet` and at its value
  // (the list's scope, said by `results`). A field added from "+ Filter" without a value yet is the draft: a dashed
  // statement that does not apply.
  const active = createMemo(() =>
    fields().filter(([key, definition]) => filters()[key] !== undefined && !(definition.quiet && isDefault(key, definition))),
  );
  const [draft, setDraft] = createSignal<string>();
  /** The draft whose value was written and is on its way to the app's state. */
  let settling: string | undefined;
  const [open, setOpen] = createSignal<string>();
  const [sheet, setSheet] = createSignal<SheetPlace>();
  // The sheet opens in the task after the press that asks for it: WebKit can deliver the end of a tap after its click,
  // and the sheet, open by then, would take it for a press outside and close again.
  const openSheet = (place: SheetPlace) => setTimeout(() => setSheet(place));
  const closeSheet = () => {
    setSheet(undefined);
    if (props.variant === "toolbar" && !compact()) queueMicrotask(focusToolbarFilter);
    if (search() !== undefined && !compact()) {
      queueMicrotask(() =>
        root?.querySelector<HTMLElement>(below() ? ".k2-fbar-line .k2-fbar-add button" : ".k2-fbar-flow button")?.focus(),
      );
    }
  };
  // The period brings its own heading and actions, so it takes the place of the ordinary filter sheet.
  const dateInSheet = createMemo(() => {
    const key = sheet()?.field;
    if (key === undefined) return;
    const definition = dateField(props.query.fields[key]);
    return definition && { key, definition };
  });
  const filterSheet = createMemo(() => (dateInSheet() ? undefined : sheet()));
  const editing = createMemo(() => open() !== undefined || sheet() !== undefined);
  createEffect(on(editing, (now) => props.onOpenChange?.(now), { defer: true }));
  const periodSheet = useDialog(() => ({
    open: !!dateInSheet(),
    presentation: phone() ? "sheet" : "dialog",
    onOpenChange: (next) => !next && closeSheet(),
  }));
  let sheetPanel: HTMLElement | undefined;
  const [saving, setSaving] = createSignal<{
    mode: "new" | "rename";
    view?: { key: string; label: string; query: string; store: ViewStore };
  }>();

  // The address: one history entry per open editor, one per other change; back and forward lead the state.
  let pushed = false;
  let hold: FilterHold | undefined;
  const write = (next: ListQueryState<F, S, G>, entry: boolean) => {
    hold?.changed();
    if (!isServer && props.history !== "manual") {
      const params = props.query.serialize(next, location.search);
      const text = params.toString();
      const url = `${location.pathname}${text ? `?${text}` : ""}${location.hash}`;
      navigate(url, { replace: !entry || props.history !== "push", scroll: "manual", viewTransition: false, state: history.state });
    }
    props.onChange(next);
  };
  onMount(() => {
    const back = () => {
      if (props.history !== "manual") props.onChange(props.query.parse(location.search).state);
    };
    onCleanup(listenPopState(back));
  });
  // an editor session (a popover or the phone's sheet) starts a new history entry with its first change
  createEffect(
    on(
      () => open() !== undefined || sheet() !== undefined,
      (editing) => {
        if (editing) pushed = false;
      },
    ),
  );
  /** Applies new address text for one field, sort or group; inside an editor the first change makes the entry. */
  // The view the state started from stays in the address: its tab stays current and counts as changed.
  // What the address cannot hold (a value parse would drop, a number it cannot write, more than 2000 characters) is
  // never written: the editor that asked says so at its field, and the list stays as it is.
  const apply = (edit: (params: URLSearchParams) => void): boolean => {
    const next = follow(props.query, props.state, edit);
    if (!next) return false;
    const inEditor = open() !== undefined || sheet() !== undefined;
    write(next, inEditor ? !pushed : true);
    if (inEditor) pushed = true;
    return true;
  };
  const setField = (key: string, value: unknown): boolean => {
    const definition = props.query.fields[key];
    if (!definition) return false;
    const text = encode(definition, value);
    const applied = apply((params) => (text === undefined ? params.delete(key) : params.set(key, text)));
    // a draft that got its value stays until the app's state holds it (the effect below): an app may take the change in
    // only once it has loaded, and a statement gone meanwhile would take its open editor, and an Escape, with it
    if (applied) settling = text !== undefined && draft() === key ? key : undefined;
    // emptying every bound in the open editor keeps that editor: the filter waits as a dashed draft that does not apply
    if (applied && text === undefined && open() === key && definition.required === undefined) setDraft(key);
    return applied;
  };
  // Both × and the editor's Remove can take their own trigger out of the page. Remember the next
  // statement before the change, then fall back to the filter button the current layout shows.
  const removeField = (key: string) => {
    const words = root?.querySelectorAll<HTMLElement>(".k2-fbar-item .k2-stmt-b");
    const at = displayed().indexOf(key);
    // without a button of its own the bar goes back to the statement before
    const next = words?.[at + 1] ?? (only() ? words?.[at - 1] : undefined);
    if (!apply((params) => params.delete(key))) return false;
    queueMicrotask(() => {
      const buttons = root?.querySelectorAll<HTMLElement>(
        ".k2-fbar-add .k2-btn, .k2-fbar-fold .k2-btn, .k2-fbar-phone-filter .k2-btn, :scope > .k2-btn",
      );
      [next, ...(buttons ?? [])].find((button) => button?.isConnected && button.getClientRects().length)?.focus();
    });
    return true;
  };
  /** Whether the address could hold this value of a field: what cannot is offered locked. */
  const canSet = (key: string, value: unknown) => {
    const definition = props.query.fields[key];
    if (!definition) return false;
    const text = encode(definition, value);
    return follow(props.query, props.state, (params) => (text === undefined ? params.delete(key) : params.set(key, text))) !== undefined;
  };
  const canEdit = (edit: (params: URLSearchParams) => void) => follow(props.query, props.state, edit) !== undefined;
  const datePanel = (key: string, definition: DateRangeField, close: () => void) => {
    const apply = (value: PeriodValue) => {
      if (setField(key, value)) close();
    };
    const remove = () => {
      if (removeField(key)) close();
    };
    return (
      <PeriodPanelContent
        {...definition}
        value={periodValue(filters()[key])}
        onChange={apply}
        onCancel={close}
        onRemove={isDefault(key, definition) ? undefined : remove}
        possible={(value) => canSet(key, value)}
        phone={phone()}
      />
    );
  };
  // back to the view's filters; the order, the grouping and the saved view the list stands on stay
  const reset = () =>
    write(
      {
        ...base(),
        ...(search() !== undefined ? { search: props.state.search } : {}),
        sort: props.state.sort,
        group: props.state.group,
        view: props.state.view,
      },
      true,
    );

  const values = (key: string, definition: ListQueryField) => valueParts(definition, filters()[key], t(), format(), namesOf(key));
  const sentence = (key: string, definition: ListQueryField) => statementParts(definition, values(key, definition), t());

  // Names for lookup codes of the address the server did not name: each code is asked for once in the browser. A code
  // the app cannot name (deleted, or the load failed) stays a code with a warning; opening its editor asks again.
  const asked = new Set<string>();
  const resolving = new Set<AbortController>();
  onCleanup(() => {
    for (const controller of resolving) controller.abort();
  });
  createEffect(() => {
    const byField = new Map<string, string[]>();
    for (const [key, definition] of active()) {
      if (definition.kind !== "lookup") continue;
      for (const code of codes(filters()[key])) {
        if (names().has(nameKey(key, code)) || asked.has(nameKey(key, code))) continue;
        asked.add(nameKey(key, code));
        byField.set(key, [...(byField.get(key) ?? []), code]);
      }
    }
    for (const [key, list] of byField) {
      const definition = props.query.fields[key];
      if (definition?.kind !== "lookup") continue;
      const controller = new AbortController();
      resolving.add(controller);
      definition.resolve(list, { signal: controller.signal }).then(
        (found) => {
          resolving.delete(controller);
          if (!controller.signal.aborted) remember(key, found);
        },
        () => resolving.delete(controller),
      );
    }
  });

  const openField = (key: string) => {
    if (compact()) {
      openSheet({ field: key });
      return;
    }
    // A quiet date at its required default also needs a temporary statement to anchor its panel.
    if (filters()[key] === undefined || (dateField(props.query.fields[key]) && !displayed().includes(key))) setDraft(key);
    // the menu hands the focus back to its button first; the editor takes it after
    setTimeout(() => setOpen(key));
  };

  const addEntries = (): MenuEntry[] => {
    const entry = ([key, definition]: [string, ListQueryField]): MenuItem => ({
      label: definition.label,
      icon: props.icons?.[key] ?? undefined,
      meta: filters()[key] === undefined ? undefined : plain(values(key, definition)),
      onClick: () => openField(key),
    });
    const common = fields().filter(([, definition]) => definition.common);
    const rest = fields().filter(([, definition]) => !definition.common);
    if (common.length === 0 || rest.length === 0) return fields().map(entry);
    return [
      { title: t().common, items: common.map(entry) },
      { title: t().further, items: rest.map(entry) },
    ];
  };

  // the draft is done once the app's state holds a value for it; only a new state decides, so the old value of a field
  // just emptied in its editor does not end the draft that waits for the new one
  createEffect(
    on(
      filters,
      () => {
        const key = draft();
        if (key === undefined || filters()[key] === undefined) return;
        settling = undefined;
        setDraft(undefined);
      },
      { defer: true },
    ),
  );
  const shown = createMemo(() => {
    const list = active().map(([key]) => key);
    const extra = draft();
    return extra !== undefined && !list.includes(extra) ? [...list, extra] : list;
  });
  // Nothing set (no statement, no draft): the bar is the filter button in its pane's head and gives up its own row
  // there (Valentin 28.11.: "+ Filter" in the head until a filter is set); with the first statement it takes its row.
  const quietOrder = () => !props.fields?.length && shown().length === 0;
  const quiet = () => search() === undefined && quietOrder();
  const displayed = createMemo(() => [...new Set([...(props.fields ?? []), ...shown()])]);
  // Whether something is set, decided here alone: a word or a filter that differs from the page's own start (`base`).
  // The grouping and the order are neither: they leave no row out, and the list itself shows them.
  const filterText = createMemo(() => stateText(props.query, { ...props.state, sort: base().sort, group: base().group }));
  const set = createMemo(() => filterText() !== stateText(props.query, base()));
  // the bar stays in view while something is set, and while somebody uses it (filter-hold.ts)
  const [stays, setStays] = createSignal(false);
  const [box, setBox] = createSignal<JSX.Element>();
  const searchBar = { box, held: () => set() || stays(), block: () => !below() };
  // in `Pane controls` it stands in the column, above its list, also without a search
  const overList = useContext(ListControlsContext);
  const inColumn = () => overList || search() !== undefined;
  useStatusToolbar({
    quiet,
    filter: true,
    ownRow: only,
    field: () => search() !== undefined,
    search: () => (inColumn() ? searchBar : undefined),
  });

  const fieldCount = () => active().filter(([key, definition]) => !isDefault(key, definition)).length;
  // the end of the bar is made once and read from here: reading the prop again would make its JSX again
  // made inside the bar's quiet state, so a `ListOrder` in it stands as quiet words while nothing is set (mockup v6)
  const tail = resolveChildren(() => (
    <OrderPlace.Provider value={() => (quietOrder() ? "quiet" : undefined)}>{props.end}</OrderPlace.Provider>
  ));
  // the quick filter too: made once, read from here
  const quick = resolveChildren(() => (
    <OrderPlace.Provider value={() => (below() ? "shortcut" : undefined)}>{props.quick}</OrderPlace.Provider>
  ));
  const countStatus = () =>
    props.resultsState === "loading" ? t().counting : props.resultsState === "error" ? t().countFailed : undefined;
  const count = () => countStatus() ?? props.results;
  // A search line has an end only while something shows there; its quick filter stands before the end.
  const hasTail = () =>
    (search() === undefined ? tail() !== undefined || quick() !== undefined : holdsContent(tail)) ||
    Boolean(props.display?.length) ||
    (search() === undefined ? (props.variant === "toolbar" || only() || quiet()) && count() !== undefined : !below() && Boolean(count()));
  // In a head's row the quiet end hides by layout alone what has no room (v2.css). What lies out of sight there, and
  // the menu its last piece covers, are marked `data-k2-wrapped`: hidden, out of the tab order and the accessibility
  // tree. Nothing here moves a part.
  const watchTail = (end: HTMLElement) => {
    if (isServer || typeof ResizeObserver === "undefined") return;
    // the parts in the end's line: a menu's panel (a popup, `[popover]`, also while it is open) and whatever stands out
    // of the flow is none of them; "Ansicht" (`.k2-fbar-more`, which waits at the far edge) is judged on its own
    const parts = (element: Element): HTMLElement[] =>
      // (W3 #4671: a menu in `end` opened with no entries; its open panel stood below the line and was marked away)
      [...element.children].flatMap((child) => {
        if (!(child instanceof HTMLElement) || child.classList.contains("k2-fbar-gap") || child.hasAttribute("popover")) return [];
        const style = getComputedStyle(child);
        if (style.display === "contents") return parts(child);
        const out = style.position === "absolute" || style.position === "fixed";
        return out && !child.classList.contains("k2-fbar-more") ? [] : [child];
      });
    const mark = () => {
      if (!end.isConnected) return;
      const line = quiet() && end.closest('[data-block="line"]') !== null;
      const style = getComputedStyle(end);
      // where the end's one line in sight ends: a part that starts there or below has wrapped out of sight
      const below = end.getBoundingClientRect().top + end.clientHeight - (Number.parseFloat(style.paddingBottom) || 0) - 1;
      const wrapped = (part: HTMLElement) => part.getClientRects().length > 0 && part.getBoundingClientRect().top >= below;
      const gap = end.querySelector<HTMLElement>(":scope > .k2-fbar-gap");
      const covered = gap !== null && gap.getClientRects().length > 0 && !wrapped(gap);
      const next = parts(end).map((part) => ({
        part,
        away: line && (part.classList.contains("k2-fbar-more") ? covered : wrapped(part)),
      }));
      for (const { part, away } of next) {
        part.toggleAttribute("data-k2-wrapped", away);
        part.inert = away;
      }
    };
    // Hiding a part also makes it inert and can release its focus. Do not start that cascade inside a resize
    // delivery: measure every part first, then write once in the next frame, as Tabs and Bar do (#5024).
    let frame = 0;
    const later = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        mark();
      });
    };
    const sizes = new ResizeObserver(later);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(end);
      for (const part of parts(end)) sizes.observe(part);
    };
    const content = new MutationObserver(() => {
      watch();
      later();
    });
    watch();
    content.observe(end, { childList: true, subtree: true, characterData: true });
    // The first frame must already hide wrapped parts, including the 4 px inside the tail's focus-ring padding.
    // Mount runs after attachment and outside resize delivery; subsequent measurements stay in the next frame.
    onMount(mark);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      content.disconnect();
    });
  };
  // The phone's one menu of how the list shows: the sort, the grouping, then the app's own choices (display).
  const viewSections = (): MenuEntry[] => {
    const sort = sortSection(props.query, props.state, t(), apply);
    const group = groupSection(props.query, props.state, t(), apply);
    return [...(sort ? [sort] : []), ...(group ? [group] : []), ...(props.display ?? [])];
  };
  /** "Ansicht" on the phone: the grouping and the display; the order keeps its own button beside it. */
  const phoneSections = (): MenuEntry[] => {
    const group = groupSection(props.query, props.state, t(), apply);
    return [...(group ? [group] : []), ...(props.display ?? [])];
  };

  // On the phone the statements stand with their × and "+ Filter" in the bar's one line. Where they have no room,
  // "+ Filter" gives way to its symbol first (`data-tight`, its word stays for assistive technology), then the filter
  // count alone opens the sheet (`data-crowded`). Measured with everything in place, so each step takes over only from
  // the width where the line would scroll; the server's picture shows the statements.
  let root: HTMLDivElement | undefined;
  const fit = () => {
    if (!root) return;
    if (search() !== undefined || only()) return;
    root.removeAttribute("data-tight");
    root.removeAttribute("data-crowded");
    if (!isPhone() || quiet() || props.variant === "toolbar" || shown().length === 0) return;
    const over = () => root!.scrollWidth > root!.clientWidth + 1;
    if (!over()) return;
    root.setAttribute("data-tight", "");
    // one statement never gives way to the count, which would say less: it shortens in its place, with its ×
    if (over() && shown().length > 1) root.setAttribute("data-crowded", "");
  };
  onMount(() => {
    if (!root) return;
    if (below()) {
      if (typeof ResizeObserver === "undefined") return;
      let wasCompact = compact();
      const observer = new ResizeObserver(() => {
        if (!root || wasCompact === compact()) return;
        wasCompact = compact();
        if (open() !== undefined) {
          setOpen(undefined);
          setDraft(undefined);
          root.querySelector<HTMLElement>(".k2-fbar-fold button")?.focus();
        }
      });
      observer.observe(root);
      onCleanup(() => observer.disconnect());
      return;
    }
    if (props.variant === "toolbar") {
      // A media query can hide the focused trigger and send focus to the body before its change event.
      const bar = root;
      let lost: Element | null = null;
      const remember = (event: FocusEvent) => {
        const from = event.target;
        lost = !event.relatedTarget && from instanceof Element && !from.getClientRects().length ? from : null;
      };
      bar.addEventListener("focusout", remember);
      onCleanup(() => bar.removeEventListener("focusout", remember));
      // The host can change the split while the window stays wide. Only hand off focus if its control disappears.
      const switchMode = (folded: boolean) => {
        const held = document.activeElement === document.body ? lost : document.activeElement;
        lost = null;
        if (sheet()) return;
        const hidden = bar.querySelector(folded ? ".k2-fbar-flow" : ".k2-fbar-phone-filter");
        const menu = hidden?.querySelector<HTMLButtonElement>('.k2-fbar-add > button[aria-expanded="true"]');
        if (!menu && !hidden?.contains(held) && open() === undefined) return;
        // Close through the trigger so the add menu cannot reappear when the toolbar widens again.
        menu?.click();
        setOpen(undefined);
        setDraft(undefined);
        focusToolbarFilter();
      };
      createEffect(on(compact, switchMode, { defer: true }));
      return;
    }
    if (search() !== undefined) {
      // CSS owns the layout from first paint. Only move focus when its current control disappears.
      const phone = matchMedia(phoneQuery);
      const switchMode = () => {
        if (!root) return;
        const flow = root.querySelector<HTMLElement>(".k2-fbar-flow");
        const funnel = root.querySelector<HTMLElement>(".k2-fbar-fold button");
        if (phone.matches) {
          if (flow?.contains(document.activeElement) || open() !== undefined) {
            setOpen(undefined);
            funnel?.focus();
          }
        } else if (document.activeElement === funnel) flow?.querySelector<HTMLElement>("button")?.focus();
      };
      phone.addEventListener("change", switchMode);
      onCleanup(() => phone.removeEventListener("change", switchMode));
      return;
    }
    if (typeof ResizeObserver === "undefined") return;
    // the bar's own width, and the statements' (a name that comes later makes them wider in place); measured in the
    // next frame, as the fit itself changes the statements' size and must not answer within the observer's own round
    let frame = 0;
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    onCleanup(() => cancelAnimationFrame(frame));
    fit();
    watch.observe(root);
    const flow = root.querySelector(":scope > .k2-fbar-flow");
    if (flow) watch.observe(flow);
    onCleanup(() => watch.disconnect());
  });
  createEffect(() => {
    if (!inColumn() || !root) return;
    let gone = false;
    // once the pane stands around the bar
    queueMicrotask(() => {
      if (gone || !root) return;
      hold = holdFilters(root, {
        set: () => untrack(set),
        query: () => untrack(filterText),
        editing: () => untrack(() => open() !== undefined || sheet() !== undefined || saving() !== undefined),
        stay: setStays,
      });
    });
    createEffect(
      on(
        () => [set(), open(), sheet(), saving()],
        () => hold?.update(),
        { defer: true },
      ),
    );
    createEffect(on(filterText, () => hold?.changed(), { defer: true }));
    onCleanup(() => {
      gone = true;
      hold?.stop();
      hold = undefined;
    });
  });
  createEffect(
    on(
      () => [displayed().length, quiet(), stateText(props.query, props.state), names(), open()],
      () => queueMicrotask(fit),
    ),
  );

  const statements = (
    <div class="k2-fbar-flow" data-slot="statements">
      <For each={displayed()}>
        {(key, index) => {
          const definition = () => props.query.fields[key];
          // A period's own popover can also present as a sheet, keeping its trigger and focus return.
          const viaFilterSheet = () => definition()?.kind !== "dateRange" && compact();
          const changeOpen = (next: boolean) => {
            if (next && viaFilterSheet()) return;
            setOpen(next ? key : undefined);
            // a draft whose value is on its way to the state stays; the state ends it
            if (!next && draft() === key && settling !== key) setDraft(undefined);
          };
          return (
            <Show when={definition()}>
              {(field) => (
                <span class="k2-fbar-item">
                  <Show when={props.fields === undefined && index() > 0}>
                    <span class="k2-fbar-and">{t().and}</span>
                  </Show>
                  <Statement
                    fieldKey={key}
                    label={
                      props.fields?.includes(key)
                        ? `${field().label}${filters()[key] === undefined ? "" : `: ${plain(values(key, field()))}`}`
                        : undefined
                    }
                    definition={field()}
                    parts={filters()[key] === undefined ? [] : sentence(key, field())}
                    draft={filters()[key] === undefined}
                    fixed={isDefault(key, field())}
                    open={open() === key}
                    phone={phone()}
                    compact={viaFilterSheet}
                    onPhone={() => openSheet({ field: key })}
                    onOpenChange={changeOpen}
                    onRemove={() => {
                      removeField(key);
                      if (draft() === key) setDraft(undefined);
                    }}
                  >
                    <Show
                      when={dateField(field())}
                      fallback={
                        <Editor
                          fieldKey={key}
                          definition={field()}
                          value={filters()[key]}
                          counts={props.counts?.[key]}
                          names={namesOf(key)}
                          onNames={(items) => remember(key, items)}
                          timeZone={timeZone()}
                          possible={(value) => canSet(key, value)}
                          onChange={(value) => setField(key, value)}
                          onRemove={
                            field().required === undefined || !isDefault(key, field())
                              ? () => {
                                  setOpen(undefined);
                                  removeField(key);
                                  setDraft(undefined);
                                }
                              : undefined
                          }
                        />
                      }
                    >
                      {(date) => datePanel(key, date(), () => changeOpen(false))}
                    </Show>
                  </Statement>
                </span>
              )}
            </Show>
          );
        }}
      </For>
      <Show when={!below() && !only() && (props.fields === undefined || fields().some(([key]) => !props.fields?.includes(key)))}>
        <span class="k2-fbar-add">
          {/* an action menu: in a head whose row has no room even for its symbol it folds into the "…" with its fields */}
          <ActionMenu variant={quiet() ? "text" : undefined} icon="plus" items={addEntries()}>
            {t().addFilter}
          </ActionMenu>
        </span>
      </Show>
      <Show when={filtersChanged()}>
        <span class="k2-fbar-reset">
          <Button variant="text" icon="filter-off" onClick={reset}>
            {t().reset}
          </Button>
        </span>
      </Show>
      {/* the note is its own container: its words stand only where at least 10 signs have room (v2.css) */}
      <Show when={props.note}>
        {(words) => (
          <span class="k2-fbar-note">
            <span class="k2-fbar-note-words">{words()}</span>
          </span>
        )}
      </Show>
    </div>
  );

  const endControls = () => (
    <>
      <Show when={hasTail()}>
        <div class="k2-fbar-tail" data-slot="end" ref={watchTail}>
          <Show when={search() === undefined && props.variant !== "toolbar" && quick()}>
            {(chip) => (
              <span class="k2-fbar-quick" data-link-alone={linkAlone(chip())}>
                {chip()}
              </span>
            )}
          </Show>
          <Show when={only() ? count() !== undefined : !below() && count()}>
            <span class="k2-fbar-results" role={only() ? undefined : "status"}>
              {count()}
            </span>
          </Show>
          <Show when={props.variant === "toolbar"} fallback={tail()}>
            <span class="k2-fbar-host-end">{tail()}</span>
          </Show>
          <For each={props.display}>
            {(section) => {
              const chosen = () => section.items.find((item) => item.value === section.choice);
              return (
                <span class="k2-fbar-display">
                  <Menu icon={chosen()?.icon} label={section.title} items={[section]}>
                    {chosen()?.label ?? section.title}
                  </Menu>
                </span>
              );
            }}
          </For>
          {/* in a head's row (quiet) the end keeps one line: once a part has no room, one menu holds the order, the
              grouping and the display; until then the end's last piece covers it (v2.css) */}
          <Show when={!only() && quiet() && viewSections().length > 0}>
            <span class="k2-fbar-gap" aria-hidden="true" />
            <span class="k2-fbar-more">
              <ActionMenu icon="adjustments-horizontal" label={t().view} items={viewSections()} />
            </span>
          </Show>
        </div>
      </Show>
      <Show when={props.views && props.views.stores.length > 0 ? props.views : undefined}>
        {(views) => (
          <div class="k2-fbar-end">
            <ViewMenu
              views={views()}
              changed={changed()}
              onSave={() => setSaving({ mode: "new" })}
              onRename={(view) => setSaving({ mode: "rename", view })}
              query={stateText(props.query, props.state)}
              onUpdate={async (view, query) => {
                const saved = await view.store.save({ key: view.key, label: view.label, query });
                views().onSaved?.(saved, view.store);
                return saved;
              }}
            />
          </div>
        )}
      </Show>
    </>
  );

  const bar = (
    <div
      ref={root}
      class="k2-fbar"
      data-k2-part="FilterBar"
      data-variant={props.variant}
      data-compact={props.variant === "toolbar" && props.compact ? "" : undefined}
      data-statements={props.statements}
      data-search={search() !== undefined ? "" : undefined}
      data-filtered={search() !== undefined && active().length > 0 ? "" : undefined}
      data-tail={hasTail() ? "" : undefined}
      data-quiet={quiet() ? "" : undefined}
      // one statement shortens in its place on a tight phone line instead of giving way to the count
      data-single={shown().length === 1 ? "" : undefined}
      data-many={props.variant === "toolbar" && shown().length >= 3 ? "" : undefined}
      data-view={props.display?.length ? "" : undefined}
      data-off={props.off ? "" : undefined}
      inert={props.off}
      role="group"
      aria-label={t().filters}
    >
      <Show
        when={below()}
        fallback={
          <>
            {/* the phone's way to the filters, the funnel: while none is set a symbol at the end of the row, beside the head's
          own deeds (Valentin 03.12.); once one is set, with the count, where the statements have no room. The sliders
          are the menu "Ansicht" (order, grouping, display), so the line never shows the same symbol twice */}
            <Show when={search() === undefined && props.variant !== "toolbar" && !only()}>
              <Show
                when={quiet()}
                fallback={
                  <Button variant="secondary" icon="filter" onClick={() => openSheet({})}>
                    {t().filterCount}
                    <span class="k2-fbar-n">{fieldCount()}</span>
                  </Button>
                }
              >
                <Button variant="ghost" icon="filter" label={t().filterCount} onClick={() => openSheet({})} />
              </Show>
            </Show>
            <Show when={search() === undefined && props.variant === "toolbar" && quick()}>{quick()}</Show>
            <Show when={search() !== undefined}>
              <div class="k2-fbar-search">{search()}</div>
            </Show>
            {statements}
            <Show when={search() !== undefined}>
              <span class="k2-fbar-fold">
                <Button variant="ghost" icon="filter" onClick={() => openSheet({})}>
                  {t().filterCount}
                  <Show when={fieldCount() > 0}>
                    <span class="k2-fbar-n">{fieldCount()}</span>
                  </Show>
                </Button>
              </span>
            </Show>
            <Show when={search() !== undefined && quick()}>
              <span class="k2-fbar-shortcut" data-link-alone={linkAlone(quick())}>
                {quick()}
              </span>
            </Show>
            {/* on the phone: the order opens the sheet at its place; the grouping and the display wait in "Ansicht" */}
            <Show when={!only()}>
              <OrderButtons query={props.query} state={props.state} onOpen={(display) => openSheet({ display })} />
            </Show>
            <Show when={!only() && phoneSections().length > 0}>
              <span class="k2-fbar-view">
                <Menu icon="adjustments-horizontal" label={t().view} items={phoneSections()} />
              </span>
            </Show>
            {endControls()}
            <Show when={search() === undefined && props.variant === "toolbar"}>
              <span class="k2-fbar-phone-filter" data-active={fieldCount() > 0 ? "" : undefined}>
                <Button variant="ghost" icon="filter" label={t().filterCount} onClick={() => openSheet({})} />
                <Show when={fieldCount() > 0}>
                  <span class="k2-fbar-active" aria-hidden="true" />
                </Show>
              </span>
            </Show>
          </>
        }
      >
        <div class="k2-fbar-line">
          <div class="k2-fbar-search">{search()}</div>
          {/* a list that offers a search alone has nothing to add */}
          <Show when={fields().length > 0}>
            <span class="k2-fbar-add">
              <ActionMenu variant="text" icon="filter" items={addEntries()}>
                {t().addFilter}
              </ActionMenu>
            </span>
            <span class="k2-fbar-fold" data-active={fieldCount() > 0 ? "" : undefined}>
              <Button variant="ghost" icon="filter" label={t().filterCount} onClick={() => openSheet({})} />
              <Show when={fieldCount() > 0}>
                <span class="k2-fbar-active" aria-hidden="true" />
              </Show>
            </span>
          </Show>
          <Show when={quick()}>
            <span class="k2-fbar-shortcut" data-link-alone={linkAlone(quick())}>
              {quick()}
            </span>
          </Show>
          {endControls()}
        </div>
        {statements}
      </Show>
      <Sheet
        open={filterSheet() !== undefined}
        place={filterSheet()}
        view={below()}
        display={below() ? props.display : undefined}
        onPlace={setSheet}
        onClose={closeSheet}
        query={props.query}
        state={props.state}
        icons={props.icons}
        counts={props.counts}
        namesOf={namesOf}
        onNames={remember}
        timeZone={timeZone()}
        canSet={canSet}
        canEdit={canEdit}
        changed={filtersChanged()}
        results={countStatus() ? undefined : (props.results ?? props.sheetResults)}
        countStatus={countStatus()}
        canSave={(props.views?.stores.some((store) => store.writable) ?? false) && changed()}
        onSave={() => {
          setSheet(undefined);
          setSaving({ mode: "new" });
        }}
        sentence={(key, definition) => plain(values(key, definition))}
        onField={setField}
        onSort={(value) => apply((params) => params.set("sort", value))}
        onGroup={(value) => apply(groupEdit(props.query, value ?? ""))}
        onReset={reset}
      />
      <periodSheet.Popup
        ref={(element) => {
          sheetPanel = element;
        }}
        class="k2-dialog k2-pop k2-period-pop"
        data-k2-part="Popover"
        backdrop={{ class: "k2-backdrop" }}
        initialFocus={() => firstValue(sheetPanel)}
      >
        <Show when={dateInSheet()}>
          {(current) => (
            <>
              <periodSheet.Title class="k2-pop-title k2-hidden-text">
                {period().choose({ label: current().definition.label })}
              </periodSheet.Title>
              {datePanel(current().key, current().definition, closeSheet)}
            </>
          )}
        </Show>
      </periodSheet.Popup>
      <Show when={props.views}>
        {(views) => (
          <SaveDialog
            open={saving() !== undefined}
            mode={saving()?.mode ?? "new"}
            view={saving()?.view}
            stores={views().stores}
            summary={[...active().map(([key, definition]) => plain(sentence(key, definition)))]}
            order={orderWords(props.query, props.state, t())}
            query={stateText(props.query, props.state)}
            onClose={() => setSaving(undefined)}
            onSaved={(view, store) => {
              setSaving(undefined);
              views().onSaved?.(view, store);
            }}
          />
        )}
      </Show>
    </div>
  );
  setBox(bar);
  return bar;
};

// ── Statement ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * One filter as a sentence: one surface, tinted in the app colour. The words are the button that opens the editor;
 * the small round × removes the filter. A required filter at its default is framed like a field and has no ×; a new
 * filter without a value is white with a dashed edge and does not apply yet. The outer size never changes.
 */
const Statement = (props: {
  fieldKey: string;
  label?: string;
  definition: ListQueryField;
  parts: readonly Part[];
  draft: boolean;
  fixed: boolean;
  open: boolean;
  phone: boolean;
  onOpenChange: (open: boolean) => void;
  /** On compact layouts the filter sheet edits other fields. A date presents its own sheet. */
  compact: () => boolean;
  onPhone: () => void;
  onRemove: () => void;
  children: JSX.Element;
}) => {
  const t = useFilterMessages();
  const period = usePeriodMessages();
  const date = () => props.definition.kind === "dateRange";
  const popover = usePopover(() => ({
    open: props.open,
    onOpenChange: props.onOpenChange,
    modal: date(),
    presentation: date() && props.phone ? "sheet" : "popover",
  }));
  let popup: HTMLElement | undefined;
  // a draft says what it will be, in the grammar of its kind: "Lagerort ist …", but "Preis …" (a range brings its own words)
  const draftWord = () => props.definition.op ?? (saysIs(props.definition) ? t().is : undefined);
  const words = () =>
    props.label ??
    (props.draft ? [props.definition.label, draftWord(), "…"].filter((word) => word !== undefined).join(" ") : plain(props.parts));
  const removable = () => props.label === undefined && !props.draft && (props.definition.required === undefined || !props.fixed);
  return (
    <span
      class="k2-stmt"
      data-k2-part="Statement"
      data-button={props.label !== undefined ? "" : undefined}
      data-open={props.open ? "" : undefined}
      data-fixed={props.fixed ? "" : undefined}
      data-draft={props.draft ? "" : undefined}
      data-removable={removable() ? "" : undefined}
    >
      <popover.Trigger
        class="k2-stmt-b"
        aria-label={props.label ?? t().edit({ sentence: words() })}
        title={words()}
        // On the phone the sheet opens after the whole tap (its click), so no part of the tap lands on the sheet; the
        // popover's own press handling is skipped there.
        onPointerDown={(event: PointerEvent) => props.compact() && event.preventDefault()}
        onClick={(event: MouseEvent) => {
          if (!props.compact()) return;
          event.preventDefault();
          props.onPhone();
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (!props.compact() || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          props.onPhone();
        }}
      >
        <Show
          when={props.label === undefined}
          fallback={
            <>
              {props.label}
              <Show when={props.parts.some((part) => part.missing)}>
                <Icon name="alert-triangle" label={t().unknownValue} />
              </Show>
              <Icon name="chevron-down" />
            </>
          }
        >
          <Show
            when={!props.draft}
            fallback={
              <>
                {props.definition.label} <span class="k2-stmt-op">{draftWord() === undefined ? "…" : `${draftWord()} …`}</span>
              </>
            }
          >
            <For each={props.parts}>
              {(part) =>
                part.value ? (
                  <b>
                    {part.text}
                    <Show when={part.missing}>
                      <Icon name="alert-triangle" label={t().unknownValue} />
                    </Show>
                  </b>
                ) : (
                  part.text
                )
              }
            </For>
          </Show>
        </Show>
      </popover.Trigger>
      <Show when={removable()}>
        <button
          type="button"
          class="k2-stmt-x"
          aria-label={t().removeFilter({ field: props.definition.label })}
          data-k2-tip={tipText()}
          onClick={props.onRemove}
        >
          <Icon name="x" />
        </button>
      </Show>
      <popover.Popup
        ref={(element: HTMLElement) => {
          popup = element;
        }}
        // the focus goes once, as the popover opens, to the first control of the values; nothing moves it later, so a
        // field the person is typing in keeps it
        initialFocus={() => firstValue(popup)}
        class={date() ? "k2-pop k2-period-pop" : "k2-pop k2-fpop"}
        data-k2-part="Popover"
        side="bottom"
        align="start"
        sideOffset={date() ? 6 : 4}
        collisionPadding={8}
      >
        <Show when={date()}>
          <popover.Title class="k2-pop-title k2-hidden-text">{period().choose({ label: props.definition.label })}</popover.Title>
        </Show>
        {props.children}
      </popover.Popup>
    </span>
  );
};

/**
 * The first control of an editor's values, where its focus goes when it opens: the search of a lookup, the option that
 * holds a list's tab stop, else the first preset, field or option; never "Entfernen" in the head.
 */
const firstValue = (root: HTMLElement | undefined): HTMLElement | null =>
  root?.querySelector<HTMLElement>(".k2-lookup-search input") ??
  root?.querySelector<HTMLElement>('[role="option"][tabindex="0"]:not([data-custom])') ??
  root?.querySelector<HTMLElement>('[data-day][tabindex="0"]') ??
  root?.querySelector<HTMLElement>('.k2-fed-presets .k2-btn, .k2-fed-field input, [role="option"]') ??
  null;

// ── Editors ────────────────────────────────────────────────────────────────────────────────────────────────────

type EditorProps = {
  fieldKey: string;
  definition: ListQueryField;
  value: unknown;
  counts?: Readonly<Record<string, number>>;
  names: ReadonlyMap<string, LookupItem>;
  onNames: (items: readonly LookupItem[]) => void;
  /** The zone points in time are entered in. */
  timeZone: string;
  /** Whether the address could hold this value: what could not is offered locked. */
  possible: (value: unknown) => boolean;
  /** Applies a value; `false` when the address cannot hold it (the editor then shows why, and nothing changes). */
  onChange: (value: unknown) => boolean;
  /** Takes the filter out, or returns a changed required filter to its default. */
  onRemove?: () => void;
  /** In the phone sheet: no head of its own (the sheet names the field). */
  bare?: boolean;
  /** In the phone sheet: "Von …" and "Bis …" of a period open their calendar as the sheet's next step. */
  onBound?: (bound: Bound) => void;
};

/** The editor of one field, inside the statement's popover or the phone sheet: head, then the values. */
const Editor = (props: EditorProps) => {
  const t = useFilterMessages();
  const [refused, setRefused] = createSignal(false);
  return (
    <div class="k2-fed" data-k2-part="FilterEditor">
      <Show when={!props.bare}>
        <div class="k2-fed-h">
          <span class="k2-fed-t" title={props.definition.label}>
            {props.definition.label}
          </span>
          <Show when={saysIs(props.definition)}>
            <span class="k2-fed-op">{props.definition.op ?? t().is}</span>
          </Show>
          <Show when={props.onRemove}>
            {(remove) => (
              <span class="k2-fed-end">
                <Button danger={false /* a filter goes, nothing is lost */} variant="text" onClick={() => remove()()}>
                  {props.definition.required === undefined ? t().remove : t().reset}
                </Button>
              </span>
            )}
          </Show>
        </div>
      </Show>
      <EditorBody
        {...props}
        onChange={(value) => {
          const applied = props.onChange(value);
          setRefused(!applied);
          return applied;
        }}
      />
      {/* ranges, periods and text say it at their own fields */}
      <Show
        when={refused() && (props.definition.kind === "choice" || props.definition.kind === "lookup" || props.definition.kind === "bool")}
      >
        <p class="k2-fed-error" data-flush="" role="alert">
          {t().valueRejected}
        </p>
      </Show>
    </div>
  );
};

const EditorBody = (props: EditorProps) => {
  const definition = props.definition;
  switch (definition.kind) {
    case "choice":
      if (definition.tree)
        return (
          <TreeOptions
            tree={definition.tree}
            label={definition.label}
            value={codes(props.value)}
            counts={definition.counts ? props.counts : undefined}
            onChange={props.onChange}
          />
        );
      return (
        <Options
          label={definition.label}
          options={definition.options}
          multiple={definition.multiple}
          value={codes(props.value)}
          counts={definition.counts ? props.counts : undefined}
          possible={(code) => {
            const chosen = codes(props.value);
            if (!definition.multiple) return props.possible(code);
            return props.possible(chosen.includes(code) ? chosen.filter((other) => other !== code) : [...chosen, code]);
          }}
          onChange={(next) => props.onChange(definition.multiple ? next : next[0])}
        />
      );
    case "lookup":
      return (
        <Lookup
          label={definition.label}
          value={codes(props.value)}
          known={[...props.names.values()]}
          load={async (query, context) => {
            const result = await definition.load(query, context);
            props.onNames(result.items);
            return result;
          }}
          resolve={async (values, context) => {
            const found = await definition.resolve(values, context);
            props.onNames(found);
            return found;
          }}
          limit={definition.limit}
          minChars={definition.minChars}
          onChange={(next) => props.onChange(definition.multiple ? next : next.at(-1))}
        />
      );
    case "numberRange":
      return (
        <RangeEditor
          definition={definition}
          value={noMemo(() => (isRange(props.value) ? props.value : undefined))}
          onChange={props.onChange}
        />
      );
    case "timeRange":
      return (
        <TimeRangeEditor
          definition={definition}
          value={periodValue(props.value)}
          timeZone={props.timeZone}
          possible={props.possible}
          onChange={props.onChange}
          onBound={props.onBound}
        />
      );
    case "bool":
      return (
        <Options
          label={definition.label}
          options={[
            { value: "yes", label: definition.labels.yes },
            { value: "no", label: definition.labels.no },
          ]}
          multiple={false}
          value={noMemo(() => (typeof props.value === "boolean" ? [props.value ? "yes" : "no"] : []))}
          possible={(code) => props.possible(code === "yes")}
          onChange={(next) => props.onChange(next[0] === undefined ? undefined : next[0] === "yes")}
        />
      );
    case "text":
      return (
        <TextEditor
          label={definition.label}
          value={noMemo(() => (typeof props.value === "string" ? props.value : ""))}
          onChange={props.onChange}
        />
      );
  }
};

const TreeOptions = (props: {
  tree: ReturnType<typeof choiceTree>;
  label: string;
  value: readonly string[];
  counts?: Readonly<Record<string, number>>;
  onChange: (value: readonly string[]) => boolean;
}) => {
  const t = useFilterMessages();
  const [search, setSearch] = createSignal("");
  const selection = createMemo(() => props.tree.selection(props.value));
  // A match keeps its ancestors for context. A partial selection marks its ancestors mixed.
  const ancestors = (values: Set<string>) => {
    for (let i = props.tree.rows.length - 1; i >= 0; i--) {
      const { option } = props.tree.rows[i]!;
      if (option.parent !== undefined && values.has(option.value)) values.add(option.parent);
    }
    return values;
  };
  const marked = createMemo(() => ancestors(new Set(selection().roots)));
  const visible = createMemo(() => {
    const term = search().trim().toLowerCase();
    if (!term) return props.tree.rows;
    const matches = ancestors(
      new Set(props.tree.rows.filter(({ option }) => option.label.toLowerCase().includes(term)).map(({ option }) => option.value)),
    );
    return props.tree.rows.filter(({ option }) => matches.has(option.value));
  });
  const label = () => t().search({ field: props.label });
  return (
    <div class="k2-fed-body">
      <Input type="search" label={label()} placeholder={label()} icon="search" value={search()} onInput={setSearch} />
      <div class="k2-opt-tree" role="group" aria-label={props.label}>
        <For
          each={visible()}
          fallback={
            <div role="status">
              <QuietState text={t().noMatch} />
            </div>
          }
        >
          {({ option: { value, parent, label }, depth }) => (
            <div class="k2-opt" style={{ "--k2-depth": depth }}>
              <Check
                checked={selection().included.has(value) || (marked().has(value) ? "mixed" : false)}
                disabled={parent !== undefined && selection().included.has(parent)}
                label={
                  <>
                    {label}
                    <Show when={props.counts?.[value] !== undefined}>
                      <span class="k2-opt-count">{props.counts?.[value]}</span>
                    </Show>
                  </>
                }
                onChange={(on) =>
                  props.onChange(on ? props.tree.selection([...props.value, value]).roots : props.value.filter((code) => code !== value))
                }
              />
            </div>
          )}
        </For>
      </div>
      <Show when={props.counts}>
        <p class="k2-fed-hint">{t().countsHint}</p>
      </Show>
    </div>
  );
};

/** Fixed values: the ui-sdk listbox, several (checks) or one (a tick), with counts at the end when the app gives them. */
const Options = (props: {
  label: string;
  options: readonly ListQueryOption[];
  multiple: boolean;
  value: readonly string[];
  counts?: Readonly<Record<string, number>>;
  /** Whether choosing (or, with several, ticking) this value is possible; an impossible one is locked. */
  possible?: (value: string) => boolean;
  onChange: (value: string[]) => void;
}) => {
  const t = useFilterMessages();
  const hint = createUniqueId();
  const locked = (value: string) => props.possible !== undefined && !props.value.includes(value) && !props.possible(value);
  const anyLocked = () => props.options.some((option) => locked(option.value));
  const list = useListbox(() => ({
    multiple: props.multiple,
    value: props.multiple ? [...props.value] : (props.value[0] ?? null),
    // "" is a value of its own ("Keine Gruppen"), not "nothing chosen"
    onValueChange: (next) => props.onChange(Array.isArray(next) ? next : next === null || next === undefined ? [] : [next]),
  }));
  return (
    <>
      <list.Root class="k2-opts" aria-label={props.label} aria-describedby={anyLocked() ? hint : undefined}>
        <For each={props.options}>
          {(option) => {
            const on = () => props.value.includes(option.value);
            return (
              <list.Item
                class="k2-opt"
                value={option.value}
                label={option.label}
                disabled={locked(option.value)}
                aria-describedby={locked(option.value) ? hint : undefined}
                data-zero={props.counts?.[option.value] === 0 ? "" : undefined}
              >
                <Show
                  when={props.multiple}
                  fallback={
                    <span class="k2-opt-tick" aria-hidden="true">
                      <Show when={on()}>
                        <Icon name="check" />
                      </Show>
                    </span>
                  }
                >
                  <span class="k2-check" data-checked={on() ? "" : undefined} aria-hidden="true">
                    <Show when={on()}>
                      <Icon name="check" />
                    </Show>
                  </span>
                </Show>
                <span class="k2-opt-label">{option.label}</span>
                <Show when={props.counts?.[option.value] !== undefined}>
                  <span class="k2-opt-count">{props.counts?.[option.value]}</span>
                </Show>
              </list.Item>
            );
          }}
        </For>
      </list.Root>
      {/* why some values are locked, and what frees them; the locked options point here */}
      <Show when={anyLocked()}>
        <p class="k2-fed-hint" id={hint}>
          {t().addressFull}
        </p>
      </Show>
      <Show when={props.counts}>
        <p class="k2-fed-hint">{t().countsHint}</p>
      </Show>
    </>
  );
};

/** A plain number or text field of the editor, which applies on Enter or when it is left, never per key. */
const EditField = (props: {
  label: string;
  /** The editor's head or the phone sheet already names the field: the label stays the field's name, unseen. */
  labelHidden?: boolean;
  value: string;
  type: "text" | "number";
  unit?: string;
  invalid?: boolean;
  /** `unreadable`: the browser could not read what was typed (such as "1e" in a number field), which it shows as "". */
  onCommit: (value: string, unreadable: boolean) => void;
}) => (
  <label class="k2-fed-field">
    <span class={props.labelHidden ? "k2-hidden-text" : "k2-fed-label"}>{props.label}</span>
    <span class="k2-input">
      <input
        type={props.type}
        value={props.value}
        inputmode={props.type === "number" ? "decimal" : undefined}
        aria-invalid={props.invalid ? "true" : undefined}
        onChange={(event) => props.onCommit(event.currentTarget.value, event.currentTarget.validity.badInput)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposingKey(event))
            props.onCommit(event.currentTarget.value, event.currentTarget.validity.badInput);
        }}
      />
      <Show when={props.unit}>
        <span class="k2-fed-unit">{props.unit}</span>
      </Show>
    </span>
  </label>
);

const RangeEditor = (props: {
  definition: Extract<ListQueryField, { kind: "numberRange" }>;
  value?: NumberRange;
  onChange: (value: unknown) => boolean;
}) => {
  const t = useFilterMessages();
  const format = useFormats(() => "UTC");
  const [min, setMin] = createSignal(props.value?.min?.toString() ?? "");
  const [max, setMax] = createSignal(props.value?.max?.toString() ?? "");
  const [rejected, setRejected] = createSignal(false);
  // The fields follow the filter when it changes elsewhere (Zurücksetzen, back, a preset); what is typed and not yet
  // applied stays until then.
  createEffect(
    on(
      () => `${props.value?.min ?? ""}..${props.value?.max ?? ""}`,
      () => {
        setMin(props.value?.min?.toString() ?? "");
        setMax(props.value?.max?.toString() ?? "");
        setRejected(false);
      },
      { defer: true },
    ),
  );
  const number = (text: string) => (text.trim() === "" ? undefined : Number(text.replace(",", ".")));
  const invalid = () => {
    const low = number(min());
    const high = number(max());
    return low !== undefined && high !== undefined && low > high;
  };
  const commit = () => {
    setRejected(false);
    if (invalid()) return;
    const low = number(min());
    const high = number(max());
    const unreadable = (value: number | undefined) => value !== undefined && !Number.isFinite(value);
    if (unreadable(low) || unreadable(high)) {
      setRejected(true);
      return;
    }
    setRejected(!props.onChange(low === undefined && high === undefined ? undefined : { min: low, max: high }));
  };
  const unit = () => (props.definition.unit ? ` ${props.definition.unit}` : "");
  const presetLabel = (range: NumberRange) => {
    const show = (amount: number) => `${format().number(amount)}${unit()}`;
    if (range.min !== undefined && range.min === range.max) return t().is + " " + show(range.min);
    if (range.min !== undefined && range.max !== undefined) return t().between({ min: show(range.min), max: show(range.max) });
    if (range.min !== undefined) return `${t().from} ${show(range.min)}`;
    return range.max !== undefined ? `${t().upTo} ${show(range.max)}` : "";
  };
  return (
    <div class="k2-fed-body">
      <Show when={props.definition.presets.length > 0}>
        <div class="k2-fed-presets">
          <For each={props.definition.presets}>
            {(range) => (
              <Button
                pressed={props.value?.min === range.min && props.value?.max === range.max}
                onClick={() => {
                  setMin(range.min?.toString() ?? "");
                  setMax(range.max?.toString() ?? "");
                  setRejected(!props.onChange(range));
                }}
              >
                {presetLabel(range)}
              </Button>
            )}
          </For>
        </div>
      </Show>
      <div class="k2-fed-range">
        <EditField
          label={t().from_}
          type="number"
          value={min()}
          unit={props.definition.unit}
          invalid={invalid() || rejected()}
          onCommit={(text, unreadable) => {
            if (unreadable) return setRejected(true);
            setMin(text);
            commit();
          }}
        />
        <span class="k2-fed-dash" aria-hidden="true">
          –
        </span>
        <EditField
          label={t().to}
          type="number"
          value={max()}
          unit={props.definition.unit}
          invalid={invalid() || rejected()}
          onCommit={(text, unreadable) => {
            if (unreadable) return setRejected(true);
            setMax(text);
            commit();
          }}
        />
      </div>
      <Show when={invalid() || rejected()}>
        <p class="k2-fed-error" role="alert">
          {invalid() ? t().rangeInvalid : t().valueRejected}
        </p>
      </Show>
    </div>
  );
};

type Bound = "from" | "to";
/** Why a bound did not apply: a wall time the clocks jump over, "Von" after "Bis", or a value the address refuses. */
type BoundError = "missing" | "invalid" | "rejected";

/**
 * The bounds of a time range as the picker shows them, and the period one picked bound makes. A minute
 * of the address (UTC) shows as the wall time of the app's zone and goes back from it. A bound that was not changed
 * keeps its instant, also when its wall time exists twice; a wall time that does not exist is refused.
 */
const timeBounds = (value: PeriodValue | undefined, timeZone: string) => {
  const range = value?.kind === "range" ? value : undefined;
  const toWall = (text: string | undefined) => {
    if (!text) return undefined;
    const moment = Date.parse(text.replace(/Z$/, ":00Z"));
    return Number.isNaN(moment) ? undefined : wallTime(moment, timeZone);
  };
  const fromWall = (text: string, original: string | undefined): { value?: string; missing?: true } => {
    if (original !== undefined && text === toWall(original)) return { value: original };
    const moment = fromWallTime(text, timeZone);
    return moment === undefined ? { missing: true } : { value: `${new Date(moment).toISOString().slice(0, 16)}Z` };
  };
  return {
    wall: (bound: Bound) => toWall(range?.[bound]),
    /** The period after one bound was picked (`undefined` takes it out), or why it cannot be. */
    with: (bound: Bound, text: string | undefined): { value: PeriodValue | undefined } | { error: BoundError } => {
      const other: Bound = bound === "from" ? "to" : "from";
      const picked = text === undefined ? {} : fromWall(text, range?.[bound]);
      if (picked.missing) return { error: "missing" };
      const ends = { [bound]: picked.value, [other]: range?.[other] } as { from?: string; to?: string };
      if (ends.from !== undefined && ends.to !== undefined && ends.from > ends.to) return { error: "invalid" };
      return { value: ends.from === undefined && ends.to === undefined ? undefined : { kind: "range", from: ends.from, to: ends.to } };
    },
  };
};

const boundError = (error: BoundError, t: FilterMessages) =>
  error === "missing" ? t.timeMissing : error === "invalid" ? t.rangeInvalid : t.valueRejected;

/**
 * The calendar of one bound: a day and time apply through the address like every other
 * change. What does not apply says why under the calendar, which stays open; what applies calls `onDone`.
 */
const BoundPicker = (props: {
  definition: TimeRangeField;
  value?: PeriodValue;
  bound: Bound;
  timeZone: string;
  onChange: (value: unknown) => boolean;
  onDone: () => void;
  /** The phone sheet: the focus waits for a tap, as everywhere in the sheet. */
  sheet?: boolean;
}) => {
  const t = useFilterMessages();
  const [error, setError] = createSignal<BoundError>();
  const bounds = () => timeBounds(props.value, props.timeZone);
  const apply = (text: string | undefined) => {
    const next = bounds().with(props.bound, text);
    if ("error" in next) return setError(next.error);
    if (!props.onChange(next.value)) return setError("rejected");
    setError(undefined);
    props.onDone();
  };
  return (
    <DatePicker
      value={bounds().wall(props.bound)}
      time
      defaultTime={props.bound === "to" ? "23:59" : "00:00"}
      timeZone={props.timeZone}
      label={`${props.definition.label} ${props.bound === "from" ? t().from_ : t().to}`}
      error={error() && boundError(error()!, t())}
      autoFocus={!props.sheet}
      onPick={apply}
      onClear={() => apply(undefined)}
    />
  );
};

/** "Von …" or "Bis …" with its value: a menu entry that opens its calendar beside the editor, like a submenu. */
const BoundEntry = (props: {
  label: string;
  shown?: string;
  /** On the phone the calendar is the sheet's next step instead. */
  onStep?: () => void;
  children: (close: () => void) => JSX.Element;
}) => {
  const [open, setOpen] = createSignal(false);
  const popover = usePopover(() => ({ open: open(), onOpenChange: setOpen }));
  const face = (
    <>
      <span class="k2-mi-label">{props.label}</span>
      <span class="k2-mi-meta" data-set={props.shown ? "" : undefined}>
        {props.shown ?? "…"}
      </span>
      <Icon name="chevron-right" />
    </>
  );
  return (
    <Show
      when={!props.onStep}
      fallback={
        <button type="button" class="k2-mi" onClick={() => props.onStep?.()}>
          {face}
        </button>
      }
    >
      <popover.Trigger
        class="k2-mi"
        data-open={open() ? "" : undefined}
        onKeyDown={(event: KeyboardEvent) => {
          // the key of a submenu: to the side opens it
          if (event.key !== "ArrowRight") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {face}
      </popover.Trigger>
      <popover.Popup class="k2-pop k2-dpop" data-k2-part="Popover" side="right" align="start" sideOffset={4} collisionPadding={8}>
        {props.children(() => setOpen(false))}
      </popover.Popup>
    </Show>
  );
};

const TimeRangeEditor = (props: {
  definition: TimeRangeField;
  value?: PeriodValue;
  timeZone: string;
  possible: (value: unknown) => boolean;
  onChange: (value: unknown) => boolean;
  onBound?: (bound: Bound) => void;
}) => {
  const t = useFilterMessages();
  const format = useFormats(() => props.timeZone);
  const range = () => (props.value?.kind === "range" ? props.value : undefined);
  const [rejected, setRejected] = createSignal(false);
  createEffect(
    on(
      () => `${props.value?.kind}:${encode(props.definition, props.value) ?? ""}`,
      () => setRejected(false),
      { defer: true },
    ),
  );
  const shown = (bound: Bound) => {
    const text = range()?.[bound];
    if (!text) return undefined;
    return format().minute(text);
  };
  return (
    <div class="k2-fed-body" data-flush="">
      <Options
        label={props.definition.label}
        options={props.definition.presets}
        multiple={false}
        value={noMemo(() => (props.value?.kind === "preset" ? [props.value.preset] : []))}
        possible={(preset) => props.possible({ kind: "preset", preset })}
        onChange={(next) => {
          if (next[0]) setRejected(!props.onChange({ kind: "preset", preset: next[0] }));
          else if (props.definition.required === undefined) setRejected(!props.onChange(undefined));
        }}
      />
      <Show when={props.definition.custom}>
        <div class="k2-fed-sub">{t().customRange}</div>
        <div class="k2-fed-bounds" role="group" aria-label={t().customRange}>
          <For each={["from", "to"] as const}>
            {(bound) => (
              <BoundEntry
                label={bound === "from" ? t().from_ : t().to}
                shown={shown(bound)}
                onStep={props.onBound && (() => props.onBound?.(bound))}
              >
                {(close) => (
                  <BoundPicker
                    definition={props.definition}
                    value={props.value}
                    bound={bound}
                    timeZone={props.timeZone}
                    onChange={props.onChange}
                    onDone={close}
                  />
                )}
              </BoundEntry>
            )}
          </For>
        </div>
      </Show>
      {/* a preset the address cannot hold says so here; a bound says it at its calendar */}
      <Show when={rejected()}>
        <p class="k2-fed-error" role="alert">
          {t().valueRejected}
        </p>
      </Show>
    </div>
  );
};

const TextEditor = (props: { label: string; value: string; onChange: (value: unknown) => boolean }) => {
  const t = useFilterMessages();
  const [rejected, setRejected] = createSignal(false);
  return (
    <div class="k2-fed-body">
      <EditField
        label={props.label}
        labelHidden
        type="text"
        value={props.value}
        invalid={rejected()}
        onCommit={(text, unreadable) => setRejected(unreadable || !props.onChange(text.trim() || undefined))}
      />
      <Show when={rejected()}>
        <p class="k2-fed-error" role="alert">
          {t().valueRejected}
        </p>
      </Show>
    </div>
  );
};

// ── Sort and group ─────────────────────────────────────────────────────────────────────────────────────────────

/** `group`: the chosen grouping's label; `head`: its words in the head ("Nach Tag"), absent for none. */
type OrderWords = { sort?: string; group?: string; head?: string };

/**
 * Writes a grouping into the address as the query reads it: under its parameter (`groupParam`), and none as `none`
 * where the list groups by default (`groupDefault`); `""` is no grouping.
 */
const groupEdit =
  <F extends Fields, S extends string, G extends string>(query: ListQuery<F, S, G>, value: string) =>
  (params: URLSearchParams) => {
    const name = query.groupParam ?? "group";
    if (value) params.set(name, value);
    else if (query.groupDefault !== undefined) params.set(name, LIST_QUERY_NO_GROUP);
    else params.delete(name);
  };

const directionWord = (direction: "asc" | "desc") => (direction === "desc" ? "↓" : "↑");

/** The sort and the grouping in words: "Preis ↓", "Lagerort"; a fixed sort says its own words. */
const orderWords = <F extends Fields, S extends string, G extends string>(
  query: ListQuery<F, S, G>,
  state: ListQueryState<F, S, G>,
  t: FilterMessages,
): OrderWords => {
  const sort = query.sort;
  const groups: Readonly<Record<string, { label: string; head?: string }>> = query.group ?? {};
  const options: Readonly<Record<string, { label: string }>> = sort.fixed ? {} : sort.options;
  const sortLabel = sort.fixed
    ? sort.fixed.label
    : `${options[state.sort.field]?.label ?? state.sort.field} ${directionWord(state.sort.direction)}`;
  if (state.group === undefined) return { sort: sortLabel };
  const group = groups[state.group];
  const label = group?.label ?? state.group;
  return { sort: sortLabel, group: label, head: group?.head ?? t.groupBy({ field: label }) };
};

/** The entries of the sort menu: each field in each of its directions. */
const sortEntries = <F extends Fields, S extends string, G extends string>(query: ListQuery<F, S, G>, t: FilterMessages) => {
  if (query.sort.fixed) return [];
  const options: Readonly<Record<string, { label: string; directions?: readonly ("asc" | "desc")[] }>> = query.sort.options;
  return Object.entries(options).flatMap(([key, option]) =>
    (option.directions ?? (["asc", "desc"] as const)).map((direction) => ({
      value: `${key}.${direction}`,
      label: `${option.label} ${directionWord(direction)}`,
    })),
  );
};

const groupEntries = <F extends Fields, S extends string, G extends string>(query: ListQuery<F, S, G>, t: FilterMessages) => {
  const groups: Readonly<Record<string, { label: string }>> = query.group ?? {};
  return [{ value: "", label: t.noGroups }, ...Object.entries(groups).map(([key, group]) => ({ value: key, label: group.label }))];
};

/**
 * The sort as a section of a menu with one choice; a choice whose state the address cannot hold is locked, so a choice
 * never drops the filters. `ListOrder` and the phone's menu "Ansicht" share it.
 */
const sortSection = <F extends Fields, S extends string, G extends string>(
  query: ListQuery<F, S, G>,
  state: ListQueryState<F, S, G>,
  t: FilterMessages,
  change: (edit: (params: URLSearchParams) => void) => unknown,
): MenuSection | undefined => {
  if (query.sort.fixed) return undefined;
  const edit = (value: string) => (params: URLSearchParams) => params.set("sort", value);
  return {
    title: t.sort,
    choice: `${state.sort.field}.${state.sort.direction}`,
    onChoose: (value) => change(edit(value)),
    items: sortEntries(query, t).map((entry) => ({
      label: entry.label,
      value: entry.value,
      disabled: !follow(query, state, edit(entry.value)),
    })),
  };
};

/** The grouping as a section of a menu with one choice, locked as the sort is; nothing when the list has no groups. */
const groupSection = <F extends Fields, S extends string, G extends string>(
  query: ListQuery<F, S, G>,
  state: ListQueryState<F, S, G>,
  t: FilterMessages,
  change: (edit: (params: URLSearchParams) => void) => unknown,
): MenuSection | undefined => {
  const entries = groupEntries(query, t);
  if (entries.length < 2) return undefined;
  const edit = (value: string) => groupEdit(query, value);
  return {
    title: t.group,
    choice: state.group ?? "",
    onChoose: (value) => change(edit(value)),
    items: entries.map((entry) => ({ label: entry.label, value: entry.value, disabled: !follow(query, state, edit(entry.value)) })),
  };
};

export type ListOrderProps<F extends Fields, S extends string, G extends string> = {
  query: ListQuery<F, S, G>;
  state: ListQueryState<F, S, G>;
  /** Show the sort and grouping signs, including in a quiet FilterBar; by default the bar decides. */
  icons?: boolean;
  /** Use "icon" next to a tile switch, or false when the table headers sort the same query. */
  sort?: "icon" | false;
  /** `false`: the sort alone; the app offers the grouping in a control of its own, such as a board's columns. */
  grouping?: boolean;
  /** Matches FilterBar. Use "manual" when the application owns the URL. */
  history?: "manual" | "replace" | "push";
  /** Requested sort or group. */
  onChange: (state: ListQueryState<F, S, G>) => void;
};

/**
 * The sort and the grouping of a list in words, for the `filters` place of its `StatusRow`: "⇅ Preis ↓ ▾" and "Nach
 * Lagerort ▾", each a menu with one choice. A fixed sort is text. On the phone they leave with the status row's
 * filters and stand in the filter bar instead.
 */
export const ListOrder = <F extends Fields, S extends string, G extends string>(incoming: ListOrderProps<F, S, G>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useFilterMessages();
  // a choice whose state the address cannot hold is locked in the menu, so a choice never drops the filters
  const change = (edit: (params: URLSearchParams) => void) => {
    const next = follow(props.query, props.state, edit);
    if (!next) return;
    if (!isServer && props.history !== "manual") {
      const text = props.query.serialize(next, location.search).toString();
      const url = `${location.pathname}${text ? `?${text}` : ""}${location.hash}`;
      navigate(url, { replace: props.history !== "push", scroll: "manual", viewTransition: false, state: history.state });
    }
    props.onChange(next);
  };
  const words = createMemo(() => orderWords(props.query, props.state, t()));
  const groups = createMemo(() => (props.grouping === false ? undefined : groupSection(props.query, props.state, t(), change)));
  // in a quiet FilterBar (nothing set, in its head's row) the order and the grouping are quiet words, as the count beside
  // them: "41 offen · Fällig ↑ · Nach Tag" (mockup v6)
  const place = useContext(OrderPlace);
  const shortcut = () => place?.() === "shortcut" && props.sort === false && props.icons !== false && !!groups();
  const variant = () => (place?.() === "quiet" ? "text" : undefined);
  const icon = (name: string) => ((props.icons ?? place?.() !== "quiet") ? name : undefined);
  // without a choice of order or grouping nothing stands there, so the end of a bar that holds only this is empty
  const shows = () => (props.sort !== false && (props.sort !== "icon" || !props.query.sort.fixed)) || groups() !== undefined;
  // `values={[]}`: a menu keeps room for every value it can show; these two are as wide as the one they show
  return (
    <Show when={shows()}>
      <span class="k2-order" data-k2-part="ListOrder" data-group-button={shortcut() ? (words().group ? "active" : "") : undefined}>
        <Show when={props.sort !== false}>
          <Show
            when={sortSection(props.query, props.state, t(), change)}
            fallback={
              <Show when={props.sort !== "icon"}>
                <span class="k2-order-fixed">
                  <Icon name="arrows-sort" />
                  {words().sort}
                </span>
              </Show>
            }
          >
            {(section) => (
              <Show
                when={props.sort === "icon"}
                fallback={
                  <Menu variant={variant()} icon={icon("arrows-sort")} label={t().sort} items={[section()]} values={[]}>
                    {words().sort}
                  </Menu>
                }
              >
                <Menu icon="arrows-sort" label={`${t().sort} · ${words().sort}`} items={[section()]} />
              </Show>
            )}
          </Show>
        </Show>
        <Show when={groups()}>
          {(section) => (
            <GroupingMenu
              variant={shortcut() ? "ghost" : variant()}
              icon={icon("stack-2")}
              name={shortcut() && words().group ? t().group : undefined}
              label={t().group}
              items={[section()]}
              values={[]}
            >
              {shortcut() ? (words().group ?? t().groupAction) : (words().head ?? t().noGroups)}
            </GroupingMenu>
          )}
        </Show>
      </span>
    </Show>
  );
};

/** On the phone: the order at the end of the bar's line, opening the sheet at its place (the grouping is in "Ansicht"). */
const OrderButtons = <F extends Fields, S extends string, G extends string>(props: {
  query: ListQuery<F, S, G>;
  state: ListQueryState<F, S, G>;
  onOpen: (display: "sort" | "group") => void;
}) => {
  const t = useFilterMessages();
  const words = () => orderWords(props.query, props.state, t());
  return (
    // A fixed order offers nothing to change: without its button the place would still take 24 px from the row.
    <Show when={!props.query.sort.fixed}>
      <span class="k2-fbar-order">
        <Button icon="arrows-sort" onClick={() => props.onOpen("sort")}>
          {words().sort}
        </Button>
      </span>
    </Show>
  );
};

// ── Views ──────────────────────────────────────────────────────────────────────────────────────────────────────

const scopeIcon = { device: "device-desktop", person: "user", app: "users" } as const;

/** The icon a saved view carries on its tab: a person for "für mich", a device for "auf diesem Gerät". */
export const viewIcon = (scope: ViewStore["scope"] | undefined): string | undefined =>
  scope === "person" ? scopeIcon.person : scope === "device" ? scopeIcon.device : undefined;

const ViewMenu = (props: {
  views: FilterBarViews;
  changed: boolean;
  onSave: () => void;
  onRename: (view: { key: string; label: string; query: string; store: ViewStore }) => void;
  /** The state shown, as the query an update writes. */
  query: string;
  /** Writes `query` into the view; a retry writes the same view and query again. */
  onUpdate: (view: { key: string; label: string; query: string; store: ViewStore }, query: string) => Promise<SavedListView>;
}) => {
  const t = useFilterMessages();
  const toast = useToast();
  const current = () => props.views.current;
  const own = () => {
    const view = current();
    const store = view?.scope ? props.views.stores.find((candidate) => candidate.scope === view.scope) : undefined;
    return view && store ? { key: view.key, label: view.label, query: view.query, store } : undefined;
  };
  const writable = () => props.views.stores.some((store) => store.writable);
  /** Runs a deed on a store; when it fails, a short toast names what failed and offers to run the same deed again. */
  const attempt = async (deed: () => Promise<unknown>, kind: "update" | "delete"): Promise<void> => {
    try {
      await deed();
    } catch {
      const retry = () => attempt(deed, kind);
      if (kind === "update") toast(t().updateFailed, { status: "bad", retry });
      else toast(t().deleteFailed, { status: "bad", retry });
    }
  };
  const items = (): MenuEntry[] => {
    const view = current();
    const mine = own();
    const deeds: MenuItem[] = [
      {
        label: t().saveAsNew,
        icon: "bookmark-plus",
        disabled: !props.changed || !writable(),
        meta: props.changed ? undefined : t().nothingChanged,
        onClick: props.onSave,
      },
    ];
    if (mine) {
      deeds.push({
        label: t().updateView({ name: mine.label }),
        icon: "device-floppy",
        disabled: !props.changed || !mine.store.writable,
        meta: !mine.store.writable ? t().notAllowed : props.changed ? undefined : t().nothingChanged,
        onClick: () => {
          // the write is fixed when it is asked for: a retry writes this view and this query, whatever the list shows then
          const query = props.query;
          return attempt(() => props.onUpdate(mine, query), "update");
        },
      });
    }
    deeds.push({
      label: t().copyLink,
      icon: "link",
      onClick: async () => {
        await navigator.clipboard?.writeText(location.href);
        toast(t().linkCopied);
      },
    });
    const entries: MenuEntry[] = [
      view
        ? { title: props.changed ? t().viewChanged({ name: view.label }) : t().viewNamed({ name: view.label }), items: deeds }
        : { title: t().view, items: deeds },
    ];
    if (mine?.store.writable) {
      entries.push(
        { label: t().renameView({ name: mine.label }), icon: "pencil", onClick: () => props.onRename(mine) },
        {
          label: t().deleteView({ name: mine.label }),
          icon: "trash",
          danger: true,
          onClick: () =>
            attempt(async () => {
              await mine.store.remove(mine.key);
              props.views.onRemoved?.(mine.key, mine.store);
              toast(t().deleted({ name: mine.label }));
            }, "delete"),
        },
      );
    }
    return entries;
  };
  return (
    <Menu variant="text" icon="bookmark" label={t().view} items={items()}>
      {t().view}
    </Menu>
  );
};

const scopeWords = (scope: ViewStore["scope"], t: FilterMessages) =>
  scope === "device"
    ? { label: t.scopeDevice, hint: t.scopeDeviceHint }
    : scope === "person"
      ? { label: t.scopePerson, hint: t.scopePersonHint }
      : { label: t.scopeApp, hint: t.scopeAppHint };

const SaveDialog = (props: {
  open: boolean;
  mode: "new" | "rename";
  view?: { key: string; label: string; query: string; store: ViewStore };
  stores: readonly ViewStore[];
  summary: readonly string[];
  order: OrderWords;
  query: string;
  onClose: () => void;
  onSaved: (view: SavedListView, store: ViewStore) => void;
}) => {
  const t = useFilterMessages();
  const toast = useToast();
  const writable = () => props.stores.filter((store) => store.writable);
  const [name, setName] = createSignal("");
  const [scope, setScope] = createSignal<ViewStore["scope"]>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        setName(props.mode === "rename" ? (props.view?.label ?? "") : "");
        setScope(props.view?.store.scope ?? writable()[0]?.scope);
        setError(undefined);
        setBusy(false);
      },
    ),
  );
  const store = () =>
    props.mode === "rename" ? props.view?.store : props.stores.find((candidate) => candidate.scope === scope() && candidate.writable);
  const submit = async () => {
    const target = store();
    const label = name().trim();
    if (!target || !label || busy()) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = await target.save(
        // renaming changes the name only: the view keeps the query it holds, whatever the list shows now
        props.mode === "rename" && props.view ? { key: props.view.key, label, query: props.view.query } : { label, query: props.query },
      );
      toast(t().saved({ name: saved.label }));
      props.onSaved(saved, target);
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : t().saveFailed);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={props.mode === "rename" ? t().renameTitle : t().saveTitle}
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      foot={
        <>
          <Button onClick={() => props.onClose()}>{t().cancel}</Button>
          <Button variant="primary" busy={busy()} disabled={!name().trim() || !store()} onClick={() => void submit()}>
            {t().save}
          </Button>
        </>
      }
    >
      <Field label={t().name} hint={t().nameHint} error={error()}>
        <Input
          value={name()}
          onInput={setName}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </Field>
      <Show when={props.mode === "new" && props.stores.length > 1}>
        <div class="k2-fsave-scopes" role="radiogroup" aria-label={t().whoSees}>
          <span class="k2-fed-label">{t().whoSees}</span>
          <For each={props.stores}>
            {(candidate) => {
              const words = () => scopeWords(candidate.scope, t());
              return (
                <label class="k2-choice" data-disabled={candidate.writable ? undefined : ""}>
                  <span class="k2-mark">
                    <input
                      class="k2-mark-input"
                      type="radio"
                      name="k2-view-scope"
                      value={candidate.scope}
                      checked={scope() === candidate.scope}
                      disabled={!candidate.writable}
                      onChange={() => setScope(candidate.scope)}
                    />
                    <span class="k2-radio" data-checked={scope() === candidate.scope ? "" : undefined} data-k2-mark="" />
                  </span>
                  <span class="k2-choice-text">
                    {words().label}
                    <span class="k2-fsave-hint">{candidate.writable ? words().hint : `${words().hint} ${t().notAllowed}.`}</span>
                  </span>
                </label>
              );
            }}
          </For>
        </div>
      </Show>
      <Show when={props.mode === "new"}>
        <dl class="k2-fsave-sum">
          <Show when={props.summary.length > 0}>
            <dt>{t().filters}</dt>
            <dd>
              <For each={props.summary}>{(line) => <span>{line}</span>}</For>
            </dd>
          </Show>
          <Show when={props.order.sort}>
            <dt>{t().sort}</dt>
            <dd>{props.order.sort}</dd>
          </Show>
          <Show when={props.order.group}>
            <dt>{t().group}</dt>
            <dd>{props.order.group}</dd>
          </Show>
        </dl>
      </Show>
    </Dialog>
  );
};

// ── Phone sheet ────────────────────────────────────────────────────────────────────────────────────────────────

/** Where the sheet stands: the list of fields, one field, the calendar of one bound of a period, the sort or the group. */
type SheetPlace = { field?: string; bound?: Bound; display?: "sort" | "group" };

const Sheet = <F extends Fields, S extends string, G extends string>(props: {
  open: boolean;
  place?: SheetPlace;
  view: boolean;
  display?: readonly MenuSection[];
  onPlace: (place: SheetPlace) => void;
  onClose: () => void;
  query: ListQuery<F, S, G>;
  state: ListQueryState<F, S, G>;
  icons?: Partial<Record<keyof F & string, string>>;
  counts?: Partial<Record<keyof F & string, Readonly<Record<string, number>>>>;
  namesOf: (field: string) => ReadonlyMap<string, LookupItem>;
  onNames: (field: string, items: readonly LookupItem[]) => void;
  timeZone: string;
  canSet: (key: string, value: unknown) => boolean;
  canEdit: (edit: (params: URLSearchParams) => void) => boolean;
  /** Whether the filters differ from the view's ("Zurücksetzen"); the order and the grouping do not count. */
  changed: boolean;
  results?: string;
  countStatus?: string;
  canSave: boolean;
  onSave: () => void;
  sentence: (key: string, definition: ListQueryField) => string;
  onField: (key: string, value: unknown) => boolean;
  onSort: (value: string) => boolean;
  onGroup: (value: string) => boolean;
  onReset: () => void;
}) => {
  const t = useFilterMessages();
  const filters = (): Readonly<Record<string, unknown>> => props.state.filters;
  const field = () => {
    const key = props.place?.field;
    const definition = key === undefined ? undefined : props.query.fields[key];
    return key !== undefined && definition ? { key, definition } : undefined;
  };
  const words = () => orderWords(props.query, props.state, t());
  const title = () => {
    const current = field();
    if (current && props.place?.bound) return `${current.definition.label} · ${props.place.bound === "from" ? t().from_ : t().to}`;
    return (
      current?.definition.label ??
      (props.place?.display === "sort" ? t().sort : props.place?.display === "group" ? t().group : props.view ? t().view : t().filters)
    );
  };
  const Row = (row: { icon?: string; label: string; value?: string; onClick: () => void }) => (
    <button type="button" class="k2-fsheet-row" onClick={row.onClick}>
      <Show when={row.icon}>{(name) => <Icon name={name()} />}</Show>
      <span class="k2-fsheet-label">{row.label}</span>
      <span class="k2-fsheet-value" data-set={row.value ? "" : undefined}>
        {row.value ?? t().all}
      </span>
      <Icon name="chevron-right" />
    </button>
  );
  const Single = (single: {
    label: string;
    options: readonly ListQueryOption[];
    value: string;
    possible: (value: string) => boolean;
    onChange: (value: string) => boolean;
  }) => {
    const [refused, setRefused] = createSignal(false);
    return (
      <>
        <Options
          label={single.label}
          options={single.options}
          multiple={false}
          value={[single.value]}
          possible={single.possible}
          onChange={(next) => next[0] !== undefined && setRefused(!single.onChange(next[0]))}
        />
        <Show when={refused()}>
          <p class="k2-fed-error" data-flush="" role="alert">
            {t().valueRejected}
          </p>
        </Show>
      </>
    );
  };
  return (
    <Dialog
      title={title()}
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      foot={
        <>
          <Button disabled={!props.changed} onClick={props.onReset}>
            {t().reset}
          </Button>
          <Show when={props.countStatus}>
            <span class="k2-fbar-results" role="status">
              {props.countStatus}
            </span>
          </Show>
          <Button variant="primary" onClick={props.onClose}>
            {props.results ? t().show({ results: props.results }) : t().done}
          </Button>
        </>
      }
    >
      <div class="k2-fsheet" data-k2-part="FilterSheet">
        <Show
          when={props.place?.field !== undefined || props.place?.display !== undefined}
          fallback={
            <>
              <div class="k2-fsheet-sec">{t().filters}</div>
              <For each={Object.entries(props.query.fields)}>
                {([key, definition]) => (
                  <Row
                    icon={props.icons?.[key]}
                    label={definition.label}
                    value={noMemo(() => (filters()[key] === undefined ? undefined : props.sentence(key, definition)))}
                    onClick={() => props.onPlace({ field: key })}
                  />
                )}
              </For>
              <Show when={!props.query.sort.fixed || props.query.group || props.display?.length}>
                <div class="k2-fsheet-sec">{t().display}</div>
                <Show when={!props.query.sort.fixed}>
                  <Row icon="arrows-sort" label={t().sort} value={words().sort} onClick={() => props.onPlace({ display: "sort" })} />
                </Show>
                <Show when={props.query.group}>
                  <Row
                    icon="stack-2"
                    label={t().group}
                    value={words().group ?? t().noGroups}
                    onClick={() => props.onPlace({ display: "group" })}
                  />
                </Show>
                <For each={props.display}>
                  {(section) => (
                    <Menu label={section.title} items={[section]}>
                      {section.items.find((item) => item.value === section.choice)?.label ?? section.title}
                    </Menu>
                  )}
                </For>
              </Show>
              <Show when={props.canSave}>
                <div class="k2-fsheet-sec">{t().view}</div>
                <button type="button" class="k2-fsheet-row" onClick={props.onSave}>
                  <Icon name="bookmark-plus" />
                  <span class="k2-fsheet-label">{t().saveAsNew}</span>
                </button>
              </Show>
            </>
          }
        >
          <div class="k2-fsheet-back">
            {/* from a bound's calendar back to its period, from a field back to the list */}
            <Button
              variant="ghost"
              icon="chevron-left"
              label={t().back}
              onClick={() => props.onPlace(props.place?.bound ? { field: props.place.field } : {})}
            />
          </div>
          <Show when={field()}>
            {(current) => (
              <Show
                when={(() => {
                  const period = current().definition;
                  const bound = props.place?.bound;
                  return period.kind === "timeRange" && bound ? { period, bound } : undefined;
                })()}
                fallback={
                  <Editor
                    bare
                    fieldKey={current().key}
                    definition={current().definition}
                    value={filters()[current().key]}
                    counts={props.counts?.[current().key]}
                    names={props.namesOf(current().key)}
                    onNames={(items) => props.onNames(current().key, items)}
                    timeZone={props.timeZone}
                    possible={(value) => props.canSet(current().key, value)}
                    onChange={(value) => props.onField(current().key, value)}
                    onBound={(bound) => props.onPlace({ field: current().key, bound })}
                  />
                }
              >
                {(step) => (
                  <div class="k2-fsheet-pick">
                    <BoundPicker
                      sheet
                      definition={step().period}
                      value={periodValue(filters()[current().key])}
                      bound={step().bound}
                      timeZone={props.timeZone}
                      onChange={(value) => props.onField(current().key, value)}
                      onDone={() => props.onPlace({ field: current().key })}
                    />
                  </div>
                )}
              </Show>
            )}
          </Show>
          <Show when={props.place?.display === "sort"}>
            <Single
              label={t().sort}
              options={sortEntries(props.query, t())}
              value={`${props.state.sort.field}.${props.state.sort.direction}`}
              possible={(value) => props.canEdit((params) => params.set("sort", value))}
              onChange={props.onSort}
            />
          </Show>
          <Show when={props.place?.display === "group"}>
            <Single
              label={t().group}
              options={groupEntries(props.query, t())}
              value={props.state.group ?? ""}
              possible={(value) => props.canEdit(groupEdit(props.query, value))}
              onChange={props.onGroup}
            />
          </Show>
        </Show>
      </div>
    </Dialog>
  );
};
