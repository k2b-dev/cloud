import { sql } from "@k2b/cloud";
import type { RequestAuthority } from "@k2b/cloud/server";
import { userFromActor } from "@k2b/cloud/server";

export type ActivityAction =
  | "storage.created"
  | "storage.renamed"
  | "storage.icon_changed"
  | "storage.deleted"
  | "storage.restored"
  | "storage.removed"
  | "storage.handed_over"
  | "manager.named"
  | "access.granted"
  | "access.changed"
  | "access.revoked"
  | "folder.created"
  | "file.created"
  | "file.replaced"
  | "entry.renamed"
  | "entry.moved"
  | "entry.copied";

type ActivityEntry = {
  storageId: string;
  action: ActivityAction;
  /** The file or folder that changed; none for a change of the storage itself. */
  entryId?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/** Who acts, with the name they have now. A person behind a delegated credential acts as that person. */
export const actingAccount = ({ actor }: RequestAuthority) => {
  const user = userFromActor(actor);
  if (user) return { type: "user", id: user.id, name: user.displayName || user.uid };
  if (actor.kind === "user") throw new Error("A user actor has a user");
  return { type: "service_account", id: actor.serviceAccount.id, name: actor.serviceAccount.name };
};

/**
 * Where an entry is, what it is called, and which content it has. The activity holds this before and after each action,
 * for every entry the action changed, which is enough to undo it.
 */
export const entryState = (entry: { storage_id: string; parent_id: string | null; name: string | null; version_id: string | null }) => ({
  storageId: entry.storage_id,
  folderId: entry.parent_id,
  name: entry.name,
  versionId: entry.version_id,
});

/** The same columns for a statement that writes a row for each of many entries: one operation, one actor, one action. */
export const activityColumns = {
  names: () => sql`operation_id, actor_type, actor_id, actor_name, action`,
  values: (authority: RequestAuthority, action: ActivityAction) => {
    const actor = actingAccount(authority);
    return sql`${Bun.randomUUIDv7()}::uuid, ${actor.type}::text, ${actor.id}::uuid, ${actor.name}::text, ${action}::text`;
  },
};

const activityStatement = (operation: string, authority: RequestAuthority | null, entry: ActivityEntry) => {
  const { storageId, action, entryId, before, after } = entry;
  const actor = authority && actingAccount(authority);
  return sql`
    INSERT INTO files.activity (operation_id, actor_type, actor_id, actor_name, action, storage_id, entry_id, before, after)
    VALUES (${operation}::uuid, ${actor?.type ?? null}, ${actor?.id ?? null}::uuid, ${actor?.name ?? null}, ${action}, ${storageId}::uuid,
      ${entryId ?? null}::uuid,
      ${before ? JSON.stringify(before) : null}::text::jsonb, ${after ? JSON.stringify(after) : null}::text::jsonb)`;
};

/** The one row of an action that changes one entry, as a part of the statement that changes it. */
export const activityOfOne = (authority: RequestAuthority, entry: ActivityEntry) => activityStatement(Bun.randomUUIDv7(), authority, entry);

/** Writes what one action changed, in its transaction. All rows of one action share an operation ID. No caller means Cloud itself. */
export const recordActivity = async (
  tx: typeof sql,
  authority: RequestAuthority | null,
  entries: readonly ActivityEntry[],
): Promise<void> => {
  const operation = Bun.randomUUIDv7();
  for (const entry of entries) await tx`${activityStatement(operation, authority, entry)}`;
};
