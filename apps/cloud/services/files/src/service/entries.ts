import { sql } from "@k2b/cloud";
import { ok, type Result } from "@k2b/stdlib";
import {
  type ChangeEntry,
  type CopyEntry,
  type Entry,
  type EntryList,
  type EntryListQuery,
  MAX_COPIED_ENTRIES,
  MAX_LEVELS,
  MAX_MOVED_ENTRIES,
  type MovePreview,
} from "../contracts";
import { entryColumns, requireEntries, type StorageCaller, type TreeEntry } from "../permissions";
import { changeEntries, StartAgain } from "./access";
import { type ActivityAction, activityColumns, entryState, recordActivity } from "./activity";
import { refuse } from "./messages";
import { entryName } from "./names";

type Db = typeof sql;

export const presentEntry = (row: TreeEntry): Entry => ({
  id: row.id,
  type: row.version_id ? "file" : "folder",
  name: row.name,
  folderId: row.parent_id,
  storageId: row.storage_id,
  createdAt: row.created_at.toISOString(),
  version:
    row.version_id && row.fingerprint && row.version_created_at
      ? { id: row.version_id, size: row.size ?? 0, fingerprint: row.fingerprint, createdAt: row.version_created_at.toISOString() }
      : null,
});

/** An entry that this transaction has just written. */
export const written = async (tx: Db, id: string): Promise<Result<Entry>> => {
  const [row] = await tx<TreeEntry[]>`
    SELECT ${entryColumns()} FROM files.entries entry
    LEFT JOIN files.versions version ON version.entry_id = entry.id AND version.id = entry.version_id
    WHERE entry.id = ${id}::uuid`;
  if (!row) throw new Error("The entry was not stored");
  return ok(presentEntry(row));
};

export const getEntry = async (caller: StorageCaller, id: string): Promise<Result<Entry>> => {
  const found = await requireEntries(caller, [{ id, minimum: "read" }]);
  if (!found.ok) return found;
  const [entry] = found.data;
  return entry ? ok(presentEntry(entry)) : refuse(caller.locale, "NOT_FOUND");
};

/**
 * One page of a folder in one statement. A name is unique in its folder, so the name is the whole order and the whole
 * cursor: an entry that comes, goes, or changes between two pages neither hides nor repeats another one. The storage is
 * the one whose permission was read, so a folder that has moved away since then shows nothing.
 */
export const childrenStatement = (folder: Pick<TreeEntry, "id" | "storage_id">, query: Pick<EntryListQuery, "name" | "cursor" | "limit">) =>
  sql<(TreeEntry & { name: string })[]>`
    SELECT ${entryColumns()} FROM files.entries entry
    LEFT JOIN files.versions version ON version.entry_id = entry.id AND version.id = entry.version_id
    WHERE entry.parent_id = ${folder.id}::uuid AND entry.storage_id = ${folder.storage_id}::uuid
      AND ${query.name === undefined ? sql`true` : sql`entry.name = ${query.name}`}
      AND ${query.cursor === undefined ? sql`true` : sql`entry.name > ${query.cursor}`}
    ORDER BY entry.name LIMIT ${query.limit + 1}`;

export const listEntries = async (caller: StorageCaller, id: string, query: EntryListQuery): Promise<Result<EntryList>> => {
  const found = await requireEntries(caller, [{ id, minimum: "read" }]);
  if (!found.ok) return found;
  const [folder] = found.data;
  if (!folder || folder.version_id) return refuse(caller.locale, "NOT_A_FOLDER");
  const name = query.name === undefined ? undefined : entryName(query.name, caller.locale);
  if (name && !name.ok) return name;
  const rows = await childrenStatement(folder, { ...query, name: name?.data });
  const page = rows.slice(0, query.limit);
  return ok({ items: page.map(presentEntry), nextCursor: rows.length > page.length ? (page.at(-1)?.name ?? null) : null });
};

/**
 * Whether something with this name can go into this folder: the level it would be on, or why not. While the storage is
 * locked, no folder above can move, so the answer holds until the transaction ends. The database has the last word
 * about the name.
 */
