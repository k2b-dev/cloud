import { sql } from "@k2b/cloud";
import { compareNoteOrder } from "../lib/note-order";
import { SIDEBAR_FIRST_ROWS, SIDEBAR_MAX_WINDOW, SIDEBAR_PAGE_SIZE, type SidebarTreeSort } from "../lib/sidebar-tree";
import { liveNotes } from "./live-notes";

/**
 * The note tree, one level at a time. A notebook can hold tens of thousands of
 * notes, so the sidebar never loads the whole tree: it reads the levels a
 * person opened, a window of rows at a time, without Markdown. A level read
 * costs its own siblings, never the rest of the notebook.
 */

export type TreeSort = SidebarTreeSort;

export type TreeEntry = {
  id: string;
  shortId: string;
  parentId: string | null;
  title: string;
  position: number;
  hasChildren: boolean;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  /** The note's symbol (lib/note-appearance.ts), or none. */
  icon?: string | null;
};

export type TreeLevelWindow = {
  parentId: string | null;
  total: number;
  offset: number;
  items: TreeEntry[];
};

/** A notebook this small loads whole and opens every branch, as a short tree reads best at a glance. */
export const SMALL_TREE_NOTES = SIDEBAR_FIRST_ROWS;

type DbTreeEntry = {
  id: string;
  short_id: string;
  parent_id: string | null;
  title: string;
  position: number;
  has_children: boolean;
  created_at: Date;
  updated_at: Date;
  locked_at: Date | null;
  icon: string | null;
};

const toEntry = (row: DbTreeEntry): TreeEntry => ({
  id: row.id,
  shortId: row.short_id,
  parentId: row.parent_id,
  title: row.title,
  position: row.position,
  hasChildren: row.has_children,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  lockedAt: row.locked_at?.toISOString() ?? null,
  icon: row.icon,
});

type NamedEntry = Pick<TreeEntry, "title" | "shortId">;
const byTitle = (left: NamedEntry, right: NamedEntry) => left.title.localeCompare(right.title) || left.shortId.localeCompare(right.shortId);

const byDate = (field: "createdAt" | "updatedAt") => (left: TreeEntry, right: TreeEntry) =>
  right[field].localeCompare(left[field]) || byTitle(left, right);

/** One level in the order on screen: the notebook order or newest first, the homepage leading its own level. */
export const sortLevel = (entries: TreeEntry[], sort: TreeSort, locale: string, homepageId: string | null): TreeEntry[] => {
  const sorted = [...entries].sort(
    sort === "title"
      ? compareNoteOrder(locale, (entry: TreeEntry) => entry.shortId)
      : byDate(sort === "created" ? "createdAt" : "updatedAt"),
  );
  const home = homepageId ? sorted.findIndex((entry) => entry.id === homepageId) : -1;
  if (home > 0) sorted.unshift(...sorted.splice(home, 1));
  return sorted;
};

// In Book a nested start page belongs to the root. Apply the same move to the
// ordering keys, the visible rows and the former parent's disclosure.
const rootFilter = (bookHome: string | null) =>
  bookHome ? sql`(n.parent_id IS NULL OR n.id = ${bookHome}::uuid)` : sql`n.parent_id IS NULL`;

const levelParent = (bookHome: string | null) =>
  bookHome ? sql`CASE WHEN n.id <> ${bookHome}::uuid THEN n.parent_id END` : sql`n.parent_id`;

const selectEntries = (bookHome: string | null = null) => sql`
  SELECT
    n.id, n.short_id, ${levelParent(bookHome)} AS parent_id,
    n.title, n.position, n.created_at, n.updated_at, n.locked_at, n.icon,
    EXISTS(SELECT 1 FROM ${liveNotes()} child WHERE child.parent_id = n.id
      ${bookHome ? sql`AND child.id <> ${bookHome}::uuid` : sql``}) AS has_children
  FROM ${liveNotes()} n
`;

/** Every note of one level, without Markdown, in the order on screen. */
export const readLevel = async (params: {
  notebookId: string;
  parentId: string | null;
  sort: TreeSort;
  locale: string;
  homepageId: string | null;
  /** Book's reading order: the start page leads the top level wherever it lives and leaves its own level. */
  book?: boolean;
}): Promise<TreeEntry[]> => {
  const bookHome = params.book ? params.homepageId : null;
  const level =
    params.parentId === null
      ? rootFilter(bookHome)
      : sql`n.parent_id = ${params.parentId}::uuid ${bookHome ? sql`AND n.id <> ${bookHome}::uuid` : sql``}`;
  const rows = await sql<DbTreeEntry[]>`
    ${selectEntries(bookHome)} WHERE n.notebook_id = ${params.notebookId}::uuid AND ${level}
  `;
  return sortLevel(rows.map(toEntry), params.sort, params.locale, params.homepageId);
};

