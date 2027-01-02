import type { AccessEntry, Principal, ServiceAccountAccess, ServiceAccountOwnerWord } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { type AccessSubject, accessAtRest, buildAccessPrincipalCondition, createAccess } from "../server/services/access";
import { serviceAccountOwnerWordSql } from "../services/accounts/group-sql";
import { toPgTextArray, toPgUuidArray } from "../services/postgres";
import type { AiModelAccessDraft } from "../shared/ai-models";
import { AiAccessRefusedError } from "./projects-authorization";
import type { AiSettingsError } from "./types";

export type AiModelAccessState = { entries: AccessEntry[]; revision: number };
export type AiModelAccessMap = Record<string, AiModelAccessState>;

export { type AiModelAccessDraft, AiModelAccessDraftSchema } from "../shared/ai-models";
export type AiModelAccessChange = AiModelAccessDraft & { modelId: string };

export class AiModelAccessConflict extends Error {
  constructor() {
    super("Model permissions changed. Reload the settings before saving again.");
  }
}

export class AiModelAccessInvalid extends Error {}

const principalKey = (principal: Principal): string => {
  if (principal.type === "user") return `user:${principal.userId}`;
  if (principal.type === "group") return `group:${principal.groupId}`;
  if (principal.type === "service_account") return `service_account:${principal.serviceAccountId}`;
  return principal.type;
};

const grant = async (modelId: string, principal: Principal, db: typeof sql): Promise<void> => {
  const result = await createAccess({ principal, permission: "read" }, db);
  // The form has words of its own for somebody who was deleted meanwhile. Every other refusal keeps its code.
  if (!result.ok && result.error.status === 404) throw new AiModelAccessInvalid(result.error.message);
  if (!result.ok) throw new AiAccessRefusedError(result.error);
  await db`INSERT INTO ai.model_access (model_id, access_id) VALUES (${modelId}, ${result.data.id}::uuid)`;
};

const allowedModelIds = async (modelIds: string[], subject: AccessSubject | null, db = sql): Promise<Set<string>> => {
  if (!subject || modelIds.length === 0) return new Set();
  const match = buildAccessPrincipalCondition({
    subject,
    columns: {
      userId: sql`access.user_id`,
      groupId: sql`access.group_id`,
      serviceAccountId: sql`access.service_account_id`,
      authenticatedOnly: sql`access.authenticated_only`,
      basisId: sql`access.basis_id`,
      basisInherited: sql`access.basis_inherited`,
      // The settings refuse public entries for a model.
      permission: null,
    },
  });
  const rows = await db<{ model_id: string }[]>`
    SELECT DISTINCT model.model_id FROM ai.model_access model JOIN auth.access access ON access.id = model.access_id
    WHERE model.model_id = ANY(${toPgTextArray(modelIds)}::text[])
      AND access.permission IN ('read', 'write', 'admin') AND ${match}
  `;
  return new Set(rows.map((row) => row.model_id));
};