export const placeIn = async (
  db: Db,
  locale: string,
  folder: TreeEntry,
  wanted: { name: string; entryId?: string },
): Promise<Result<{ level: number }>> => {
  if (folder.version_id) return refuse(locale, "NOT_A_FOLDER");
  const entryId = wanted.entryId ?? null;
  const [place] = await db<{ level: number; inside: boolean; taken: boolean }[]>`
    WITH RECURSIVE above AS (
      SELECT id, parent_id, 0 AS steps FROM files.entries WHERE id = ${folder.id}::uuid
      UNION ALL
      SELECT up.id, up.parent_id, above.steps + 1 FROM above
      CROSS JOIN LATERAL (SELECT id, parent_id FROM files.entries WHERE id = above.parent_id OFFSET 0) up
      WHERE above.steps < ${MAX_LEVELS}::int
    )
    SELECT MAX(steps)::int + 1 AS level, COALESCE(BOOL_OR(id = ${entryId}::uuid), false) AS inside,
      EXISTS (
        SELECT 1 FROM files.entries other
        WHERE other.parent_id = ${folder.id}::uuid AND other.storage_id = ${folder.storage_id}::uuid AND other.name = ${wanted.name}
          AND other.id IS DISTINCT FROM ${entryId}::uuid
      ) AS taken
    FROM above`;
  if (!place || place.inside) return refuse(locale, "INTO_ITSELF");
  if (place.level > MAX_LEVELS) return refuse(locale, "TOO_MANY_LEVELS", { limit: MAX_LEVELS });
  return place.taken ? refuse(locale, "NAME_TAKEN") : ok({ level: place.level });
};

export const createFolder = async (caller: StorageCaller, parentId: string, input: { name: string }): Promise<Result<Entry>> => {
  const name = entryName(input.name, caller.locale);
  if (!name.ok) return name;
  return changeEntries(caller, [{ id: parentId, minimum: "write", lock: "adds" }], async (tx, [folder]) => {
    if (!folder) return refuse(caller.locale, "NOT_FOUND");
    const place = await placeIn(tx, caller.locale, folder, { name: name.data });
    if (!place.ok) return place;
    const id = Bun.randomUUIDv7();
    await tx`
      INSERT INTO files.entries (id, storage_id, parent_id, name)
      VALUES (${id}::uuid, ${folder.storage_id}::uuid, ${folder.id}::uuid, ${name.data})`;
    const after = { storage_id: folder.storage_id, parent_id: folder.id, name: name.data, version_id: null };
    await recordActivity(tx, caller.authority, [
      { storageId: folder.storage_id, action: "folder.created", entryId: id, after: entryState(after) },
    ]);
    return written(tx, id);
  });
};

/** How many levels a folder has below itself. It looks only at folders, however many files are in them. */
const heightOf = async (tx: Db, folder: Pick<TreeEntry, "id" | "storage_id">): Promise<number> => {
  const [row] = await tx<{ height: number }[]>`
    WITH RECURSIVE below AS (
      SELECT ${folder.id}::uuid AS id, 0 AS depth
      UNION ALL
      SELECT child.id, below.depth + 1 FROM below
      CROSS JOIN LATERAL (SELECT id FROM files.entries WHERE parent_id = below.id AND version_id IS NULL OFFSET 0) child
      WHERE below.depth <= ${MAX_LEVELS}::int
    )
    SELECT MAX(depth + (EXISTS (
      SELECT 1 FROM files.entries inside WHERE inside.storage_id = ${folder.storage_id}::uuid AND inside.parent_id = below.id
    ))::int)::int AS height FROM below`;
  return row?.height ?? 0;
};

/**
 * An entry with everything in it, read in one statement and therefore in one state: `picked` has a row for each entry,
 * with its distance from the first one, how many there are, and the greatest distance. It stops one entry after the
 * limit. `allowed` is the same, or empty when the limit or the levels do not allow the action. LATERAL with OFFSET makes
 * the database look up the children of one folder after the other, instead of reading the whole table for a small one.
 * `copy_id` and `copy_folder_id` are the new IDs of a copy, handed down from folder to entry. A join of the tree with
 * itself would find them too, but PostgreSQL expects a few rows here and would compare every entry with every other.
 */
const wholeTree = (entry: Pick<TreeEntry, "id" | "storage_id">, limit: number, level: number) => sql`
  tree AS (
    SELECT id, parent_id, name, version_id, 0 AS depth, gen_random_uuid() AS copy_id, NULL::uuid AS copy_folder_id FROM files.entries
    WHERE id = ${entry.id}::uuid AND storage_id = ${entry.storage_id}::uuid
    UNION ALL
    SELECT child.id, child.parent_id, child.name, child.version_id, tree.depth + 1, gen_random_uuid(), tree.copy_id FROM tree
    CROSS JOIN LATERAL (
      SELECT id, parent_id, name, version_id FROM files.entries WHERE parent_id = tree.id AND storage_id = ${entry.storage_id}::uuid OFFSET 0
    ) child
    WHERE tree.version_id IS NULL AND tree.depth < ${MAX_LEVELS}::int
  ),
  picked AS MATERIALIZED (
    SELECT first.*, COUNT(*) OVER ()::int AS total, MAX(depth) OVER () AS height FROM (SELECT * FROM tree LIMIT ${limit + 1}) first
  ),
  allowed AS MATERIALIZED (
    SELECT * FROM picked WHERE total <= ${limit}::int AND height + ${level}::int <= ${MAX_LEVELS}::int
  )`;

