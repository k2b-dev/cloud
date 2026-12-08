import type { RequestActor, UserProfile, UserProvider } from "../../contracts/shared";
import type { sql } from "../../runtime/clients";
import { isAccountCategoryAllowed } from "../account-category-policy";
import { adminSql } from "./identity";

/**
 * Revalidate installation authority and retain it until the caller commits.
 * Lock users before grant/membership or mandate/profile locks, matching user
 * deletion and provider sync. The settings lock keeps category policy stable.
 */
export const hasInstallationAdminInTransaction = async (actor: RequestActor, db: typeof sql): Promise<boolean> => {
  if (actor.kind !== "user" || actor.sessionKind === "app" || !actor.user.roles.includes("admin")) return false;
  const [user] = await db<{ provider: UserProvider; profile: UserProfile; expired: boolean; status: string; effective_admin: boolean }[]>`
    SELECT provider, profile, status, ${adminSql("u")} AS effective_admin,
      (account_expires IS NOT NULL AND account_expires <= statement_timestamp()) AS expired
    FROM auth.users u WHERE id=${actor.user.id}::uuid FOR SHARE`;
  if (!user || user.expired || user.status !== "active" || !user.effective_admin) return false;
  await db`LOCK TABLE settings.entries IN SHARE MODE`;
  if (!(await isAccountCategoryAllowed(user, db))) return false;
  return true;
};
