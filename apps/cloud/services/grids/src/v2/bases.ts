import { busyOnLockConflict, codeOwnerTitleChanged, resourceEnded, sql } from "@k2b/cloud";
import { CAPABILITY_RESOURCE_COLORS } from "@k2b/cloud/contracts";
import {
  AccessMutationBusyError,
  canBecomeFirstManager,
  createAccess,
  deleteAccess,
  hasPermission,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  requestCaller,
} from "@k2b/cloud/server";
import { audit, backgroundWork, logger } from "@k2b/cloud/services";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { get as settingsGet } from "@k2b/cloud/services/settings";
import { icons, normalizeTimeZone } from "@k2b/cloud/shared";
import { err, fail, i18n, ok, type Result } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import { app } from "../config";
import { GridsBase } from "../engine/base";
import type { Table } from "../engine/model";
import { titleSql } from "../engine/page";
import { continueAuditAfter, RESTORE_HEAD_SQL, recordRestore, retire, schemaVersions, unretire } from "../engine/schema-change";
import { type BaseStore, GridsDbError } from "../engine/store";
import type { DeletionStamp } from "../engine/trash";
import { displayOf } from "../frontend/v2/views/view-model";
import {
  type BaseCaller,
  baseGrantLevel,
  basePrincipalCondition,
  baseTransaction,
  includingTrash,
  listBaseAccess,
  reachesTrash,
  requireBase,
  scopeCap,
} from "./access";
import {
  acknowledgeChanges,
  type ChangeBatch,
  drainChanges,
  preDrainChanges,
  publishBaseTrash,
  publishRestore,
  wakeChanges,
} from "./change-delivery";
import { checkDestructionRestore, DestructionStateUnavailable } from "./destruction-state";
import { gridsLive, gridsLiveKey } from "./live";
import { actorIdOf, people, personIdOf, type V2Person } from "./people";
import { attemptObject, BASE_OBJECTS_MAX, baseUsage, GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { baseTemplate, installTemplate, type TemplateId } from "./templates";
import { IMPORT_GC_GRACE_MS } from "./transfer-contracts";
import { checkPurge, type TrashPage, type TrashPageInput, trashCursor, trashPage } from "./trash-contracts";

/** The one refusal of base creation that names its cause for the person. */
const creationMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      ftsProtectionUnavailable:
        "The base could not be created because the database server does not confirm FTS storage protection. Ask an administrator to check that RSQL 1.3.0 or later is running.",
    },
    de: {
      ftsProtectionUnavailable:
        "Die Base konnte nicht erstellt werden, weil der Datenbankserver den FTS-Speicherschutz nicht bestätigt. Bitte einen Administrator prüfen lassen, ob RSQL 1.3.0 oder neuer läuft.",
    },
  },
});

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
  /** The table's identity, as its retention policy and holds name it; a table made again under its name gets a new one. */
  id?: string;
  name: string;
  label: string;
  records: number;
  /** Records created at or after the `since` the caller asked about; absent without one. */
  createdSince?: number;
  /** What one record is called, such as "Rechnung"; absent when the table names none. */
  recordName?: string;
  /** In a table that finalises: its records not finalised yet and when the oldest of them was made; absent when none. */
  unfinalised?: { records: number; since: string };
  /** How the table opens when its first view shows tiles or a calendar; absent for a table, as it opens most often. */
  view?: "tiles" | "calendar";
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

const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * How a table opens, as its page decides (frontend/v2/views/page.tsx): the kind of its first view; a calendar without
 * a begin in the table's display opens as a table.
 */
const openingView = (t: Table, kind: unknown, display: unknown): Pick<V2TableSummary, "view"> => {
  if (kind === "tiles") return { view: "tiles" };
  if (kind !== "calendar") return {};
  const stored = typeof display === "string" ? (JSON.parse(display) as unknown) : null;
  return displayOf(t, stored).calendar.start ? { view: "calendar" } : {};
};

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

const host = new PlatformHost(
  async () => Number(await app.settings.get("grids.base_bytes")),
  undefined,
  async () => Number(await app.settings.get("grids.retained_bytes")),
);
/** One deadline spans every object page and all later table reads in the guard's inventory. */
const contentsWithin =
  (id: string, createdAt: string, signal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs)) =>
  (page?: TrashPageInput) =>
    host.contents(id, createdAt, page, signal);

const fileSweepQuery = async <T>(query: PromiseLike<T> & { cancel(): unknown }, signal?: AbortSignal): Promise<T> => {
  signal?.throwIfAborted();
  const cancel = () => void Promise.resolve(query.cancel()).catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await query;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
};

/** Rotate one place per hourly slot, without keeping a second, persistent cursor across deployments. */
export const fileSweepStart = async (slot: Date, signal?: AbortSignal) => {
  const [row] = await fileSweepQuery(
    sql<{ id: string }[]>`
    SELECT id::text FROM grids.bases ORDER BY id
    OFFSET (${Math.floor(slot.getTime() / 3_600_000)}::bigint % (SELECT greatest(count(*), 1) FROM grids.bases)) LIMIT 1`,
    signal,
  );
  return row?.id;
};

/** Current objects in a bounded keyset range; `through` ends the wraparound at the starting anchor. */
export const fileSweepBasePage = (after?: string, signal?: AbortSignal, through?: string) =>
  fileSweepQuery(
    sql<{ id: string; object: string; migrate?: boolean }[]>`
    SELECT id::text, coalesce(object, id::text) AS object, NOT attachments_external AS migrate FROM grids.bases
    WHERE id > ${after ?? "00000000-0000-0000-0000-000000000000"}::uuid
      ${through ? sql`AND id <= ${through}::uuid` : sql``}
    ORDER BY id LIMIT ${PAGE}`,
    signal,
  );

/**
 * The directory's current generation, for a caller already checked or internal delivery.
 * A supplied transaction locks the directory row so delivery finishes before a restore can fence and switch.
 */
export const baseStore = async (id: string, tx?: SQL) => {
  const [row] = await (tx ?? sql)<{ generation: number; object: string | null }[]>`
    SELECT generation, object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL ${tx ? sql`FOR UPDATE` : sql``}`;
  if (!row) {
    if (tx) return null;
    throw new GridsDbError("no such base", "not_found");
  }
  return host.open(row.object ?? id);
};
const log = logger("grids:v2-restore");
const cleanupLog = logger("grids:v2-backup-cleanup");
const creationLog = logger("grids:v2-create");
const clock = () => new Date().toISOString();

/**
 * Where a base lives: its generation (0 at first, one more after each restore) and its rsql object (the base id at
 * first, then the one its restore built). The directory row holds both; this process keeps what it last read.
 */
