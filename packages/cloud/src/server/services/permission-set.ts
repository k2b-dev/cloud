import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";
import { type AccessDb, type AccessSubject, getEffectivePermissions, hasPermission, type PermissionLevel } from "./access";

const resolved: unique symbol = Symbol("PermissionSet");

/** A resource-exact authorization snapshot. Resolve anew for each request, run or batch. */
export type PermissionSet<Key extends string> = {
  readonly subject: Readonly<AccessSubject> | null;
  readonly levels: Readonly<Record<Key, PermissionLevel>>;
  readonly [resolved]: true;
};

/** auth.access UUIDs, or a subquery selecting those UUIDs from a resource's junction table. */
type PermissionGrants = readonly string[] | SQLQuery;

type PermissionSetInput = {
  accessSubject: AccessSubject | null;
  db?: AccessDb;
  /** The entry point translates credential scopes into a permission ceiling. */
  ceiling?: PermissionLevel;
};

/** Resolve all resource keys in one statement using the canonical principal rules. */
export function resolvePermissionSet<Grants extends Record<string, PermissionGrants>>(
  input: PermissionSetInput,
  grants: Grants,
): Promise<Result<PermissionSet<keyof Grants & string>>>;
export async function resolvePermissionSet(
  input: PermissionSetInput,
  grants: Record<string, PermissionGrants>,
): Promise<Result<PermissionSet<string>>> {
  const entries = Object.entries<PermissionGrants>(grants);
  const subject = input.accessSubject ? Object.freeze({ ...input.accessSubject }) : null;
  const permissions = await getEffectivePermissions(
    { resources: entries.map(([, accessIds]) => ({ accessIds, subject })) },
    input.db ?? sql,
  );
  const ceiling = input.ceiling ?? "admin";
  const levels = Object.fromEntries(
    entries.map(([key], index): readonly [string, PermissionLevel] => {
      const permission = permissions[index] ?? "none";
      return [key, hasPermission(permission, ceiling) ? ceiling : permission];
    }),
  );
  const snapshot: PermissionSet<string> = Object.freeze({ subject, levels: Object.freeze(levels), [resolved]: true });
  return ok(snapshot);
}

/** Check a snapshot without SQL. Choose notFound at entries that conceal resource existence. */
export const requirePermission = <Key extends string>(
  permissions: PermissionSet<Key>,
  key: NoInfer<Key>,
  minimum: PermissionLevel,
  denied: ServiceError = err.forbidden(),
): Result<void> => (hasPermission(permissions.levels[key] ?? "none", minimum) ? ok() : fail(denied));
