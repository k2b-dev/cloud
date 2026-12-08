import type { BaseUser, UserProfile, UserProvider } from "../../contracts/shared";
import { buildRoles } from "./authz";

type DbRow = Record<string, unknown>;

export const resolveProviderProfile = (row: DbRow): { provider: UserProvider; profile: UserProfile } => ({
  provider: (row.provider as UserProvider | null | undefined) ?? "local",
  profile: (row.profile as UserProfile | null | undefined) ?? "guest",
});

export const resolveBaseUserDisplayName = (row: DbRow): string => {
  const displayName = (row.display_name as string | null | undefined) ?? "";
  const mail = (row.mail as string | null | undefined) ?? "";
  const uid = (row.uid as string | null | undefined) ?? "";
  return displayName || mail || uid;
};

/** Build a person projection from the stored field or a precomputed adminSql expression. */
export const buildBaseUser = (row: DbRow): BaseUser => {
  const { provider, profile } = resolveProviderProfile(row);
  const effectiveAdmin = row.effective_admin !== undefined ? Boolean(row.effective_admin) : Boolean(row.is_admin);
  return {
    id: row.id as string,
    uid: row.uid as string,
    roles: buildRoles({
      provider,
      profile,
      memberofGroup: [],
      manages: [],
      admin: effectiveAdmin,
    }),
    provider,
    profile,
    givenname: (row.given_name as string) ?? "",
    sn: (row.sn as string) ?? "",
    displayName: resolveBaseUserDisplayName(row),
    mail: (row.mail as string) ?? null,
    avatarHash: (row.avatar_hash as string | null | undefined) ?? null,
  };
};