type Placement = { generation: number; object: string };
const placements = new Map<string, Placement>();
const PLACEMENTS_KEPT = 1024;
const remember = (id: string, placement: Placement) => {
  placements.delete(id);
  placements.set(id, placement);
  if (placements.size > PLACEMENTS_KEPT) placements.delete(placements.keys().next().value!);
};
const placementOf = async (id: string, fresh: boolean): Promise<Placement> => {
  const known = fresh ? undefined : placements.get(id);
  if (known) return known;
  const [row] = await sql<{ generation: number; object: string | null }[]>`
    SELECT generation, object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL`;
  if (!row) throw new GridsDbError("no such base", "not_found");
  const placement = { generation: row.generation, object: row.object ?? id };
  remember(id, placement);
  return placement;
};

/**
 * The base's current generation as an engine. When the object this process knew does not open (retired, gone, or
 * unreachable), it reads the directory again once: a base that moved on is followed. A generation the directory still
 * names but that is retired is a restore that stopped before its switch; whoever gets the base's lock lets it take
 * writes again. While a restore holds the base, the answer is "restoring".
 */
async function engineOf(id: string, given?: Placement): Promise<GridsBase> {
  const known = given ?? (await placementOf(id, false));
  try {
    return await GridsBase.open(await host.open(known.object), clock);
  } catch (error) {
    if (!(error instanceof GridsDbError)) throw error;
    const current = await placementOf(id, true);
    if (current.object !== known.object) return GridsBase.open(await host.open(current.object), clock);
    if (error.code !== "moved" && error.code !== "trashed") throw error;
  }
  const free = await sql.begin(async (tx) => {
    const [row] = await tx<
      { object: string | null }[]
    >`SELECT object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE SKIP LOCKED`;
    if (row && (row.object ?? id) === known.object) {
      const store = await host.open(known.object);
      await unretire(store);
      await store.transaction([{ sql: "DELETE FROM grids_meta WHERE key = ?", params: ["trashed"] }]);
    }
    return row !== undefined;
  });
  if (!free) throw new GridsDbError("the base is being restored", "restoring");
  return GridsBase.open(await host.open((await placementOf(id, true)).object), clock);
}

const cleanName = (name: string): Result<string> => {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= 200 ? ok(trimmed) : fail(err.badInput("A base name has 1 to 200 characters."));
};

/** Who manages a new base: the person, or the account of the organization. Every other account creates none. */
const creatorPrincipal = (caller: BaseCaller): Principal | null =>
  caller.accessSubject.type === "user"
    ? { type: "user", userId: caller.accessSubject.userId }
    : caller.accessSubject.type === "service_account" && canBecomeFirstManager(caller.actor)
      ? { type: "service_account", serviceAccountId: caller.accessSubject.serviceAccountId }
      : null;

/** Bases the caller may read, oldest first, one page after the given base id. */
export const listBases = async (caller: BaseCaller, opts: { limit?: number; after?: string } = {}): Promise<Result<V2BaseListItem[]>> => {
  if (opts.after !== undefined && !UUID.test(opts.after)) return fail(err.badInput("after is not a base id"));
  const limit = Math.min(Math.max(1, Math.trunc(Number.isFinite(opts.limit) ? opts.limit! : PAGE)), PAGE_MAX);
  // A sign-in that may not even read gets nothing; scopes never grant.
  if (scopeCap(caller.actor) === "none") return ok([]);
  const after = opts.after
    ? sql`AND (b.created_at, b.id) > (SELECT created_at, id FROM grids.bases WHERE id = ${opts.after}::uuid)`
    : sql``;
  const rows = await sql<{ id: string; name: string; icon: string; color: BaseColor; updated_at: Date }[]>`
    SELECT b.id, b.name, b.icon, b.color, b.updated_at, b.created_at
    FROM grids.bases b
    WHERE b.deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = b.id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read', 'write', 'admin')
    ) ${after}
    ORDER BY b.created_at, b.id
    LIMIT ${limit}
  `;
  return ok(rows.map((row) => ({ id: row.id, name: row.name, icon: row.icon, color: row.color, updatedAt: row.updated_at.toISOString() })));
};

