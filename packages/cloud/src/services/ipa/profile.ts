/**
 * Centralized profile calculation for IPA-backed users.
 *
 * Full sync writes `auth.ipa_user_effective_groups` from FreeIPA group_find.
 * Group mutations refresh that projection from FreeIPA user_show. The display
 * mirror omits excluded groups and cannot reconstruct effective memberships.
 */
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";

import { calculateIpaProfileFromGroupNames } from "../account-model";
import { ordinaryAccountIdentity } from "../accounts/identity";
import { getFreeIpaConfig } from "../freeipa-config";
import { toPgUuidArray } from "../postgres";
import { ipaEntryId } from "./reactivation";

type DbRow = Record<string, unknown>;

/**
 * Get all IPA group names a user belongs to (direct + inherited via parent groups).
 */
export const getAllUserGroups = async (userId: string): Promise<string[]> => {
  const rows: DbRow[] = await sql`
    WITH RECURSIVE all_groups AS (
      SELECT ug.group_id
      FROM auth.user_groups_v2 ug
      JOIN auth.groups g ON g.id = ug.group_id
      WHERE ug.user_id = ${userId} AND g.provider = 'ipa'
      UNION
      SELECT gg.parent_group_id
      FROM auth.group_groups_v2 gg
      JOIN auth.groups g ON g.id = gg.parent_group_id
      JOIN all_groups ag ON gg.child_group_id = ag.group_id
      WHERE g.provider = 'ipa'
    )
    SELECT DISTINCT g.name
    FROM all_groups ag
    JOIN auth.groups g ON g.id = ag.group_id
    ORDER BY g.name
  `;

  return rows.map((row) => row.name as string);
};

export const getEffectiveUserGroups = async (userId: string): Promise<string[]> => {
  const rows: DbRow[] = await sql`
    SELECT group_name
    FROM auth.ipa_user_effective_groups
    WHERE user_id = ${userId}::uuid
    ORDER BY group_name
  `;

  return rows.map((row) => row.group_name as string);
};

/**
 * Calculate canonical IPA profile from effective group names. Reads
 * `freeipa.groups.base_ipa_realm` from settings (cache-aside).
 */
export const calculateIpaProfile = async (memberOfGroups: string[]): Promise<"user" | "guest"> => {
  const config = await getFreeIpaConfig();
  return calculateIpaProfileFromGroupNames(memberOfGroups, config.groupsBaseIpaRealm);
};

/**
 * Calculate canonical IPA profile for a user from the local DB mirror.
 */
export const calculateIpaProfileFromLocalDb = async (userId: string): Promise<"user" | "guest"> => {
  const groups = await getAllUserGroups(userId);
  return calculateIpaProfile(groups);
};

export const calculateIpaProfileFromEffectiveProjection = async (userId: string): Promise<"user" | "guest"> => {
  const groups = await getEffectiveUserGroups(userId);
  return calculateIpaProfile(groups);
};

/**
 * Clear every affected projection before any remote read, including session
 * setup. A failed read leaves an empty projection and guest profile. Serialize
 * each read/write with the account row so another refresh cannot overtake it.
 */
export const refreshUserIpaProfiles = async (userIds: string[]): Promise<boolean> => {
  if (!userIds.length) return true;
  const uniqueIds = [...new Set(userIds)].sort();
  const ids = toPgUuidArray(uniqueIds);
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM auth.users WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id = ANY(${ids}::uuid[])`;
    await tx`UPDATE auth.users SET ${ordinaryAccountIdentity({ provider: "ipa", profile: "guest" })}
      WHERE id = ANY(${ids}::uuid[]) AND provider = 'ipa'`;
  });

  let config: Awaited<ReturnType<typeof getFreeIpaConfig>>;
  let ipaSession: string;
  try {
    config = await getFreeIpaConfig();
    if (!config.enabled || !config.configured) return false;
    ipaSession = await freeipa.session.getServiceSession(config);
  } catch {
    return false;
  }

  let complete = true;
  for (const userId of uniqueIds) {
    const refreshed = await sql.begin(async (tx) => {
      const [user] = await tx<{ uid: string; ipa_entry_id: string | null }[]>`
        SELECT u.uid, ui.ipa_entry_id FROM auth.users u
        LEFT JOIN auth.user_ipa_data ui ON ui.user_id = u.id
        WHERE u.id = ${userId}::uuid AND u.provider = 'ipa' FOR UPDATE OF u
      `;
      if (!user) return true;
      // Another writer may have populated these rows since the batch was cleared.
      await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id = ${userId}::uuid`;
      await tx`UPDATE auth.users SET ${ordinaryAccountIdentity({ provider: "ipa", profile: "guest" })} WHERE id = ${userId}::uuid`;
      let raw: Record<string, unknown>;
      try {
        const response = await freeipa.client.call({
          url: config.url,
          ipaSession,
          method: "user_show",
          args: [user.uid],
          options: { all: true },
        });
        const result: unknown = response.result?.result;
        if (response.error || !result || typeof result !== "object" || Array.isArray(result)) return false;
        raw = result as Record<string, unknown>;
        if (freeipa.util.str(raw.uid) !== user.uid || (user.ipa_entry_id && ipaEntryId(raw) !== user.ipa_entry_id)) return false;
      } catch {
        return false;
      }
      const direct: unknown = raw.memberof_group ?? [];
      const inherited: unknown = raw.memberofindirect_group ?? [];
      if (
        !Array.isArray(direct) ||
        !direct.every((name): name is string => typeof name === "string") ||
        !Array.isArray(inherited) ||
        !inherited.every((name): name is string => typeof name === "string")
      )
        return false;
      const groups = [...new Set([...direct, ...inherited])];
      if (groups.length) {
        await tx`INSERT INTO auth.ipa_user_effective_groups ${tx(
          groups.map((group_name) => ({ user_id: userId, group_name })),
          "user_id",
          "group_name",
        )}`;
      }
      const profile = calculateIpaProfileFromGroupNames(groups, config.groupsBaseIpaRealm);
      await tx`UPDATE auth.users SET ${ordinaryAccountIdentity({ provider: "ipa", profile })} WHERE id = ${userId}::uuid`;
      return true;
    });
    if (!refreshed) complete = false;
  }
  return complete;
};

/**
 * Find affected users even when their membership is only in the projection.
 */
export const getAffectedIpaUserIds = async (groupId: string): Promise<string[]> => {
  const affectedUsers: DbRow[] = await sql`
    WITH RECURSIVE affected_groups AS (
      SELECT ${groupId}::uuid AS group_id
      UNION
      SELECT gg.child_group_id
      FROM auth.group_groups_v2 gg
      JOIN affected_groups ag ON gg.parent_group_id = ag.group_id
    )
    SELECT DISTINCT user_id FROM (
      SELECT ug.user_id FROM auth.user_groups_v2 ug
      JOIN affected_groups ag ON ug.group_id = ag.group_id
      UNION
      SELECT eg.user_id FROM auth.ipa_user_effective_groups eg
      JOIN auth.groups g ON g.provider = 'ipa' AND g.name = eg.group_name
      WHERE g.id = ${groupId}::uuid
    ) affected
  `;
  return affectedUsers.map((row) => row.user_id as string);
};
