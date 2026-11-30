import { openAccessDialog } from "@k2b/cloud/access/v2";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { confirm, type ShowToast } from "@k2b/ui/v2";
import { apiClient } from "@/api/client";
import type { AccessEntry } from "@/contracts";
import { spaceMessages } from "../[id]/messages";
import { spacesAdminMessages } from "../admin-messages";

export type AdminSpaceTarget = { spaceId: string; spaceName: string };

const readErrorMessage = async (response: Pick<Response, "json">, fallback: string): Promise<string> => {
  try {
    const data = (await response.json()) as { message?: string };
    if (typeof data?.message === "string" && data.message.length > 0) return data.message;
  } catch {
    // no JSON body: the fallback says it
  }
  return fallback;
};

/**
 * Loads the Space's access as stored now and opens its dialog. Resolves once the dialog opens, so the menu that asked
 * closes; a failure to load (also of the network) rejects, and the caller says so in a toast.
 */
export const openSpaceAccess = async (props: AdminSpaceTarget, locale: string, signal: AbortSignal) => {
  const t = spacesAdminMessages.resolve([locale]).t;
  const m = spaceMessages.resolve([locale]).t;
  const response = await apiClient.admin[":id"].access.$get({ param: { id: props.spaceId } }, { init: { signal } });
  if (!response.ok) throw new Error(t.loadPermissionsFailed);
  const initialEntries = (await response.json()) as AccessEntry[];
  // The page may have changed while the list loaded; never open the dialog over another page.
  if (signal.aborted) return;
  void openAccessDialog({
    target: { type: "spaces.space", id: props.spaceId },
    resourceName: props.spaceName,
    subtitle: m.accessDialogSubtitle,
    initialEntries,
    grantAccess: async (principal, permission) => {
      const response = await apiClient.admin[":id"].access.$post({ param: { id: props.spaceId }, json: { principal, permission } });
      if (!response.ok) throw new Error(await readErrorMessage(response, m.adminGrantAccessFailed));
      return (await response.json()) as AccessEntry;
    },
    updateAccess: async (accessId, permission) => {
      const response = await apiClient.admin[":id"].access[":accessId"].$patch({
        param: { id: props.spaceId, accessId },
        json: { permission },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, m.adminUpdateAccessFailed));
    },
    revokeAccess: async (accessId) => {
      const response = await apiClient.admin[":id"].access[":accessId"].$delete({ param: { id: props.spaceId, accessId } });
      if (!response.ok) throw new Error(await readErrorMessage(response, m.adminRevokeAccessFailed));
    },
  }).then((changed) => {
    // the rows show who has access: a change reads the page again
    if (changed) refreshCurrentPath();
  });
};

/** Deletes the Space after asking; the toast says what happened, also when the network fails. */
export const deleteSpace = async (target: AdminSpaceTarget, locale: string, toast: ShowToast) => {
  const t = spacesAdminMessages.resolve([locale]).t;
  const confirmed = await confirm({
    title: t.deleteSpace,
    description: t.deleteQuestion({ name: target.spaceName }),
    confirm: t.delete,
    cancel: t.cancel,
  });
  if (!confirmed) return;
  // k2b-ui gap: confirm has no danger tone yet (#4275); the question asks with its plain primary button meanwhile.
  const response = await apiClient.admin[":id"].$delete({ param: { id: target.spaceId } }).catch(() => null);
  if (!response?.ok) {
    // a failure says so in fixed words, also when the network fails
    toast(t.deleteFailed, { status: "bad" });
    return;
  }
  toast(t.deleted({ name: target.spaceName }), { status: "ok" });
  refreshCurrentPath();
};
