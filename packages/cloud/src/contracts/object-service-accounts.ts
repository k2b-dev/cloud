import type { Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import type { RequestAuthority } from "../server/middleware/auth";
import type { ManagedServiceAccountObject } from "../services/object-service-account-grants";
import type { CloudResourceRef } from "./resource-reference";

export const OBJECT_SERVICE_ACCOUNT_LEVELS = ["read", "write", "admin"] as const;
export type ObjectServiceAccountLevel = (typeof OBJECT_SERVICE_ACCOUNT_LEVELS)[number];

/**
 * The ID of an object as one part of the path of its account routes. The application chooses its IDs, so one can hold
 * `/`, `?`, `#` or `%`, and `hono/client` writes a parameter into the address as it is. An address drops `.` and `..`
 * also when they are encoded, so a request for such an object would reach another route.
 */
export const objectIdInPath = (objectId: string): string => {
  if (objectId === "." || objectId === "..") throw new Error(`An object with the ID "${objectId}" cannot have service accounts.`);
  return encodeURIComponent(objectId);
};

/** One object as its service accounts name it. `ref` is what `createAccess()` and `updateAccess()` ask for as `object`. */
export type ServiceAccountObject = { id: string; ref: CloudResourceRef };

/** What `authorize` finds. An account carries the id of its object, so another spelling of it counts as no object. */
export type ObjectServiceAccountAuthority = { id: string; level: "none" | ObjectServiceAccountLevel };

/**
 * Grants in the application's own table. Every function runs in the transaction in which `authorize` locked the object.
 * `write` and `remove` check nothing themselves. They take an object that Cloud hands out only after `authorize` has
 * answered `admin`, so nobody can call them without that check.
 */
export type ObjectServiceAccountGrants = {
  /** The level that each of these accounts has at the object itself. Leave out an account without a grant. */
  read: (
    tx: TransactionSQL,
    object: ServiceAccountObject,
    serviceAccountIds: readonly string[],
  ) => Promise<readonly { serviceAccountId: string; level: ObjectServiceAccountLevel }[]>;
  /** Gives the account this level at the object, whether or not it has a grant there already. */
  write: (
    tx: TransactionSQL,
    object: ManagedServiceAccountObject,
    grant: { serviceAccountId: string; level: ObjectServiceAccountLevel },
  ) => Promise<Result<unknown>>;
  /** Removes the grant of the account at the object. Without a grant it does nothing. */
  remove: (tx: TransactionSQL, object: ManagedServiceAccountObject, serviceAccountId: string) => Promise<Result<unknown>>;
};

/**
 * What an application declares at a resource type so that people can give an object service accounts. It stays on the
 * server: the manifest carries only that the type offers service accounts, and with which levels.
 */
export type ObjectServiceAccountsDeclaration = {
  /** The levels that people can choose. Without `grants` exactly one: what belonging to the object allows. */
  levels: readonly [ObjectServiceAccountLevel, ...ObjectServiceAccountLevel[]];
  /**
   * Locks the object until the transaction ends and answers the level that this caller has at it now, read with `tx`, and
   * the id of the object as the table stores it. `null` stands for an object that does not exist or has ended. Only `admin`
   * may go on, so apply here what else has to hold, such as an active parent. Read the level first and return it if it is
   * `none`: a failed result is answered as it is, so it would tell a stranger that the object exists. The id in `object`
   * comes from the request and can be any text. Call no other application and no network, because Cloud holds
   * locks meanwhile.
   */
  authorize: (
    tx: TransactionSQL,
    object: ServiceAccountObject,
    caller: { authority: RequestAuthority; locale?: string },
  ) => Promise<Result<ObjectServiceAccountAuthority | null>>;
  /** Without them, belonging to the object is the whole right of an account. */
  grants?: ObjectServiceAccountGrants;
};
