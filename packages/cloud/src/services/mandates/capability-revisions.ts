import type { SQL } from "bun";
import type { CapabilityManifest } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { audit } from "../audit";

type RevisedOperation = { capabilityId: string; revision: number; operations: string[] };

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

/**
 * A capability revision gives a reused local ID a new meaning. Before the app serves a revision for the first time,
 * every active mandate that names the capability by exact operation or grant pauses, so it does not carry an earlier
 * approval into the new meaning. A person resumes it to approve it again. Mandates created afterwards stay active,
 * and wildcard mandates are unaffected because they never named the capability.
 * Runs once per revision and installation; later starts read one row per revised capability.
 */
export const applyCapabilityRevisions = async (
  appId: string,
  manifest: CapabilityManifest,
  options: { db?: SQL } = {},
): Promise<{ paused: number }> => {
  const revised = revisedOperations(manifest);
  if (!revised.length) return { paused: 0 };
  const run = async (tx: SQL) => {
    // Serialize replicas of one app; the first one applies the revision, the others find it applied.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`auth.capability_revisions:${appId}`}, 0))`;
    const applied = new Map(
      (
        await tx<{ capability_id: string; revision: number }[]>`
          SELECT capability_id, revision FROM auth.capability_revisions WHERE app_id = ${appId}
        `
      ).map((row) => [row.capability_id, row.revision]),
    );
    let paused = 0;
    for (const operation of revised) {
      if ((applied.get(operation.capabilityId) ?? 1) >= operation.revision) continue;
      const rows = await tx<{ id: string; owner_app_id: string; workload_type: string; workload_id: string; revision: string }[]>`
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
      for (const row of rows) {
        await audit.record(
          {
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
          },
          tx,
        );
      }
      paused += rows.length;
      await tx`
        INSERT INTO auth.capability_revisions (app_id, capability_id, revision)
        VALUES (${appId}, ${operation.capabilityId}, ${operation.revision})
        ON CONFLICT (app_id, capability_id) DO UPDATE SET revision = EXCLUDED.revision, applied_at = now()
      `;
    }
    return { paused };
  };
  return options.db ? run(options.db) : sql.begin(run);
};