/** Model grants for every chat turn and compaction, checked for the turn's access subject. Global/background model resolution does not call this service. */
export const aiModelAccess = {
  filterModels: async <T extends { id: string; modelId: string }>(models: T[], subject: AccessSubject | null): Promise<T[]> => {
    const allowed = await allowedModelIds(
      models.map((model) => model.modelId),
      subject,
    );
    return models.filter((model) => allowed.has(model.modelId));
  },
  assertAllowed: async (modelId: string, subject: AccessSubject | null, db = sql): Promise<void> => {
    if ((await allowedModelIds([modelId], subject, db)).has(modelId)) return;
    const message = "You do not have permission to use this model. Choose another model.";
    throw Object.assign(new Error(message), {
      aiError: { code: "model_policy_mismatch", message, fields: { model: message } } satisfies AiSettingsError,
    });
  },
  listForAdmin: async (db = sql): Promise<AiModelAccessMap> => {
    const rows = await db<
      {
        model_id: string;
        revision: number | string;
        id: string | null;
        created_at: Date | null;
        user_id: string | null;
        group_id: string | null;
        service_account_id: string | null;
        authenticated_only: boolean | null;
        display_name: string | null;
        avatar_hash: string | null;
        service_account_access: ServiceAccountAccess | null;
        service_account_owner_word: ServiceAccountOwnerWord | null;
        service_account_owner_name: string | null;
        at_rest: boolean | null;
      }[]
    >`
      SELECT resource.model_id, resource.revision, a.id, a.created_at,
        a.user_id, a.group_id, a.service_account_id, a.authenticated_only,
        ${accessAtRest()} AS at_rest,
        COALESCE(NULLIF(users.display_name, ''), users.uid, groups.name, service_accounts.name) AS display_name,
        users.avatar_hash, service_accounts.account_access AS service_account_access,
        ${serviceAccountOwnerWordSql(sql`service_accounts`)} AS service_account_owner_word,
        COALESCE(NULLIF(owners.display_name, ''), owners.uid) AS service_account_owner_name
      FROM ai.model_access_resources resource LEFT JOIN ai.model_access model ON model.model_id = resource.model_id
      LEFT JOIN auth.access a ON a.id = model.access_id
      LEFT JOIN auth.users users ON users.id = a.user_id
      LEFT JOIN auth.groups groups ON groups.id = a.group_id
      LEFT JOIN auth.service_accounts service_accounts ON service_accounts.id = a.service_account_id
      LEFT JOIN auth.users owners ON owners.id = service_accounts.owned_by_user_id
      ORDER BY resource.model_id, a.created_at, a.id
    `;
    const result = new Map<string, AiModelAccessState>();
    for (const row of rows) {
      const state = result.get(row.model_id) ?? { entries: [], revision: Number(row.revision) };
      result.set(row.model_id, state);
      if (!row.id || !row.created_at) continue;
      const principal: Principal = row.user_id
        ? { type: "user", userId: row.user_id }
        : row.group_id
          ? { type: "group", groupId: row.group_id }
          : row.service_account_id
            ? { type: "service_account", serviceAccountId: row.service_account_id }
            : row.authenticated_only
              ? { type: "authenticated" }
              : { type: "public" };
      state.entries.push({
        id: row.id,
        principal,
        permission: "read",
        createdAt: row.created_at.toISOString(),
        ...(row.display_name ? { displayName: row.display_name } : {}),
        ...(row.user_id ? { avatarHash: row.avatar_hash } : {}),
        ...(row.service_account_owner_word ? { serviceAccountOwner: row.service_account_owner_word } : {}),
        ...(row.service_account_access ? { serviceAccountAccess: row.service_account_access } : {}),
        ...(row.service_account_owner_name ? { serviceAccountOwnerName: row.service_account_owner_name } : {}),
        ...(row.at_rest ? { atRest: true as const } : {}),
      });
    }
    return Object.fromEntries(result);
  },

  /** Called in the catalog transaction. Existing grants survive edits that omit the ACL draft. */
  syncModels: async (
    models: readonly { id: string; restricted: boolean }[],
    changes: readonly AiModelAccessChange[],
    db: typeof sql,
  ): Promise<void> => {
    // Serialize lifecycle changes (including a previously absent model) with catalog saves.
    await db`LOCK TABLE ai.model_access_resources IN SHARE ROW EXCLUSIVE MODE`;
    const current = await db<{ model_id: string; revision: number | string }[]>`SELECT model_id, revision FROM ai.model_access_resources`;
    const revisions = new Map(current.map((row) => [row.model_id, Number(row.revision)]));
    const keep = new Set(models.map((model) => model.id));
    // People never use models without a data-protection commitment, so they get no chat access.
    const restricted = new Set(models.filter((model) => model.restricted).map((model) => model.id));
    for (const change of changes) {
      if (!keep.has(change.modelId)) throw new Error("Permissions reference an unknown model.");
      if ((revisions.get(change.modelId) ?? null) !== change.expectedRevision) throw new AiModelAccessConflict();
      if (restricted.has(change.modelId) && change.entries.length)
        throw new AiModelAccessInvalid("Models without a data-protection commitment cannot be shared for chat.");
    }
    for (const modelId of keep) {
      if (revisions.has(modelId)) continue;
      await db`INSERT INTO ai.model_access_resources (model_id) VALUES (${modelId})`;
      if (!restricted.has(modelId)) await grant(modelId, { type: "authenticated" }, db);
    }
    for (const change of changes) {
      const wanted = new Map(change.entries.map((entry) => [principalKey(entry.principal), entry.principal]));
      const stored = await db<{ id: string; key: string }[]>`
        SELECT access.id, CASE
          WHEN access.user_id IS NOT NULL THEN 'user:' || access.user_id
          WHEN access.group_id IS NOT NULL THEN 'group:' || access.group_id
          WHEN access.service_account_id IS NOT NULL THEN 'service_account:' || access.service_account_id
          WHEN access.authenticated_only THEN 'authenticated'
          ELSE 'public'
        END AS key
        FROM ai.model_access model JOIN auth.access access ON access.id = model.access_id WHERE model.model_id = ${change.modelId}
      `;
      const removed = stored.filter((entry) => !wanted.has(entry.key)).map((entry) => entry.id);
      await db`DELETE FROM auth.access WHERE id = ANY(${toPgUuidArray(removed)}::uuid[])`;
      // An entry that stays is not granted again: its account may be one that could not be added now.
      for (const entry of stored) wanted.delete(entry.key);
      for (const principal of wanted.values()) await grant(change.modelId, principal, db);
      await db`UPDATE ai.model_access_resources SET revision = nextval('ai.model_access_revision') WHERE model_id = ${change.modelId}`;
    }
    const ids = toPgTextArray([...keep]);
    await db`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM ai.model_access WHERE model_id <> ALL(${ids}::text[]))`;
    await db`DELETE FROM ai.model_access_resources WHERE model_id <> ALL(${ids}::text[])`;
  },
};