const firstKeys = <Key>(keys: Key[], compare: (a: Key, b: Key) => number) => {
  // Keep the first screen in order. A key outside it costs just one comparison.
  // Seed with the tail and scan from the front so both ascending and descending inputs
  // fill the window early, instead of inserting every note from a descending import.
  const first = keys.slice(-SIDEBAR_FIRST_ROWS).sort(compare);
  for (let i = 0; i < keys.length - SIDEBAR_FIRST_ROWS; i++) {
    const key = keys[i]!;
    if (compare(key, first[SIDEBAR_FIRST_ROWS - 1]!) >= 0) continue;
    let left = 0;
    let right = SIDEBAR_FIRST_ROWS - 1;
    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      if (compare(key, first[mid]!) < 0) right = mid;
      else left = mid + 1;
    }
    first.pop();
    first.splice(left, 0, key);
  }
  return first;
};

type RootParams = Omit<Parameters<typeof readLevel>[0], "parentId">;

const rootDetails = async (
  notebookId: string,
  first: { shortId: string }[],
  total: number,
  bookHome: string | null = null,
): Promise<TreeLevelWindow> => {
  const ids = first.map((key) => key.shortId);
  if (!ids.length) return { parentId: null, total: 0, offset: 0, items: [] };
  const rows = await sql<DbTreeEntry[]>`
    ${selectEntries(bookHome)} JOIN unnest(${sql.array(ids, "TEXT")}) WITH ORDINALITY page(short_id, rank) ON page.short_id = n.short_id
    WHERE n.notebook_id = ${notebookId}::uuid AND ${rootFilter(bookHome)} ORDER BY page.rank
  `;
  return { parentId: null, total, offset: 0, items: rows.map(toEntry) };
};

// Read through the last visible millisecond, including all ties: JS compares ISO dates at
// millisecond precision, then orders titles and IDs in the same way as the full level.
// The home page may be older than that boundary. Limit the first index scan and bound
// both ends of the second, so PostgreSQL only needs a full scan for the exact root count.
const firstByDate = async (params: RootParams): Promise<TreeLevelWindow> => {
  const { notebookId, homepageId } = params;
  const stamp = params.sort === "created" ? sql`created_at` : sql`updated_at`;
  type Key = Pick<TreeEntry, "shortId" | "title"> & { stamp: Date; home: boolean; total: number };
  const keys = await sql<Key[]>`
    WITH latest AS (
      SELECT id, short_id, title, ${stamp} AS stamp FROM ${liveNotes()} AS notes
      WHERE notebook_id = ${notebookId}::uuid AND parent_id IS NULL
      ORDER BY ${stamp} DESC LIMIT ${SIDEBAR_FIRST_ROWS}
    ), boundary AS (SELECT min(stamp) AS cutoff FROM latest), candidates AS (
      SELECT id, short_id, title, stamp FROM latest
      UNION ALL
      SELECT id, short_id, title, ${stamp} FROM ${liveNotes()} AS notes
      WHERE notebook_id = ${notebookId}::uuid AND parent_id IS NULL
        AND id NOT IN (SELECT id FROM latest)
        AND (id = ${homepageId}::uuid OR ${stamp} BETWEEN
          (SELECT date_trunc('milliseconds', cutoff) FROM boundary) AND (SELECT cutoff FROM boundary))
    )
    SELECT short_id AS "shortId", title, stamp, (id = ${homepageId}::uuid) IS TRUE AS home,
      (SELECT count(*)::int FROM ${liveNotes()} AS notes WHERE notebook_id = ${notebookId}::uuid AND parent_id IS NULL) AS total
    FROM candidates
  `;
  const first = firstKeys(keys, (a, b) => Number(b.home) - Number(a.home) || b.stamp.getTime() - a.stamp.getTime() || byTitle(a, b));
  return rootDetails(notebookId, first, keys[0]?.total ?? 0);
};

/**
 * A flat notebook can have every note at the root. Keep the reader's numeric locale order,
 * but only read dates, locks, icons and child existence for the visible window. The short ID
 * breaks title ties exactly as in the other levels. Book can move a nested home page to the root.
 */
