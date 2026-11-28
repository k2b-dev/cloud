/**
 * The behaviour of `Board` (v2/board.tsx), from core: the order of its tiles (`createReorder` in a grid: drag by the
 * grip, touch included; Space or Enter on a tile lifts it, the arrows move it, Space or Enter drops it, Escape puts it
 * back; dragged copy, auto-scroll, announcements), the size of one tile (`segmentedControl`) and the long press that
 * asks to arrange (`bindHold`). No ui-sdk type crosses these exports.
 */
import {
  bindHold,
  createChange,
  createReorder,
  createRovingFocus,
  definePrimitive,
  prepareAnnouncements,
  type ReorderDraft,
  type ReorderMessage,
} from "@ui-sdk/core";
import { segmentedControl } from "@ui-sdk/core/segmented-control";
import { type SlotComponent, slotComponent, usePrimitive } from "./adapter";
import type { BehaviorMessages } from "./messages";

const reorderText = (t: BehaviorMessages, { type, ...move }: ReorderMessage): string =>
  type === "grab" ? t.sortGrab(move) : type === "move" ? t.sortMove(move) : type === "drop" ? t.sortDrop(move) : t.sortCancel(move);

type OrderOptions = {
  value?: string[];
  onValueChange?: (value: string[]) => void;
  label?: (key: string) => string | undefined;
  messages?: () => BehaviorMessages;
  disabled?: boolean;
};

const boardOrder = definePrimitive({
  name: "k2-board-order",
  options: { value: "value", onValueChange: "callback", label: "value", messages: "value", disabled: "value" },
  controlled: ["value"],
  state: (options: OrderOptions) => ({
    value: options.value ?? [],
    moving: null as ReorderDraft | null,
    focused: null as string | null,
  }),
  sync: (options) => (options.value === undefined ? {} : { value: options.value }),
  api: (context) => {
    const change = createChange(context);
    const roving = createRovingFocus(context, { slot: "tile", key: "focused" });
    const reorder = createReorder(context, {
      slot: "tile",
      key: "value",
      draft: "moving",
      orientation: () => "grid",
      preview: true,
      createAutoScroll: { edge: 56, speed: 16 },
      disabled: () => context.options().disabled === true,
      set: (value, details) => change("value", value, details),
      label: (key) => context.options().label?.(key),
      message: (message) => {
        const messages = context.options().messages;
        return messages ? reorderText(messages(), message) : message.label;
      },
    });
    return { roving, reorder };
  },
  slots: (slot) => ({
    root: slot<{}, { order: string[] }>({
      state: (state, part) => ({ order: part.api.reorder.order(state) }),
      bind: (el) => {
        prepareAnnouncements(el.ownerDocument);
        return () => {};
      },
    }),
    tile: slot<{ value: string }>({
      props: { value: "key" },
      focus: "roving",
      attrs: (state, part) => ({
        tabindex: part.api.roving.tabIndex(state, part),
        "data-grabbed": state.moving?.key === part.key ? "" : undefined,
        "data-dragging": state.moving?.key === part.key && state.moving.pointer ? "" : undefined,
      }),
      on: {
        keydown: (event, { el, api, key }) => {
          // only the tile's own keys: its tools (size, settings, move, remove) keep theirs
          if (event.target !== el) return;
          if (!api.reorder.keydown(event, String(key)) && el) api.roving.keydown(event, el);
        },
      },
      bind: (el, part) => {
        const cleanups = [part.api.roving.bind(el, part), part.api.reorder.bind(el, part)];
        return () => cleanups.forEach((cleanup) => cleanup());
      },
    }),
    grip: slot<{ value: string }>({
      props: { value: "key" },
      on: {
        pointerdown: (event, { api, key }) => api.reorder.pointerdown(event as PointerEvent, String(key)),
      },
    }),
  }),
});

