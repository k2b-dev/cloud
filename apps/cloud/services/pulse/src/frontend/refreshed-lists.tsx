import { type Accessor, createMemo, createRoot, createSignal, For, getOwner, type JSX, onCleanup, type Setter, untrack } from "solid-js";
import { isServer } from "solid-js/web";

/**
 * Lists on a page that reads its data again and again. Every read brings new objects, and a list that draws by object
 * would then replace its elements although nothing changed: a press, the focus, an open menu and selected text go with
 * them.
 */

/** Draws one element per id and keeps it while the id stays; the element reads the newest values of its entry. */
export function ForEachId<T>(props: {
  each: readonly T[];
  /** What makes an entry the same one as before; entries with the same id keep their order among themselves. */
  id: (item: T) => string;
  children: (item: Accessor<T>) => JSX.Element;
}) {
  const byId = createMemo(() => {
    const items = new Map<string, T>();
    for (const item of props.each) {
      let id = props.id(item);
      while (items.has(id)) id += "+";
      items.set(id, item);
    }
    return items;
  });
  return (
    <For each={[...byId().keys()]}>
      {(id) =>
        props.children(
          createMemo(
            (before: T) => byId().get(id) ?? before,
            untrack(() => byId().get(id)!),
          ),
        )
      }
    </For>
  );
}

/**
 * For a part that draws its own list by object, such as `Facts`: the entry made from the same data stays the same
 * object. `data` is plain data, so equal data means the same entry.
 */
export function createKeptEntries<TData, TEntry>(data: Accessor<readonly TData[]>, make: (data: TData) => TEntry): Accessor<TEntry[]> {
  let before = new Map<string, TEntry>();
  return createMemo(() => {
    const next = new Map<string, TEntry>();
    const entries = data().map((each) => {
      const key = JSON.stringify(each);
      const entry = before.get(key) ?? make(each);
      next.set(key, entry);
      return entry;
    });
    before = next;
    return entries;
  });
}

/**
 * For content that a list draws again for every new row object, such as a `Table` cell: a press on it arrives only
 * while its element stays. Each `slot` is drawn once and the same element is handed back from then on; what changes in
 * it is `says`, plain data that `draw` reads where it shows it. So `draw` keeps its elements for every value.
 */
export function createKeptContent<T>(draw: (says: Accessor<T>) => JSX.Element) {
  const keep = createKeptSlots<T>();
  return (slot: string, says: T): JSX.Element => keep(slot, says, draw);
}

/**
 * `createKeptContent` with `draw` given where a slot is used: for a `Canvas`, which has to be written in the JSX of
 * the part that places it, such as a `Table` column.
 */
export function createKeptSlots<T>() {
  const owner = getOwner();
  const kept = new Map<string, { say: Setter<T>; content: JSX.Element; dispose: () => void }>();
  onCleanup(() => {
    for (const entry of kept.values()) entry.dispose();
  });
  return (slot: string, says: T, draw: (says: Accessor<T>) => JSX.Element): JSX.Element => {
    // the server draws once
    if (isServer) return draw(() => says);
    const before = kept.get(slot);
    if (before) {
      before.say(() => says);
      return before.content;
    }
    return createRoot((dispose) => {
      const [said, say] = createSignal(says, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
      const content = draw(said);
      kept.set(slot, { say, content, dispose });
      return content;
    }, owner);
  };
}
