import { sql } from "@k2b/cloud";
import {
  createAccess,
  deleteAccess,
  hasPermission,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  userFromActor,
} from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, basePermission, basePrincipalCondition, boundToOneBase, listBaseAccess, scopeCap } from "./access";
import { PlatformHost } from "./platform-store";

export type V2Base = {
  id: string;
  name: string;
  permission: Exclude<PermissionLevel, "none">;
  createdAt: string;
  updatedAt: string;
  tables: { name: string; label: string }[];
};
export type V2BaseListItem = Pick<V2Base, "id" | "name" | "updatedAt">;

/** Default page and the platform's pagination cap. */
const PAGE = 100;
const PAGE_MAX = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const host = new PlatformHost(async () => Number(await app.settings.get("grids.v2_base_bytes")));
const clock = () => new Date().toISOString();

const cleanName = (name: string): Result<string> => {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 200 ? ok(trimmed) : fail(err.badInput("A base name has 1 to 200 characters."));
};

/** Who manages a new base: the person, or the machine account acting on its own. A resource-bound key creates none. */
const creatorPrincipal = (caller: BaseCaller): Principal | null =>
  caller.accessSubject.type === "user"
    ? { type: "user", userId: caller.accessSubject.userId }
    : caller.accessSubject.type === "service_account" && !boundToOneBase(caller.actor)
      ? { type: "service_account", serviceAccountId: caller.accessSubject.serviceAccountId }
      : null;

/** Bases the caller may read, oldest first, one page after the given base id. */
export const listBases = async (caller: BaseCaller, opts: { limit?: number; after?: string } = {}): Promise<Result<V2BaseListItem[]>> => {
  if (boundToOneBase(caller.actor)) return fail(err.forbidden("A resource-bound key names its one base directly."));
  if (opts.after !== undefined && !UUID.test(opts.after)) return fail(err.badInput("after is not a base id"));
  const limit = Math.min(Math.max(1, Math.trunc(Number.isFinite(opts.limit) ? opts.limit! : PAGE)), PAGE_MAX);
  // A service account without a read scope reads nothing; scopes never grant.
  if (scopeCap(caller.actor) === "none") return ok([]);
  const after = opts.after
    ? sql`AND (b.created_at, b.id) > (SELECT created_at, id FROM grids.v2_bases WHERE id = ${opts.after}::uuid)`
    : sql``;
  const rows = await sql<{ id: string; name: string; updated_at: Date }[]>`
    SELECT b.id, b.name, b.updated_at, b.created_at
    FROM grids.v2_bases b
    WHERE EXISTS (
      SELECT 1 FROM grids.v2_base_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = b.id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read', 'write', 'admin')
    ) ${after}
    ORDER BY b.created_at, b.id
    LIMIT ${limit}
  `;
  return ok(rows.map((row) => ({ id: row.id, name: row.name, updatedAt: row.updated_at.toISOString() })));
};

/** One base with the caller's permission and its tables; Read is required. */
export const getBase = async (id: string, caller: BaseCaller): Promise<Result<V2Base>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const [row] = await sql<{ id: string; name: string; created_at: Date; updated_at: Date }[]>`
    SELECT id, name, created_at, updated_at FROM grids.v2_bases WHERE id = ${id}::uuid`;
  // Without read the base does not exist for the caller.
  const permission = row ? await basePermission(id, caller) : "none";
  if (!row || permission === "none") return fail(err.notFound("Base"));
  let tables: V2Base["tables"];
  try {
    const base = await GridsBase.open(await host.open(id), clock);
    tables = base.schema.tables.map((table) => ({ name: table.name, label: table.label }));
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("The base cannot be read right now."));
    throw error;
  }
  return ok({
    id: row.id,
    name: row.name,
    permission,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    tables,
  });
};

/**
 * A new, empty base. The directory row and the creator's Manage grant commit first; then the namespace is created
 * and bootstrapped. If that fails, the row and its grant go again, so no base exists without its namespace.
 */