export const firstRootWindow = async (params: RootParams): Promise<TreeLevelWindow> => {
  if (params.sort === "title") return titleRootWindow(params);
  if (params.book) return levelWindow(null, await readLevel({ ...params, parentId: null }), { limit: SIDEBAR_FIRST_ROWS });

  return firstByDate(params);
};

type LevelKey = NamedEntry & { parentId?: string | null; home?: boolean };
type TitleKey = LevelKey & { position: number; selected?: boolean };
type DateKey = LevelKey & { stamp: Date };

const homeColumn = (id: string | null) => (id ? sql`, n.id = ${id}::uuid AS home` : sql``);
const homeFirst = (a: LevelKey, b: LevelKey) => (a.home === b.home ? 0 : a.home ? -1 : 1);

const titleRootWindow = async (params: RootParams, around?: string): Promise<TreeLevelWindow> => {
  const bookHome = params.book ? params.homepageId : null;
  const keys = await sql<TitleKey[]>`
    SELECT short_id AS "shortId", title, position ${homeColumn(params.homepageId)}
      ${around ? sql`, n.id = ${around}::uuid AS selected` : sql``}
    FROM ${liveNotes()} n WHERE n.notebook_id = ${params.notebookId}::uuid AND ${rootFilter(bookHome)}
  `;
  const order = compareNoteOrder(params.locale, (key: TitleKey) => key.shortId);
  const compare = (a: TitleKey, b: TitleKey) => homeFirst(a, b) || order(a, b);
  const target = around && keys.find((key) => key.selected);
  if (!target || target.home) return rootDetails(params.notebookId, firstKeys(keys, compare), keys.length, bookHome);

  const { offset, visible } = selectedKeys(keys, target, compare);
  const page = await rootDetails(params.notebookId, visible, keys.length, bookHome);
  return { ...page, offset };
};

// A title import may already be ordered in either direction. A single pass then gives the window.
const selectedKeys = <Key>(keys: Key[], target: Key, compare: (a: Key, b: Key) => number) => {
  const size = SIDEBAR_FIRST_ROWS;
  if (compare(keys[0]!, keys[keys.length - 1]!) > 0) keys.reverse();
  if (keys.every((key, index) => index === 0 || compare(keys[index - 1]!, key) <= 0)) {
    const offset = Math.floor(keys.indexOf(target) / size) * size;
    return { offset, visible: keys.slice(offset, offset + size) };
  }

  // Count the keys before the target, then take only its nearest neighbours on either side.
  // This preserves the reader's locale order without sorting every title in a large, mixed import.
  const before: Key[] = [];
  const after: Key[] = [];
  for (const key of keys) {
    if (compare(key, target) < 0) before.push(key);
    else after.push(key);
  }
  const lead = before.length % size;
  const left = lead
    ? firstKeys(before, (a, b) => compare(b, a))
        .slice(0, lead)
        .reverse()
    : [];
  return { offset: before.length - lead, visible: left.concat(firstKeys(after, compare).slice(0, size - lead)) };
};

const windowSize = (limit?: number) => Math.min(SIDEBAR_MAX_WINDOW, Math.max(1, limit ?? SIDEBAR_PAGE_SIZE));

/** A refresh can include several windows of one level. Order its keys once in the reader's
 * language, then fetch dates, icons, locks and child existence only for the union of visible IDs. */
