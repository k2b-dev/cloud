import { getApp, sql } from "@k2b/cloud";
import { audit, logger } from "@k2b/cloud/services";
import { cancelResourceEventSubscriptions } from "@k2b/cloud/services/app-events";
import type { SQL } from "bun";
import { CodeDataError, CodeOwnerUnavailableError } from "./access";
import { codeAllowsTrigger } from "./admission";
import type { Code } from "./contracts";
import { requireCodeEventAccess } from "./event-access";
import { syncCodeEventSubscriptions } from "./event-subscriptions";
import { persistCodeOutput } from "./output";
import { readCodeResourceOwnerTitle } from "./owner-transport";
import { findCode } from "./store";
import { CodeVersionError, requireCodeVersionApproval } from "./version-approval";

/** Read the current owner's title independently of whoever activated resource Code. */
export async function readCodeRunOwnerTitle(code: Code, db: SQL = sql, signal?: AbortSignal): Promise<string | null> {
  if (code.owner.kind === "person") {
    const [person] = await db<{ title: string }[]>`SELECT COALESCE(NULLIF(display_name,''),uid) AS title
      FROM auth.users WHERE id=${code.owner.userId}::uuid`;
    return person?.title ?? null;
  }
  try {
    if (code.owner.kind === "app") {
      const live = await getApp(code.owner.appId);
      if (live) return live.name;
      const [known] = await db<{ hidden_at: Date | null }[]>`SELECT hidden_at FROM core.known_apps WHERE id=${code.owner.appId}`;
      if (known && known.hidden_at === null) throw new CodeOwnerUnavailableError("Code owner reader unavailable");
      return null;
    }
    if (!code.serviceAccountId) throw new CodeOwnerUnavailableError("Code owner account unavailable");
    const appId = code.owner.ref.type.split(".")[0]!;
    if (!(await getApp(appId))) {
      const [removed] = await db`SELECT id FROM core.known_apps WHERE id=${appId} AND hidden_at IS NOT NULL`;
      if (removed) return null;
      throw new CodeOwnerUnavailableError("Code owner reader unavailable");
    }
    return await readCodeResourceOwnerTitle(code.owner.ref, code.serviceAccountId, signal);
  } catch {
    throw new CodeOwnerUnavailableError("Code owner reader unavailable");
  }
}

/**
 * Core execution guard, consumed by C13 after claiming and before signing a lease.
 * A missing owner pauses active Code with owner_not_found, and `resumeCodeWithOwner` ends that pause; it never deletes
 * Code, and a pause with another reason stays as it is. A reader
 * outage rejects execution and can be retried. Call OUTSIDE any caller transaction
 * or dispatch lock: network reads precede the short transaction that commits the
 * pause. On false, C13 must skip its claimed run without issuing a runner token.
 */
export async function checkCodeOwnerBeforeRun(code: Code, signal?: AbortSignal, trigger = "manual"): Promise<boolean> {
  signal?.throwIfAborted();
  const title = await readCodeRunOwnerTitle(code, sql, signal);
  signal?.throwIfAborted();
  return sql.begin(async (tx) => {
    const [current] = await tx<{ state: string; pauseReason: string | null }[]>`
      SELECT state,pause_reason AS "pauseReason" FROM code.codes WHERE id=${code.id} FOR UPDATE`;
    if (!current || current.state === "deleting") return false;
    if (title !== null) {
      if (code.serviceAccountId)
        await tx`UPDATE auth.service_accounts SET title=${title} WHERE id=${code.serviceAccountId}::uuid AND title IS DISTINCT FROM ${title}`;
      return codeAllowsTrigger(current, trigger);
    }
    await cancelResourceEventSubscriptions(tx, "core.code", code.id);
    await tx`UPDATE code.codes SET state='paused',pause_reason='owner_not_found',pause_rows='{}',pause_policy_revision=NULL
      WHERE id=${code.id} AND state='active'`;
    const stopped = await tx<
      { id: string; generation: number }[]
    >`UPDATE code.runs SET state='skipped',outcome='owner_not_found',ended_at=clock_timestamp()
      WHERE code_id=${code.id} AND state='queued' RETURNING id,generation`;
    for (const run of stopped) await persistCodeOutput(run.id, tx, run.generation);
    return false;
  });
}

const RETURNED_OWNERS = 50;

/**
 * Switches Code on again whose owner was missing and is back, such as a base that came out of the trash. Nothing is
 * approved or granted here: the same version goes on with the same account and mandate, or stays paused. Events from the
 * time in between are gone, like after every other pause. Returns where the next pass starts, `""` after the last Code.
 */
export async function resumeCodeWithOwner(after: string, signal?: AbortSignal): Promise<string> {
  const paused = await sql<{ id: string }[]>`SELECT id FROM code.codes
    WHERE state='paused' AND pause_reason='owner_not_found' AND active_version_id IS NOT NULL AND owner_kind<>'person' AND id>${after}
    ORDER BY id LIMIT ${RETURNED_OWNERS}`;
  for (const { id } of paused) {
    signal?.throwIfAborted();
    try {
      await resumeWithOwner(id, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // It stays paused, which its page shows, and the next round asks again. One owner never stops the others.
      if (!(error instanceof CodeDataError || error instanceof CodeVersionError || error instanceof CodeOwnerUnavailableError))
        logger("core:code-owner").error("Code with a returned owner could not go on; the next round will retry", { codeId: id, error });
    }
  }
  return paused.length === RETURNED_OWNERS ? paused.at(-1)!.id : "";
}

async function resumeWithOwner(id: string, signal?: AbortSignal): Promise<void> {
  const code = await findCode(id);
  if (!code?.activeVersionId || (await readCodeRunOwnerTitle(code, sql, signal)) === null) return;
  const versionId = code.activeVersionId;
  await requireCodeEventAccess(code, versionId, signal);
  await sql.begin(async (tx) => {
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    const [same] = await tx`SELECT id FROM code.codes WHERE id=${id} AND state='paused' AND pause_reason='owner_not_found'
      AND active_version_id=${versionId}::uuid FOR UPDATE`;
    if (!same) return;
    await requireCodeVersionApproval(code, versionId, tx);
    await syncCodeEventSubscriptions(code, versionId, tx);
    await tx`UPDATE code.codes SET state='active',pause_reason=NULL,pause_rows='{}',pause_policy_revision=NULL WHERE id=${id}`;
    await audit.record(
      {
        action: "core.code.resumed",
        outcome: "allowed",
        actor: null,
        target: { type: "code", id },
        metadata: { versionId, reason: "owner_returned" },
      },
      tx,
    );
  });
}
