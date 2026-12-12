import { sql } from "@k2b/cloud";
import { appEvents } from "@k2b/cloud/events";
import type { SQL } from "bun";
import type { gridsCapabilities } from "../capabilities";
import { type BaseStore, GridsDbError } from "../engine/store";
import { gridsLive, gridsLiveKey } from "./live";

const publisher = appEvents<typeof gridsCapabilities>("grids");
/** Changes read and published in one batch. */
export const CHANGE_BATCH = 100;
/** Batches one turn takes before yielding; a restore with more retries after making this much progress. */
export const CHANGE_ROUNDS = 10;

type Change = {
  id: number;
  at: string;
  table_name: string;
  row_id: number;
  op: "insert" | "update" | "delete";
  revision: number | null;
  finalized: number;
  action: "trash" | "restore" | "purge" | null;
};

/** The event ID of one change: the same change always gets the same ID (a UUID with version 8, derived by SHA-256). */
export const changeEventId = (baseId: string, change: { id: number; at: string }, object = baseId) => {
  // `grids.v2:` stays from the preview: the ID of an event already delivered must not change, or a consumer would
  // take it again.
  const bytes = new Bun.CryptoHasher("sha256").update(`grids.v2:${object}:${change.id}:${change.at}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Buffer.from(bytes.subarray(0, 16)).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export type ChangeBatch = { count: number; last: number | null };

/** Publishes a batch in the directory lock's transaction; acknowledge its rsql cursor only after that commit. */
export async function publishStoreChanges(
  tx: SQL,
  baseId: string,
  store: BaseStore,
  after?: number,
  through?: number,
): Promise<ChangeBatch> {
  const rows = (await store.query(
    `SELECT id, at, table_name, row_id, op,
       CASE WHEN event_meta IS NOT NULL THEN json_extract(event_meta,'$.revision') ELSE json_extract(after, '$.revision') END AS revision,
       CASE WHEN event_meta IS NOT NULL THEN json_extract(event_meta,'$.action') ELSE
         CASE WHEN op = 'delete' AND json_type(after, '$._trash') = 'object' THEN 'trash'
         WHEN json_type(before, '$._trash') = 'object' THEN CASE WHEN op = 'insert' THEN 'restore' ELSE 'purge' END END END AS action,
       CASE WHEN event_meta IS NOT NULL THEN json_extract(event_meta,'$.finalized') ELSE
         (json_extract(before, '$.state') IS NOT 'final' AND json_extract(after, '$.state') IS 'final') END AS finalized
     FROM (SELECT id,at,table_name,row_id,op,before,after,
       (SELECT value FROM grids_meta WHERE key='audit_event:'||grids_audit.id) AS event_meta FROM grids_audit
     WHERE id > coalesce(?, (SELECT CAST(value AS INTEGER) FROM grids_meta WHERE key = 'events_sent'), 0)
       AND (? IS NULL OR id <= ?) ORDER BY id LIMIT ?) ORDER BY id`,
    [after ?? null, through ?? null, through ?? null, CHANGE_BATCH],
  )) as Change[];
  if (rows.length === 0) return { count: 0, last: null };
  const key = gridsLiveKey.base(baseId);
  for (const row of rows) {
    const at = { subject: baseId, place: baseId };
    const id = { id: changeEventId(baseId, row, store.name) };
    const action = row.action ? { action: row.action } : {};
    if (row.op === "delete") {
      await gridsLive.publish(tx, {
        key,
        data: { type: "record.deleted", table: row.table_name, record: row.row_id, revision: null, ...action },
      });
      await publisher.publish(
        tx,
        "record.deleted",
        { ...at, data: { table: row.table_name, record: row.row_id, change: row.id, ...action } },
        id,
      );
    } else {
      const revision = row.revision ?? 0;
      await gridsLive.publish(tx, {
        key,
        data: { type: "record.saved", table: row.table_name, record: row.row_id, revision, ...action },
      });
      await publisher.publish(
        tx,
        "record.saved",
        {
          ...at,
          data: {
            table: row.table_name,
            record: row.row_id,
            revision,
            created: row.op === "insert" && row.action !== "restore",
            change: row.id,
            ...action,
          },
        },
        id,
      );
      if (row.finalized)
        await publisher.publish(
          tx,
          "record.finalized",
          { ...at, data: { table: row.table_name, record: row.row_id, revision, change: row.id } },
          { id: changeEventId(baseId, row, `${store.name}:finalized`) },
        );
    }
  }
  return { count: rows.length, last: rows.at(-1)!.id };
}

/** Advancing a cursor never precedes publication's commit; the directory switch proves a retired drain committed. */
export async function acknowledgeChanges(store: BaseStore, batch: ChangeBatch): Promise<void> {
  if (batch.last === null) return;
  await store.transaction([
    {
      sql: `INSERT INTO grids_meta (key, value) VALUES ('events_sent', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value
          WHERE CAST(excluded.value AS INTEGER) > CAST(grids_meta.value AS INTEGER)`,
      params: [String(batch.last)],
    },
  ]);
}

/** Before fencing, catch up through the copy's finite high-water mark, committing each batch independently. */
export async function preDrainChanges(baseId: string, store: BaseStore): Promise<void> {
  const [head] = await store.query("SELECT coalesce(max(id), 0) AS id FROM grids_audit");
  const through = Number(head!.id);
  for (;;) {
    const batch = await sql.begin((tx) => publishStoreChanges(tx, baseId, store, undefined, through));
    if (batch.count) wakeChanges();
    await acknowledgeChanges(store, batch);
    if (batch.count < CHANGE_BATCH) return;
  }
}

/** The fenced store refuses writes. Its full drain and the restore signal commit together before the switch is visible. */
export async function drainChanges(tx: SQL, baseId: string, store: BaseStore): Promise<ChangeBatch> {
  let count = 0;
  let last: number | null = null;
  for (let round = 0; round < CHANGE_ROUNDS; round++) {
    const batch = await publishStoreChanges(tx, baseId, store, last ?? undefined);
    count += batch.count;
    last = batch.last ?? last;
    if (batch.count < CHANGE_BATCH) return { count, last };
  }
  const [pending] = await store.query("SELECT EXISTS(SELECT 1 FROM grids_audit WHERE id > ?) AS pending", [last]);
  if (Number(pending?.pending) === 0) return { count, last };
  throw new GridsDbError("change delivery is catching up; retry the restore", "unavailable");
}

/** One restore signal commits with the directory switch, after all writes of the retired generation. */
export async function publishRestore(tx: SQL, baseId: string, object: string, version: number): Promise<void> {
  await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), data: { type: "base.restored", version } });
  await publisher.publish(
    tx,
    "base.restored",
    { subject: baseId, place: baseId, data: { version } },
    {
      id: changeEventId(object, { id: 0, at: "restore" }),
    },
  );
}

export async function publishBaseTrash(
  tx: SQL,
  baseId: string,
  deletionId: string,
  action: "trash" | "restore" | "purge_started" | "purge",
): Promise<void> {
  await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), data: { type: "trash.changed", action, deletionId }, access: true });
  await publisher.publish(
    tx,
    "base.trash_changed",
    { subject: baseId, place: baseId, data: { action, deletionId } },
    { id: changeEventId(baseId, { id: 0, at: `${deletionId}:${action}` }) },
  );
}

export const wakeChanges = () => {
  gridsLive.wake();
  publisher.wake();
};
