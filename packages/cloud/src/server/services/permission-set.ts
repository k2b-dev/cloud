import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQLQuery } from "bun";
import { type AccessSubject, getEffectivePermissions, hasPermission, type PermissionLevel } from "./access";

const resolved: unique symbol = Symbol("PermissionSet");

/** A resource-exact authorization snapshot. Resolve anew for each request, run or batch. */
export type PermissionSet<Key extends string> = {
  readonly [resolved]: Readonly<Record<Key, PermissionLevel>>;
} & (string extends Key ? never : object);

/** auth.access UUIDs, or a subquery selecting those UUIDs from a resource's junction table. */
type AccessIds = readonly string[] | SQLQuery;
/** An optional minimum verified by the entry; the credential ceiling still applies. */
type PermissionGrants = AccessIds | { grants?: AccessIds; atLeast: PermissionLevel };

type PermissionSetInput = {
  accessSubject: AccessSubject | null;
  /** The entry point translates credential scopes into a permission ceiling. */
  ceiling?: PermissionLevel;
};

/** Resolve all resource keys in one statement using the canonical principal rules. */
export function resolvePermissionSet<Grants extends Record<string, PermissionGrants>>(
  input: PermissionSetInput,
  grants: string extends keyof Grants ? never : Grants,
): Promise<PermissionSet<keyof Grants & string>>;
export async function resolvePermissionSet(input: PermissionSetInput, grants: Record<string, PermissionGrants>) {
  const entries = Object.entries<PermissionGrants>(grants);
  const permissions = await getEffectivePermissions({
    resources: entries.map(([, value]) => ({
      subject: input.accessSubject,
      ...("atLeast" in value ? { accessIds: value.grants ?? [], atLeast: value.atLeast } : { accessIds: value }),
    })),
  });
  const ceiling = input.ceiling ?? "admin";
  const levels = Object.fromEntries(
    entries.map(([key], index): readonly [string, PermissionLevel] => {
      const permission = permissions[index] ?? "none";
      return [key, hasPermission(permission, ceiling) ? ceiling : permission];
    }),
  );
  return Object.freeze({ [resolved]: Object.freeze(levels) });
}

/** Check a snapshot without SQL. Choose notFound at entries that conceal resource existence. */
export const requirePermission = <Key extends string>(
  permissions: PermissionSet<Key>,
  key: NoInfer<Key>,
  minimum: PermissionLevel,
  denied: ServiceError = err.forbidden(),
): Result<PermissionLevel> => {
  const level = permissions[resolved]?.[key] ?? "none";
  return hasPermission(level, minimum) ? ok(level) : fail(denied);
};
