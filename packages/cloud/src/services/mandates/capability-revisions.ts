import { setTimeout as delay } from "node:timers/promises";
import type { SQL } from "bun";
import type { CapabilityManifest } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { DEPENDENCY_STARTUP_BUDGET_MS } from "../../runtime/startup-budget";
import { cancelResourceEventSubscriptionsOf } from "../app-events/resources";
import { type AuditRecordParams, audit } from "../audit";
import { logger } from "../logging";
import { hasDatabaseErrorCode } from "../storage-buckets/rows";

type RevisedOperation = { capabilityId: string; revision: number; operations: string[] };
type StoredRevision = { capability_id: string; revision: number };

/** Core's consumer key for Code event subscriptions; a paused Code receives no events. */
const CODE_EVENT_CONSUMER = "core.code";
/** Bounds one audit INSERT; a larger pause writes several. */
const AUDIT_BATCH = 500;
/** Core has not created a table or schema this start reads or writes yet. */
const SCHEMA_PENDING = ["42P01", "3F000"];
const CANCELLED_ACTIVATION = "Activation cancelled because a capability this version declares now has a new meaning.";
const log = logger("capability-revisions");

const revisedOperations = (manifest: CapabilityManifest): RevisedOperation[] => [
  ...manifest.queries.flatMap((query) =>
    query.revision === undefined
      ? []
      : [
          {
            capabilityId: query.localId,
            revision: query.revision,
            operations: [`capability.query:${query.localId}`, `widget.read:${query.localId}`],
          },
        ],
  ),
  ...manifest.actions.flatMap((action) =>
    action.revision === undefined
      ? []
      : [
          {
            capabilityId: action.localId,
            revision: action.revision,
            operations: [`capability.action.run:${action.localId}`, `capability.action.review:${action.localId}`],
          },
        ],
  ),
];

const readStored = (db: SQL, appId: string) =>
  db<StoredRevision[]>`SELECT capability_id, revision FROM auth.capability_revisions WHERE app_id = ${appId}`;

/** Revisions this start raises, and stored revisions above the manifest's (an earlier app version runs again). */
const changes = (revised: RevisedOperation[], stored: StoredRevision[]) => {
  const applied = new Map(stored.map((row) => [row.capability_id, row.revision]));
  const declared = new Map(revised.map((operation) => [operation.capabilityId, operation.revision]));
  return {
    raised: revised.filter((operation) => (applied.get(operation.capabilityId) ?? 1) < operation.revision),
    lowered: stored.filter((row) => (declared.get(row.capability_id) ?? 1) < row.revision),
  };
};

/**
 * Code approvals live in Core's `code` schema, and Code is the main background workload with approvals. The platform
 * pauses them here, in the same transaction as the mandates, because Core may not run before the app serves the new
 * meaning. A change to these Code tables must keep this path working; its integration test covers it.
 */
