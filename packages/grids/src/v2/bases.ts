import { sql } from "@k2b/cloud";
import { CAPABILITY_RESOURCE_COLORS } from "@k2b/cloud/contracts";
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
import { icons } from "@k2b/cloud/shared";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import type { Table } from "../engine/model";
import { recordRestore, retire, schemaVersions, unretire } from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, basePermission, basePrincipalCondition, boundToOneBase, listBaseAccess, scopeCap } from "./access";
import { actorIdOf, people, type V2Person } from "./people";
import { objectOf, PlatformHost } from "./platform-store";

export type V2Base = {
  id: string;
  name: string;
  /** A Tabler icon name and a colour of the card palette; new bases start with `database` in blue. */
  icon: string;
  color: BaseColor;
  permission: Exclude<PermissionLevel, "none">;
  /** The base's schema version; every change to tables, fields or groups names it. */
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
  tables: V2TableSummary[];
  /** Groups of tables in the base's navigation, in order; tables in none stand alone. */
  groups: { name: string; tables: string[] }[];
  /** The latest writes in the base, newest first. */
  activity: V2Activity[];
};

/** A table on the base home: how many records, how many new since `since`, when one last changed. */
export type V2TableSummary = {
  name: string;
  label: string;
  records: number;
  /** Records created at or after the `since` the caller asked about; absent without one. */
  createdSince?: number;
  changedAt: string | null;
  changedBy: V2Person | null;
};

/** One write in a base: who, what, which table and record, when. */
export type V2Activity = {
  at: string;
  by: V2Person;
  table: string;
  record: number;
  op: "insert" | "update" | "delete";
  /** The record's title as the write left it; absent after a delete or when the title is empty. */
  title?: string;
};

/** A record's title: its table's first text or running-number field, until a table names its own (slice 8). */
const titleField = (t: Table) => t.fields.find((f) => f.type === "text" || f.type === "sequence")?.name;
const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** Entries of the base's activity on its home; the full history is the record's Verlauf (slice 7). */
const ACTIVITY = 5;
export type V2BaseListItem = Pick<V2Base, "id" | "name" | "icon" | "color" | "updatedAt">;

/** The colours a base may have: the palette of `@k2b/ui` cards. */
export const BASE_COLORS = CAPABILITY_RESOURCE_COLORS;
export type BaseColor = (typeof BASE_COLORS)[number];
/**
 * The icons a base may have: Cloud's icon catalogue (`@k2b/cloud/shared`), by Tabler name. Only these are
 * stored, so a base's icon always draws and never stands as an empty box (#4560).
 */
const BASE_ICONS: ReadonlySet<string> = new Set(icons.ICON_OPTIONS.map((option) => option.id.replace(/^ti ti-/, "")));
export const isBaseIcon = (name: string) => BASE_ICONS.has(name);

/** Default page and the platform's pagination cap. */
const PAGE = 100;
const PAGE_MAX = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const host = new PlatformHost(async () => Number(await app.settings.get("grids.v2_base_bytes")));
const clock = () => new Date().toISOString();

/** The generation of each base as this process last read it; a retired generation sends the reader back to look. */
const generations = new Map<string, number>();
const GENERATIONS_KEPT = 1024;
const remember = (id: string, generation: number) => {
  generations.delete(id);
  generations.set(id, generation);
  if (generations.size > GENERATIONS_KEPT) generations.delete(generations.keys().next().value!);
};
const generationOf = async (id: string, fresh: boolean): Promise<number> => {
  const known = fresh ? undefined : generations.get(id);
  if (known !== undefined) return known;
  const [row] = await sql<{ generation: number }[]>`SELECT generation FROM grids.v2_bases WHERE id = ${id}::uuid`;
  if (!row) throw new GridsDbError("no such base", "not_found");
  remember(id, row.generation);
  return row.generation;
};

/**
 * The base's current generation as an engine. A retired generation means the directory moved on (another process
 * restored the base), or a restore stopped before its switch: then whoever gets the base's lock finds the directory
 * still naming it and lets it take writes again. While a restore holds the base, the answer is "restoring".
 */
