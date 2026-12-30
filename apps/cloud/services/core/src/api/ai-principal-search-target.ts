import { aiSkills } from "@k2b/cloud/ai";
import type { CloudResourceRef } from "@k2b/cloud/contracts/capabilities";
import type { RequestAuthority } from "@k2b/cloud/server";

/** Core's Skills have no Manage reader view. Use the same local grants and admin recovery as their access routes. */
export const managesAiPrincipalSearchTarget = async (
  target: CloudResourceRef,
  authority: RequestAuthority,
): Promise<boolean | undefined> => {
  if (target.type !== "core.ai.skill") return undefined;
  if (
    authority.actor.kind !== "user" ||
    authority.accessSubject.type !== "user" ||
    authority.accessSubject.userId !== authority.actor.user.id
  )
    return false;
  try {
    return authority.actor.user.roles.includes("admin")
      ? Boolean(await aiSkills.admin.getByShortId(target.id))
      : Boolean(await aiSkills.getByShortId(target.id, authority, "admin", authority));
  } catch {
    return false;
  }
};
