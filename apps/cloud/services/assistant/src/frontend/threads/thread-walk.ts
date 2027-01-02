// The way through the threads of a list with ↑ and ↓, while one of them is open beside it. Nothing in this file knows the
// page: the order, the next thread and the tabs are values, so the page only shows what stands in them.

type ListNow = {
  /** Names what the list shows: its filter and its search. */
  list: string;
  /** The thread that is open beside the list. */
  open: string | null;
  /** The loaded threads in the order of the list. */
  ids: readonly string[];
  /** Whether there are threads that are not loaded yet. */
  more: boolean;
};

/** The list as it is now, and the order that the person walks through. */
export type ThreadWalk = ListNow & { order: readonly string[] };

/**
 * The order is the one that the list had when a thread was opened, and it stays as long as one is open: a thread that
 * changes its group keeps its place. A new thread comes on top, and the threads of the next page come at the end. A thread
 * that is gone keeps its place too, and `stepInWalk` skips it.
 */
export const walkThreads = (before: ThreadWalk | undefined, now: ListNow): ThreadWalk => {
  if (!before || before.list !== now.list || before.open === null || now.open === null) return { ...now, order: now.ids };
  const known = new Set(before.order);
  // Only a list that had more pages can have got the next one, and its threads stand below all that it had.
  const end = before.more ? now.ids.findLastIndex((id) => known.has(id)) : now.ids.length;
  const added = now.ids.flatMap((id, index) => (known.has(id) ? [] : [{ id, isNextPage: index > end }]));
  const idsOf = (isNextPage: boolean) => added.filter((thread) => thread.isNextPage === isNextPage).map(({ id }) => id);
  return { ...now, order: [...idsOf(false), ...before.order, ...idsOf(true)] };
};

/**
 * The thread above (-1) or below (1) the open one. `"next page"`: it is not loaded yet. `null`: there is none. From a thread
 * that is not in the list, such as one from a link, the way down leads to the first one.
 */
export const stepInWalk = ({ order, open, ids, more }: ThreadWalk, step: 1 | -1): { id: string } | "next page" | null => {
  const loaded = new Set(ids);
  const from = open === null ? -1 : order.indexOf(open);
  if (from >= 0 || step === 1)
    for (let at = from + step; at >= 0 && at < order.length; at += step) if (loaded.has(order[at]!)) return { id: order[at]! };
  return step === 1 && more ? "next page" : null;
};

/** The threads that are open as tabs. `travelling` is the one tab that moves along with the steps. */
export type ThreadTabs = { tabs: readonly string[]; travelling: string | null };

/**
 * The tabs after a step from one thread to another. The travelling tab shows the new thread. Without one, a new tab opens
 * beside the thread that the step left. A thread that has a tab already keeps it.
 */
export const stepTab = ({ tabs, travelling }: ThreadTabs, from: string, to: string): ThreadTabs => {
  if (tabs.includes(to)) return { tabs, travelling };
  const at = travelling === null ? -1 : tabs.indexOf(travelling);
  return { tabs: at < 0 ? tabs.toSpliced(tabs.indexOf(from) + 1, 0, to) : tabs.with(at, to), travelling: to };
};

/** A click or a letter in the text of a thread keeps its tab, and the next step opens another one. */
export const keepTab = ({ tabs }: ThreadTabs): ThreadTabs => ({ tabs, travelling: null });
