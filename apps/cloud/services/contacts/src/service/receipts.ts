import type { SqlExecutor } from "./shared";

/** One request that must take effect once: who sent it, for which action, and with which key. */
export type Receipt = { actorKey: string; actionId: string; idempotencyKeyHash: string; requestHash: string };
type StoredReceipt = { request_hash: string; contact_id: string; result_label: string };

/**
 * Who sends a request. A person counts once, in the browser and through every program with all rights of this person. An
 * account with rights of its own counts for itself.
 */
export const receiptActor = (subject: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string }): string =>
  subject.type === "user" ? `user:${subject.userId}:direct` : `service_account:${subject.serviceAccountId}`;

/**
 * Keeps the receipt of a request, or gives the one from before. Receipts from older releases name the program behind the
 * person, `user:<person>:<service account>`, and count for all of this person's sign-ins until they expire. They are
 * looked up by their full names, one for each program the person has now: the primary key does not serve a search for the
 * beginning of a name.
 */
export const claimReceipt = async (
  tx: SqlExecutor,
  receipt: Receipt,
  result: { contactId: string; label: string },
): Promise<StoredReceipt | null> => {
  const { actorKey, actionId, idempotencyKeyHash, requestHash } = receipt;
  const person = /^user:([^:]+):/.exec(actorKey)?.[1];
  const [older] = person
    ? await tx<StoredReceipt[]>`
        SELECT request_hash, contact_id, result_label FROM contacts.capability_action_results
        WHERE action_id = ${actionId} AND idempotency_key_hash = ${idempotencyKeyHash}
          AND actor_key = ANY(ARRAY(
            SELECT concat('user:', owned_by_user_id, ':', id) FROM auth.service_accounts WHERE owned_by_user_id = ${person}::uuid
          ))
        ORDER BY request_hash = ${requestHash} DESC, created_at LIMIT 1`
    : [];
  if (older) return older;
  const [claimed] = await tx<{ contact_id: string }[]>`
    INSERT INTO contacts.capability_action_results (actor_key, action_id, idempotency_key_hash, request_hash, contact_id, result_label)
    VALUES (${actorKey}, ${actionId}, ${idempotencyKeyHash}, ${requestHash}, ${result.contactId}::uuid, ${result.label})
    ON CONFLICT (actor_key, action_id, idempotency_key_hash) DO NOTHING
    RETURNING contact_id`;
  if (claimed) return null;
  const [existing] = await tx<StoredReceipt[]>`
    SELECT request_hash, contact_id, result_label FROM contacts.capability_action_results
    WHERE actor_key = ${actorKey} AND action_id = ${actionId} AND idempotency_key_hash = ${idempotencyKeyHash}`;
  if (!existing) throw new Error("Idempotency replay lookup failed");
  return existing;
};
