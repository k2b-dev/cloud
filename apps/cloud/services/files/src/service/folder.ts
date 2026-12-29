import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { ENTRY_NAME_BYTES, type FolderView, type FolderViewQuery, MAX_LEVELS, type StorageIcon } from "../contracts";
import { requireEntries, requireStorage, type StorageCaller, type TreeEntry } from "../permissions";
import { presentAccess } from "./access";
import { refuse } from "./messages";
import { entryName } from "./names";

/** The place of the last row of a page in its order: folders first, then the value the list is sorted by, then the name. */
const PlaceSchema = z.object({ file: z.boolean(), value: z.string().regex(/^\d{1,20}$/), name: z.string() });
type Place = z.infer<typeof PlaceSchema>;

const writePlace = (place: Place) => Buffer.from(JSON.stringify(place)).toString("base64url");
const readPlace = (cursor: string): Place | null => {
  try {
    const place = PlaceSchema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    return place.success && place.data.name.isWellFormed() && !place.data.name.includes("\0") ? place.data : null;
  } catch {
    return null;
  }
};

type ItemRow = Place & { id: string; size: number | null; changed_at: Date; changed_by: string | null };

/**
 * One page of a folder in the wanted order. The order has no two equal rows, because a name is unique in its folder,
 * and the cursor holds the values of the last row and not its position. So an entry that comes or goes between two
 * pages moves no other one. The last change of an entry is its latest activity, except for a move, which changes
 * nothing about the entry itself; an entry without activity changed when it was created.
 */
const readItems = (folder: Pick<TreeEntry, "id" | "storage_id">, query: FolderViewQuery, after: Place | null) => {
  const last = sql`
    LEFT JOIN LATERAL (
      SELECT happened_at, actor_name FROM files.activity
      WHERE activity.entry_id = entry.id AND activity.action <> 'entry.moved' ORDER BY activity.id DESC LIMIT 1
    ) last ON true`;
  const changedAt = sql`COALESCE(last.happened_at, version.created_at, entry.created_at)`;
  const value = {
    name: sql`0`,
    size: sql`COALESCE(version.size, 0)`,
    changed: sql`(EXTRACT(EPOCH FROM ${changedAt}) * 1000000)`,
  }[query.sort];
  const down = query.direction === "desc";
  const [valueOrder, valuePast] = down ? [sql`DESC`, sql`<`] : [sql`ASC`, sql`>`];
  // Rows with the same size or time stand by name from A to Z in both directions.
  const [nameOrder, namePast] = down && query.sort === "name" ? [sql`DESC`, sql`<`] : [sql`ASC`, sql`>`];
  return sql<ItemRow[]>`
    WITH listed AS (
      SELECT entry.id, entry.name, entry.version_id IS NOT NULL AS file, version.size, entry.created_at,
        version.created_at AS version_created_at, (${value})::numeric(20, 0) AS value
      FROM files.entries entry
      LEFT JOIN files.versions version ON version.entry_id = entry.id AND version.id = entry.version_id
      ${query.sort === "changed" ? last : sql``}
      WHERE entry.parent_id = ${folder.id}::uuid AND entry.storage_id = ${folder.storage_id}::uuid
    ),
    page AS (
      SELECT * FROM listed
      WHERE ${
        after === null
          ? sql`true`
          : sql`(file > ${after.file} OR (file = ${after.file} AND (
              value ${valuePast} ${after.value}::numeric
              OR (value = ${after.value}::numeric AND name COLLATE files.natural_order ${namePast} ${after.name}::text COLLATE files.natural_order))))`
      }
      ORDER BY file, value ${valueOrder}, name COLLATE files.natural_order ${nameOrder}
      LIMIT ${query.limit + 1}
    )
    SELECT entry.id, entry.name, entry.file, entry.value::text AS value, entry.size::float8 AS size,
      COALESCE(last.happened_at, entry.version_created_at, entry.created_at) AS changed_at, last.actor_name AS changed_by
    FROM page entry ${last}
    ORDER BY entry.file, entry.value ${valueOrder}, entry.name COLLATE files.natural_order ${nameOrder}`;
};

/**
 * What a page of a folder shows, for the ID of the folder or of a file in it. Everything after `requireEntries` is only
 * read for somebody who may read it, so an ID that does not exist and one of somebody else end at the same place.
 */