export const readLevelWindows = async (
  params: RootParams & {
    /** `last` reads the final row of the level, whatever its size. */
    levels: Array<{ parentId: string | null; offset: number; limit: number; last?: boolean }>;
  },
): Promise<TreeLevelWindow[]> => {
  const { notebookId, levels, homepageId } = params;
  if (!levels.length) return [];
  const bookHome = params.book ? homepageId : null;
  const parents = new Set(levels.map((level) => level.parentId));
  const root = parents.delete(null);
  const children = sql`n.parent_id = ANY(${sql.array([...parents], "UUID")})${bookHome ? sql` AND n.id <> ${bookHome}::uuid` : sql``}`;
  const where = root ? (parents.size ? sql`(${rootFilter(bookHome)} OR (${children}))` : rootFilter(bookHome)) : children;
  const scope = sql`
    ${homeColumn(homepageId)}
    ${parents.size ? sql`, ${levelParent(bookHome)} AS "parentId"` : sql``}
    FROM ${liveNotes()} n WHERE n.notebook_id = ${notebookId}::uuid AND ${where}
  `;
  const pick = <Key extends LevelKey>(keys: Key[], order: (a: Key, b: Key) => number) => {
    const groups = Map.groupBy(keys, (key) => key.parentId ?? null);
    for (const group of groups.values()) group.sort((a, b) => homeFirst(a, b) || order(a, b));
    return levels.map(({ parentId, offset, limit, last }) => {
      const group = groups.get(parentId) ?? [];
      const start = Math.min(group.length, Math.max(0, last ? group.length - 1 : offset));
      return { parentId, offset: start, total: group.length, ids: group.slice(start, start + windowSize(limit)).map((key) => key.shortId) };
    });
  };
  const windows =
    params.sort === "title"
      ? pick(
          await sql<TitleKey[]>`SELECT short_id AS "shortId", title, position ${scope}`,
          compareNoteOrder(params.locale, (key: TitleKey) => key.shortId),
        )
      : pick(
          await sql<
            DateKey[]
          >`SELECT short_id AS "shortId", title, ${params.sort === "created" ? sql`created_at` : sql`updated_at`} AS stamp ${scope}`,
          (a, b) => b.stamp.getTime() - a.stamp.getTime() || byTitle(a, b),
        );
  const ids = [...new Set(windows.flatMap((window) => window.ids))];
  const rows = ids.length
    ? await sql<DbTreeEntry[]>`
    ${selectEntries(bookHome)} WHERE n.notebook_id = ${notebookId}::uuid AND n.short_id = ANY(${sql.array(ids, "TEXT")})
  `
    : [];
  const entries = new Map(rows.map((row) => [row.short_id, toEntry(row)]));
  return windows.map(({ ids, ...window }) => ({
    ...window,
    items: ids.flatMap((id) => {
      const row = entries.get(id);
      // A concurrent move must not put a note in its former branch.
      return row && row.parentId === window.parentId ? [row] : [];
    }),
  }));
};

/** The window of rows starting at `offset`, or the page that holds `around` when it sits in this level. */
export const levelWindow = (
  parentId: string | null,
  level: TreeEntry[],
  window: { offset?: number; limit?: number; around?: string },
): TreeLevelWindow => {
  const limit = windowSize(window.limit);
  const at = window.around ? level.findIndex((entry) => entry.id === window.around) : -1;
  const offset = at >= 0 ? Math.floor(at / limit) * limit : Math.min(Math.max(0, window.offset ?? 0), level.length);
  return { parentId, total: level.length, offset, items: level.slice(offset, offset + limit) };
};

/** The notes above one note, from the top level down to its parent. Bounded by the tree's depth. */
export const ancestorIds = async (noteId: string): Promise<string[]> => {
  const rows = await sql<{ id: string }[]>`
    WITH RECURSIVE chain AS (
      SELECT parent_id AS id, 1 AS depth FROM ${liveNotes()} AS notes WHERE id = ${noteId}::uuid
      UNION ALL
      SELECT n.parent_id, chain.depth + 1 FROM ${liveNotes()} n JOIN chain ON n.id = chain.id
      WHERE chain.id IS NOT NULL AND chain.depth < 256
    )
    SELECT id FROM chain WHERE id IS NOT NULL ORDER BY depth DESC
  `;
  return rows.map((row) => row.id);
};

export const countNotes = async (notebookId: string): Promise<number> => {
  const [row] = await sql<
    { count: number }[]
  >`SELECT COUNT(*)::int AS count FROM ${liveNotes()} AS notes WHERE notebook_id = ${notebookId}::uuid`;
  return row?.count ?? 0;
};

/**
 * The levels that show one note: the top level and every level on its way
 * down, each as the window that holds the next step. `expandedIds` are the
 * notes that open on the way.
 */
export const revealNote = async (params: {
  notebookId: string;
  noteId: string;
  sort: TreeSort;
  locale: string;
  homepageId: string | null;
  book?: boolean;
}): Promise<{ levels: TreeLevelWindow[]; expandedIds: string[] }> => {
  let ancestors = await ancestorIds(params.noteId);
  // In Book the start page and its sub-pages hang from the top level.
  if (params.book && params.homepageId) {
    if (params.noteId === params.homepageId) ancestors = [];
    else if (ancestors.includes(params.homepageId)) ancestors = ancestors.slice(ancestors.indexOf(params.homepageId));
  }
  const parents = [null, ...ancestors];
  const path = [...ancestors, params.noteId];
  const levels = await Promise.all(
    parents.map(async (parentId, depth) =>
      parentId === null && params.sort === "title"
        ? titleRootWindow(params, path[depth])
        : levelWindow(parentId, await readLevel({ ...params, parentId }), { around: path[depth], limit: SIDEBAR_FIRST_ROWS }),
    ),
  );
  return { levels, expandedIds: ancestors };
};

