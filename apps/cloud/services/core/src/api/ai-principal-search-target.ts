import { aiProjects, aiSkills } from "@k2b/cloud/ai";
import type { CloudResourceRef } from "@k2b/cloud/contracts/capabilities";
import { hasCredentialScope, type RequestAuthority, requestCaller } from "@k2b/cloud/server";

/**
 * Core's AI targets have no Manage reader view. Use the same local grants and admin recovery as their access routes: for the
 * person, and for a program with all rights of this person as far as its sign-in allows.
 */
export const managesAiPrincipalSearchTarget = async (
  target: CloudResourceRef,
  authority: RequestAuthority,
): Promise<boolean | undefined> => {
  if (target.type !== "core.ai.skill" && target.type !== "core.ai.project") return undefined;
  const { person } = requestCaller(authority);
  if (!person || authority.accessSubject.type !== "user" || authority.accessSubject.userId !== person.id) return false;
  try {
    if (person.roles.includes("admin")) {
      // The access routes of the administration ask the sign-in for the same.
      if (!hasCredentialScope(authority, "core", "write", "admin")) return false;
      return target.type === "core.ai.skill"
        ? Boolean(await aiSkills.admin.getByShortId(target.id))
        : Boolean(await aiProjects.admin.getByShortId(target.id));
    }
    return target.type === "core.ai.skill"
      ? Boolean(await aiSkills.getByShortId(target.id, authority, "admin", authority))
      : Boolean(await aiProjects.getByShortId(target.id, authority, "admin"));
  } catch {
    return false;
  }
};
