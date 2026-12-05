import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { AccessEntry, CodeOwnerAccount } from "@k2b/cloud/contracts";

/**
 * The base's Code account without Edit on the base itself, as the access dialog's proposal: Edit for that account,
 * which who manages the base reviews and saves. Only a direct grant of Edit or Manage counts; a disabled account
 * (its Code is being deleted) gets no proposal.
 */
export const missingCodeGrant = (account: CodeOwnerAccount | null, entries: readonly AccessEntry[]): PendingAccessEntry[] => {
  if (account?.status !== "active") return [];
  const granted = entries.some(
    (entry) =>
      entry.principal.type === "service_account" &&
      entry.principal.serviceAccountId === account.principal.serviceAccountId &&
      (entry.permission === "write" || entry.permission === "admin"),
  );
  return granted ? [] : [{ principal: account.principal, permission: "write", display: account.display }];
};
