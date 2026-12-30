/**
 * Select and Combobox behaviour for v2: listbox keys, typeahead, highlight, selection, positioning, search and chips
 * come from core. They lean on core's list internals (`api.internal`, `instance.use(feature)`), so they are the first
 * place an update of `@ui-sdk/core` can need adapter work; the contract tests cover both.
 */
import { combobox as comboboxPrimitive } from "@ui-sdk/core/combobox";
import { comboboxChips } from "@ui-sdk/core/renderer";
import { select as selectPrimitive } from "@ui-sdk/core/select";
import { createMemo, For, type JSX, mergeProps, onMount, Show, splitProps, untrack } from "solid-js";
import {
  type Handle,
  keyed,
  type PartProps,
  type Props,
  part,
  popupComponent,
  type SlotComponent,
  slotComponent,
  usePrimitive,
} from "./adapter";
import { type CoreBehaviorMessages, useCoreBehaviorMessages } from "./core-messages";
import { type BehaviorMessages, useBehaviorMessages } from "./messages";
import { type Rows, watchRows } from "./press-rows";

/** What core announces about a list: results after a search, or a value taken out (a chip). */
type ListChange = { type: "results"; count: number; loading: boolean } | { type: "removed"; label: string };

/** Core's own list announcements are English only ("3 results"); these come from the render locale. */
const listAnnouncement =
  (t: () => BehaviorMessages, core: () => CoreBehaviorMessages) =>
  (change: ListChange): string =>
    change.type === "removed"
      ? t().listRemoved({ label: change.label })
      : change.loading
        ? core().loading
        : change.count
          ? t().listResults({ count: change.count })
          : t().listEmpty;

/** One choice. `value` is the stable key, `label` what the trigger, typeahead and search read. */
export type ChoiceItem = { value: string; label: string; disabled?: boolean };

type ChoiceOptions<Value> = {
  items: ChoiceItem[];
  value?: Value;
  defaultValue?: Value;
  /** `details.reason` says why: `item-press` is a press or Enter on an option. */
  onValueChange?: (value: Value, details?: { reason: string }) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  /** The name the value is sent under in a form, through `FormInput`. */
  name?: string;
};

export type SelectOptions = ChoiceOptions<string | null>;
export type MultiSelectOptions = ChoiceOptions<string[]> & { multiple: true };

export type SelectParts = {
  Label: SlotComponent;
  Trigger: SlotComponent;
  /** The chosen label, or the placeholder. */
  Value: SlotComponent;
  /**
   * The list, shown while open. `option` renders each item core lists, which a search narrows; other children follow
   * the options. Takes `side`, `align`, `sideOffset`, `collisionPadding`, `alignItemWithTrigger`.
   */
  Popup: (props: PartProps & { option: (item: ChoiceItem) => JSX.Element }) => JSX.Element;
  /** One option: `value`, `label`, `disabled`. */
  Item: SlotComponent;
  /** The mark of a selected option; pass the option's value as `item`. */
  ItemIndicator: SlotComponent;
  /** Its children show only while no option matches. */
  Empty: (props: EmptyProps) => JSX.Element;
  Clear: SlotComponent;
  /** The popup alone, for a popup that holds more than the options: a `List` with the options, and lines beside it. */
  Surface: SlotComponent;
  /** The options inside a `Surface`; `option` renders each item core lists. */
  List: SelectParts["Popup"];
  /**
   * Core's form input: a visually hidden input under `name` that a form sends and validates (`required` blocks an empty
   * submit), that a form's reset puts back to the first value, that autofill fills, and that fires `change`.
   */
  FormInput: SlotComponent;
};

/** The given items in the order core lists them (a search leaves some out); core's list holds the same data. */
const listed = (list: unknown, items: ChoiceItem[]): ChoiceItem[] => {
  if (!Array.isArray(list)) return [];
  const byValue = new Map(items.map((item) => [item.value, item]));
  return list.flatMap((entry: unknown) => {
    const value = typeof entry === "object" && entry !== null && "value" in entry ? entry.value : entry;
    const item = typeof value === "string" ? byValue.get(value) : undefined;
    return item ? [item] : [];
  });
};

