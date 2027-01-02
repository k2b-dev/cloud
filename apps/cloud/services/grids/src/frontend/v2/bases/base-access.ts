import { openAccessDialog, type PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { type BaseLevel, basesApi } from "./api";

/**
 * Opens the shared access dialog of a base. `entries` are the stored grants, or are read as the dialog opens when the
 * caller has none at hand. `pending` proposes grants the person reviews before Save, such as Edit for a Code account.
 * Changes are collected in the dialog and saved together. Resolves true when something was written, so the caller
 * reads the list again.
 */
export const editBaseAccess = async (input: {
  base: { id: string; name: string };
  entries?: AccessEntry[];
  pending?: readonly PendingAccessEntry[];
  words: { failed: string; needsManage: string };
}): Promise<boolean> => {
  let wrote = false;
  const id = input.base.id;
  const level = (permission: string): BaseLevel => (permission === "admin" || permission === "write" ? permission : "read");
  await openAccessDialog({
    target: { type: "grids.base", id },
    resourceName: input.base.name,
    ...(input.entries ? { initialEntries: input.entries } : { loadEntries: () => basesApi.access(id, input.words) }),
    pendingEntries: input.pending,
    allowedLevels: ["read", "write", "admin"],
    allowPublic: false,
    ownAccounts: true,
    grantAccess: async (principal: Principal, permission) => {
      const entry = await basesApi.grant(id, principal, level(permission), input.words);
      wrote = true;
      return entry;
    },
    updateAccess: async (accessId, permission) => {
      await basesApi.update(id, accessId, level(permission), input.words);
      wrote = true;
    },
    revokeAccess: async (accessId) => {
      await basesApi.revoke(id, accessId, input.words);
      wrote = true;
    },
  });
  return wrote;
};
