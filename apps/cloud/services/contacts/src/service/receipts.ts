import { capabilityIdempotencyConflict } from "@k2b/cloud/contracts";
import { serviceAccounts } from "@k2b/cloud/services";
import { fail, ok, type Result } from "@k2b/stdlib";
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
 * Keeps the receipt of a request (`null`), or gives the one from before. Receipts from older releases name the program behind
 * the person, `user:<person>:<service account>`, and count for all of this person's sign-ins until they expire, also after
 * the program was deleted. They are looked up by their full names: the primary key does not serve a search for the beginning
 * of a name. If the person sent the same key more than once before the update, nobody knows which result is meant.
 */
export const claimReceipt = async (
  tx: SqlExecutor,
  receipt: Receipt,
  result: { contactId: string; label: string },
): Promise<Result<StoredReceipt | null>> => {
  const { actorKey, actionId, idempotencyKeyHash, requestHash } = receipt;
  const replay = (stored: StoredReceipt) =>
    stored.request_hash === requestHash
      ? ok(stored)
      : fail(capabilityIdempotencyConflict("Idempotency-Key was already used with different input"));
  const person = /^user:([^:]+):/.exec(actorKey)?.[1];
  const actorKeys = person
    ? tx`SELECT ${actorKey}::text UNION SELECT concat('user:', ${person}::text, ':', own.id)
        FROM ${serviceAccounts.ownActorsSql({ kind: "user", id: person })} own WHERE own.kind = 'service_account'`
    : tx`SELECT ${actorKey}::text`;
  const [before, another] = await tx<StoredReceipt[]>`
    SELECT request_hash, contact_id, result_label FROM contacts.capability_action_results
    WHERE action_id = ${actionId} AND idempotency_key_hash = ${idempotencyKeyHash} AND actor_key = ANY(ARRAY(${actorKeys})) LIMIT 2`;
  if (another) return fail(capabilityIdempotencyConflict("Idempotency-Key was already used more than once"));
  if (before) return replay(before);
  const [claimed] = await tx<{ contact_id: string }[]>`
    INSERT INTO contacts.capability_action_results (actor_key, action_id, idempotency_key_hash, request_hash, contact_id, result_label)
    VALUES (${actorKey}, ${actionId}, ${idempotencyKeyHash}, ${requestHash}, ${result.contactId}::uuid, ${result.label})
    ON CONFLICT (actor_key, action_id, idempotency_key_hash) DO NOTHING
    RETURNING contact_id`;
  if (claimed) return ok(null);
  // Somebody sent the same request at the same moment and was faster.
  const [existing] = await tx<StoredReceipt[]>`
    SELECT request_hash, contact_id, result_label FROM contacts.capability_action_results
    WHERE actor_key = ${actorKey} AND action_id = ${actionId} AND idempotency_key_hash = ${idempotencyKeyHash}`;
  if (!existing) throw new Error("Idempotency replay lookup failed");
  return replay(existing);
};