export const readFolder = async (caller: StorageCaller, id: string, query: FolderViewQuery): Promise<Result<FolderView>> => {
  const after = query.cursor === undefined ? null : readPlace(query.cursor);
  if (query.cursor !== undefined && !after) return fail(err.badInput("The cursor is none of this list."));
  const found = await requireEntries(caller, [{ id, minimum: "read" }]);
  if (!found.ok) return found;
  const [entry] = found.data;
  if (!entry) return refuse(caller.locale, "NOT_FOUND");
  const folder = { id: entry.version_id && entry.parent_id ? entry.parent_id : entry.id, storage_id: entry.storage_id };
  const [storage, places, rows] = await Promise.all([
    requireStorage(caller, folder.storage_id, "read"),
    sql<{ id: string; name: string | null; storage_name: string | null; icon: StorageIcon; personal: boolean; count: number }[]>`
      WITH RECURSIVE above AS (
        SELECT id, parent_id, name, 0 AS steps FROM files.entries WHERE id = ${folder.id}::uuid AND storage_id = ${folder.storage_id}::uuid
        UNION ALL
        SELECT up.id, up.parent_id, up.name, above.steps + 1 FROM above
        CROSS JOIN LATERAL (SELECT id, parent_id, name FROM files.entries WHERE id = above.parent_id OFFSET 0) up
        WHERE above.steps <= ${MAX_LEVELS}::int
      )
      SELECT above.id, above.name, storage.name AS storage_name, storage.icon, storage.personal,
        (SELECT COUNT(*)::int FROM files.entries WHERE parent_id = ${folder.id}::uuid AND storage_id = ${folder.storage_id}::uuid) AS count
      FROM above JOIN files.storages storage ON storage.id = ${folder.storage_id}::uuid
      ORDER BY above.steps DESC`,
    readItems(folder, query, after),
  ]);
  const [top] = places;
  // The permission and the content are read at the same moment, so a folder that has just left the storage shows nothing.
  if (!storage.ok || !top) return refuse(caller.locale, "NOT_FOUND");
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  // Nothing about the others is even read for somebody who does not manage the storage, so not even the time tells.
  const managed = storage.data.permission === "admin" && !top.personal && !after;
  return ok({
    storage: {
      id: storage.data.id,
      name: top.storage_name,
      icon: top.icon,
      personal: top.personal,
      permission: storage.data.permission,
      access: managed ? await presentAccess(caller, storage.data.id) : null,
    },
    path: places.map(({ id, name }) => ({ id, name })),
    fileId: entry.version_id ? entry.id : null,
    count: top.count,
    items: page.map((row) => ({
      id: row.id,
      type: row.file ? ("file" as const) : ("folder" as const),
      name: row.name,
      size: row.file ? (row.size ?? 0) : null,
      changedAt: row.changed_at.toISOString(),
      changedBy: row.changed_by,
    })),
    nextCursor: rows.length > page.length && last ? writePlace({ file: last.file, value: last.value, name: last.name }) : null,
  });
};

/** Where the number of a further name goes: before the extension, and at the end of a name that is only a dot and letters. */
const splitName = (name: string): [string, string] => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
};

/** Cuts a name to the bytes that are left for it, between two characters as a person sees them. */
const fitting = (name: string, bytes: number) => {
  let kept = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(name)) {
    if (Buffer.byteLength(kept + segment) > bytes) break;
    kept += segment;
  }
  return kept.trimEnd();
};

/**
 * The name itself, or the first one with a number that is free now. Capital letters do not tell two names apart here,
 * although the database would store both: a suggestion should not look like one that is already there.
 */
export const suggestName = async (caller: StorageCaller, id: string, wanted: string): Promise<Result<{ name: string }>> => {
  const name = entryName(wanted, caller.locale);
  if (!name.ok) return name;
  const found = await requireEntries(caller, [{ id, minimum: "write" }]);
  if (!found.ok) return found;
  const [folder] = found.data;
  if (!folder || folder.version_id) return refuse(caller.locale, "NOT_A_FOLDER");
  const taken = new Set(
    (
      await sql<{ name: string }[]>`
        SELECT lower(name COLLATE files.natural_order) AS name FROM files.entries
        WHERE parent_id = ${folder.id}::uuid AND storage_id = ${folder.storage_id}::uuid`
    ).map((row) => row.name),
  );
  const [stem, extension] = splitName(name.data);
  let free = name.data;
  for (let number = 2; taken.has(free.toLowerCase()); number++) {
    const end = ` ${number}${extension}`;
    free = `${fitting(stem, ENTRY_NAME_BYTES - Buffer.byteLength(end))}${end}`;
  }
  return ok({ name: free });
};
