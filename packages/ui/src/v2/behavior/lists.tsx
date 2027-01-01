/**
 * Listbox and Tree behaviour for v2 `List` and `Nav`, each one core primitive through the adapter. Roving focus or
 * active descendant, arrows, Home, End, typeahead, selection, expanding and collapsing, `aria-current` are core's.
 * Ours: the item context a tree needs (each item names its parent) and the announcements in the render locale.
 */

import { Link } from "@k2b/ssr/nav";
import { listbox as listboxPrimitive } from "@ui-sdk/core/listbox";
import { createTreeController, type TreeController, tree as treePrimitive } from "@ui-sdk/core/tree";
import { createContext, type JSX, splitProps, useContext, type ValidComponent } from "solid-js";
import { type Handle, type PartProps, part, type SlotComponent, slotComponent, usePrimitive } from "./adapter";
import { useCoreBehaviorMessages } from "./core-messages";
import { type BehaviorMessages, useBehaviorMessages } from "./messages";

// ── Listbox ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ListboxOptions = {
  value?: string | string[] | null;
  defaultValue?: string | string[] | null;
  /** `details.event` is the key or the press that changed it. */
  onValueChange?: (value: string | string[] | null, details?: { event?: Event }) => void;
  /** Several values; Space and a press toggle one. */
  multiple?: boolean;
  /** `"automatic"`: moving the highlight selects; `"manual"` (default in core): Space or a press does. */
  activation?: "automatic" | "manual";
  orientation?: "vertical" | "horizontal";
  loop?: boolean;
  disabled?: boolean;
};

export type ListboxParts = {
  /** The list; takes `aria-label` or `aria-labelledby`. */
  Root: SlotComponent;
  /** One row: `value`, `label` (for typeahead), `disabled`. */
  Item: SlotComponent;
  /** The mark of a selected row; pass the row's value as `item`. */
  ItemIndicator: SlotComponent;
  Group: SlotComponent;
  GroupLabel: SlotComponent;
  Separator: SlotComponent;
  /** With several values: the next range (Shift with an arrow or a press) starts where the focus is, not at the last choice. */
  forgetRange: () => void;
};

/** A listbox: rows to choose from with the keyboard and the pointer, one or several. */
export function useListbox(options: () => ListboxOptions = () => ({})): ListboxParts {
  const handle = usePrimitive(listboxPrimitive, options);
  return {
    Root: slotComponent(handle, "root", "div"),
    Item: slotComponent(handle, "item", "div"),
    ItemIndicator: slotComponent(handle, "item-indicator", "span"),
    Group: slotComponent(handle, "group", "div"),
    GroupLabel: slotComponent(handle, "group-label", "div"),
    Separator: slotComponent(handle, "separator", "div"),
    forgetRange: () => {
      const { adoptValue } = handle.api.internal;
      const value = handle.api.getValue();
      if (!Array.isArray(value)) return;
      // core forgets it only with another value from outside, so an empty list needs one that is not empty; nobody hears of
      // these two
      adoptValue(value.length ? [] : [""]);
      adoptValue(value);
    },
  };
}

// ── Tree ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export type TreeOptions = {
  /** `"none"` for navigation (no selection; `current` marks the page), `"single"` (default) or `"multiple"`. */
  mode?: "none" | "single" | "multiple";
  value?: string | string[] | null;
  defaultValue?: string | string[] | null;
  onValueChange?: (value: string | string[] | null) => void;
  expanded?: string[];
  defaultExpanded?: string[];
  onExpandedChange?: (expanded: string[]) => void;
  /** Whether a press on a branch's row expands it (default true); its indicator always does. */
  expandOnPress?: boolean;
  /**
   * The item of the current page: `aria-current="page"` and the first tab stop. Core only knows rendered items, and
   * the children of a collapsed branch are not rendered, so a nested current needs its ancestors in `defaultExpanded`
   * (or `expanded`).
   */
  current?: string | null;
  /** A press or Enter on an item, like opening a folder. A Promise marks the item pending until it settles. */
  onAction?: (value: string, details: { event?: Event }) => unknown;
  /** Loads a branch's children the first time it expands while it has none. */
  loadChildren?: (value: string, details: { signal: AbortSignal }) => void | Promise<unknown>;
};