const pauseCode = async (
  tx: SQL,
  appId: string,
  operation: RevisedOperation,
): Promise<{ paused: number; activations: number; events: AuditRecordParams[] }> => {
  const permission = JSON.stringify([{ operation: `${appId}.${operation.capabilityId}` }]);
  // The version a person approved names the operation in its permissions; the GIN index on them finds it.
  const paused = await tx<{ id: string; version_id: string }[]>`
    WITH named AS (
      SELECT code.id, code.active_version_id FROM code.codes code
      JOIN code.versions version ON version.id = code.active_version_id
      WHERE (code.state = 'active' OR (code.state = 'paused' AND code.pause_reason = 'manual'))
        AND version.manifest->'permissions' @> ${permission}::text::jsonb
      ORDER BY code.id
      FOR UPDATE OF code
    )
    UPDATE code.codes code SET state = 'paused', pause_reason = 'revoked', pause_rows = '{}', pause_policy_revision = NULL
    FROM named WHERE code.id = named.id
    RETURNING code.id, named.active_version_id AS version_id
  `;
  await cancelResourceEventSubscriptionsOf(
    tx,
    CODE_EVENT_CONSUMER,
    paused.map((code) => code.id),
  );
  // An unfinished activation would make its version active later on the consent given for the earlier meaning.
  // Activation writers take the Code row before its activation, so this lock comes first here too.
  await tx`
    SELECT id FROM code.codes WHERE id IN (
      SELECT activation.code_id FROM code.activations activation
      JOIN code.versions version ON version.id = activation.version_id
      WHERE activation.state NOT IN ('active', 'failed', 'cancelled', 'rolling_back')
        AND version.manifest->'permissions' @> ${permission}::text::jsonb
    )
    ORDER BY id
    FOR UPDATE
  `;
  const cancelled = await tx<{ code_id: string; version_id: string }[]>`
    UPDATE code.activations activation SET cancel_requested = TRUE, state = 'rolling_back',
      failure = ${JSON.stringify({ target: null, code: "cancelled", reason: CANCELLED_ACTIVATION })}::text::jsonb, updated_at = now()
    FROM code.versions version
    WHERE version.id = activation.version_id AND activation.state NOT IN ('active', 'failed', 'cancelled', 'rolling_back')
      AND version.manifest->'permissions' @> ${permission}::text::jsonb
    RETURNING activation.code_id, activation.version_id
  `;
  const event = (action: string, codeId: string, versionId: string): AuditRecordParams => ({
    action,
    outcome: "allowed",
    actor: { uid: appId, provider: "system" },
    target: { type: "code", id: codeId },
    reason: "The capability now has a new meaning; approve the Code again",
    metadata: { appId, capabilityId: operation.capabilityId, capabilityRevision: operation.revision, versionId },
  });
  return {
    paused: paused.length,
    activations: cancelled.length,
    events: [
      ...paused.map((code) => event("code.capability_revision.pause", code.id, code.version_id)),
      ...cancelled.map((activation) => event("code.capability_revision.activation_cancel", activation.code_id, activation.version_id)),
    ],
  };
};

const pauseMandates = async (tx: SQL, appId: string, operation: RevisedOperation): Promise<AuditRecordParams[]> => {
  const paused = await tx<{ id: string; owner_app_id: string; workload_type: string; workload_id: string; revision: string }[]>`
    UPDATE auth.mandates SET state = 'paused', revision = revision + 1, updated_at = now()
    WHERE state = 'active' AND policy IS NOT NULL AND (
      (
        (policy->'apps' = '"*"'::jsonb OR policy->'apps' ? ${appId})
        AND jsonb_typeof(policy->'operations') = 'array'
        AND policy->'operations' ?| ${tx.array(operation.operations, "text")}
      ) OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(policy->'grants') = 'array' THEN policy->'grants' ELSE '[]'::jsonb END
        ) grant_entry
        WHERE grant_entry->>'appId' = ${appId} AND grant_entry->>'capabilityId' = ${operation.capabilityId}
      )
    )
    RETURNING id, owner_app_id, workload_type, workload_id, revision
  `;
  return paused.map((row) => ({
    action: "mandate.capability_revision.pause",
    outcome: "allowed",
    actor: { uid: appId, provider: "system" },
    target: { type: "mandate", id: row.id },
    reason: "The capability now has a new meaning; approve the mandate again",
    metadata: {
      appId,
      capabilityId: operation.capabilityId,
      capabilityRevision: operation.revision,
      ownerAppId: row.owner_app_id,
      workloadType: row.workload_type,
      workloadId: row.workload_id,
      revision: Number(row.revision),
    },
  }));
};

/**
 * A capability revision gives a reused local ID a new meaning. Before the app serves a revision for the first time,
 * Cloud pauses what a person approved for the earlier meaning: every active mandate that names the operation by exact
 * operation or grant, and every active Code whose approved version declares it. A person resumes them to approve the
 * new meaning. Approvals made afterwards stay active, and wildcard mandates are unaffected because they never named
 * the operation.
 *
 * An app version with a lower revision (a rollback) lowers the stored revision, so the next raise pauses again,
 * including approvals made in between. Every start reads one row set; the transaction runs only when a revision moves.
 */