const listPopup =
  (Popup: SlotComponent, items: () => ChoiceItem[]): SelectParts["Popup"] =>
  (props) => {
    const [own, rest] = splitProps(props, ["option", "children"]);
    return Popup(
      mergeProps(rest, {
        children: (state: Props) => (
          <>
            <For each={listed(state.items, items())}>{(item) => own.option(item)}</For>
            {own.children}
          </>
        ),
      }),
    );
  };

/**
 * The items a list shows: they stay while a press is on a row, and one that stays keeps its object, and with it its row on
 * the page. A row that is drawn anew under a press loses it: the press then counts as one beside the list.
 */
const steadyItems = (rows: Rows, given: () => ChoiceItem[]) =>
  createMemo<ChoiceItem[]>((before) => {
    if (rows.held()) return before;
    const next = given().map(
      (item) => before.find((old) => old.value === item.value && old.label === item.label && old.disabled === item.disabled) ?? item,
    );
    if (next.length === before.length && next.every((item, index) => item === before[index])) return before;
    untrack(rows.changing);
    return next;
  }, []);

/** The element with the options hears their presses, and tells the stylesheet that only typing and the keys mark a row. */
const pressed =
  (Part: SlotComponent, rows: Rows, field: () => HTMLElement | undefined = () => undefined): SlotComponent =>
  (props) =>
    Part(
      mergeProps(props, {
        "data-keys-mark": "",
        ref: (element: HTMLElement) => {
          rows.watch(element, field());
          props.ref?.(element);
        },
      }),
    );

/**
 * Beside a search the pointer marks nothing: it only shows its row, so nobody gets a row because a mouse rests on the
 * page, and Enter takes what typing or the keys marked. A press marks nothing either, so an Enter after it changes
 * nothing. But the keys go on from the row that was pressed, until something else is marked or the list closes.
 */
const keysMark = (
  { internal }: Handle<typeof selectPrimitive>["api"] | Handle<typeof comboboxPrimitive>["api"],
  /** Whether the focus is in a search now. Without one the mark is the focus, and the pointer moves it. */
  searching: () => boolean,
) => {
  const { store, listbox, hover, choose } = internal;
  const { highlight, move } = listbox;
  let pressed: string | null = null;
  const goOnFrom = (key: string) => {
    if (!searching() || store.get().focusInList || listbox.isItemDisabled(key)) return;
    listbox.highlight(null);
    pressed = key;
  };
  internal.hover = (key, event) => {
    if (!searching()) hover(key, event);
  };
  internal.choose = (key, event) => {
    goOnFrom(key);
    choose(key, event);
  };
  listbox.highlight = (key, details) => {
    pressed = null;
    highlight(key, details);
  };
  listbox.move = (step, event) => {
    if (pressed !== null && listbox.entries().some(({ key }) => key === pressed)) store.set({ highlighted: pressed });
    pressed = null;
    move(step, event);
  };
  store.subscribe(() => {
    if (!store.get().open) pressed = null;
  });
  return goOnFrom;
};

type EmptyProps = { [key: string]: unknown; children?: JSX.Element };

const emptyComponent =
  (Empty: SlotComponent): ((props: EmptyProps) => JSX.Element) =>
  (props) => {
    const [own, rest] = splitProps(props, ["children"]);
    return Empty(mergeProps(rest, { children: (state: Props) => <Show when={state.empty}>{own.children}</Show> }));
  };

/**
 * A value is shown before the list has ever opened. With `items` as data core finds every label itself; without them
 * it needs the items registered once (`prepare`), as `@ui-sdk/solid` does.
 */
const prepareLabels = (handle: Handle<typeof selectPrimitive> | Handle<typeof comboboxPrimitive>) =>
  onMount(() => {
    const { internal } = handle.api;
    if (internal.selection.needsItems(internal.hasValueIcon())) internal.prepare();
  });