/** One base with the caller's permission and its tables; Read is required. `activity:false` omits the audit read. */
export const getBase = async (id: string, caller: BaseCaller, opts: { since?: string; activity?: false } = {}): Promise<Result<V2Base>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const [row] = await sql<
    {
      id: string;
      name: string;
      icon: string;
      color: BaseColor;
      created_at: Date;
      updated_at: Date;
      generation: number;
      object: string | null;
    }[]
  >`SELECT id, name, icon, color, created_at, updated_at, generation, object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL`;
  // Without read the base does not exist for the caller.
  const admitted = row ? await requireBase(row.id, caller, "read") : null;
  if (!row || !admitted?.id) return fail(err.notFound("Base"));
  const permission = admitted.permission;
  id = admitted.id;
  let home: Pick<V2Base, "schemaVersion" | "tables" | "groups" | "activity">;
  try {
    const placement = { generation: row.generation, object: row.object ?? id };
    remember(id, placement);
    home = await baseHome(await engineOf(id, placement), opts);
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("The base cannot be read right now."));
    throw error;
  }
  return ok({
    id,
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
async function baseHome(
  base: GridsBase,
  { since, activity }: { since?: string; activity?: false },
): Promise<Pick<V2Base, "schemaVersion" | "tables" | "groups" | "activity">> {
  const tables = base.schema.tables;
  const latest = (t: string, column: string) => `(SELECT ${column} FROM ${q(t)} ORDER BY updated_at DESC, id DESC LIMIT 1)`;
  // One pass over each table counts its records, those made since `since` and, in a table that finalises, what waits
  // there: its drafts and when the oldest of them was made.
  const counts = (t: Table) => {
    const created = since === undefined ? "NULL" : "count(*) FILTER (WHERE created_at >= ?)";
    const drafts = t.rules.finalise
      ? "count(*) FILTER (WHERE state = 'draft') AS drafts, min(created_at) FILTER (WHERE state = 'draft') AS draft_since"
      : "NULL AS drafts, NULL AS draft_since";
    return `(SELECT count(*) AS records, ${created} AS created, ${drafts} FROM ${q(t.name)}) AS n`;
  };
  // how the table opens: its first view's kind, and its display, which a calendar needs for its begin
  const opens = (t: Table) =>
    `(SELECT kind FROM grids_views WHERE table_name = ${lit(t.name)} ORDER BY id LIMIT 1) AS view_kind, (SELECT value FROM grids_meta WHERE key = ${lit(`display:${t.name}`)}) AS display, (SELECT id FROM grids_table_lifetimes WHERE name = ${lit(t.name)} AND last_audit_id IS NULL) AS table_id`;
  const rows = tables.length
    ? await base.store.query(
        tables
          .map(
            (t, i) =>
              `SELECT ${i} AS i, n.records, n.created, n.drafts, n.draft_since, ${latest(t.name, "updated_at")} AS changed, ${latest(t.name, "updated_by")} AS changed_by, ${opens(t)} FROM ${counts(t)}`,
          )
          .join(" UNION ALL "),
        // Stamps are UTC ISO strings (clock), so the bound is one too; an offset in `since` would compare wrongly as text.
        since === undefined ? [] : tables.map(() => new Date(since).toISOString()),
      )
    : [];
  // The title comes from the row image the audit keeps, so a write names its record without another read; a text title
  // comes cut (`titleSql`), as a record's text may be larger than the whole answer may be.
  const titled = tables.flatMap((t) => {
    const title = titleSql(t, (field) => `json_extract(after, ${lit(`$."${field}"`)})`);
    return title ? [`WHEN ${lit(t.name)} THEN ${title}`] : [];
  });
  const title = titled.length ? `CASE table_name ${titled.join(" ")} END` : "NULL";
  const writes =
    activity === false
      ? []
      : await base.store.query(`SELECT at, actor, table_name, row_id, op, ${title} AS title FROM grids_audit ORDER BY id DESC LIMIT ?`, [
          ACTIVITY,
        ]);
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
        ...(typeof row?.table_id === "string" ? { id: row.table_id } : {}),
        name: t.name,
        label: t.label,
        records: Number(row?.records ?? 0),
        ...(since === undefined ? {} : { createdSince: Number(row?.created ?? 0) }),
        ...(t.record ? { recordName: t.record } : {}),
        ...(Number(row?.drafts ?? 0) > 0 && typeof row?.draft_since === "string"
          ? { unfinalised: { records: Number(row.drafts), since: row.draft_since } }
          : {}),
        ...openingView(t, row?.view_kind, row?.display),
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
 * A new base. A template's directory reservation protects its private namespace from orphan collection;
 * the Manage grant publishes it only after installation. No database lock spans template installation.
 */
export const createBase = async (
  input: { name: string; template?: TemplateId; examples?: boolean },
  caller: BaseCaller,
  opts: { signal?: AbortSignal; clock?: () => string } = {},
): Promise<Result<V2Base>> => {
  const name = cleanName(input.name);
  if (!name.ok) return name;
  const timeZone =
    input.template === "termine" ? (caller.timeZone ?? normalizeTimeZone(await settingsGet<string>("app.timezone"), "UTC")) : "UTC";
  const template = input.template === undefined ? undefined : baseTemplate(input.template, caller.locale ?? "en", timeZone);
  if (input.template !== undefined && !template) return fail(err.badInput("Unknown base template."));
  const principal = creatorPrincipal(caller);
  if (!principal) return fail(err.forbidden("This credential cannot create bases."));
  // Creating writes a namespace and a lasting grant: a key whose scopes allow only reading creates nothing.
  if (!hasPermission(scopeCap(caller.actor), "write")) return fail(err.forbidden("Creating a base needs a credential that may write."));
  const publish = async (id: string, tx: SQL): Promise<Result<{ id: string }>> => {
    const grant = await createAccess({ principal, permission: "admin" }, tx);
    if (!grant.ok) return grant;
    await tx`INSERT INTO grids.base_access (base_id, access_id) VALUES (${id}::uuid, ${grant.data.id}::uuid)`;
    await audit.record(
      {
        action: "grids.base.create",
        outcome: "allowed",
        actor: { userId: personIdOf(caller) },
        target: { type: "grids_v2_base", id },
      },
      tx,
    );
    return ok({ id });
  };
  const created = await sql.begin(async (tx): Promise<Result<{ id: string }>> => {
    // The creator gets a lasting grant: their standing is locked and checked first, as for every other grant.
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx)))
      return fail(err.forbidden("This account cannot create bases."));
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO grids.bases (name, icon, color, created_by, initializing_at, attachments_external)
      VALUES (${name.data}, ${template?.sign.icon ?? "database"}, ${template?.sign.color ?? "blue"}, ${personIdOf(caller) ?? null},
        CASE WHEN ${template !== undefined} THEN now() END,true) RETURNING id`;
    return template ? ok({ id: row!.id }) : publish(row!.id, tx);
  });
  if (!created.ok) return created;
  let phase = "initialization";
  try {
    // One 30 s installation deadline, also across all example writes; collection's existing grace is four times longer.
    const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
    const installationHost = template
      ? new PlatformHost(
          async () => Number(await app.settings.get("grids.base_bytes")),
          opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline,
        )
      : host;
    const creationClock = opts.clock ?? clock;
    const now = creationClock();
    const engine = await GridsBase.create(installationHost, created.data.id, template?.schema ?? { version: 1, tables: [] }, creationClock);
    if (template) {
      phase = "template_installation";
      const weekDates =
        input.examples === true &&
        template.examples.some(({ values }) =>
          Object.values(values).some((value) => value !== null && typeof value === "object" && "day" in value),
        );
      await installTemplate(
        engine,
        { id: actorIdOf(caller) },
        template,
        input.examples === true,
        weekDates
          ? {
              now,
              timeZone,
            }
          : undefined,
      );
      phase = "publication";
      const published = await baseTransaction(async (tx): Promise<Result<{ id: string }>> => {
        if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx)))
          return fail(err.forbidden("This account cannot create bases."));
        const [row] = await tx`SELECT id FROM grids.bases WHERE id = ${created.data.id}::uuid AND deleted_at IS NULL
          AND initializing_at > now() - ${IMPORT_GC_GRACE_MS} * interval '1 millisecond' FOR UPDATE`;
        if (!row) return fail(err.unavailable("The base could not be created. Try again."));
        const published = await publish(created.data.id, tx);
        if (published.ok) await tx`UPDATE grids.bases SET initializing_at = NULL WHERE id = ${created.data.id}::uuid`;
        return published;
      });
      if (!published.ok) {
        await removeDirectoryEntry(created.data.id);
        await host.remove(created.data.id).catch(() => undefined);
        return published;
      }
    }
  } catch (error) {
    if (error instanceof GridsDbError && error.code !== "fts_protection_unavailable") {
      // Storage codes survive the generic response; free-form messages can contain record or schema content.
      const cause = /^(rsql_timeout|rsql_unavailable|rsql_limit|database_busy|sql_timeout)(?::|$)/.exec(error.message)?.[1] ?? error.code;
      creationLog.warn("Base creation failed", { baseId: created.data.id, phase, code: error.code, cause });
    }
    await removeDirectoryEntry(created.data.id);
    await host.remove(created.data.id).catch(() => undefined);
    if (error instanceof GridsDbError && error.code === "fts_protection_unavailable") {
      creationLog.warn("Base creation requires RSQL FTS storage protection", { baseId: created.data.id, code: error.code });
      return fail(err.unavailable(creationMessages.resolve(caller.locale ? [caller.locale] : []).t.ftsProtectionUnavailable));
    }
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
  const changed = await baseTransaction(async (tx): Promise<Result<void>> => {
    const [row] = await tx`SELECT id FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    const admitted = row ? await requireBase(id, caller, "admin", tx) : null;
    if (!row || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("Changing a base needs Manage."));
    id = admitted.id;
    const name = input.name === undefined ? undefined : cleanName(input.name);
    if (name && !name.ok) return name;
    if (input.icon !== undefined && !isBaseIcon(input.icon)) return fail(err.badInput("An icon comes from Cloud's icon catalogue."));
    if (input.color !== undefined && !BASE_COLORS.includes(input.color)) return fail(err.badInput("Unknown colour."));
    await tx`UPDATE grids.bases SET
      name = coalesce(${name?.data ?? null}, name),
      icon = coalesce(${input.icon ?? null}, icon),
      color = coalesce(${input.color ?? null}, color),
      updated_at = now()
      WHERE id = ${id}::uuid`;
    if (name?.ok) await codeOwnerTitleChanged(tx, { type: "grids.base", id }, name.data);
    await audit.record(
      {
        action: "grids.base.update",
        outcome: "allowed",
        actor: { userId: personIdOf(caller) },
        target: { type: "grids_v2_base", id },
        metadata: { name: name?.data, icon: input.icon, color: input.color },
      },
      tx,
    );
    return ok();
  });
  return changed.ok ? getBase(id, caller) : changed;
};