type TreeChange = { type: "expanded" | "collapsed" | "loading" | "load-failed"; label: string };

const treeAnnouncement =
  (t: () => BehaviorMessages) =>
  ({ type, label }: TreeChange): string =>
    type === "expanded"
      ? t().treeExpanded({ label })
      : type === "collapsed"
        ? t().treeCollapsed({ label })
        : type === "loading"
          ? t().treeLoading({ label })
          : t().treeLoadFailed({ label });

/** Each tree item tells core its parent, so items read the value of the item around them. */
const ItemContext = createContext<() => string>();

export type TreeParts = {
  /** The tree; takes `aria-label` or `aria-labelledby`. */
  Root: SlotComponent;
  /**
   * One item: `value`, `label` (typeahead), `disabled`, and `branch` for an item with children (the server renders
   * its expanded state from it). Its `Label`, `Indicator` and `Group` go inside.
   */
  Item: (props: PartProps & { value: string; label?: string; branch?: boolean; disabled?: boolean }) => JSX.Element;
  /** The row's text, the part a press and the keys act on. */
  Label: SlotComponent;
  /** The expand and collapse mark of a branch. */
  Indicator: SlotComponent;
  /** The children of a branch; present only while it is expanded. */
  Group: SlotComponent;
  /**
   * The row's text as a link (`href`, `onNavigate`), in the place of `Label`: core leaves the tab order to the item
   * and Enter on the item follows the link.
   */
  Link: (props: PartProps & { href: string; onNavigate?: unknown }) => JSX.Element;
  /** Drives the tree from outside: expand, collapse, focus an item (core's `createTreeController`). */
  controller: TreeController;
};

/** A tree: levels, expanding and collapsing, arrows, Home, End and typeahead come from core. */
export function useTree(options: () => TreeOptions = () => ({})): TreeParts {
  const t = useBehaviorMessages();
  const shared = useCoreBehaviorMessages();
  const announcement = treeAnnouncement(t);
  const controller = createTreeController();
  const handle = usePrimitive(treePrimitive, () => {
    const given = options();
    const onAction = given.onAction;
    return {
      ...given,
      controller,
      onAction: onAction && ((value: string, details: { event?: Event }) => onAction(value, details)),
      announcement,
      pendingAnnouncement: shared().loading,
    };
  });
  return {
    Root: slotComponent(handle, "root", "div"),
    Item: (props) => {
      const parent = useContext(ItemContext);
      const [own, rest] = splitProps(props, ["value", "label", "branch", "disabled"]);
      const itemProps = () => ({
        value: own.value,
        parent: parent ? parent() : null,
        branch: own.branch,
        disabled: own.disabled,
        label: own.label,
      });
      return <ItemContext.Provider value={() => own.value}>{part(handle, "item", itemProps, rest, "div")}</ItemContext.Provider>;
    },
    Label: itemPart(handle, "label", "span"),
    Indicator: itemPart(handle, "indicator", "span"),
    Group: itemPart(handle, "group", "div"),
    Link: itemPart(handle, "label", Link),
    controller,
  };
}

/** A part of the tree item around it: it takes that item's value; a group also takes `keepMounted`, `hiddenUntilFound`. */
const itemPart =
  (handle: Handle<typeof treePrimitive>, slot: "label" | "indicator" | "group", tag: ValidComponent): SlotComponent =>
  (props) => {
    const item = useContext(ItemContext);
    if (!item) throw new Error(`A tree ${slot} must be inside a tree item.`);
    // Slot props go to core, never onto the element as attributes.
    const [own, rest] = splitProps(props, ["keepMounted", "hiddenUntilFound"]);
    return part(handle, slot, () => ({ value: item(), keepMounted: own.keepMounted, hiddenUntilFound: own.hiddenUntilFound }), rest, tag);
  };
