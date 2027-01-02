import { previousBookLevels } from "../lib/book-pager";
import type { SidebarLevel, SidebarList, SidebarNote, SidebarTreeState } from "../lib/sidebar-tree";
import { resolveIdsToShortIds } from "./notes";
import { counts } from "./trash";
import {
  countNotes,
  firstRootWindow,
  levelWindow,
  listFiltered,
  readLevel,
  readLevelWindows,
  readSmallTree,
  revealNote,
  SMALL_TREE_NOTES,
  type TreeEntry,
  type TreeLevelWindow,
  type TreeListView,
  type TreeSort,
} from "./tree-levels";

/**
 * The sidebar's tree for a page and its live refreshes, in public IDs. Every
 * call is bounded by the levels it names and their siblings.
 */

type Scope = { notebookId: string; sort: TreeSort; locale: string; homepageId: string | null; book?: boolean };

const toPublic = (entry: TreeEntry, shortIds: Map<string, string>): SidebarNote => ({
  id: entry.shortId,
  parentId: entry.parentId ? (shortIds.get(entry.parentId) ?? null) : null,
  title: entry.title,
  position: entry.position,
  hasChildren: entry.hasChildren,
  createdAt: entry.createdAt,
  updatedAt: entry.updatedAt,
  lockedAt: entry.lockedAt,
  icon: entry.icon ?? null,
});

const projectLevels = async (windows: TreeLevelWindow[]): Promise<{ levels: SidebarLevel[]; shortIds: Map<string, string> }> => {
  const parents = windows.flatMap((window) => [window.parentId, ...window.items.map((item) => item.parentId)]);
  const shortIds = await resolveIdsToShortIds({ ids: parents.filter((id): id is string => !!id) });
  return {
    shortIds,
    levels: windows.map((window) => ({
      parentId: window.parentId ? (shortIds.get(window.parentId) ?? null) : null,
      total: window.total,
      offset: window.offset,
      items: window.items.map((item) => toPublic(item, shortIds)),
    })),
  };
};

/** What the page shows on arrival: a small notebook whole, otherwise the top level and the way to the open note. */
export const loadSidebarTree = async ({
  showsTrash,
  ...params
}: Scope & {
  selectedNoteId: string | null;
  /** Whether the person may write in the notebook, and so sees its trash. */
  showsTrash: boolean;
}): Promise<SidebarTreeState> => {
  const { notes: total, trashed } = await counts({ notebookId: params.notebookId });
  const loaded =
    total <= SMALL_TREE_NOTES
      ? await readSmallTree(params)
      : params.selectedNoteId
        ? await revealNote({ ...params, noteId: params.selectedNoteId })
        : { levels: [await firstRootWindow(params)], expandedIds: [] };
  const { levels, shortIds } = await projectLevels(loaded.levels);
  return {
    total,
    ...(showsTrash ? { trashed } : {}),
    levels,
    expandedIds: loaded.expandedIds.map((id) => shortIds.get(id)).filter((id): id is string => !!id),
  };
};

/** The windows a sidebar has open, read again after a change. */
export const loadSidebarLevels = async (params: Parameters<typeof readLevelWindows>[0]): Promise<SidebarLevel[]> =>
  (await projectLevels(await readLevelWindows(params))).levels;

/** The levels that show one note, for a note opened from elsewhere while the sidebar stays mounted. */
export const revealSidebarNote = async (params: Scope & { noteId: string }): Promise<{ levels: SidebarLevel[]; expandedIds: string[] }> => {
  const revealed = await revealNote(params);
  const { levels, shortIds } = await projectLevels(revealed.levels);
  return { levels, expandedIds: revealed.expandedIds.map((id) => shortIds.get(id)).filter((id): id is string => !!id) };
};

export const loadSidebarList = async (params: {
  notebookId: string;
  userId: string;
  view: TreeListView;
  tag?: string;
  offset: number;
  limit: number;
}): Promise<SidebarList> => {
  const list = await listFiltered(params);
  const shortIds = await resolveIdsToShortIds({ ids: list.items.map((item) => item.parentId).filter((id): id is string => !!id) });
  return { total: list.total, offset: params.offset, items: list.items.map((item) => ({ ...toPublic(item, shortIds), tags: item.tags })) };
};

/** The first note of the top level in this order, where a notebook opens without a remembered or home note. */
export const firstSidebarNote = async (params: Scope): Promise<string | null> => (await firstRootWindow(params)).items[0]?.shortId ?? null;

/**
 * What Book's navigation shows on arrival: the way to the open page in the reading order, and the open page's own
 * sub-pages, so they stay reachable before or without JavaScript. `previousLevels` holds the rows only Back needs, the
 * end of the chapter before, so its branch stays folded.
 */
export const loadBookNavigation = async (
  params: Omit<Scope, "sort" | "book"> & { selectedNoteId: string | null },
): Promise<SidebarTreeState & { previousLevels: SidebarLevel[] }> => {
  const scope = { ...params, sort: "title" as const, book: true };
  const [total, revealed] = await Promise.all([
    countNotes(params.notebookId),
    params.selectedNoteId
      ? revealNote({ ...scope, noteId: params.selectedNoteId })
      : Promise.resolve({ levels: [levelWindow(null, [], {})], expandedIds: [] as string[] }),
  ]);
  const windows = params.selectedNoteId ? revealed.levels : [levelWindow(null, await readLevel({ ...scope, parentId: null }), {})];
  const own = params.selectedNoteId
    ? levelWindow(params.selectedNoteId, await readLevel({ ...scope, parentId: params.selectedNoteId }), {})
    : null;
  const visible = own && own.total > 0 ? [...windows, own] : windows;
  const previous = await previousBookLevels(
    visible,
    params.selectedNoteId,
    async (parentId, offset, last) => (await readLevelWindows({ ...scope, levels: [{ parentId, offset, limit: 1, last }] }))[0]!,
  );
  const { levels, shortIds } = await projectLevels([...visible, ...previous]);
  const expanded = [...revealed.expandedIds, ...(own && own.total > 0 ? [params.selectedNoteId!] : [])];
  return {
    total,
    levels: levels.slice(0, visible.length),
    previousLevels: levels.slice(visible.length),
    expandedIds: expanded.map((id) => shortIds.get(id)).filter((id): id is string => !!id),
  };
};