/** The value part shows the chosen labels, or its `placeholder` while nothing is chosen, unless given children. */
const valueComponent =
  (Value: SlotComponent): SlotComponent =>
  (props) =>
    Value(
      mergeProps(props, {
        get children() {
          return (
            props.children ??
            ((state: Props): JSX.Element => {
              const text = state.placeholder ? props.placeholder : state.label;
              return typeof text === "string" ? text : "";
            })
          );
        },
      }),
    );

export type ListSearchParts = {
  /** A search inside the open list's `Surface`: it narrows the options and holds the focus while the list is open. */
  Input: SlotComponent;
  /** Opens the list. `"touch"` leaves the focus on the list, so no on-screen keyboard comes up. */
  show: (by?: "touch") => void;
  /** Empties the search and marks this option, so a second Enter takes back what the first one chose. */
  startOver: (value: string) => void;
};

/** A select: one value, or several with `multiple`. */
export function useSelect(
  options: () => (SelectOptions | MultiSelectOptions) & {
    /** Whether the option of this value stays in the list for the text in its `Input`. */
    matches?: (value: string, query: string) => boolean;
    /** `sheet` brings the list from the bottom of the screen instead of beside its trigger. */
    presentation?: "popover" | "sheet";
  },
  rows: Rows = watchRows(),
): SelectParts & ListSearchParts {
  const announcement = listAnnouncement(useBehaviorMessages(), useCoreBehaviorMessages());
  // the same function every time: core keeps what it filtered as long as its filter stays
  const filter = (item: { value: unknown }, query: string) => options().matches?.(String(item.value), query) ?? true;
  const handle = usePrimitive(selectPrimitive, () => ({ ...options(), matches: undefined, filter, announcement }));
  prepareLabels(handle);
  const { internal } = handle.api;
  const goOnFrom = keysMark(handle.api, () => internal.searchElement() !== undefined);
  // One press can open the list at its field and end on a row, which takes that row without `choose`.
  const { hover, pointerPress } = internal;
  let dragged = false;
  internal.pointerPress = (trigger, event) => {
    dragged = true;
    window.addEventListener("pointerup", () => (dragged = false), { capture: true, once: true });
    pointerPress(trigger, event);
  };
  internal.hover = (key, event) => {
    if (dragged && event.buttons) goOnFrom(key);
    hover(key, event);
  };
  return {
    Input: slotComponent(handle, "input", "input"),
    show: (by) => handle.api.internal.show({ by, reason: "trigger-press" }),
    startOver: (value) => {
      if (!handle.api.getQuery()) return;
      handle.api.setQuery("");
      const { listbox, keyOf } = handle.api.internal;
      listbox.highlight(keyOf(value), { focus: false });
    },
    Surface: popupComponent(handle, "content"),
    List: listPopup(pressed(slotComponent(handle, "list", "div"), rows), () => options().items),
    Label: slotComponent(handle, "label", "div"),
    Trigger: slotComponent(handle, "trigger", "button"),
    Value: valueComponent(slotComponent(handle, "value", "span")),
    Popup: listPopup(popupComponent(handle, "content"), () => options().items),
    Item: slotComponent(handle, "item", "div"),
    ItemIndicator: slotComponent(handle, "item-indicator", "span"),
    Empty: emptyComponent(slotComponent(handle, "empty", "div")),
    Clear: slotComponent(handle, "clear", "button"),
    FormInput: slotComponent(handle, "form-input", "input"),
  };
}

export type ComboboxParts = SelectParts & {
  /** The search field that also holds focus while the list is open. */
  Input: SlotComponent;
  /** The chips of a multiple combobox, with `Chip` and `ChipRemove` per value (pass `value`). */
  Chips: SlotComponent;
  Chip: SlotComponent;
  ChipRemove: SlotComponent;
  /** Marks the first or last option of the open list, or none. */
  highlight: (to: "first" | "last" | { value: string } | null) => void;
  /** The value of the marked option, the one Enter takes. */
  marked: () => string | null;
};

