import type { sql } from "@k2b/cloud";
import type { RequestAuthority } from "@k2b/cloud/server";
import { requestCaller } from "@k2b/cloud/server";

export type ActivityAction =
  | "storage.created"
  | "storage.renamed"
  | "storage.deleted"
  | "storage.restored"
  | "storage.removed"
  | "storage.handed_over"
  | "manager.named"
  | "access.granted"
  | "access.changed"
  | "access.revoked";

type ActivityEntry = {
  storageId: string;
  action: ActivityAction;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/** Who acts, with the name they have now. A person behind a delegated credential acts as that person. */
export const actingAccount = (authority: RequestAuthority) => {
  const { person } = requestCaller(authority);
  if (person) return { type: "user", id: person.id, name: person.displayName || person.uid };
  const { actor } = authority;
  if (actor.kind !== "service_account") throw new Error("A person acts as themselves");
  // The technical name: `requestCaller` gives the title of a Code, which is never stored.
  return { type: "service_account", id: actor.serviceAccount.id, name: actor.serviceAccount.name };
};

/** Writes what one action changed, in its transaction. All rows of one action share an operation ID. No caller means Cloud itself. */
export const recordActivity = async (
  tx: typeof sql,
  authority: RequestAuthority | null,
  entries: readonly ActivityEntry[],
): Promise<void> => {
  const operation = Bun.randomUUIDv7();
  const actor = authority && actingAccount(authority);
  for (const { storageId, action, before, after } of entries) {
    await tx`
      INSERT INTO files.activity (operation_id, actor_type, actor_id, actor_name, action, storage_id, before, after)
      VALUES (${operation}::uuid, ${actor?.type ?? null}, ${actor?.id ?? null}::uuid, ${actor?.name ?? null}, ${action}, ${storageId}::uuid,
        ${before ? JSON.stringify(before) : null}::text::jsonb, ${after ? JSON.stringify(after) : null}::text::jsonb)`;
  }
};