export type TrashBase = {
  base: V2BaseListItem;
  deletion: DeletionStamp;
  permission: Exclude<PermissionLevel, "none">;
  purgeStartedAt: string | null;
};
type TrashBaseRow = {
  id: string;
  name: string;
  icon: string;
  color: BaseColor;
  updated_at: Date;
  created_at: Date;
  deleted_at: Date;
  deleted_by: string;
  deletion_id: string;
  purge_started_at: Date | null;
  purge_started_by: string | null;
  object: string | null;
};
const trashBase = (row: TrashBaseRow, permission: Exclude<PermissionLevel, "none">): TrashBase => ({
  base: { id: row.id, name: row.name, icon: row.icon, color: row.color, updatedAt: row.updated_at.toISOString() },
  deletion: { deletionId: row.deletion_id, deletedAt: row.deleted_at.toISOString(), deletedBy: row.deleted_by },
  permission,
  purgeStartedAt: row.purge_started_at?.toISOString() ?? null,
});

const auditBaseTrash = (tx: SQL, caller: BaseCaller, id: string, deletionId: string, action: string) =>
  audit.record(
    {
      action: `grids.base.${action}`,
      outcome: "allowed",
      actor: { userId: personIdOf(caller), uid: actorIdOf(caller) },
      target: { type: "grids_v2_base", id },
      metadata: { deletionId },
    },
    tx,
  );

/** Keep the entire base and its grants; fence existing engine handles before publishing the directory tombstone. */
export const deleteBase = async (id: string, caller: BaseCaller): Promise<Result<void>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  let drained: { store: BaseStore; batch: ChangeBatch } | undefined;
  try {
    const result = await sql.begin(async (tx): Promise<Result<void>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx)))
        return fail(err.forbidden("Deleting a base needs Manage."));
      const [row] = await busyOnLockConflict(
        () => tx<{ object: string | null }[]>`SELECT object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`,
      );
      const admitted = row ? await requireBase(id, caller, "admin", tx) : null;
      if (!row || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("Deleting a base needs Manage."));
      id = admitted.id;
      const deletionId = crypto.randomUUID();
      const store = await host.open(row.object ?? id);
      // The active directory lock also permits recovery from a previous, uncommitted restore/delete fence.
      await unretire(store);
      await store.transaction([{ sql: "DELETE FROM grids_meta WHERE key = ?", params: ["trashed"] }]);
      const base = await GridsBase.open(store, clock);
      await preDrainChanges(id, store);
      await base.markTrashed({ id: actorIdOf(caller) }, deletionId);
      drained = { store, batch: await drainChanges(tx, id, store) };
      await tx`UPDATE grids.bases SET deletion_id = ${deletionId}::uuid, deleted_at = now(), deleted_by = ${actorIdOf(caller)}, updated_at = now() WHERE id = ${id}::uuid`;
      await revokeBaseExports(id, tx);
      await auditBaseTrash(tx, caller, id, deletionId, "trash");
      await publishBaseTrash(tx, id, deletionId, "trash");
      return ok();
    });
    placements.delete(id);
    if (result.ok) {
      wakeChanges();
      if (drained)
        await acknowledgeChanges(drained.store, drained.batch).catch((error) =>
          log.warn("Trash drain acknowledgement failed", { baseId: id, error }),
        );
    }
    return result;
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("The base could not be moved to the trash. Try again."));
    throw error;
  }
};

export const getTrashedBase = async (id: string, caller: BaseCaller): Promise<Result<TrashBase>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  const [row] = await sql<TrashBaseRow[]>`SELECT * FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NOT NULL`;
  const access = row ? await requireBase(id, caller, "read", undefined, includingTrash) : null;
  return row && access?.id ? ok(trashBase({ ...row, id: access.id }, access.permission)) : fail(err.notFound("Base"));
};

export const listTrashedBases = async (caller: BaseCaller, input: TrashPageInput = {}): Promise<Result<TrashPage<TrashBase>>> => {
  const page = trashPage(input, "bases");
  if (!page.ok) return page;
  const { after, limit } = page.data;
  if (after !== undefined && (typeof after !== "string" || !UUID.test(after))) return fail(err.badInput("Invalid trash cursor."));
  const cap = scopeCap(caller.actor);
  if (cap === "none" || !reachesTrash(caller.actor)) return ok({ entries: [], next: null });
  const rows = await sql<(TrashBaseRow & { permission: Exclude<PermissionLevel, "none"> })[]>`
    SELECT b.*, CASE max(CASE ${baseGrantLevel(caller.accessSubject)} WHEN 'admin' THEN 3 WHEN 'write' THEN 2 ELSE 1 END)
      WHEN 3 THEN 'admin' WHEN 2 THEN 'write' ELSE 'read' END AS permission
    FROM grids.bases b JOIN grids.base_access ba ON ba.base_id = b.id JOIN auth.access a ON a.id = ba.access_id
    WHERE b.deleted_at IS NOT NULL AND (${after ?? null}::uuid IS NULL OR b.id > ${after ?? null}::uuid)
      AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read','write','admin')
    GROUP BY b.id ORDER BY b.id LIMIT ${limit}`;
  return ok({
    entries: rows.map((row) =>
      trashBase(row, cap === "read" ? "read" : cap === "write" && row.permission === "admin" ? "write" : row.permission),
    ),
    next: rows.length === limit ? trashCursor("bases", rows.at(-1)!.id) : null,
  });
};

