import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";

export type SelectionModifiers = { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
export type CollectionSelectionValue = { kind: "ids"; ids: readonly string[] } | { kind: "all"; scope: string; except: readonly string[] };
export type CollectionSelection = ReturnType<typeof createCollectionSelection>;

/**
 * One selection and focus model shared by alternate presentations of a collection.
 *
 * `ids` is the collection in display order. `isDisabled` marks items that stay in focus order, so the keyboard and
 * screen readers still reach them, but can never be selected. `multiple: false` keeps at most one ID selected: a
 * click, toggle, or arrow key selects only that item, and ranges and select-all do nothing.
 *
 * `checklist: true` suits choosing on touch screens: a plain click or tap toggles one item, and arrow keys only move
 * focus. Space still toggles; Shift-click still selects a range.
 */
export function createCollectionSelection(options: {
  ids: () => readonly string[];
  isDisabled?: (id: string) => boolean;
  /** Confirmed selectable result. Keep its key across pages and views, change it with filters, membership or rights. */
  scope?: () => { key: string; total: number } | undefined;
  initial?: readonly string[];
  onChange?: (ids: readonly string[]) => void;
  multiple?: boolean;
  checklist?: boolean;
}) {
  const multiple = options.multiple ?? true;
  const checklist = options.checklist ?? false;
  // A positive selection names IDs. Its complement names just the exceptions to a
  // server-confirmed result. The loaded window is never the authority for that result.
  type Choice = { scope?: string; all: boolean; ids: ReadonlySet<string> };
  const scope = () => (multiple ? options.scope?.() : undefined);
  const [stored, setStored] = createSignal<Choice>({
    scope: scope()?.key,
    all: false,
    ids: new Set(multiple ? options.initial : options.initial?.slice(0, 1)),
  });
  const [focused, setFocused] = createSignal<string | null>(options.initial?.[0] ?? null);
  let anchor: string | null = options.initial?.[0] ?? null;
  const elements = new Map<string, HTMLElement>();
  const disabled = (id: string) => options.isDisabled?.(id) ?? false;
  const eligible = createMemo(() => new Set(options.ids().filter((id) => !disabled(id))));
  const choice = createMemo<Choice>(() => {
    const current = stored(),
      key = scope()?.key;
    // Mask stale IDs synchronously, including in an action before the cleanup effect runs.
    if (key !== current.scope) return { scope: key, all: false, ids: new Set() };
    if (key === undefined) {
      const ids = new Set([...current.ids].filter((id) => eligible().has(id)));
      if (ids.size !== current.ids.size) return { all: false, ids };
    }
    return current;
  });
  const selected = createMemo<ReadonlySet<string>>(() => {
    const { scope, all, ids } = choice();
    if (scope === undefined) return ids;
    return new Set([...eligible()].filter((id) => all !== ids.has(id)));
  });
  const update = (next: Choice) => {
    const prev = stored();
    if (
      prev.scope === next.scope &&
      prev.all === next.all &&
      prev.ids.size === next.ids.size &&
      [...next.ids].every((id) => prev.ids.has(id))
    )
      return;
    setStored(next);
    options.onChange?.([...selected()]);
  };
  const replace = (ids: readonly string[]) => {
    const current = choice();
    const allowed = eligible();
    const checked = new Set(ids.filter((id) => allowed.has(id)).slice(multiple ? 0 : -1));
    if (current.scope === undefined) return update({ all: false, ids: checked });
    // A view can only replace the part it rendered. Keep other pages, also in "all" mode.
    const next = new Set(current.ids);
    for (const id of allowed) {
      if (checked.has(id) !== current.all) next.add(id);
      else next.delete(id);
    }
    update({ ...current, ids: next });
  };
  const clear = () => update({ scope: scope()?.key, all: false, ids: new Set() });
  const selectAllResults = () => {
    const result = scope();
    if (result && Number.isSafeInteger(result.total) && result.total > 0) update({ scope: result.key, all: true, ids: new Set() });
  };
  const count = () => (choice().all ? Math.max(0, (scope()?.total ?? 0) - choice().ids.size) : choice().ids.size);
  const value = (): CollectionSelectionValue => {
    const { scope, all, ids } = choice();
    return all && scope !== undefined ? { kind: "all", scope, except: [...ids] } : { kind: "ids", ids: [...ids] };
  };
  createEffect(() => {
    const ids = options.ids();
    const current = choice();
    if (current !== stored()) {
      if (current.scope !== stored().scope) anchor = null;
      update(current);
    }
    if (!focused() || !ids.includes(focused()!)) setFocused(ids[0] ?? null);
    if (anchor && !ids.includes(anchor)) anchor = null;
  });
  const toggle = (id: string) => {
    if (!eligible().has(id)) return;
    const next = new Set(multiple ? selected() : []);
    selected().has(id) ? next.delete(id) : next.add(id);
    batch(() => {
      setFocused(id);
      replace([...next]);
    });
    anchor = id;
  };
  const select = (id: string, modifiers: SelectionModifiers = {}) => {
    if (!options.ids().includes(id)) return;
    batch(() => {
      setFocused(id);
      if (multiple && modifiers.shiftKey && anchor) {
        const ids = options.ids();
        const from = ids.indexOf(anchor);
        const to = ids.indexOf(id);
        const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
        replace(modifiers.ctrlKey || modifiers.metaKey ? [...selected(), ...range] : range);
      } else if (disabled(id)) return;
      else if (checklist || (multiple && (modifiers.ctrlKey || modifiers.metaKey))) toggle(id);
      else {
        anchor = id;
        replace([id]);
      }
    });
  };
  const focus = (id: string) => {
    setFocused(id);
    elements.get(id)?.focus({ preventScroll: true });
    elements.get(id)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };
  const keyDown = (event: KeyboardEvent, id: string, columns = 1) => {
    // Alt combinations belong to the host, for example Alt+↑ to the page above.
    if (event.altKey) return false;
    const ids = options.ids();
    const index = ids.indexOf(id);
    let next: number | undefined;
    if (event.key === "ArrowDown") next = index + columns;
    if (event.key === "ArrowUp") next = index - columns;
    if (columns > 1 && event.key === "ArrowRight") next = index + 1;
    if (columns > 1 && event.key === "ArrowLeft") next = index - 1;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = ids.length - 1;
    if (next !== undefined && ids.length) {
      event.preventDefault();
      const target = ids[Math.max(0, Math.min(next, ids.length - 1))]!;
      if (event.shiftKey ? multiple || !checklist : !checklist && !event.ctrlKey && !event.metaKey) select(target, event);
      focus(target);
      return true;
    }
    if (event.key === " ") {
      event.preventDefault();
      toggle(id);
      return true;
    }
    if (multiple && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      replace(ids);
      return true;
    }
    // With nothing selected, Escape belongs to the host, for example to close a dialog.
    if (event.key === "Escape" && count() > 0) {
      event.preventDefault();
      clear();
      return true;
    }
    return false;
  };
  return {
    multiple,
    selected,
    focused,
    isDisabled: disabled,
    select,
    toggle,
    replace,
    focus,
    keyDown,
    clear,
    count,
    value,
    selectAllResults,
    allResultsSelected: () => choice().all && !choice().ids.size,
    all: () => (multiple ? replace(options.ids()) : undefined),
    markFocused: (id: string) => setFocused(id),
    register: (id: string, element: HTMLElement) => {
      elements.set(id, element);
      onCleanup(() => {
        if (elements.get(id) === element) elements.delete(id);
      });
    },
  };
}
