import { fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { isOwnAccountOfPerson } from "../access/service-account-facts";
import { sql } from "../runtime/clients";
import {
  type AccessEntry,
  accessAtRest,
  createAccess,
  deleteAccess,
  getEffectivePermissions,
  hasPermission,
  lockAccessMutationAuthority,
  renewAccess,
} from "../server/services/access";
import { resolveDisplayNames } from "../server/services/access-display";
import { keyLastUsedSql, personServiceAccounts } from "../services/person-service-accounts";
import { serviceAccounts } from "../services/service-accounts";
import { type AiGatewayRefusalCode, aiGatewayMessages } from "./gateway-messages";
import { AiAccessRefusedError, type AiResourceContext, aiResourcePermissionCap } from "./projects-authorization";

/**
 * The AI gateway of a person is an object that only this person manages. An `own` service account of the person has
 * ordinary access to it, at one level, and may then use the AI models of the person. That is all it opens:
 * `authenticateAiGateway()` asks here, and nothing else does.
 */

const accessOf = (userId: string) => sql`SELECT access_id FROM ai.gateway_access WHERE user_id = ${userId}::uuid`;

/** The routes say it in the language of the request. */
const refusal = (code: AiGatewayRefusalCode, status: 403 | 404 | 409): ServiceError => ({
  code,
  status,
  message: aiGatewayMessages("en")[code],
});
/** The same for every account that this person cannot add, so that nobody learns which accounts others have. */
const accountNotAvailable = refusal("ACCOUNT_NOT_AVAILABLE", 403);
const accountNeedsNoAccess = refusal("ACCOUNT_USES_RIGHTS_OF_ITS_PERSON", 403);
const notTheirGateway = refusal("FORBIDDEN", 403);

/** The person whose gateway this request may look after: with all rights of the person, and with a sign-in that may manage. */
const managingPerson = (caller: AiResourceContext): string | null =>
  caller.accessSubject.type === "user" && aiResourcePermissionCap(caller) === "admin" ? caller.accessSubject.userId : null;

/** Whether this account may use the models of the person now. */
export const aiGatewayAdmits = async (userId: string, serviceAccountId: string): Promise<boolean> => {
  const [permission] = await getEffectivePermissions({
    accessIds: accessOf(userId),
    subjects: [{ type: "service_account", serviceAccountId }],
  });
  return hasPermission(permission ?? "none", "read");
};

/** The gateway of the person, locked. The first account creates it, also when two programs add one at the same moment. */
const lockGateway = async (userId: string, db: SQL): Promise<void> => {
  await db`INSERT INTO ai.gateways (user_id) VALUES (${userId}::uuid) ON CONFLICT DO NOTHING`;
  await db`SELECT 1 FROM ai.gateways WHERE user_id = ${userId}::uuid FOR UPDATE`;
  const [manager] = await db`SELECT 1 FROM auth.access WHERE id IN (${accessOf(userId)}) AND user_id = ${userId}::uuid`;
  if (!manager) await addEntry(userId, await createAccess({ principal: { type: "user", userId }, permission: "admin" }, db), db);
};

const addEntry = async (userId: string, created: Result<{ id: string }>, db: SQL): Promise<string> => {
  if (!created.ok) throw new AiAccessRefusedError(created.error);
  await db`INSERT INTO ai.gateway_access (access_id, user_id) VALUES (${created.data.id}::uuid, ${userId}::uuid)`;
  return created.data.id;
};

/**
 * An account in the gateway, and when its key was last used, here or anywhere else in Cloud: the same time as on the page
 * about service accounts. Like there, only the person who signed in gets it. For a key of an account it is missing.
 */
export type AiGatewayEntry = AccessEntry & { lastUsedAt?: string | null };
type AccountEntry = AiGatewayEntry & { principal: { type: "service_account"; serviceAccountId: string } };

/** The entries of accounts. The one of the person is no choice, so no list shows it. */
const accountEntries = async (userId: string, db: SQL, caller?: AiResourceContext): Promise<AccountEntry[]> => {
  const tellsLastUse = personServiceAccounts.answers(caller?.actor);
  const rows = await db<{ id: string; service_account_id: string; created_at: Date; at_rest: boolean; last_used_at?: Date | null }[]>`
    SELECT a.id, a.service_account_id, a.created_at, ${accessAtRest()} AS at_rest
      ${tellsLastUse ? sql`, ${keyLastUsedSql(sql`a.service_account_id`)} AS last_used_at` : sql``}
    FROM auth.access a
    WHERE a.id IN (${accessOf(userId)}) AND a.service_account_id IS NOT NULL ORDER BY a.created_at, a.id`;
  return rows.map((row) => ({
    id: row.id,
    principal: { type: "service_account", serviceAccountId: row.service_account_id },
    permission: "read",
    createdAt: row.created_at.toISOString(),
    ...(tellsLastUse ? { lastUsedAt: row.last_used_at?.toISOString() ?? null } : {}),
    ...(row.at_rest ? { atRest: true } : {}),
  }));
};

export const aiGateway = {
  /** The service accounts that the person who asks added. One with `atRest` may not use the models at the moment. */
  async list(caller: AiResourceContext, locale?: string): Promise<Result<AiGatewayEntry[]>> {
    const userId = managingPerson(caller);
    return userId ? ok(await resolveDisplayNames(await accountEntries(userId, sql, caller), { locale })) : fail(notTheirGateway);
  },

  /** `added` is false for an account that has an entry already. An entry at rest counts again. */
  async add(
    caller: AiResourceContext,
    serviceAccountId: string,
    locale?: string,
  ): Promise<Result<{ entry: AiGatewayEntry; added: boolean }>> {
    const userId = managingPerson(caller);
    if (!userId) return fail(notTheirGateway);
    try {
      const { id, added } = await sql.begin(async (tx) => {
        const principal = { type: "service_account", serviceAccountId } as const;
        if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx)))
          throw new AiAccessRefusedError(notTheirGateway);
        const account = await serviceAccounts.get({ id: serviceAccountId }, tx);
        if (account?.status !== "active" || account.owner?.kind !== "person" || account.owner.userId !== userId)
          throw new AiAccessRefusedError(accountNotAvailable);
        if (!isOwnAccountOfPerson(account) || account.managedBy) throw new AiAccessRefusedError(accountNeedsNoAccess);
        await lockGateway(userId, tx);
        const known = (await accountEntries(userId, tx)).find((entry) => entry.principal.serviceAccountId === account.id);
        const grant = {
          permission: "read" as const,
          resourceAccess: { own: accessOf(userId), inherited: null },
          requestedBy: caller.accessSubject,
        };
        if (known) {
          const renewed = known.atRest ? await renewAccess({ id: known.id, ...grant }, tx) : ok();
          if (!renewed.ok) throw new AiAccessRefusedError(renewed.error);
          return { id: known.id, added: false };
        }
        const created = await createAccess({ principal, ...grant }, tx);
        return { id: await addEntry(userId, created, tx), added: true };
      });
      const entry = (await accountEntries(userId, sql, caller)).find((known) => known.id === id);
      // Somebody removed the account in between, so it is as if this request had come first.
      if (!entry) return fail(refusal("CONFLICT", 409));
      return ok({ entry: (await resolveDisplayNames([entry], { locale }))[0]!, added });
    } catch (error) {
      if (error instanceof AiAccessRefusedError) return fail(error.refusal);
      throw error;
    }
  },

  /** Refuses an ID that is no entry of an account in the gateway of this person, also the entry of the person. */
  async remove(caller: AiResourceContext, accessId: string): Promise<Result<void>> {
    const userId = managingPerson(caller);
    if (!userId) return fail(notTheirGateway);
    const entry = sql`(SELECT id FROM auth.access WHERE id = ${accessId}::uuid AND id IN (${accessOf(userId)}) AND service_account_id IS NOT NULL)`;
    return sql.begin(async (tx) => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, accessId: entry }, tx))) return fail(notTheirGateway);
      await tx`SELECT 1 FROM ai.gateways WHERE user_id = ${userId}::uuid FOR UPDATE`;
      const [found] = await tx<{ id: string | null }[]>`SELECT ${entry} AS id`;
      return found?.id && (await deleteAccess({ id: found.id }, tx)).ok ? ok() : fail(refusal("NOT_FOUND", 404));
    });
  },
};