/** Publish the active directory first; the next engine open clears a remaining file fence under that directory lock. */
export const restoreTrashedBase = async (id: string, input: { deletionId: string }, caller: BaseCaller): Promise<Result<V2Base>> => {
  if (!UUID.test(id) || !UUID.test(input.deletionId)) return fail(err.notFound("Base"));
  const result = await baseTransaction(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [row] = await tx<TrashBaseRow[]>`SELECT * FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NOT NULL FOR UPDATE`;
    const admitted = row ? await requireBase(id, caller, "admin", tx, includingTrash) : null;
    if (!row || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("Restoring a base needs Manage."));
    id = admitted.id;
    if (row.deletion_id !== input.deletionId) return fail(err.conflict("The trash entry changed. Reload and try again."));
    if (row.purge_started_at)
      return fail({
        code: "BASE_PURGING",
        message: "Permanent deletion has already started. Retry that deletion to finish it.",
        status: 409,
      });
    await tx`UPDATE grids.bases SET deletion_id = NULL, deleted_at = NULL, deleted_by = NULL, updated_at = now() WHERE id = ${id}::uuid`;
    await auditBaseTrash(tx, caller, id, input.deletionId, "trash_restore");
    await publishBaseTrash(tx, id, input.deletionId, "restore");
    return ok();
  });
  if (!result.ok) return result;
  placements.delete(id);
  wakeChanges();
  return getBase(id, caller);
};

/** A permanent deletion that has started and is not finished: the same request goes on with it. */
const purgePending = () =>
  fail({
    code: "PURGE_PENDING",
    status: 409,
    message: "Permanent deletion is in progress. Retry with the same deletion ID to finish it.",
  });