async function engineOf(id: string, generation?: number): Promise<GridsBase> {
  const known = generation ?? (await generationOf(id, false));
  try {
    return await GridsBase.open(await host.open(objectOf(id, known)), clock);
  } catch (error) {
    if (!(error instanceof GridsDbError) || error.code !== "moved") throw error;
  }
  const current = await generationOf(id, true);
  if (current === known) {
    const free = await sql.begin(async (tx) => {
      const [row] = await tx<{ generation: number }[]>`
        SELECT generation FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
      if (row?.generation === known) await unretire(await host.open(objectOf(id, known)));
      return row !== undefined;
    });
    if (!free) throw new GridsDbError("the base is being restored", "restoring");
  }
  return GridsBase.open(await host.open(objectOf(id, await generationOf(id, true))), clock);
}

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
  const rows = await sql<{ id: string; name: string; icon: string; color: BaseColor; updated_at: Date }[]>`
    SELECT b.id, b.name, b.icon, b.color, b.updated_at, b.created_at
    FROM grids.v2_bases b
    WHERE EXISTS (
      SELECT 1 FROM grids.v2_base_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = b.id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read', 'write', 'admin')
    ) ${after}
    ORDER BY b.created_at, b.id
    LIMIT ${limit}
  `;
  return ok(rows.map((row) => ({ id: row.id, name: row.name, icon: row.icon, color: row.color, updatedAt: row.updated_at.toISOString() })));
};

/** One base with the caller's permission and its tables; Read is required. */
export const getBase = async (id: string, caller: BaseCaller, opts: { since?: string } = {}): Promise<Result<V2Base>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const [row] = await sql<
    { id: string; name: string; icon: string; color: BaseColor; created_at: Date; updated_at: Date; generation: number }[]
  >`SELECT id, name, icon, color, created_at, updated_at, generation FROM grids.v2_bases WHERE id = ${id}::uuid`;
  // Without read the base does not exist for the caller.
  const permission = row ? await basePermission(id, caller) : "none";
  if (!row || permission === "none") return fail(err.notFound("Base"));
  let home: Pick<V2Base, "schemaVersion" | "tables" | "groups" | "activity">;
  try {
    remember(id, row.generation);
    home = await baseHome(await engineOf(id, row.generation), opts.since);
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("The base cannot be read right now."));
    throw error;
  }
  return ok({
    id: row.id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    permission,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...home,
  });
};

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * What the base home shows, in two reads of the base and one of Cloud's directory, however many tables there are:
 * per table its records, those since `since` and the latest change (an index lookup); the last writes from the audit
 * (by its key); then the names of everyone named.
 */
async function baseHome(base: GridsBase, since?: string): Promise<Pick<V2Base, "schemaVersion" | "tables" | "groups" | "activity">> {
  const tables = base.schema.tables;
  const created = (t: string) => (since === undefined ? "NULL" : `(SELECT count(*) FROM ${q(t)} WHERE created_at >= ?)`);
  const latest = (t: string, column: string) => `(SELECT ${column} FROM ${q(t)} ORDER BY updated_at DESC, id DESC LIMIT 1)`;
  const rows = tables.length
    ? await base.store.query(
        tables
          .map(
            (t, i) =>
              `SELECT ${i} AS i, (SELECT count(*) FROM ${q(t.name)}) AS records, ${created(t.name)} AS created, ${latest(t.name, "updated_at")} AS changed, ${latest(t.name, "updated_by")} AS changed_by`,
          )
          .join(" UNION ALL "),
        // Stamps are UTC ISO strings (clock), so the bound is one too; an offset in `since` would compare wrongly as text.
        since === undefined ? [] : tables.map(() => new Date(since).toISOString()),
      )
    : [];
  // The title comes from the row image the audit keeps, so a write names its record without another read.
  const titled = tables.flatMap((t) => {
    const field = titleField(t);
    return field ? [`WHEN ${lit(t.name)} THEN json_extract(after, ${lit(`$."${field}"`)})`] : [];
  });
  const title = titled.length ? `CASE table_name ${titled.join(" ")} END` : "NULL";
  const writes = await base.store.query(
    `SELECT at, actor, table_name, row_id, op, ${title} AS title FROM grids_audit ORDER BY id DESC LIMIT ?`,
    [ACTIVITY],
  );
  const byIndex = new Map(rows.map((row) => [Number(row.i), row]));
  const named = await people([
    ...rows.flatMap((row) => (typeof row.changed_by === "string" ? [row.changed_by] : [])),
    ...writes.map((w) => String(w.actor)),
  ]);
  return {
    tables: tables.map((t, i) => {
      const row = byIndex.get(i);
      const by = typeof row?.changed_by === "string" ? row.changed_by : null;
      return {
        name: t.name,
        label: t.label,
        records: Number(row?.records ?? 0),
        ...(since === undefined ? {} : { createdSince: Number(row?.created ?? 0) }),
        changedAt: (row?.changed as string | null | undefined) ?? null,
        changedBy: by ? named.get(by)! : null,
      };
    }),
    schemaVersion: base.schema.version,
    groups: base.schema.groups ?? [],
    activity: writes.map((w) => ({
      at: String(w.at),
      by: named.get(String(w.actor))!,
      table: String(w.table_name),
      record: Number(w.row_id),
      ...(typeof w.title === "string" && w.title.trim() ? { title: w.title } : {}),
      op: w.op as V2Activity["op"],
    })),
  };
}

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
/** Change a base's name, icon or colour; Manage is required, and the change is audited. */
export const updateBase = async (
  id: string,
  input: { name?: string; icon?: string; color?: BaseColor },
  caller: BaseCaller,
): Promise<Result<V2Base>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const name = input.name === undefined ? undefined : cleanName(input.name);
  if (name && !name.ok) return name;
  if (input.icon !== undefined && !isBaseIcon(input.icon)) return fail(err.badInput("An icon comes from Cloud's icon catalogue."));
  if (input.color !== undefined && !BASE_COLORS.includes(input.color)) return fail(err.badInput("Unknown colour."));
  const changed = await sql.begin(async (tx): Promise<Result<void>> => {
    const [row] = await tx`SELECT id FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE`;
    const permission = row ? await basePermission(id, caller, tx) : "none";
    if (!row || permission === "none") return fail(err.notFound("Base"));
    if (!hasPermission(permission, "admin")) return fail(err.forbidden("Changing a base needs Manage."));
    await tx`UPDATE grids.v2_bases SET
      name = coalesce(${name?.data ?? null}, name),
      icon = coalesce(${input.icon ?? null}, icon),
      color = coalesce(${input.color ?? null}, color),
      updated_at = now()
      WHERE id = ${id}::uuid`;
    await audit.record(
      {
        action: "grids.v2_base.update",
        outcome: "allowed",
        actor: { userId: userFromActor(caller.actor)?.id },
        target: { type: "grids_v2_base", id },
        metadata: { name: name?.data, icon: input.icon, color: input.color },
      },
      tx,
    );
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
  generations.delete(id);
  return ok();
};

/**
 * A base's engine for a caller who holds at least `need`. Without Read the base does not exist for the caller;
 * with Read but less than `need`, the answer is forbidden.
 */
export const openBase = async (id: string, caller: BaseCaller, need: PermissionLevel): Promise<Result<GridsBase>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  // One statement: a base that does not exist has no grants, so it reads as not found like one the caller may not see.
  const permission = await basePermission(id, caller);
  if (permission === "none") return fail(err.notFound("Base"));
  if (!hasPermission(permission, need)) return fail(err.forbidden(need === "admin" ? "This needs Manage." : "This needs Write."));
  return openEngine(id);
};

/** How long a cleanup may hold its base: it runs at the end of a change's request, which waits for it. */
const CLEANUP_MS = 5_000;

/**
 * After a change of a base, the copies it no longer needs go, best effort: a cleanup that fails never turns a
 * committed change into an error, and what it leaves the next change takes. It holds the base's lock, as a change
 * does, from reading which backup to keep until the last removal: a change that commits a newer backup in between
 * would otherwise lose it. A base someone else holds is left alone, and a cleanup ends after `CLEANUP_MS`, so it never
 * keeps a change, grant or rename waiting for long. `paused` lets a test hold a cleanup after it read what to keep.
 */
export const cleanBaseBackups = (id: string, paused?: () => Promise<void>) =>
  sql
    .begin(async (tx) => {
      const [row] = await tx<{ generation: number }[]>`
        SELECT generation FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE SKIP LOCKED`;
      if (row) await host.cleanBackups(id, row.generation, { signal: AbortSignal.timeout(CLEANUP_MS), paused });
    })
    .catch(() => undefined);

/** A base's engine, for a caller already checked (a change checks under its own locks). */
export const openEngine = async (id: string): Promise<Result<GridsBase>> => {
  try {
    return ok(await engineOf(id));
  } catch (error) {
    if (error instanceof GridsDbError && error.code === "restoring")
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    if (error instanceof GridsDbError) return fail(err.unavailable("The base cannot be read right now."));
    throw error;
  }
};

/** Points of a restore a test can stop at: after the next generation exists, and after the current one is fenced. */
export type RestoreProbes = { built?: () => Promise<void>; fenced?: () => Promise<void> };

/**
 * Bring back the backup from before version `before`, the base's newest destructive change; Manage is required.
 * `version` is the schema version the caller saw. As for every change, the caller's standing is locked first, then
 * the base, and Manage is checked under both: schema changes, cleanups and other restores wait.
 *
 * The restore builds the base's next generation from the backup and records itself there, while the current one stays
 * as it is. Then it retires the current generation (from now on it refuses every write, `BASE_RESTORING`) and, in
 * the same transaction as the audit entry, switches the directory to the next one. Before that commit nothing has
 * happened for anyone; after it, the generation it replaced is the backup of the restore's version, holding every
 * write it ever acknowledged.
 */
export const restoreBackup = async (
  id: string,
  input: { version: number; before: number },
  caller: BaseCaller,
  probes: RestoreProbes = {},
): Promise<Result<{ schemaVersion: number }>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  /** This restore's mark on the generation it retires. */
  const token = crypto.randomUUID();
  let from: number | undefined;
  try {
    const restored = await sql.begin(async (tx): Promise<Result<{ schemaVersion: number }>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [row] = await tx<{ generation: number }[]>`SELECT generation FROM grids.v2_bases WHERE id = ${id}::uuid FOR UPDATE`;
      const permission = row ? await basePermission(id, caller, tx) : "none";
      if (!row || permission === "none") return fail(err.notFound("Base"));
      if (!hasPermission(permission, "admin")) return fail(err.forbidden("This needs Manage."));
      const generation = row.generation;
      const current = await host.open(objectOf(id, generation));
      // A restore that stopped before its switch left its mark; holding the lock, this one lets the base go again.
      await unretire(current);
      const base = await GridsBase.open(current, clock);
      if (base.schema.version !== input.version) return fail(err.conflict("The base changed in the meantime. Reload and try again."));
      const newest = (await schemaVersions(base, 200)).find((v) => v.backup);
      if (newest?.version !== input.before) return fail(err.conflict("There is no backup from before this version."));
      const version = input.version + 1;
      from = generation;
      const next = await host.open(await host.nextGeneration(id, generation));
      await probes.built?.();
      await recordRestore(
        next,
        { id: actorIdOf(caller.accessSubject) },
        { version, before: input.before, backup: objectOf(id, generation) },
      );
      if (!(await retire(current, token))) return fail(err.conflict("Another restore of this base is running."));
      await probes.fenced?.();
      const switched = await tx`
        UPDATE grids.v2_bases SET generation = ${generation + 1} WHERE id = ${id}::uuid AND generation = ${generation} RETURNING id`;
      if (switched.length !== 1) throw new GridsDbError("the base moved to another generation meanwhile", "changed");
      await audit.record(
        {
          action: "grids.v2_base.restore",
          outcome: "allowed",
          actor: { userId: userFromActor(caller.actor)?.id },
          target: { type: "grids_v2_base", id },
          metadata: { before: input.before, version },
        },
        tx,
      );
      return ok({ schemaVersion: version });
    });
    if (restored.ok && from !== undefined) remember(id, from + 1);
    else if (from !== undefined) await letGo(id, from, token);
    return restored;
  } catch (error) {
    if (from !== undefined) await letGo(id, from, token);
    if (error instanceof GridsDbError) return fail(err.unavailable("The backup could not be brought back. Try again."));
    throw error;
  } finally {
    // The next generation a stopped restore built, and the backup a finished one replaced, go best effort.
    if (from !== undefined) await cleanBaseBackups(id);
  }
};

/** After a restore that did not switch, its generation takes writes again; never once the directory moved on. */
const letGo = async (id: string, generation: number, token: string) => {
  try {
    if ((await generationOf(id, true)) === generation) await unretire(await host.open(objectOf(id, generation)), token);
  } catch {
    // A mark that stays is let go by the next reader that gets the base's lock.
  }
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