/** A small notebook whole: every level complete, every branch open. */
export const readSmallTree = async (params: {
  notebookId: string;
  sort: TreeSort;
  locale: string;
  homepageId: string | null;
}): Promise<{ levels: TreeLevelWindow[]; expandedIds: string[] }> => {
  const rows = await sql<DbTreeEntry[]>`${selectEntries()} WHERE n.notebook_id = ${params.notebookId}::uuid LIMIT ${SMALL_TREE_NOTES + 1}`;
  const byParent = new Map<string | null, TreeEntry[]>([[null, []]]);
  for (const entry of rows.map(toEntry)) byParent.set(entry.parentId, [...(byParent.get(entry.parentId) ?? []), entry]);
  const levels = [...byParent].map(([parentId, entries]) => {
    const level = sortLevel(entries, params.sort, params.locale, params.homepageId);
    return { parentId, total: level.length, offset: 0, items: level };
  });
  return { levels, expandedIds: [...byParent.keys()].filter((id): id is string => id !== null) };
};

export type TreeListView = "favorites" | "recents" | "tag";
export type TreeListEntry = TreeEntry & { tags: string[] };

/** How many notes Recent lists: as many as **Recently edited** on the Notebooks start page. */
export const RECENT_NOTE_LIMIT = 12;

/**
 * The notes of a sidebar filter, newest first: the person's favorites, the
 * most recently changed notes or the notes with one tag.
 */
export const listFiltered = async (params: {
  notebookId: string;
  userId: string;
  view: TreeListView;
  tag?: string;
  offset: number;
  limit: number;
}): Promise<{ total: number; items: TreeListEntry[] }> => {
  const recents = params.view === "recents";
  const limit = recents ? Math.min(params.limit, RECENT_NOTE_LIMIT) : params.limit;
  const offset = recents ? 0 : params.offset;
  // Favorites and tags start from their own indexed rows, so a filter costs its matches, not the notebook.
  const source =
    params.view === "favorites"
      ? sql`notebooks.note_favorites f JOIN ${liveNotes()} n ON n.id = f.note_id
          WHERE f.user_id = ${params.userId}::uuid AND f.notebook_id = ${params.notebookId}::uuid`
      : params.view === "tag"
        ? sql`notebooks.note_tags t JOIN ${liveNotes()} n ON n.id = t.note_id
            WHERE t.notebook_id = ${params.notebookId}::uuid AND t.tag = ${params.tag ?? ""}`
        : sql`${liveNotes()} n WHERE n.notebook_id = ${params.notebookId}::uuid`;
  // The page is read first and only its rows ask for sub-notes and tags, so the planner never hashes those indexes
  // for the whole table.
  const rows = await sql<(DbTreeEntry & { tags: string[] })[]>`
    WITH page AS MATERIALIZED (
      SELECT n.id, n.short_id, n.parent_id, n.title, n.position, n.created_at, n.updated_at, n.locked_at, n.icon
      FROM ${source}
      ORDER BY n.updated_at DESC, n.title, n.short_id
      LIMIT ${limit} OFFSET ${offset}
    )
    SELECT page.*,
      EXISTS(SELECT 1 FROM ${liveNotes()} child WHERE child.parent_id = page.id) AS has_children,
      ARRAY(SELECT nt.tag FROM notebooks.note_tags nt WHERE nt.note_id = page.id ORDER BY nt.tag) AS tags
    FROM page
    ORDER BY page.updated_at DESC, page.title, page.short_id
  `;
  const [count] = recents ? [{ count: rows.length }] : await sql<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM ${source}`;
  return { total: count?.count ?? 0, items: rows.map((row) => ({ ...toEntry(row), tags: row.tags })) };
};

/** Internal IDs of the notes with these public IDs in one notebook; IDs of other notebooks are left out. */
export const resolveNotebookNoteIds = async (notebookId: string, shortIds: string[]): Promise<Map<string, string>> => {
  const unique = [...new Set(shortIds)];
  if (unique.length === 0) return new Map();
  const rows = await sql<{ id: string; short_id: string }[]>`
    SELECT id, short_id FROM ${liveNotes()} AS notes
    WHERE notebook_id = ${notebookId}::uuid AND short_id = ANY(${sql.array(unique, "TEXT")})
  `;
  return new Map(rows.map((row) => [row.short_id, row.id]));
};
