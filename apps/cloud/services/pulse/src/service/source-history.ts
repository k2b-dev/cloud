import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result, resolveHistoryActors } from "@k2b/cloud/server";
import { type HistoryActorNames, historyActorLabel } from "@k2b/cloud/shared";
import type { SourceEvent } from "../contracts";
import { type AccessScope, authorizeBase, baseIdFor } from "./access-control";
import { iso } from "./telemetry-values";

/** Entries the open source's history shows at most, newest first. */
export const SOURCE_HISTORY_MAX = 10;

/** An older entry also holds the name of that time. */
type StoredActor = { kind: string; id: string; name?: string };
type StoredEvent = { at: Date | string; kind: string; actor: StoredActor | null; stale: boolean | null };
const isProgram = (actor: StoredActor) => actor.kind === "service_account";
/** "Anna", "Anna via Backup script" or the name that a deleted account had. The stored name only once Cloud knows none. */
const nameOf = (actor: StoredActor, names: HistoryActorNames | null | undefined, locale: string | undefined) => {
  const known = names?.person?.name || names?.account?.name;
  return (!known && actor.name) || (names ? historyActorLabel(names, locale) : "");
};

/**
 * What happened to one source, newest first, from the base's activity log: who created or changed it, and when it
 * stopped delivering or delivered again. One bounded read; the caller's access to the base is checked here.
 */
export const sourceHistory = async (params: {
  baseId: string;
  sourceId: string;
  user: AccessScope;
  /** The language of the reader, for the names of those who did something. */
  locale?: string;
}): Promise<Result<SourceEvent[]>> => {
  const access = await authorizeBase(params.baseId, params.user, "read");
  if (!access.ok) return fail(access.error);
  const [source] = await sql<{ short_id: string }[]>`
    SELECT short_id FROM pulse.sources WHERE id = ${params.sourceId}::uuid AND base_id = ${baseIdFor(access.data, "read")}::uuid AND NOT deleted`;
  if (!source) return fail(err.notFound("Source"));
  const rows = await sql<StoredEvent[]>`
    SELECT at, kind, actor, (data->>'stale')::boolean AS stale
    FROM pulse.base_activity
    WHERE base_id = ${baseIdFor(access.data, "read")}::uuid
      AND kind IN ('source.created', 'source.updated', 'source_freshness')
      AND data->>'sourceId' = ${source.short_id}
    ORDER BY at DESC, id DESC
    LIMIT ${SOURCE_HISTORY_MAX}
  `;
  const names = await resolveHistoryActors(
    rows.map(({ actor }) => ({ account: actor && { kind: isProgram(actor) ? "service_account" : "person", id: actor.id } })),
    { locale: params.locale },
  );
  return ok(
    rows.map((row, index) => ({
      at: iso(row.at),
      kind: row.kind === "source.created" ? "created" : row.kind === "source.updated" ? "updated" : row.stale ? "stale" : "fresh",
      actor: row.actor && { kind: isProgram(row.actor) ? "service_account" : "user", name: nameOf(row.actor, names[index], params.locale) },
    })),
  );
};
