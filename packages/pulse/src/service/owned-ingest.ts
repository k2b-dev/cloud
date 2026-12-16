import { sql } from "@k2b/cloud";
import { err, fail, ok } from "@k2b/cloud/server";
import { authorizeBase, type BaseIdentity, baseIdFor, identityScope } from "./access-control";

export type OwnedIngestIdentity = BaseIdentity & { expectedRevision: number };

/** Called by review and again under each ingest transaction's source lock. */
export const requireOwnedIngestSource = async (baseId: string, sourceId: string, identity: OwnedIngestIdentity, db: typeof sql = sql) => {
  const scope = identityScope(identity);
  if (!scope.ok) return scope;
  const access = await authorizeBase(baseId, scope.data, "write", db);
  if (!access.ok) return access;
  const subject = identity.accessSubject;
  const owner = subject.type === "user" ? `user:${subject.userId}` : `service_account:${subject.serviceAccountId}`;
  const [source] = await db<{ revision: number; name: string; enabled: boolean }[]>`
    SELECT revision,name,enabled FROM pulse.sources WHERE id=${sourceId}::uuid AND base_id=${baseIdFor(access.data, "write")}::uuid
      AND NOT deleted AND kind='http_ingest' AND created_by_subject=${owner}`;
  if (!source) return fail(err.forbidden("ingest.write requires an HTTP ingest source created by the current access subject."));
  if (source.revision !== identity.expectedRevision) return fail(err.conflict("Source changed; read its current revision and retry."));
  if (!source.enabled) return fail(err.conflict("Pulse source is disabled"));
  return ok({ ...source, baseId: baseIdFor(access.data, "write") });
};
