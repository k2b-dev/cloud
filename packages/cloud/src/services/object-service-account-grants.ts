import { ok, type Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import type {
  ObjectServiceAccountLevel,
  ObjectServiceAccountsDeclaration,
  ServiceAccountObject,
} from "../contracts/object-service-accounts";
import type { RequestAuthority } from "../server/middleware/auth";

export type ObjectServiceAccountCaller = { authority: RequestAuthority; locale?: string; requestId?: string | null };

/** Not exported, so no other file can write an object that has it. */
const lockedAndManaged: unique symbol = Symbol("locked and managed");

/**
 * An object that is locked, and whose caller manages it. Only `lock()` below makes one, and `objectForTakeover()` where
 * nobody asks. `grants.write` and `grants.remove` of an application take nothing else: code that forgets the check does not
 * compile.
 */
export type ManagedServiceAccountObject = ServiceAccountObject & { readonly [lockedAndManaged]: true };

/**
 * Only for the takeover of the accounts from before. The application does it at its own start, so there is no caller who
 * could manage the object. The takeover has locked the object, and no key gets more there than its account had.
 */
export const objectForTakeover = (object: ServiceAccountObject): ManagedServiceAccountObject => ({ ...object, [lockedAndManaged]: true });

/**
 * An object that this transaction has locked for a caller who manages it. The functions that change a grant exist only
 * here, so nobody can call them without that check. Without grants of its own the type has nothing to change.
 */
export type ManagedObject = {
  setLevel: (serviceAccountId: string, level: ObjectServiceAccountLevel) => Promise<Result<unknown>>;
  removeLevel: (serviceAccountId: string) => Promise<Result<unknown>>;
};

/** One type of an application, from its declaration. Nothing of it comes from a request. */
export type ObjectServiceAccountType = {
  appId: string;
  localType: string;
  levels: ObjectServiceAccountsDeclaration["levels"];
  /** Whether the application keeps grants. Otherwise belonging to the object is the whole right of an account. */
  keepsGrants: boolean;
  /**
   * The level that each of these accounts has at the object itself. Without grants every account has the one level, so ask
   * only for accounts of the object then.
   */
  readLevels: (
    tx: TransactionSQL,
    object: ServiceAccountObject,
    serviceAccountIds: readonly string[],
  ) => Promise<ReadonlyMap<string, ObjectServiceAccountLevel>>;
  /**
   * Locks the object until the transaction ends. `null` stands for an object that does not exist, has ended or is hidden
   * from the caller, and `managed` is there exactly for a caller with `admin`.
   */
  lock: (
    tx: TransactionSQL,
    object: ServiceAccountObject,
    caller: ObjectServiceAccountCaller,
  ) => Promise<Result<{ managed: ManagedObject | null } | null>>;
};

export const objectServiceAccountType = (
  appId: string,
  localType: string,
  { levels, authorize, grants }: ObjectServiceAccountsDeclaration,
): ObjectServiceAccountType => ({
  appId,
  localType,
  levels,
  keepsGrants: grants !== undefined,
  readLevels: async (tx, object, serviceAccountIds) => {
    if (!grants) return new Map(serviceAccountIds.map((id) => [id, levels[0]]));
    const found = serviceAccountIds.length ? await grants.read(tx, object, serviceAccountIds) : [];
    return new Map(found.map((grant) => [grant.serviceAccountId, grant.level]));
  },
  lock: async (tx, object, { authority, locale }) => {
    const found = await authorize(tx, object, { authority, locale });
    if (!found.ok) return found.error.status === 404 ? ok(null) : found;
    // A uuid column also finds an id in capitals. An account with that spelling would not end with its object.
    if (!found.data || found.data.id !== object.id || found.data.level === "none") return ok(null);
    if (found.data.level !== "admin") return ok({ managed: null });
    const own: ManagedServiceAccountObject = { ...object, [lockedAndManaged]: true };
    return ok({
      managed: {
        setLevel: async (serviceAccountId, level) => (grants ? grants.write(tx, own, { serviceAccountId, level }) : ok()),
        removeLevel: async (serviceAccountId) => (grants ? grants.remove(tx, own, serviceAccountId) : ok()),
      },
    });
  },
});
