import { sql, storage } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { upgradeFileTables } from "../engine/base";
import { externalizeFiles } from "../engine/file-migration";
import { GridsDbError } from "../engine/store";
import { attachmentPrefix } from "./file-objects";
import { GRIDS_RSQL_BUDGETS, type PlatformHost } from "./platform-store";

type Context = { signal: AbortSignal; heartbeat(): Promise<void> };
const log = logger("grids:attachment-maintenance");

/** Retained copies can never be opened for normal writes. Convert only their byte layout, preserving
 * their retirement, locks, deletion stamps, records and audit images. No S3 call holds a directory lock. */
export async function migrateRetainedFiles(host: PlatformHost, id: string, context: Context) {
  for await (const store of host.attachmentStores(id, context.signal)) {
    const [row] = await store.query(`SELECT (SELECT value FROM grids_meta WHERE key='files') AS files,
      EXISTS(SELECT 1 FROM grids_meta WHERE key='file_install') AS file_install FROM grids_meta WHERE key='schema'`);
    if (!row || !store.objects) throw new GridsDbError("Missing attachment inventory.", "unavailable");
    await upgradeFileTables(store, row);
    if (row.files !== "4") await externalizeFiles(store, store.objects, context.signal, context.heartbeat);
    await context.heartbeat();
  }
  context.signal.throwIfAborted();
  // Fresh databases are born with layout 4. Only pre-upgrade directory rows need this extra inventory.
  await sql`UPDATE grids.bases SET attachments_external=true WHERE id=${id}::uuid`;
}

/** Once unreferenced, an old key cannot reappear: fresh writes get new UUIDs and a restore can
 * copy only a still-referenced key. Serialize the inventory with schema/restore changes. A busy or
 * unreadable generation retains the entire page, including keys still being migrated. */
async function unused(host: PlatformHost, area: string, ids: string[], signal: AbortSignal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs)]);
  return sql.begin(async (tx) => {
    const [directory] = await tx<{ active: string }[]>`SELECT coalesce(object,id::text) AS active FROM grids.bases
      WHERE id=${area}::uuid FOR UPDATE NOWAIT`;
    let found = !directory;
    const pending = new Set(ids);
    for await (const store of host.attachmentStores(area, deadline)) {
      if (store.name === directory?.active) found = true;
      const [catalog] = await store.query(`SELECT (SELECT value FROM grids_meta WHERE key='files') AS layout,
        EXISTS(SELECT 1 FROM sqlite_schema WHERE name='grids_file_objects' AND type='table') AS present FROM grids_meta WHERE key='schema'`);
      if (!catalog || (catalog.layout === "4" && !catalog.present))
        throw new GridsDbError("Incomplete attachment inventory.", "unavailable");
      if (!catalog.present) continue;
      const refs = await store.query("SELECT object_id FROM grids_file_objects WHERE object_id IN (SELECT value FROM json_each(?))", [
        JSON.stringify(ids),
      ]);
      for (const row of refs) pending.delete(String(row.object_id));
      if (!pending.size) return [];
    }
    if (!found) throw new GridsDbError("The active attachment inventory is unavailable.", "unavailable");
    deadline.throwIfAborted();
    return [...pending];
  });
}

/** A page of old objects is checked against every copy. Keys are immutable, so the slow DELETEs
 * run outside the directory transaction. A lost response leaves the area registered for retry. */
export async function sweepAttachmentArea(host: PlatformHost, area: string, cutoff: Date, context: Context) {
  const prefix = attachmentPrefix(area);
  let continuationToken: string | undefined;
  let seen = false;
  do {
    context.signal.throwIfAborted();
    const page = await storage.list({ prefix, continuationToken, maxKeys: 100 });
    const ids: string[] = [];
    for (const item of page.contents ?? []) {
      seen = true;
      const id = item.key.slice(prefix.length);
      if (/^[0-9a-f]{32}$/.test(id) && item.lastModified && Date.parse(item.lastModified) < cutoff.getTime()) ids.push(id);
    }
    if (ids.length) {
      for (const id of await unused(host, area, ids, context.signal)) {
        context.signal.throwIfAborted();
        await storage.file(prefix + id).delete();
      }
    }
    if (page.isTruncated && (!page.nextContinuationToken || page.nextContinuationToken === continuationToken))
      throw new GridsDbError("Incomplete attachment listing.", "unavailable");
    continuationToken = page.isTruncated ? page.nextContinuationToken : undefined;
    await context.heartbeat();
  } while (continuationToken);
  if (!seen) await sql`DELETE FROM grids.attachment_areas WHERE area=${area} AND touched_at<${cutoff}`;
}

/** An import can stop before its directory row exists. Only visit areas this installation registered. */
export async function sweepAttachmentAreas(host: PlatformHost, cutoff: Date, context: Context) {
  let after = "";
  while (!context.signal.aborted) {
    const areas = await sql<{ area: string }[]>`SELECT area FROM grids.attachment_areas WHERE area>${after} ORDER BY area LIMIT 100`;
    if (!areas.length) break;
    for (const { area } of areas) {
      context.signal.throwIfAborted();
      try {
        await sweepAttachmentArea(host, area, cutoff, context);
      } catch (error) {
        context.signal.throwIfAborted();
        log.warn("Private attachment cleanup deferred until the next pass", {
          area,
          code: error instanceof GridsDbError ? error.code : "unavailable",
        });
      }
      after = area;
    }
    if (areas.length < 100) break;
  }
}