export const applyCapabilityRevisions = async (
  appId: string,
  manifest: CapabilityManifest,
  options: { db?: SQL; signal?: AbortSignal } = {},
): Promise<RevisionResult> => {
  const db = options.db ?? sql;
  const signal = options.signal ?? AbortSignal.timeout(DEPENDENCY_STARTUP_BUDGET_MS);
  // An app can start before Core has migrated; it waits for Core's tables like for its other startup dependencies.
  for (;;) {
    try {
      return await applyOnce(appId, manifest, db, options.db !== undefined);
    } catch (error) {
      if (!hasDatabaseErrorCode(error, SCHEMA_PENDING)) throw error;
      const exhausted = () =>
        new Error("Core did not create the capability revision tables within the startup allowance", { cause: error });
      if (signal.aborted) throw exhausted();
      log.warn("Core has not created the capability revision tables yet; waiting before the app registers", { appId });
      try {
        await delay(1_000, undefined, { signal });
      } catch {
        throw exhausted();
      }
    }
  }
};

type RevisionResult = { mandates: number; codes: number; activations: number; lowered: number };

const applyOnce = async (appId: string, manifest: CapabilityManifest, db: SQL, inTransaction: boolean): Promise<RevisionResult> => {
  const revised = revisedOperations(manifest);
  const first = changes(revised, await readStored(db, appId));
  if (!first.raised.length && !first.lowered.length) return { mandates: 0, codes: 0, activations: 0, lowered: 0 };
  const run = async (tx: SQL) => {
    // Serialize replicas of one app; the first one moves the revision, the others find it moved.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`auth.capability_revisions:${appId}`}, 0))`;
    const { raised, lowered } = changes(revised, await readStored(tx, appId));
    for (const row of lowered) {
      const declared = revised.find((operation) => operation.capabilityId === row.capability_id)?.revision ?? 1;
      if (declared > 1)
        await tx`UPDATE auth.capability_revisions SET revision = ${declared}, applied_at = now()
          WHERE app_id = ${appId} AND capability_id = ${row.capability_id}`;
      else await tx`DELETE FROM auth.capability_revisions WHERE app_id = ${appId} AND capability_id = ${row.capability_id}`;
      log.warn("An earlier app version lowered a capability revision; the next raise pauses approvals again", {
        appId,
        capabilityId: row.capability_id,
        from: row.revision,
        to: declared,
      });
    }
    // Lock order shared with Code activation and pausing: Code policy, then Code, then mandates. Like a Code policy
    // change, the exclusive policy lock waits for every activation, resume or creation in flight and holds new ones.
    if (raised.length) await tx`SELECT singleton FROM code.policy WHERE singleton FOR UPDATE`;
    const events: AuditRecordParams[] = [];
    let mandates = 0;
    let codes = 0;
    let activations = 0;
    for (const operation of raised) {
      const code = await pauseCode(tx, appId, operation);
      const pausedMandates = await pauseMandates(tx, appId, operation);
      codes += code.paused;
      activations += code.activations;
      mandates += pausedMandates.length;
      events.push(...code.events, ...pausedMandates);
      await tx`
        INSERT INTO auth.capability_revisions (app_id, capability_id, revision)
        VALUES (${appId}, ${operation.capabilityId}, ${operation.revision})
        ON CONFLICT (app_id, capability_id) DO UPDATE SET revision = EXCLUDED.revision, applied_at = now()
      `;
    }
    for (let start = 0; start < events.length; start += AUDIT_BATCH) await audit.recordMany(events.slice(start, start + AUDIT_BATCH), tx);
    return { mandates, codes, activations, lowered: lowered.length };
  };
  return inTransaction ? run(db) : sql.begin(run);
};