/**
 * A combobox: a search field that filters its list. Several values show as chips. Only typing and the keys mark a row
 * (`keysMark`). `rows` are the presses on the list, for an owner that keeps more than the options during one.
 */
export function useCombobox(
  options: () => (SelectOptions | MultiSelectOptions) & {
    /** The typed text wants to change; `reason` says why: typing (`input-change`), a choice, or a closing list. */
    onQueryChange?: (query: string, details: { reason: string }) => void;
    /** Text that matches no item becomes a value on Enter (with `multiple`, a new chip): the value is the text. */
    allowCustomValue?: boolean;
    /** Core never empties the typed text by itself (leaving the field, a press outside): its owner does. */
    keepQuery?: boolean;
    /** `false`: the items are the matches already (an app's search), core keeps every one. */
    filter?: false;
    /** Matches on their way or failed: the list is `aria-busy` while loading, and the announcement says so. */
    status?: "idle" | "loading" | "error";
    /** The name of a value whose item is not in the list now, such as a chip's. The same function every time. */
    itemToLabel?: (value: string) => string;
    /** Marks the first match while a person types; `selected` marks the chosen option when the list opens, too. */
    autoHighlight?: boolean | "selected";
    /** The mark moved to this value: with the `event` of a key or the pointer, without one by core itself. */
    onHighlight?: (value: string | null, details: { event?: Event }) => void;
    /** What is said while no option shows, in place of "No results"; `""` says nothing. */
    empty?: string;
  },
  rows: Rows = watchRows(),
): ComboboxParts {
  const say = listAnnouncement(useBehaviorMessages(), useCoreBehaviorMessages());
  const announcement = (change: ListChange) => {
    const empty = change.type === "results" && !change.loading && !change.count ? options().empty : undefined;
    return empty ?? say(change);
  };
  const items = steadyItems(rows, () => options().items);
  const handle = usePrimitive(comboboxPrimitive, () => ({ ...options(), items: items(), announcement }));
  keysMark(handle.api, () => true);
  const list = (Part: SlotComponent) => listPopup(pressed(Part, rows, handle.api.internal.anchorElement), items);
  // names given by the owner need no items in the page
  if (!options().itemToLabel) prepareLabels(handle);
  // Chips are a feature core adds to an instance on demand, as `@ui-sdk/solid` does when it renders them.
  handle.instance.use(comboboxChips);
  return {
    Label: slotComponent(handle, "label", "label"),
    Input: slotComponent(handle, "input", "input"),
    Trigger: slotComponent(handle, "trigger", "button"),
    Value: valueComponent(slotComponent(handle, "value", "span")),
    Popup: list(popupComponent(handle, "content")),
    Item: slotComponent(handle, "item", "div"),
    ItemIndicator: slotComponent(handle, "item-indicator", "span"),
    Empty: emptyComponent(slotComponent(handle, "empty", "div")),
    Clear: slotComponent(handle, "clear", "button"),
    FormInput: slotComponent(handle, "form-input", "input"),
    Chips: slotComponent(handle, "chips", "div"),
    Chip: chipComponent(handle, "chip", "div"),
    ChipRemove: chipComponent(handle, "chip-remove", "button"),
    Surface: popupComponent(handle, "content"),
    List: list(slotComponent(handle, "list", "div")),
    highlight: (to) => {
      const { listbox } = handle.api.internal;
      if (to === null) listbox.highlight(null);
      else if (typeof to === "object") handle.api.highlight(to.value);
      else listbox.move(to);
    },
    marked: () => {
      const value = handle.api.getHighlighted();
      return typeof value === "string" ? value : null;
    },
  };
}

/** Feature slots are not in the primitive's schema, so a chip's `value` is split off here. */
const chipComponent =
  (handle: Handle<typeof comboboxPrimitive>, slot: "chip" | "chip-remove", tag: string): SlotComponent =>
  (props) => {
    const [own, element] = splitProps(props, ["value"]);
    return part(handle, slot, () => keyed(handle, String(own.value)), element, tag);
  };
