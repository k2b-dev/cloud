import type { UserProfile, UserProvider } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { EMERGENCY_ADMIN_UID } from "../providers/local/constants";
import { ordinaryAccountIdentity } from "./identity";
import { getDefaultAccountExpiry, type IpaAccountTransitionPolicy } from "./model";

type SqlExecutor = typeof sql;

/**
 * Remove provider-scoped group and manager relations for a user.
 * Local group memberships are intentionally preserved when switching providers.
 */
export const clearUserRelationsForProvider = async (params: {
  userId: string;
  provider: UserProvider;
  db?: SqlExecutor;
}): Promise<void> => {
  const db = params.db ?? sql;

  await db`
    DELETE FROM auth.user_groups_v2 ug
    USING auth.groups g
    WHERE ug.group_id = g.id
      AND ug.user_id = ${params.userId}
      AND g.provider = ${params.provider}
  `;

  await db`
    DELETE FROM auth.group_manager_users_v2 gmu
    USING auth.groups g
    WHERE gmu.group_id = g.id
      AND gmu.user_id = ${params.userId}
      AND g.provider = ${params.provider}
  `;
};

export const resolveDefaultLocalAccountExpiry = (profile: UserProfile): Promise<Date | null> => getDefaultAccountExpiry("local", profile);

export const resolveIpaTransitionTarget = async (params: {
  currentProfile: UserProfile;
  policy: Exclude<IpaAccountTransitionPolicy, "delete">;
}): Promise<{ targetProfile: UserProfile; accountExpires: Date | null }> => {
  const targetProfile = resolveIpaTransitionProfile(params);

  return {
    targetProfile,
    accountExpires: await resolveDefaultLocalAccountExpiry(targetProfile),
  };
};

export const resolveIpaTransitionProfile = (params: {
  currentProfile: UserProfile;
  policy: Exclude<IpaAccountTransitionPolicy, "delete">;
}): UserProfile => {
  if (params.policy === "demote_to_local") return params.currentProfile;
  if (params.policy === "demote_to_local_user") return "user";
  return "guest";
};

export const transitionIpaUserToLocal = async (params: {
  userId: string;
  targetProfile: UserProfile;
  accountExpires: Date | null;
  db?: SqlExecutor;
}): Promise<{ accountExpires: Date | null }> => {
  const db = params.db ?? sql;

  const [updated] = await db<{ account_expires: Date | null }[]>`
    UPDATE auth.users
    SET ${ordinaryAccountIdentity({ source: "core", profile: params.targetProfile })},
        admin = false,
        account_expires = CASE WHEN uid=${EMERGENCY_ADMIN_UID} THEN NULL ELSE ${params.accountExpires}::timestamptz END
    WHERE id = ${params.userId}::uuid
    RETURNING account_expires
  `;

  await db`
    DELETE FROM auth.user_ipa_data
    WHERE user_id = ${params.userId}::uuid
  `;

  await db`
    DELETE FROM auth.ipa_user_effective_groups
    WHERE user_id = ${params.userId}::uuid
  `;

  await clearUserRelationsForProvider({
    userId: params.userId,
    provider: "ipa",
    db,
  });
  return { accountExpires: updated?.account_expires ?? null };
};

export const applyIpaAccountTransitionPolicy = async (params: {
  userId: string;
  currentProfile: UserProfile;
  policy: Exclude<IpaAccountTransitionPolicy, "delete">;
  db?: SqlExecutor;
}): Promise<{ targetProfile: UserProfile; accountExpires: Date | null }> => {
  const target = await resolveIpaTransitionTarget({
    currentProfile: params.currentProfile,
    policy: params.policy,
  });

  const updated = await transitionIpaUserToLocal({
    userId: params.userId,
    targetProfile: target.targetProfile,
    accountExpires: target.accountExpires,
    db: params.db,
  });

  return { ...target, accountExpires: updated.accountExpires };
};