export type BoardOrderParts = {
  /** The grid; `children` as a function gets `{ order }`, the keys in the order to render (the draft while moving). */
  Root: SlotComponent;
  /** One tile; `value` is its key. */
  Tile: SlotComponent;
  /** The grip of a tile, which a pointer drags it by; `value` is its key. */
  Grip: SlotComponent;
  /** Moves a tile to `index` at once (the ← → buttons); returns whether it moved. */
  move: (key: string, index: number) => boolean;
  /** The key of the tile that is lifted now, by keyboard or pointer. */
  lifted: () => string | undefined;
};

/** The order of a board's tiles; `value` is held by the caller and changes only on a drop. */
export function useBoardOrder(options: () => OrderOptions): BoardOrderParts {
  const handle = usePrimitive(boardOrder, options);
  return {
    Root: slotComponent(handle, "root", "div"),
    Tile: slotComponent(handle, "tile", "div"),
    Grip: slotComponent(handle, "grip", "span"),
    move: (key, index) => handle.api.reorder.move(key, index),
    lifted: () => {
      const moving: unknown = Reflect.get(handle.instance.get(), "moving");
      return typeof moving === "object" && moving !== null && "key" in moving && typeof moving.key === "string" ? moving.key : undefined;
    },
  };
}

export type SizeChoiceParts = {
  Root: SlotComponent;
  /** One option; `value` is the size. */
  Item: SlotComponent;
};

/** A few sizes, one chosen: one Tab stop, the arrows move and choose (a radio group). */
export function useSizeChoice(
  options: () => { value: string; onValueChange: (value: string) => void; disabled?: boolean },
): SizeChoiceParts {
  const handle = usePrimitive(segmentedControl, () => {
    const given = options();
    return {
      value: given.value,
      disabled: given.disabled,
      onValueChange: (value: string | null) => value !== null && given.onValueChange(value),
    };
  });
  return { Root: slotComponent(handle, "root", "div"), Item: slotComponent(handle, "item", "button") };
}

/** The values of the page a tile's look reads from above it: the app colour and its derived tones. */
const inherited = ["--k2-app", "--k2-app-ink", "--k2-app-tint", "--k2-accent-soft", "--k2-primary", "--k2-primary-ink"];

/**
 * Core drags a copy of the tile in the body, outside the scope of v2 (the page's `k2-ui` element): the copy takes the
 * scope's class, its theme and the app colour, so it looks like the tile it stands for. Returns the cleanup.
 */
export const dressDragCopies = (board: HTMLElement): (() => void) => {
  const scope = board.closest(".k2-ui");
  const dark = scope?.matches('.k2-ui.dark, .k2-ui[data-theme="dark"], .dark .k2-ui:not([data-theme="light"])') ?? false;
  const observer = new MutationObserver((changes) => {
    for (const change of changes)
      for (const node of change.addedNodes) {
        if (!(node instanceof HTMLElement) || !node.matches("[data-drag-preview][data-k2-board-tile]")) continue;
        const tile = board.querySelector(`[data-k2-board-tile="${CSS.escape(node.dataset.k2BoardTile ?? "")}"]`);
        const computed = getComputedStyle(tile ?? board);
        node.classList.add("k2-ui");
        if (dark) node.dataset.theme = "dark";
        for (const name of inherited) {
          const value = computed.getPropertyValue(name).trim();
          if (value) node.style.setProperty(name, value);
        }
      }
  });
  observer.observe(board.ownerDocument.body, { childList: true });
  return () => observer.disconnect();
};

/**
 * A long press on `el` (touch, pen or mouse; not on a control inside it) runs `onHold`; the click that ends the press
 * does not reach the link under it. Keys are left alone. Returns the cleanup.
 */
export const bindLongPress = (el: HTMLElement, onHold: () => void, delay: number): (() => void) =>
  bindHold(el, {
    delay,
    keys: [],
    onPress: ({ event }) => !(event.target instanceof Element && event.target.closest("button, input, textarea, select, [role='radio']")),
    onHold: () => {
      onHold();
      return false;
    },
  });
