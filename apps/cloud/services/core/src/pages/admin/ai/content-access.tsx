import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { AiSkillAccess } from "@k2b/cloud/ai";
import { coreClient } from "@k2b/cloud/clients/core";
import { AuthenticatedPrincipalSchema } from "@k2b/cloud/contracts";
import { settingsMessages } from "../settings/_components/messages";

/** The server's reason for a refused request, or the fallback. */
export const readError = async (response: Pick<Response, "json">, fallback: string): Promise<string> => {
  const body: unknown = await response.json().catch(() => null);
  const message = body && typeof body === "object" && "message" in body ? body.message : undefined;
  return typeof message === "string" && message ? message : fallback;
};

/**
 * Opens who may use and manage a Skill. Resolves `true` when a change was stored (also when a later change of the same
 * save failed and the person discarded the rest), so the page reads the list again; `false` when nothing changed or the
 * page moved on while the stored entries loaded. A failure to load them throws with the reason.
 */
export const openSkillAccess = async (skill: { shortId: string; name: string }, locale: string, signal: AbortSignal) => {
  const t = settingsMessages.resolve([locale]).t;
  const api = coreClient.admin.core["ai-skills"][":skillId"];
  const response = await api.access.$get({ param: { skillId: skill.shortId } }, { init: { signal } });
  if (!response.ok) throw new Error(await readError(response, t.loadSkillPermissionsFailed));
  const initialEntries: AiSkillAccess[] = (await response.json()).access;
  // The page may have changed while the list loaded; never open the dialog over another page.
  if (signal.aborted) return false;
  let wrote = false;
  await openAccessDialog({
    resourceName: skill.name,
    subtitle: t.skillAccessSubtitle,
    initialEntries,
    allowPublic: false,
    target: { type: "core.ai.skill", id: skill.shortId },
    signal,
    grantAccess: async (principal, permission) => {
      const answer = await api.access.$post({
        param: { skillId: skill.shortId },
        json: { principal: AuthenticatedPrincipalSchema.parse(principal), permission },
      });
      if (!answer.ok) throw new Error(await readError(answer, t.grantSkillAccessFailed));
      wrote = true;
      return (await answer.json()).access;
    },
    updateAccess: async (accessId, permission) => {
      const answer = await api.access[":accessId"].$patch({ param: { skillId: skill.shortId, accessId }, json: { permission } });
      if (!answer.ok) throw new Error(await readError(answer, t.updateSkillAccessFailed));
      wrote = true;
    },
    revokeAccess: async (accessId) => {
      const answer = await api.access[":accessId"].$delete({ param: { skillId: skill.shortId, accessId } });
      if (!answer.ok) throw new Error(await readError(answer, t.revokeSkillAccessFailed));
      wrote = true;
    },
  });
  // After navigation the page is another one; reading it again would cancel where the person went.
  return wrote && !signal.aborted;
};
