import type { SQL } from "bun";
import type { ServiceAccountAccess, ServiceAccountOwnerWord } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { type AccessEntry, accessAtRest, type Principal } from "../server/services/access";
import { serviceAccountOwnerWordSql } from "../services/accounts/group-sql";
import { withAiShortIdForDb } from "./short-id";

/** The tables of the Assistant that tie an entry of `auth.access` to one thing, each entry with a short id of its own. */
const LINKS = {
  skill: { table: "ai.skill_access", owner: "skill_id", shortIdConstraint: "idx_ai_skill_access_short_id" },
  agent: { table: "ai.agent_access", owner: "agent_id", shortIdConstraint: "ai_agent_access_short_id_key" },
} as const;
type Linked = keyof typeof LINKS;

/** An entry as the access dialog takes it. `id` and `shortId` are the same. */
export type AiAccessEntry<Level extends string> = Omit<AccessEntry, "permission"> & { shortId: string; permission: Level };

type EntryRow<Level extends string> = {
  short_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: Level;
  created_at: Date | string;
  display_name: string | null;
  avatar_hash: string | null;
  service_account_access: ServiceAccountAccess | null;
  service_account_owner_word: ServiceAccountOwnerWord | null;
  at_rest: boolean;
};

const principalOf = (row: EntryRow<string>): Principal =>
  row.user_id
    ? { type: "user", userId: row.user_id }
    : row.group_id
      ? { type: "group", groupId: row.group_id }
      : row.service_account_id
        ? { type: "service_account", serviceAccountId: row.service_account_id }
        : row.authenticated_only
          ? { type: "authenticated" }
          : { type: "public" };

/** Transaction callers need grant state only; presentation may use other connections and registry I/O. */
export const listAccessEntries = async <Level extends string>(
  linked: Linked,
  ownerId: string,
  db: SQL = sql,
): Promise<AiAccessEntry<Level>[]> => {
  const { table, owner } = LINKS[linked];
  const rows = await db<EntryRow<Level>[]>`
    SELECT link.short_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
           COALESCE(NULLIF(users.display_name, ''), users.uid, groups.name) AS display_name,
           users.avatar_hash, service_accounts.account_access AS service_account_access,
           ${serviceAccountOwnerWordSql(sql`service_accounts`)} AS service_account_owner_word, ${accessAtRest()} AS at_rest
    FROM ${sql(table)} link
    JOIN auth.access a ON a.id = link.access_id
    LEFT JOIN auth.users users ON users.id = a.user_id
    LEFT JOIN auth.groups groups ON groups.id = a.group_id
    LEFT JOIN auth.service_accounts service_accounts ON service_accounts.id = a.service_account_id
    WHERE link.${sql(owner)} = ${ownerId}::uuid
    ORDER BY a.created_at, a.id
  `;
  return rows.map((row) => ({
    id: row.short_id,
    shortId: row.short_id,
    principal: principalOf(row),
    permission: row.permission,
    displayName: row.display_name ?? undefined,
    ...(row.user_id ? { avatarHash: row.avatar_hash } : {}),
    ...(row.service_account_owner_word ? { serviceAccountOwner: row.service_account_owner_word } : {}),
    ...(row.service_account_access ? { serviceAccountAccess: row.service_account_access } : {}),
    createdAt: new Date(row.created_at).toISOString(),
    ...(row.at_rest ? { atRest: true as const } : {}),
  }));
};

/** The id in `auth.access` of the entry with this short id, or null. */
export const linkedAccessId = async (linked: Linked, ownerId: string, shortId: string, db: SQL): Promise<string | null> => {
  const { table, owner } = LINKS[linked];
  const [entry] = await db<{ access_id: string }[]>`
    SELECT link.access_id FROM ${sql(table)} link WHERE link.${sql(owner)} = ${ownerId}::uuid AND link.short_id = ${shortId}`;
  return entry?.access_id ?? null;
};

/** Ties a new entry of `auth.access` to its owner and returns the short id it got. */
export const linkAccess = async (linked: Linked, ownerId: string, accessId: string, db: SQL): Promise<string> => {
  const { table, owner, shortIdConstraint } = LINKS[linked];
  let shortId = "";
  await withAiShortIdForDb(db, shortIdConstraint, (attempt, candidate) => {
    shortId = candidate;
    return attempt`INSERT INTO ${sql(table)} (${sql(owner)}, access_id, short_id)
      VALUES (${ownerId}::uuid, ${accessId}::uuid, ${candidate})`;
  });
  return shortId;
};