/** Holds and retention precede a durable intent; external removal can then fail without losing the retryable entry. */
export const purgeBase = async (id: string, input: { deletionId: string }, caller: BaseCaller): Promise<Result<void>> => {
  if (!UUID.test(id) || !UUID.test(input.deletionId)) return fail(err.notFound("Base"));
  const prepared = await baseTransaction(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [row] = await tx<TrashBaseRow[]>`SELECT * FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NOT NULL FOR UPDATE`;
    const admitted = row ? await requireBase(id, caller, "admin", tx, includingTrash) : null;
    if (!row || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("Permanently deleting a base needs Manage."));
    id = admitted.id;
    if (row.deletion_id !== input.deletionId) return fail(err.conflict("The trash entry changed. Reload and try again."));
    // Hold writers must reject purge_started_at under this same lock. A retry continues the committed intent.
    if (!row.purge_started_at) {
      const allowed = await checkPurge(
        {
          kind: "base",
          baseId: id,
          deletion: trashBase(row, "admin").deletion,
          contents: contentsWithin(id, row.created_at.toISOString()),
        },
        tx,
        caller,
      );
      if (!allowed.ok) return allowed;
      await tx`UPDATE grids.bases SET purge_started_at = now(), purge_started_by = ${actorIdOf(caller)} WHERE id = ${id}::uuid`;
      await auditBaseTrash(tx, caller, id, input.deletionId, "purge_started");
      await publishBaseTrash(tx, id, input.deletionId, "purge_started");
    }
    return ok();
  });
  if (!prepared.ok) return prepared;
  wakeChanges();
  try {
    const finished = await baseTransaction(async (tx): Promise<Result<void>> => {
      const [row] = await tx<TrashBaseRow[]>`SELECT * FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
      if (!row) return ok();
      if (row.deletion_id !== input.deletionId || !row.purge_started_at) throw new GridsDbError("trash entry changed", "changed");
      return finishBasePurge(tx, row, caller);
    });
    placements.delete(id);
    wakeChanges();
    return finished;
  } catch (error) {
    // Somebody else held the base or one of its accounts. The deletion has started and its storage can be gone, so the
    // answer is never that nothing changed.
    if (error instanceof AccessMutationBusyError) return purgePending();
    if (error instanceof GridsDbError || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")))
      return fail(err.unavailable("Permanent deletion could not finish. The base remains in the trash; retry to finish it."));
    throw error;
  }
};

/**
 * A base's engine for a caller who holds at least `need`. Without Read the base does not exist for the caller;
 * with Read but less than `need`, the answer is forbidden.
 */
export const openBase = async (id: string, caller: BaseCaller, need: Exclude<PermissionLevel, "none">): Promise<Result<GridsBase>> => {
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  // One statement: a base that does not exist has no grants, so it reads as not found like one the caller may not see.
  const admitted = await requireBase(id, caller, need);
  if (!admitted) return fail(err.notFound("Base"));
  if (!admitted.id) return fail(err.forbidden(need === "admin" ? "This needs Manage." : "This needs Write."));
  return openEngine(admitted.id);
};

/** The schema service owns the base lock from this admission check through the backup and change. */
export async function checkBaseBackupCapacity(id: string, object: string, version: string): Promise<Result<void>> {
  if (await host.hasBackupCapacity(id, object, version, AbortSignal.timeout(CLEANUP_MS))) return ok();
  cleanupLog.warn("Destructive schema change refused: backup capacity exhausted", { baseId: id, maxObjects: BASE_OBJECTS_MAX });
  return fail({
    code: "BASE_BACKUP_CAPACITY",
    status: 409,
    message:
      "Unpublished working copies fill the backup budget. Retry after cleanup finishes, or ask a Cloud administrator to check storage.",
  });
}

/** Live operator inventory of retained copies, including trashed bases; never blocks base writes for storage inspection. */
export async function getBaseBackupUsage(id: string, caller: BaseCaller) {
  // Only administrators who act as themselves: no service account of theirs, and not the Cloud app on a phone.
  const request = "destruction" in caller ? null : requestCaller(caller.authority);
  if (request?.account.kind !== "person" || request.credential?.kind === "mobile" || !request.person?.roles.includes("admin"))
    return fail(err.forbidden("Inspecting backup storage needs a Cloud administrator."));
  if (!UUID.test(id)) return fail(err.notFound("Base"));
  try {
    const [row] = await sql<{ object: string | null }[]>`SELECT object FROM grids.bases WHERE id=${id}::uuid`;
    if (!row) return fail(err.notFound("Base"));
    const [holds] = await sql<{ active_holds: number }[]>`SELECT count(*)::integer AS active_holds
        FROM grids.preservation_holds WHERE base_id=${id}::uuid AND released_at IS NULL`;
    const usage = await host.backupUsage(id, row.object ?? id, AbortSignal.timeout(CLEANUP_MS));
    return ok({ ...usage, activeHolds: holds!.active_holds, maxObjects: BASE_OBJECTS_MAX });
  } catch (error) {
    if (error instanceof GridsDbError) return fail(err.unavailable("Backup storage cannot be inspected right now. Try again."));
    throw error;
  }
}

/** How long a cleanup may hold its base: it runs at the end of a change's request, which waits for it. */
const CLEANUP_MS = 5_000;

/** Same minute budget as the existing orphan-maintenance tick, with one cleanup deadline per base. */
export const PURGE_SWEEP_MS = 60_000;
export const PURGE_SWEEP_BASES = PURGE_SWEEP_MS / CLEANUP_MS;
/** Let an interactive purge finish within the existing storage statement budget before recovering it. */
export const PURGE_SWEEP_GRACE_MS = GRIDS_RSQL_BUDGETS.statementMs;
const purgeLog = logger("grids:v2-purge-sweep");

/** The caller owns the directory lock for this entire page, including owner notification and grant removal. */
async function finishBasePurge(tx: TransactionSQL, row: TrashBaseRow, caller?: BaseCaller): Promise<Result<void>> {
  if (!(await host.purgePage(row.id, AbortSignal.timeout(CLEANUP_MS)))) return purgePending();
  await publishBaseTrash(tx, row.id, row.deletion_id, "purge");
  await removeDirectoryRows(row.id, caller, tx);
  if (!caller)
    await audit.record(
      {
        action: "grids.base.purge",
        outcome: "allowed",
        actor: {
          uid: row.purge_started_by ?? undefined,
          userId:
            row.purge_started_by?.startsWith("account:") && UUID.test(row.purge_started_by.slice(8))
              ? row.purge_started_by.slice(8)
              : undefined,
        },
        target: { type: "grids_v2_base", id: row.id },
        metadata: { deletionId: row.deletion_id, resumed: true },
      },
      tx,
    );
  return ok();
}

/** Resume only already-authorized intents. Competing replicas and manual retries share the same row lock. */
export async function sweepPendingBasePurges(probes: { skipped?: (id: string) => void } = {}): Promise<void> {
  const due = sql`deleted_at IS NOT NULL AND purge_started_at IS NOT NULL
    AND coalesce(purge_retry_at, purge_started_at + ${PURGE_SWEEP_GRACE_MS} * interval '1 millisecond') <= now()`;
  const candidates = await sql<{ id: string }[]>`SELECT id FROM grids.bases WHERE ${due}
    ORDER BY coalesce(purge_retry_at, purge_started_at), id LIMIT ${PURGE_SWEEP_BASES}`;
  for (const { id } of candidates) {
    if (backgroundWork.paused()) return;
    try {
      await sql.begin(async (tx) => {
        const [row] = await tx<TrashBaseRow[]>`SELECT * FROM grids.bases WHERE id=${id}::uuid AND ${due} FOR UPDATE SKIP LOCKED`;
        if (!row) {
          probes.skipped?.(id);
          return;
        }
        try {
          // Keep the outer row lock even if SQL completion fails after external storage removal.
          const result = await tx.savepoint(() => finishBasePurge(tx, row));
          if (!result.ok)
            await tx`UPDATE grids.bases SET purge_failures=0, purge_retry_at=now() + ${PURGE_SWEEP_MS} * interval '1 millisecond'
            WHERE id=${id}::uuid`;
          placements.delete(id);
        } catch (error) {
          const [retry] = await tx<{ purge_failures: number; purge_retry_at: Date }[]>`UPDATE grids.bases
        SET purge_failures=purge_failures+1,
          purge_retry_at=now() + least(3600000, ${PURGE_SWEEP_MS} * power(2, least(purge_failures, 6))) * interval '1 millisecond'
        WHERE id=${id}::uuid AND purge_started_at IS NOT NULL RETURNING purge_failures, purge_retry_at`;
          if (retry)
            purgeLog.warn("Interrupted base purge failed; retry scheduled", {
              baseId: id,
              failures: retry.purge_failures,
              retryAt: retry.purge_retry_at.toISOString(),
              code: error instanceof GridsDbError ? error.code : "unavailable",
              name: error instanceof Error ? error.name : typeof error,
              error,
            });
        }
      });
      wakeChanges();
    } catch (error) {
      purgeLog.warn("Interrupted base purge could not save retry state; the next pass retries", {
        baseId: id,
        code: error instanceof GridsDbError ? error.code : "unavailable",
        name: error instanceof Error ? error.name : typeof error,
        error,
      });
    }
  }
}

/**
 * After a change of a base, the copies it no longer needs go, best effort: a cleanup that fails never turns a
 * committed change into an error, and what it leaves the next change takes. It holds the base's lock, as a change
 * does, from reading which backup to keep until the last removal: a change that commits a newer backup in between
 * would otherwise lose it. A base someone else holds is left alone, and a cleanup ends after `CLEANUP_MS`, so it never
 * keeps a change, grant or rename waiting for long. `paused` lets a test hold a cleanup after it read what to keep.
 */
export const cleanBaseBackups = (id: string, paused?: () => Promise<void>, caller?: BaseCaller) =>
  sql
    .begin(async (tx) => {
      const [row] = await tx<
        { created_at: Date; generation: number; object: string | null }[]
      >`SELECT created_at, generation, object FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE SKIP LOCKED`;
      if (row) {
        const signal = AbortSignal.timeout(CLEANUP_MS);
        // Check and remove the same bounded selection, using the locked placement throughout.
        let selection: Promise<string[]> | undefined;
        const selected = () =>
          (selection ??= host.backupCleanupPlan(id, async () => ({ generation: row.generation, object: row.object ?? id }), {
            signal,
            paused,
          }));
        const allowed = await checkPurge(
          {
            kind: "base",
            baseId: id,
            operation: "backup_cleanup",
            contents: async (page = {}) => {
              const limit = page.limit ?? PAGE;
              if (!Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_MAX || (page.after && !page.after.startsWith(id)))
                throw new GridsDbError("invalid content inventory page", "table_identity");
              const names = (await selected())
                .slice()
                .sort()
                .filter((name) => !page.after || name > page.after);
              const entries = [];
              for (const name of names.slice(0, limit))
                entries.push(await host.content(name, name === id ? row.created_at.toISOString() : null, signal));
              return { entries, next: names.length > limit ? names[limit - 1]! : null };
            },
          },
          tx,
          caller,
        );
        if (!allowed.ok) {
          if (allowed.error.code === "CONTENT_CONFIRMATION_REQUIRED" || allowed.error.code === "PURGE_HELD") {
            // Unpublished work has never been a retained backup or current generation. Its exact future names
            // are proven against the locked directory; removing it grants no authority over published content.
            await paused?.();
            for (const name of await host.unpublishedCopies(id, { generation: row.generation, object: row.object ?? id }, signal))
              await host.remove(name, { backup: false, signal });
          }
          const usage = await host.backupCounts(id, row.object ?? id, signal);
          cleanupLog.warn("Backup cleanup deferred", { baseId: id, code: allowed.error.code, ...usage });
          return;
        }
        if (selection) {
          for (const name of await selection) {
            signal.throwIfAborted();
            await host.remove(name, { backup: false, signal });
          }
        } else {
          // Hold-free decisions do not inspect contents: retain incremental cleanup, including partial progress on failure.
          await host.cleanBackups(id, async () => ({ generation: row.generation, object: row.object ?? id }), { signal, paused });
        }
      }
    })
    .catch((error: unknown) => {
      cleanupLog.warn("Backup cleanup deferred", { baseId: id, code: error instanceof GridsDbError ? error.code : "unavailable" });
    });

/**
 * What a base holds in rsql and its own budget, as its namespace reports them, for a caller already checked; `limit` is
 * `null` where rsql sets none. `null` while rsql cannot answer: the settings say so instead of failing.
 */
export const baseStorage = async (id: string): Promise<{ used: number; limit: number | null; files: number } | null> => {
  try {
    const store = await baseStore(id);
    if (!store) return null;
    const { used, quota } = await baseUsage(store.name);
    // Published, hash-deduplicated headers only: never load file chunks or count an unfinished upload.
    const [summary] = await store.query(`SELECT coalesce(sum(size), 0) AS bytes,
      (SELECT value FROM grids_meta WHERE key='files') AS layout FROM grids_files`);
    const files = Number(summary!.bytes);
    return { used: used + (summary!.layout === "4" ? files : 0), limit: quota > 0 ? quota : null, files };
  } catch (error) {
    if (!(error instanceof GridsDbError)) throw error;
    log.warn("The base's storage could not be read", { baseId: id, code: error.code });
    return null;
  }
};

/** Already authorized. A lock holder passes its directory object to avoid a second pool connection or stale placement. */
export const openEngine = async (id: string, lockedObject?: string): Promise<Result<GridsBase>> => {
  try {
    if (lockedObject !== undefined) {
      const store = await host.open(lockedObject);
      try {
        return ok(await GridsBase.open(store, clock));
      } catch (error) {
        if (!(error instanceof GridsDbError) || (error.code !== "moved" && error.code !== "trashed")) throw error;
        // The caller holds the active directory row; recover an uncommitted restore/delete fence without relocking it.
        await unretire(store);
        await store.transaction([{ sql: "DELETE FROM grids_meta WHERE key = ?", params: ["trashed"] }]);
        return ok(await GridsBase.open(store, clock));
      }
    }
    return ok(await engineOf(id));
  } catch (error) {
    if (error instanceof GridsDbError && error.code === "restoring")
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    if (error instanceof GridsDbError) return fail(err.unavailable("The base cannot be read right now."));
    throw error;
  }
};

/** Points of a restore a test can stop at: before it builds the next generation, after, and after the fence. */
export type RestoreProbes = {
  started?: () => Promise<void>;
  built?: () => Promise<void>;
  fenced?: () => Promise<void>;
  /** After pre-drain, before the write fence; and while the fenced delivery is paused. */
  drained?: () => Promise<void>;
  delivering?: () => Promise<void>;
  acknowledging?: () => Promise<void>;
  /** After the switch committed: a failure here is a commit whose answer never arrived. */
  switched?: () => Promise<void>;
};

/**
 * Bring back the backup from before version `before`, the base's newest destructive change; Manage is required.
 * `version` is the schema version the caller saw. As for every change, the caller's standing is locked first, then
 * the base, and Manage is checked under both: schema changes, cleanups and other restores wait.
 *
 * The restore builds the base's next generation from the backup and records itself there, while the current one stays
 * as it is. Then it retires the current generation (from now on it refuses every write, `BASE_RESTORING`), drains
 * its pending record events, and switches the directory in the same transaction as the restore event and audit.
 * A stalled or failed drain leaves the old generation current and retryable. Before that commit nothing has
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
  let attempt: { from: Placement; next: string } | undefined;
  let drained: { store: BaseStore; batch: ChangeBatch } | undefined;
  try {
    const restored = await sql.begin(async (tx): Promise<Result<{ schemaVersion: number }>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [row] = await busyOnLockConflict(
        () => tx<{ generation: number; object: string | null; created_at: Date }[]>`
          SELECT generation, object, created_at FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`,
      );
      const admitted = row ? await requireBase(id, caller, "admin", tx) : null;
      if (!row || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("This needs Manage."));
      id = admitted.id;
      const destruction = await checkDestructionRestore(id, tx);
      if (!destruction.ok) return destruction;
      const [purging] = await tx`SELECT 1 FROM grids.record_purges
        WHERE base_id=${id}::uuid AND generation=${row.generation} AND completed_at IS NULL LIMIT 1`;
      if (purging) return fail(err.conflict("A record deletion is in progress. Retry it before restoring a backup."));
      const allowed = await checkPurge(
        {
          kind: "base",
          baseId: id,
          operation: "backup_restore",
          contents: contentsWithin(id, row.created_at.toISOString()),
        },
        tx,
        caller,
      );
      if (!allowed.ok) return allowed;
      const generation = row.generation;
      const current = await host.open(row.object ?? id);
      // A restore that stopped before its switch left its mark; holding the lock, this one lets the base go again.
      await unretire(current);
      const base = await GridsBase.open(current, clock);
      if (base.schema.version !== input.version) return fail(err.conflict("The base changed in the meantime. Reload and try again."));
      const newest = (await schemaVersions(base, 200)).find((v) => v.backup);
      if (newest?.version !== input.before) return fail(err.conflict("There is no backup from before this version."));
      const version = input.version + 1;
      attempt = { from: { generation, object: row.object ?? id }, next: attemptObject(id, generation + 1, token) };
      await probes.started?.();
      const next = await host.open(await host.nextGeneration(attempt.from.object, attempt.next));
      await probes.built?.();
      await recordRestore(next, { id: actorIdOf(caller) }, { version, before: input.before, backup: attempt.from.object });
      await preDrainChanges(id, current);
      await probes.drained?.();
      if (!(await retire(current, token))) return fail(err.conflict("Another restore of this base is running."));
      await probes.fenced?.();
      await probes.delivering?.();
      drained = { store: current, batch: await drainChanges(tx, id, current) };
      const [head] = await current.query(RESTORE_HEAD_SQL);
      await continueAuditAfter(next, Number(head!.id), Number(head!.record_id));
      await host.checkCopyQuota(attempt.next, attempt.next);
      const switched = await tx`
        UPDATE grids.bases SET generation = ${generation + 1}, object = ${attempt.next}
        WHERE id = ${id}::uuid AND generation = ${generation} RETURNING id`;
      if (switched.length !== 1) throw new GridsDbError("the base moved to another generation meanwhile", "changed");
      await publishRestore(tx, id, attempt.next, version);
      await audit.record(
        {
          action: "grids.base.restore",
          outcome: "allowed",
          actor: { userId: personIdOf(caller) },
          target: { type: "grids_v2_base", id },
          metadata: { before: input.before, version },
        },
        tx,
      );
      return ok({ schemaVersion: version });
    });
    if (restored.ok) {
      wakeChanges();
      if (drained) {
        try {
          await probes.acknowledging?.();
          await acknowledgeChanges(drained.store, drained.batch);
        } catch (error) {
          // Publication and the switch already committed; this acknowledgement cannot change that outcome.
          log.warn("Restored base cursor acknowledgement failed; the committed drain remains authoritative", {
            baseId: id,
            error,
          });
        }
      }
      await probes.switched?.();
    }
    if (restored.ok && attempt) remember(id, { generation: attempt.from.generation + 1, object: attempt.next });
    else if (attempt) await letGo(id, attempt, token);
    return restored;
  } catch (error) {
    if (attempt) await letGo(id, attempt, token);
    if (error instanceof DestructionStateUnavailable)
      return fail({ code: "DESTRUCTION_STATE_UNAVAILABLE", message: error.message, status: 503 });
    if (error instanceof GridsDbError) {
      if (error.code === "storage_quota")
        return fail({
          code: "BASE_STORAGE_QUOTA",
          message: "The retained storage quota is full. Ask a Cloud administrator to increase storage, then retry the restore.",
          status: 409,
        });
      log.warn("Backup restore failed", {
        baseId: id,
        before: input.before,
        version: input.version,
        code: error.code,
        error,
      });
      return fail(err.unavailable("The backup could not be brought back. Try again."));
    }
    throw error;
  } finally {
    // The next generation a stopped restore built, and the backup a finished one replaced, go best effort.
    if (attempt) await cleanBaseBackups(id, undefined, caller);
  }
};

/** A base id starts with one of these; the listing needs a prefix, so the sweep walks them one by one. */
const ID_STARTS = "0123456789abcdef";
const ORPHAN_PAGE = 200;
let orphanStart = 0;
let orphanAfter: string | undefined;

/**
 * One page of this app's objects, from where the last call stopped: an object whose base has no directory row is an
 * orphan (built by a restore that lost its lock after the base was deleted, or left by a removal that failed), and
 * goes, at most `limit` per call. A directory row commits before its base's first object, so a base being created is
 * never one. Answers how many went.
 */
export async function sweepOrphanObjects(limit = 20): Promise<number> {
  // Only marked installations, never a published base that lost its grants. Also covers a stop before namespace creation.
  await sql`WITH abandoned AS (SELECT id FROM grids.bases
      WHERE initializing_at < now() - ${IMPORT_GC_GRACE_MS} * interval '1 millisecond'
      ORDER BY initializing_at, id LIMIT ${Math.min(Math.max(1, limit), ORPHAN_PAGE)} FOR UPDATE SKIP LOCKED)
    DELETE FROM grids.bases b USING abandoned WHERE b.id = abandoned.id AND b.initializing_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM grids.base_access a WHERE a.base_id = b.id)`;
  const page = await connectRsql(GRIDS_RSQL_BUDGETS).objects(ID_STARTS[orphanStart]!, { after: orphanAfter, limit: ORPHAN_PAGE });
  if (page.length < ORPHAN_PAGE) {
    orphanStart = (orphanStart + 1) % ID_STARTS.length;
    orphanAfter = undefined;
  } else orphanAfter = page.at(-1);
  const baseOf = (name: string) => name.slice(0, 36);
  const ids = [...new Set(page.map(baseOf).filter((id) => UUID.test(id)))];
  if (ids.length === 0) return 0;
  const known = new Set(
    (
      await sql<{ id: string }[]>`
      SELECT id::text AS id FROM grids.bases WHERE id IN ${sql(ids)}
      UNION
      SELECT target_base_id::text AS id FROM grids.transfers
      WHERE kind = 'import' AND target_base_id IN ${sql(ids)} AND expires_at > now() - ${IMPORT_GC_GRACE_MS} * interval '1 millisecond'
        AND status IN ('uploading', 'queued', 'running', 'failed', 'cancelled')
    `
    ).map((row) => row.id),
  );
  const orphans = page.filter((name) => UUID.test(baseOf(name)) && !known.has(baseOf(name))).slice(0, limit);
  for (const name of orphans) await host.remove(name, { backup: false });
  return orphans.length;
}

/**
 * After a restore that did not switch: its generation takes writes again, never once the directory moved on, and the
 * object it built goes unless the directory names it (a base deleted meanwhile names nothing).
 */
const letGo = async (id: string, attempt: { from: Placement; next: string }, token: string) => {
  let now: Placement;
  try {
    now = await placementOf(id, true);
  } catch {
    // Not sure where the base is (its switch may have committed): nothing goes now; a cleanup with a sure read takes it.
    return;
  }
  try {
    if (now.object === attempt.from.object) {
      // The directory still names the generation it came from, and this attempt's turn is over: it never switched and
      // never will, so its copy is nobody's base or backup.
      await unretire(await host.open(attempt.from.object), token);
      await host.remove(attempt.next, { backup: false });
    } else if (await (await host.removable(id, now))(attempt.next)) await host.remove(attempt.next, { backup: false });
  } catch {
    // What stays is let go by the next reader that gets the base's lock, and taken by a later cleanup.
  }
};

/** The directory row with its grants; a rerun after a partial failure finds nothing left to do. */
const revokeBaseExports = async (id: string, tx: SQL) => {
  // Lock and revoke workers first; a writer that was finishing a chunk must drain before its chunks go.
  await tx`UPDATE grids.transfers SET status = 'expired', error = 'source_deleted', run_token = NULL, updated_at = now()
    WHERE kind = 'export' AND source_base_id = ${id}::uuid`;
  await tx`DELETE FROM grids.transfer_chunks c USING grids.transfers t
    WHERE c.transfer_id = t.id AND t.kind = 'export' AND t.source_base_id = ${id}::uuid`;
};
/** A base ends here, purged or never finished, so its service accounts end with it. */
const removeDirectoryRows = async (id: string, caller: BaseCaller | undefined, tx: TransactionSQL) => {
  await resourceEnded(tx, { type: "grids.base", id });
  await revokeBaseExports(id, tx);
  for (const entry of await listBaseAccess(id, tx)) await deleteAccess({ id: entry.id }, tx);
  await tx`DELETE FROM grids.bases WHERE id = ${id}::uuid`;
  await gridsLive.publish(tx, { key: gridsLiveKey.base(id), access: true });
  if (caller)
    await audit.record(
      {
        action: "grids.base.purge",
        outcome: "allowed",
        actor: { userId: personIdOf(caller), uid: actorIdOf(caller) },
        target: { type: "grids_v2_base", id },
      },
      tx,
    );
};
const removeDirectoryEntry = (id: string) =>
  sql.begin(async (tx) => {
    await tx`SELECT 1 FROM grids.bases WHERE id = ${id}::uuid FOR UPDATE`;
    await removeDirectoryRows(id, undefined, tx);
  });