type TreeSize = { total: number; height: number };
const treeFits = (
  locale: string,
  size: TreeSize | undefined,
  limit: number,
  level: number,
  tooMany: "TOO_MANY_TO_COPY" | "TOO_MANY_TO_MOVE",
): Result<void> => {
  // The entry was in this storage when it was looked up, and in none of the statement's rows: it has moved since.
  if (!size) throw new StartAgain();
  if (size.total > limit) return refuse(locale, tooMany, { limit });
  return size.height + level > MAX_LEVELS ? refuse(locale, "TOO_MANY_LEVELS", { limit: MAX_LEVELS }) : ok();
};

/**
 * Takes an entry with everything in it to another storage. Every row changes its storage and nothing else, so IDs,
 * versions, and activity stay. The statement counts, and changes nothing when there are too many.
 */
const moveToOtherStorage = async (tx: Db, caller: StorageCaller, entry: TreeEntry, folder: TreeEntry, name: string, level: number) => {
  const [size] = await tx<TreeSize[]>`
    WITH RECURSIVE ${wholeTree(entry, MAX_MOVED_ENTRIES, level)},
    moved AS (
      UPDATE files.entries entry SET storage_id = ${folder.storage_id}::uuid,
        parent_id = CASE WHEN entry.id = ${entry.id}::uuid THEN ${folder.id}::uuid ELSE entry.parent_id END,
        name = CASE WHEN entry.id = ${entry.id}::uuid THEN ${name} ELSE entry.name END
      WHERE entry.id = ANY(ARRAY(SELECT id FROM allowed))
    ),
    noted AS (
      INSERT INTO files.activity (${activityColumns.names()}, storage_id, entry_id, before, after)
      SELECT ${activityColumns.values(caller.authority, "entry.moved")}, ${folder.storage_id}::uuid, id,
        jsonb_build_object('storageId', ${entry.storage_id}::uuid, 'folderId', parent_id, 'name', name, 'versionId', version_id),
        jsonb_build_object('storageId', ${folder.storage_id}::uuid,
          'folderId', CASE WHEN depth = 0 THEN ${folder.id}::uuid ELSE parent_id END,
          'name', CASE WHEN depth = 0 THEN ${name} ELSE name END, 'versionId', version_id)
      FROM allowed
    )
    SELECT total, height FROM picked LIMIT 1`;
  return treeFits(caller.locale, size, MAX_MOVED_ENTRIES, level, "TOO_MANY_TO_MOVE");
};

/**
 * Renames an entry, moves it, or both. Within a storage this changes one row, no matter how much is inside. When the
 * entry already is where it should be, nothing happens and nothing is recorded, so the same request twice is the same as
 * once.
 */
export const changeEntry = async (caller: StorageCaller, id: string, input: ChangeEntry): Promise<Result<Entry>> => {
  const wantedName = input.name === undefined ? undefined : entryName(input.name, caller.locale);
  if (wantedName && !wantedName.ok) return wantedName;
  return changeEntries(
    caller,
    [
      { id, minimum: "write", lock: "rearranges" },
      ...(input.folderId ? [{ id: input.folderId, minimum: "write", lock: "adds" } as const] : []),
    ],
    async (tx, [entry, target]) => {
      if (!entry?.parent_id || entry.name === null) return refuse(caller.locale, "TOP_FOLDER");
      const name = wantedName?.data ?? entry.name;
      const folderId = target?.id ?? entry.parent_id;
      if (folderId === entry.parent_id && name === entry.name) return ok(presentEntry(entry));
      const after = entryState({ ...entry, storage_id: target?.storage_id ?? entry.storage_id, parent_id: folderId, name });
      const action: ActivityAction = folderId === entry.parent_id ? "entry.renamed" : "entry.moved";
      if (target && target.id !== entry.parent_id) {
        const place = await placeIn(tx, caller.locale, target, { name, entryId: entry.id });
        if (!place.ok) return place;
        if (target.storage_id !== entry.storage_id) {
          const moved = await moveToOtherStorage(tx, caller, entry, target, name, place.data.level);
          return moved.ok ? written(tx, entry.id) : moved;
        }
        if (!entry.version_id && place.data.level + (await heightOf(tx, entry)) > MAX_LEVELS)
          return refuse(caller.locale, "TOO_MANY_LEVELS", { limit: MAX_LEVELS });
      }
      await tx`UPDATE files.entries SET parent_id = ${folderId}::uuid, name = ${name} WHERE id = ${entry.id}::uuid`;
      await recordActivity(tx, caller.authority, [
        { storageId: entry.storage_id, action, entryId: entry.id, before: entryState(entry), after },
      ]);
      return written(tx, entry.id);
    },
  );
};