export const createBase = async (input: { name: string }, caller: BaseCaller): Promise<Result<V2Base>> => {
  const name = cleanName(input.name);
  if (!name.ok) return name;
  const principal = creatorPrincipal(caller);
  if (!principal) return fail(err.forbidden("This credential cannot create bases."));
  // Creating writes a namespace and a lasting grant: a key whose scopes allow only reading creates nothing.
  if (!hasPermission(scopeCap(caller.actor), "write")) return fail(err.forbidden("Creating a base needs a credential that may write."));
  const created = await sql.begin(async (tx): Promise<Result<{ id: string }>> => {
    // The creator gets a lasting grant: their standing is locked and checked first, as for every other grant.
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx)))
      return fail(err.forbidden("This account cannot create bases."));
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO grids.v2_bases (name, created_by) VALUES (${name.data}, ${userFromActor(caller.actor)?.id ?? null}) RETURNING id`;
    const grant = await createAccess({ principal, permission: "admin" }, tx);
    if (!grant.ok) return grant;
    await tx`INSERT INTO grids.v2_base_access (base_id, access_id) VALUES (${row!.id}::uuid, ${grant.data.id}::uuid)`;
    await audit.record(
      {
        action: "grids.v2_base.create",
        outcome: "allowed",
        actor: { userId: userFromActor(caller.actor)?.id },
        target: { type: "grids_v2_base", id: row!.id },
      },
      tx,
    );
    return ok({ id: row!.id });
  });
  if (!created.ok) return created;
  try {
    await GridsBase.create(host, created.data.id, { version: 1, tables: [] }, clock);
  } catch (error) {
    await removeDirectoryEntry(created.data.id);
    await host.remove(created.data.id).catch(() => undefined);
    if (error instanceof GridsDbError) return fail(err.unavailable("The base could not be created. Try again."));
    throw error;
  }
  return getBase(created.data.id, caller);
};

/** Rename a base; Manage is required. */
export const renameBase = async (id: string, input: { name: string }, caller: BaseCaller): Promise<Result<V2Base>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const name = cleanName(input.name);
  if (!name.ok) return name;
  const changed = await sql.begin(async (tx): Promise<Result<void>> => {
    const [row] = await tx`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE`;
    const permission = row ? await basePermission(id, caller, tx) : "none";
    if (!row || permission === "none") return fail(err.notFound("Base"));
    if (!hasPermission(permission, "admin")) return fail(err.forbidden("Renaming a base needs Manage."));
    await tx`UPDATE grids.v2_bases SET name = ${name.data}, updated_at = now() WHERE id = ${id}::uuid`;
    return ok();
  });
  return changed.ok ? getBase(id, caller) : changed;
};

/** Delete a base and everything in it; Manage is required. The namespace goes first, then the directory row. */
export const deleteBase = async (id: string, caller: BaseCaller): Promise<Result<void>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const permission = await basePermission(id, caller);
  const [row] = await sql`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid`;
  if (!row || permission === "none") return fail(err.notFound("Base"));
  if (!hasPermission(permission, "admin")) return fail(err.forbidden("Deleting a base needs Manage."));
  try {
    await host.remove(id);
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("The base could not be deleted. Try again."));
    throw error;
  }
  await removeDirectoryEntry(id, caller);
  return ok();
};

/** The directory row with its grants; a rerun after a partial failure finds nothing left to do. */
const removeDirectoryEntry = (id: string, caller?: BaseCaller) =>
  sql.begin(async (tx) => {
    for (const entry of await listBaseAccess(id, tx)) await deleteAccess({ id: entry.id }, tx);
    await tx`DELETE FROM grids.v2_bases WHERE id = ${id}::uuid`;
    if (caller)
      await audit.record(
        {
          action: "grids.v2_base.delete",
          outcome: "allowed",
          actor: { userId: userFromActor(caller.actor)?.id },
          target: { type: "grids_v2_base", id },
        },
        tx,
      );
  });
