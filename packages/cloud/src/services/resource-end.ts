import type { SQL, TransactionSQL } from "bun";
import { capabilityValueDigest } from "../capabilities/calls";
import { type CloudResourceRef, CloudResourceRefSchema, cloudResourceRefAppId } from "../contracts/capabilities";
import { connections } from "../runtime/connections";
import { AccessMutationBusyError } from "../server/services/access";
import type { PgError } from "./postgres";

/** The refusal of `auth.refuse_account_of_ended_object`: a new account at an object that has ended. */
export const OBJECT_ENDED_CONSTRAINT = "service_account_object_ended";

/** One key for both sides: the end of the object and every new account at it. Arguments are SQL expressions of the code. */
export const objectLockKeySql = (type: string, id: string) => `hashtextextended('auth.ended_resources:' || ${type} || ':' || ${id}, 0)`;

export const LOCK_WAIT_MS = 3_000;
const sqlState = (error: unknown) => {
  const { errno, code } = (error ?? {}) as PgError;
  return typeof errno === "string" ? errno : code;
};

export const isObjectEndedError = (error: unknown): boolean => {
  const { constraint, constraint_name } = (error ?? {}) as PgError;
  return (constraint ?? constraint_name) === OBJECT_ENDED_CONSTRAINT;
};

/** Another transaction got in the way: nothing is wrong, the whole transaction can run again. */
export const isLockConflict = (error: unknown): boolean => ["55P03", "40P01", "40001"].includes(sqlState(error) ?? "");

/** Says "Try again" instead of passing on the error of the database when another transaction got in the way. */
export const busyOnLockConflict = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw isLockConflict(error) ? new AccessMutationBusyError() : error;
  }
};

const ownObject = (ref: CloudResourceRef): CloudResourceRef => {
  const object = CloudResourceRefSchema.parse(ref);
  if (cloudResourceRefAppId(object) !== connections().appId) throw new Error("An application can only end and restore its own objects");
  return object;
};

/** An older view of the data does not show what somebody else added while this transaction waited for a lock. */
export const requireReadCommitted = async (tx: SQL, what: string): Promise<void> => {
  const [transaction] = await tx<{ isolation: string }[]>`SELECT current_setting('transaction_isolation') AS isolation`;
  if (transaction?.isolation !== "read committed") throw new Error(`${what} needs a READ COMMITTED transaction`);
};

const lockObject = async (tx: SQL, { type, id }: CloudResourceRef): Promise<void> => {
  await requireReadCommitted(tx, "The end of an object");
  await busyOnLockConflict(() => tx.unsafe(`SELECT pg_advisory_xact_lock(${objectLockKeySql("$1::text", "$2::text")})`, [type, id]));
};

/**
 * Reports that an object of this application has ended. Call it in the transaction that deletes the object, after locking
 * the object, and for every object that goes with another one. The ref names the object as its accounts do.
 *
 * In the same transaction every account of the object stops, whoever looks after it: its keys end, and its grants at
 * other objects are gone. Its live connections end within seconds of the commit. The account of a Code stops too, and
 * Core then ends that Code. From now on nobody can add an account or a Code at this object. A rollback changes nothing.
 *
 * Do not call it when the application only goes offline. If the object can come back, call `resourceRestored()` then.
 */
export const resourceEnded = async (tx: TransactionSQL, ref: CloudResourceRef): Promise<void> => {
  await endObject(tx, ownObject(ref));
};

/** The whole end of an object. An account from before can stand at a type that no reference allows today. */
export const endObject = async (tx: TransactionSQL, object: CloudResourceRef): Promise<void> => {
  await lockObject(tx, object);
  await tx`INSERT INTO auth.ended_resources (type, id) VALUES (${object.type}, ${object.id}) ON CONFLICT DO NOTHING`;
  const [settings] = await tx<{ lock_timeout: string }[]>`SELECT current_setting('lock_timeout') AS lock_timeout`;
  await busyOnLockConflict(async () => {
    // A change of one of the accounts can hold it and wait for the object, which this transaction holds.
    await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true)`;
    await tx`SELECT 1 FROM auth.service_accounts WHERE owned_by_type = ${object.type} AND owned_by_id = ${object.id} ORDER BY id FOR UPDATE`;
    // A Code still refers to its account. Core removes both together.
    await tx`UPDATE auth.service_accounts SET status = 'disabled'
      WHERE owned_by_type = ${object.type} AND owned_by_id = ${object.id} AND kind = 'code' AND status <> 'disabled'`;
    await tx`DELETE FROM auth.access USING auth.service_accounts account
      WHERE access.service_account_id = account.id AND account.owned_by_type = ${object.type} AND account.owned_by_id = ${object.id}`;
    await tx`DELETE FROM auth.service_accounts
      WHERE owned_by_type = ${object.type} AND owned_by_id = ${object.id} AND kind IS DISTINCT FROM 'code'`;
  });
  await tx`SELECT set_config('lock_timeout', ${settings!.lock_timeout}, true)`;
  // Code belongs only to types that a reference allows.
  if (!CloudResourceRefSchema.safeParse(object).success) return;
  // Core finds the Code of the object itself, so this report does not depend on what the application declares.
  const reportId = crypto.randomUUID();
  await tx`SELECT events.enqueue(${reportId}::uuid, ${connections().appId},
    'code_owner_deleted', ${capabilityValueDigest(object)}, ${JSON.stringify(object)}::text::jsonb)`;
  await tx`UPDATE events.outbox SET created_at = clock_timestamp() WHERE id = ${reportId}::uuid`;
};

/**
 * Reports in the transaction that restores an object of this application that it exists again, so it can get accounts and
 * Code again. The accounts that ended with it stay ended.
 */
export const resourceRestored = async (tx: TransactionSQL, ref: CloudResourceRef): Promise<void> => {
  const object = ownObject(ref);
  await lockObject(tx, object);
  await tx`DELETE FROM auth.ended_resources WHERE type = ${object.type} AND id = ${object.id}`;
};