/**
 * Copies an entry with everything in it. The copies are new entries with one version each, which names the content of
 * the original, so no bytes are copied. The statement holds every version it copies until the copy is stored: a version
 * that goes at the same moment goes either before, and is not copied, or after, when the copy already uses the content.
 * The storage it reads from is not locked.
 */
export const copyEntry = async (caller: StorageCaller, id: string, input: CopyEntry): Promise<Result<Entry>> => {
  const wantedName = input.name === undefined ? undefined : entryName(input.name, caller.locale);
  if (wantedName && !wantedName.ok) return wantedName;
  return changeEntries(
    caller,
    [
      { id, minimum: "read", lock: null },
      { id: input.folderId, minimum: "write", lock: "adds" },
    ],
    async (tx, [source, folder]) => {
      if (!source?.parent_id || source.name === null || !folder) return refuse(caller.locale, "TOP_FOLDER");
      const name = wantedName?.data ?? source.name;
      const place = await placeIn(tx, caller.locale, folder, { name });
      if (!place.ok) return place;
      const { level } = place.data;
      const [copy] = await tx<(TreeSize & { id: string | null })[]>`
        WITH RECURSIVE ${wholeTree(source, MAX_COPIED_ENTRIES, level)},
        copies AS MATERIALIZED (
          SELECT id, version_id, depth, copy_id, COALESCE(copy_folder_id, ${folder.id}::uuid) AS folder_id,
            CASE WHEN depth = 0 THEN ${name} ELSE name END AS name,
            CASE WHEN version_id IS NOT NULL THEN gen_random_uuid() END AS copy_version_id
          FROM allowed
        ),
        held AS MATERIALIZED (
          SELECT files.copy_id, files.copy_version_id, version.content_id, version.size, version.fingerprint
          FROM (SELECT * FROM copies WHERE version_id IS NOT NULL ORDER BY id) files
          CROSS JOIN LATERAL (
            SELECT content_id, size, fingerprint FROM files.versions WHERE entry_id = files.id AND id = files.version_id FOR KEY SHARE
          ) version
        ),
        entries AS (
          INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
          SELECT copy_id, ${folder.storage_id}::uuid, folder_id, name, copy_version_id FROM copies
        ),
        versions AS (
          INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
          SELECT copy_id, copy_version_id, content_id, size, fingerprint FROM held
        ),
        noted AS (
          INSERT INTO files.activity (${activityColumns.names()}, storage_id, entry_id, after)
          SELECT ${activityColumns.values(caller.authority, "entry.copied")}, ${folder.storage_id}::uuid, copy_id,
            jsonb_build_object('storageId', ${folder.storage_id}::uuid, 'folderId', folder_id, 'name', name, 'versionId', copy_version_id)
          FROM copies
        )
        SELECT total, height, (SELECT copy_id FROM copies WHERE depth = 0) AS id FROM picked LIMIT 1`;
      const fits = treeFits(caller.locale, copy, MAX_COPIED_ENTRIES, level, "TOO_MANY_TO_COPY");
      if (!fits.ok) return fits;
      return written(tx, copy?.id ?? "");
    },
  );
};

/**
 * What a person should know before they move an entry: how many people and groups the storage of the folder is shared
 * with. It needs the same permissions as the move, and says no more than these two numbers.
 */
export const previewMove = async (caller: StorageCaller, id: string, input: { folderId: string }): Promise<Result<MovePreview>> => {
  const found = await requireEntries(caller, [
    { id, minimum: "write" },
    { id: input.folderId, minimum: "write" },
  ]);
  if (!found.ok) return found;
  const [entry, folder] = found.data;
  if (!entry || !folder) return refuse(caller.locale, "NOT_FOUND");
  if (!entry.parent_id) return refuse(caller.locale, "TOP_FOLDER");
  if (folder.version_id) return refuse(caller.locale, "NOT_A_FOLDER");
  const [shared] = await sql<{ people: number; groups: number }[]>`
    SELECT COUNT(entry.user_id)::int AS people, COUNT(entry.group_id)::int AS groups
    FROM files.storage_access link JOIN auth.access entry ON entry.id = link.access_id
    WHERE link.storage_id = ${folder.storage_id}::uuid AND entry.permission <> 'none'`;
  return ok({
    storageId: folder.storage_id,
    otherStorage: folder.storage_id !== entry.storage_id,
    people: shared?.people ?? 0,
    groups: shared?.groups ?? 0,
  });
};
