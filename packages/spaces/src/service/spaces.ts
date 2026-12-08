import { sql } from "@k2b/cloud";
import { type AccessSubject, hasPermission, type PermissionLevel } from "@k2b/cloud/server";
import {
  audit,
  decryptSecret,
  encryptSecret,
  escapeLikePattern,
  logger,
  serviceAccounts,
  toPgTextArray,
  toPgUuidArray,
} from "@k2b/cloud/services";
import { type PageParams, type Paginated, paginate } from "@k2b/stdlib";
import type { CreateSpace, MutationResult, Space, SpaceDetail, UpdateSpace } from "@/contracts";
import { newShortId, withShortIdRetry } from "../lib/short-id";
import {
  buildSpacePrincipalCondition,
  getSpacePermission,
  grantSpaceAccess,
  mayReadAcrossSpaces,
  SPACE_RESOURCE_TYPE,
  SPACES_APP_ID,
} from "./access";
import type { SpaceActivityIdentity } from "./activity";
import * as activity from "./activity";
import { listVirtual as listVirtualColumns } from "./columns";
import { list as listItemTemplates } from "./item-templates";
import { publishSpaceChange, spacesLive } from "./live";
import { spacesMessages } from "./messages";
import { rank } from "./rank";

// ==========================
// Spaces Service
// ==========================

const log = logger("spaces:spaces");

type DbSpace = {
  id: string;
  name: string;
  description: string | null;
  color: string;
  ical_token: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbSpaceWithPermission = DbSpace & {
  permission_rank: number;
};

export type SpaceWithPermission = Space & {
  permission: Exclude<PermissionLevel, "none">;
};

type DbSpaceAdmin = DbSpace & {
  permission_count: number;
};

export type SpaceAdminListItem = Space & {
  permissionCount: number;
};

type DbColumn = {
  id: string;
  space_id: string;
  name: string;
  color: string | null;
  rank: string;
  is_done: boolean;
};

type DbTag = {
  id: string;
  space_id: string;
  name: string;
  color: string;
};

/**
 * Converts one `spaces.spaces` row into the API-facing `Space` model.
 */
const mapToSpace = (row: DbSpace): Space => ({
  id: row.id,
  name: row.name,
  description: row.description,
  color: row.color,
  icalToken: row.ical_token,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapToSpaceWithPermission = (row: DbSpaceWithPermission): SpaceWithPermission => ({
  ...mapToSpace(row),
  permission: row.permission_rank >= 3 ? "admin" : row.permission_rank === 2 ? "write" : "read",
});

const mapToSpaceAdminItem = (row: DbSpaceAdmin): SpaceAdminListItem => ({
  ...mapToSpace(row),
  permissionCount: row.permission_count,
});

const starterColumns = (starter: NonNullable<CreateSpace["starter"]>, locale?: string | null) => {
  const t = spacesMessages(locale);
  const defaults = [
    { name: t.starterToDo, color: "#6b7280", isDone: false },
    { name: t.starterInProgress, color: "#3b82f6", isDone: false },
    { name: t.starterDone, color: "#22c55e", isDone: true },
  ];
  if (starter === "blank") return [defaults[0]!, defaults[2]!];
  if (starter === "tasks") return defaults;
  if (starter === "calendar") {
    return [
      { name: t.starterIdeas, color: "#8b5cf6", isDone: false },
      { name: t.starterScheduled, color: "#3b82f6", isDone: false },
      defaults[2]!,
    ];
  }
  return [
    { name: t.starterBacklog, color: "#6b7280", isDone: false },
    defaults[1]!,
    { name: t.starterReview, color: "#f59e0b", isDone: false },
    defaults[2]!,
  ];
};

/**
 * Check if an actor has access to a space.
 */
export const canAccess = async (params: { spaceId: string; subject: AccessSubject; requiredLevel?: PermissionLevel }): Promise<boolean> => {
  const { spaceId, requiredLevel = "read" } = params;

  const permission = await getSpacePermission({
    spaceId,
    subject: params.subject,
  });

  if (permission !== "none") {
    return hasPermission(permission, requiredLevel);
  }

  return false;
};

/**
 * Get the effective permission level for an actor on a space.
 */
export const getPermission = async (params: { spaceId: string; subject: AccessSubject }): Promise<PermissionLevel> => {
  const permission = await getSpacePermission(params);

  if (permission !== "none") {
    return permission;
  }

  return "none";
};

/**
 * List the spaces accessible to an actor via the permission system, in one statement: all of them, or the first `limit`
 * by name that match `query` (name or description) or are named by `shortIds`.
 */
export const list = async (params: {
  subject: AccessSubject;
  boundSpaceId?: string | null;
  requiredLevel?: PermissionLevel;
  query?: string;
  shortIds?: string[];
  limit?: number;
}): Promise<Space[]> => {
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return [];
  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const permissionMatch =
    params.requiredLevel === "admin"
      ? sql`a.permission = 'admin'::auth.permission_level`
      : params.requiredLevel === "write"
        ? sql`a.permission IN ('write'::auth.permission_level, 'admin'::auth.permission_level)`
        : sql`a.permission <> 'none'::auth.permission_level`;
  const query = params.query?.trim();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const requested = params.shortIds ? sql`s.short_id = ANY(${toPgTextArray(params.shortIds)}::text[])` : sql`true`;

  const rows = await sql<DbSpace[]>`
    SELECT DISTINCT s.id, s.name, s.description, s.color, s.ical_token, s.created_at, s.updated_at
    FROM spaces.spaces s
    LEFT JOIN spaces.space_access sa ON s.id = sa.space_id
    LEFT JOIN auth.access a ON sa.access_id = a.id
    WHERE ${permissionMatch}
      AND ${principalMatch}
      AND ${bindingMatch}
      AND ${requested}
      AND (${pattern}::text IS NULL OR s.name ILIKE ${pattern} OR s.description ILIKE ${pattern})
    ORDER BY s.name
    LIMIT ${params.limit ?? null}
  `;
  return rows.map(mapToSpace);
};

/** List an actor's accessible Spaces with effective permission and SQL-side filtering/pagination. */
export const listPage = async (params: {
  subject: AccessSubject;
  boundSpaceId?: string | null;
  requiredLevel?: PermissionLevel;
  query?: string;
  shortIds?: string[];
  pagination?: PageParams & { offset?: number };
}): Promise<Paginated<SpaceWithPermission>> => {
  const { page, perPage, offset: pageOffset } = paginate(params.pagination);
  const offset = params.pagination?.offset ?? pageOffset;
  if (!(await mayReadAcrossSpaces(params.subject, params.boundSpaceId))) return { items: [], page, perPage, total: 0, hasNext: false };

  const principalMatch = buildSpacePrincipalCondition(params.subject);
  const bindingMatch =
    params.subject.type === "service_account" && params.boundSpaceId ? sql`s.id = ${params.boundSpaceId}::uuid` : sql`true`;
  const permissionMatch =
    params.requiredLevel === "admin"
      ? sql`a.permission = 'admin'::auth.permission_level`
      : params.requiredLevel === "write"
        ? sql`a.permission IN ('write'::auth.permission_level, 'admin'::auth.permission_level)`
        : sql`a.permission <> 'none'::auth.permission_level`;
  const query = params.query?.trim();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const requested = params.shortIds ? sql`s.short_id = ANY(${toPgTextArray(params.shortIds)}::text[])` : sql`true`;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(DISTINCT s.id)::int AS count
    FROM spaces.spaces s
    JOIN spaces.space_access sa ON s.id = sa.space_id
    JOIN auth.access a ON sa.access_id = a.id
    WHERE ${permissionMatch}
      AND ${principalMatch}
      AND ${bindingMatch}
      AND ${requested}
      AND (${pattern}::text IS NULL OR s.name ILIKE ${pattern} OR s.description ILIKE ${pattern})
  `;
  const rows = await sql<DbSpaceWithPermission[]>`
    SELECT
      s.id,
      s.name,
      s.description,
      s.color,
      s.ical_token,
      s.created_at,
      s.updated_at,
      MAX(CASE a.permission
        WHEN 'admin'::auth.permission_level THEN 3
        WHEN 'write'::auth.permission_level THEN 2
        ELSE 1
      END)::int AS permission_rank
    FROM spaces.spaces s
    JOIN spaces.space_access sa ON s.id = sa.space_id
    JOIN auth.access a ON sa.access_id = a.id
    WHERE ${permissionMatch}
      AND ${principalMatch}
      AND ${bindingMatch}
      AND ${requested}
      AND (${pattern}::text IS NULL OR s.name ILIKE ${pattern} OR s.description ILIKE ${pattern})
    GROUP BY s.id, s.name, s.description, s.color, s.ical_token, s.created_at, s.updated_at
    ORDER BY lower(s.name), s.id
    LIMIT ${perPage}
    OFFSET ${offset}
  `;
  const total = countRow?.count ?? 0;
  return {
    items: rows.map(mapToSpaceWithPermission),
    page,
    perPage,
    total,
    hasNext: offset + perPage < total,
  };
};

/** The days the administration looks back on a Space's activity. */
export const ADMIN_ACTIVITY_DAYS = 30;

/** The start of the administration's window: `ADMIN_ACTIVITY_DAYS` before `now`. */
const windowStart = (now: Date) => new Date(now.getTime() - ADMIN_ACTIVITY_DAYS * 86_400_000);

/**
 * The administration's views beside all Spaces: those nobody can reach (`noaccess`: no access entry) and those without
 * a change in the window (`quiet`: no activity since its start, as `adminSummary` counts `active`).
 */
export type SpaceAdminView = "noaccess" | "quiet";

/**
 * List all spaces for admin pages with a permission-entry count, all of them or one view (see `SpaceAdminView`). Two
 * statements: the page and its count, both filtered alike.
 */
export const listAdmin = async (params: {
  search?: string;
  view?: SpaceAdminView;
  /** The moment the window ends; now by default. */
  now?: Date;
  pagination: { limit: number; offset: number };
}): Promise<{ items: SpaceAdminListItem[]; total: number }> => {
  const query = params.search?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${escapeLikePattern(query)}%` : null;
  const view = params.view ?? null;
  const since = windowStart(params.now ?? new Date());
  const inView = sql`(
    ${view}::text IS NULL
    OR (${view}::text = 'noaccess' AND NOT EXISTS (SELECT 1 FROM spaces.space_access va WHERE va.space_id = s.id))
    OR (${view}::text = 'quiet' AND NOT EXISTS (
      SELECT 1 FROM spaces.activity_events ve WHERE ve.space_id = s.id AND ve.last_occurred_at >= ${since}
    ))
  )`;

  const rows = await sql<DbSpaceAdmin[]>`
    SELECT
      s.id,
      s.name,
      s.description,
      s.color,
      s.ical_token,
      s.created_at,
      s.updated_at,
      -- Counted per row of the page, so the page walks idx_spaces_name_lower in order and stops at its limit.
      (SELECT COUNT(*)::int FROM spaces.space_access sa WHERE sa.space_id = s.id) AS permission_count
    FROM spaces.spaces s
    WHERE (
      ${pattern}::text IS NULL
      OR LOWER(s.name) LIKE ${pattern}
    )
    AND ${inView}
    ORDER BY LOWER(s.name) ASC, s.created_at ASC
    LIMIT ${params.pagination.limit}
    OFFSET ${params.pagination.offset}
  `;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM spaces.spaces s
    WHERE (
      ${pattern}::text IS NULL
      OR LOWER(s.name) LIKE ${pattern}
    )
    AND ${inView}
  `;

  return {
    items: rows.map(mapToSpaceAdminItem),
    total: countRow?.count ?? 0,
  };
};

/**
 * Aggregated admin stats — single SQL roundtrip. Filtered by `search` so the
 * numbers match what the admin sees in the table. Counted in the DB, NOT in
 * the page-bound items array (which only sees the visible page). `active`
 * counts the Spaces with any activity in the window; the rest are the quiet view.
 */
export const adminSummary = async (params: {
  search?: string;
  /** The moment the window ends; now by default. */
  now?: Date;
}): Promise<{
  total: number;
  orphaned: number;
  totalPermissions: number;
  active: number;
}> => {
  const query = params.search?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${escapeLikePattern(query)}%` : null;
  const since = windowStart(params.now ?? new Date());

  const [row] = await sql<{ total: number; orphaned: number; total_permissions: number; active: number }[]>`
    WITH filtered AS (
      SELECT s.id, COUNT(sa.access_id)::int AS permission_count
      FROM spaces.spaces s
      LEFT JOIN spaces.space_access sa ON sa.space_id = s.id
      WHERE (${pattern}::text IS NULL OR LOWER(s.name) LIKE ${pattern})
      GROUP BY s.id
    )
    SELECT
      COUNT(*)::int                                             AS total,
      COUNT(*) FILTER (WHERE permission_count = 0)::int         AS orphaned,
      COALESCE(SUM(permission_count), 0)::int                   AS total_permissions,
      COUNT(*) FILTER (WHERE EXISTS (
        SELECT 1 FROM spaces.activity_events e WHERE e.space_id = filtered.id AND e.last_occurred_at >= ${since}
      ))::int                                                   AS active
    FROM filtered
  `;
  return {
    total: row?.total ?? 0,
    orphaned: row?.orphaned ?? 0,
    totalPermissions: row?.total_permissions ?? 0,
    active: row?.active ?? 0,
  };
};

/** Who an access entry names, as the administration shows it in a stack: a person, a group, an account, everyone. */
export type SpaceAdminPrincipal = {
  kind: "user" | "group" | "service_account" | "authenticated";
  id: string | null;
  name: string;
  avatarHash: string | null;
};

/** How many of a Space's access entries a row shows; its count says how many there are in all. */
const ADMIN_STACK = 3;

export type SpaceAdminActivity = {
  spaceId: string;
  /** Items not done yet, without the occurrences of a series. */
  openItems: number;
  /** The changes in the window, from the activity log. */
  changes: number;
  /** When anything last happened in the Space; unknown before the activity log reaches back. */
  lastChangeAt: string | null;
  /** The first who have access: people first, then groups and accounts, each by name. */
  access: SpaceAdminPrincipal[];
};

type DbAdminPrincipal = { kind: SpaceAdminPrincipal["kind"]; id: string | null; name: string; avatar_hash: string | null };

/**
 * The open items, the changes of the window, the last change and the first who have access of the Spaces on one page
 * of the administration: one statement for the page (items through `idx_items_space`, activity through
 * `idx_spaces_activity_space`, access through the primary key of `space_access`).
 */
export const adminActivity = async (params: { spaceIds: string[]; now?: Date }): Promise<SpaceAdminActivity[]> => {
  if (params.spaceIds.length === 0) return [];
  const since = windowStart(params.now ?? new Date());
  const rows = await sql<
    { id: string; open_items: number; changes: number; last_change_at: Date | null; access: DbAdminPrincipal[] | string }[]
  >`
    SELECT
      s.id,
      (SELECT COUNT(*)::int FROM spaces.items i WHERE i.space_id = s.id AND i.completed_at IS NULL AND i.recurring_event_id IS NULL) AS open_items,
      (SELECT COALESCE(SUM(e.occurrence_count), 0)::int FROM spaces.activity_events e WHERE e.space_id = s.id AND e.last_occurred_at >= ${since}) AS changes,
      (
        SELECT e.last_occurred_at FROM spaces.activity_events e
        WHERE e.space_id = s.id
        ORDER BY e.last_occurred_at DESC, e.id DESC
        LIMIT 1
      ) AS last_change_at,
      COALESCE((
        SELECT json_agg(json_build_object('kind', p.kind, 'id', p.id, 'name', p.name, 'avatar_hash', p.avatar_hash) ORDER BY p.rank, LOWER(p.name))
        FROM (
          SELECT
            CASE WHEN a.user_id IS NOT NULL THEN 'user' WHEN a.group_id IS NOT NULL THEN 'group'
              WHEN a.service_account_id IS NOT NULL THEN 'service_account' ELSE 'authenticated' END AS kind,
            COALESCE(a.user_id, a.group_id, a.service_account_id) AS id,
            COALESCE(NULLIF(u.display_name, ''), u.uid, g.name, sa.name, '') AS name,
            u.avatar_hash,
            CASE WHEN a.user_id IS NOT NULL THEN 0 WHEN a.group_id IS NOT NULL THEN 1 ELSE 2 END AS rank
          FROM spaces.space_access spa
          JOIN auth.access a ON a.id = spa.access_id
          LEFT JOIN auth.users u ON u.id = a.user_id
          LEFT JOIN auth.groups g ON g.id = a.group_id
          LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
          WHERE spa.space_id = s.id AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)
          ORDER BY rank, LOWER(COALESCE(NULLIF(u.display_name, ''), u.uid, g.name, sa.name, ''))
          LIMIT ${ADMIN_STACK}
        ) p
      ), '[]'::json) AS access
    FROM spaces.spaces s
    WHERE s.id = ANY(${toPgUuidArray(params.spaceIds)}::uuid[])
  `;
  return rows.map((row) => ({
    spaceId: row.id,
    openItems: row.open_items,
    changes: row.changes,
    lastChangeAt: row.last_change_at ? new Date(row.last_change_at).toISOString() : null,
    access: (typeof row.access === "string" ? (JSON.parse(row.access) as DbAdminPrincipal[]) : row.access).map((principal) => ({
      kind: principal.kind,
      id: principal.id,
      name: principal.name,
      avatarHash: principal.avatar_hash,
    })),
  }));
};

export type SpaceAdminWriter = {
  kind: "user" | "service_account";
  id: string;
  name: string;
  avatarHash: string | null;
  /** Their changes in the administration's window. */
  changes: number;
  lastAt: string;
};

/** How many people the open Space names as the ones who write in it. */
const ADMIN_WRITERS = 6;

/** Who changed a Space in the administration's window, most changes first: one statement, at most six. */
export const adminWriters = async (params: { spaceId: string; now?: Date }): Promise<SpaceAdminWriter[]> => {
  const now = params.now ?? new Date();
  const rows = await sql<
    { kind: SpaceAdminWriter["kind"]; id: string; name: string; avatar_hash: string | null; changes: number; last_at: Date }[]
  >`
    SELECT
      e.actor_kind AS kind,
      e.actor_id AS id,
      COALESCE(NULLIF(u.display_name, ''), u.uid, sa.name, '') AS name,
      u.avatar_hash,
      SUM(e.occurrence_count)::int AS changes,
      MAX(e.last_occurred_at) AS last_at
    FROM spaces.activity_events e
    LEFT JOIN auth.users u ON e.actor_kind = 'user' AND u.id = e.actor_id
    LEFT JOIN auth.service_accounts sa ON e.actor_kind = 'service_account' AND sa.id = e.actor_id
    WHERE e.space_id = ${params.spaceId}::uuid
      AND e.actor_kind <> 'system'
      AND e.last_occurred_at >= ${windowStart(now)}
      AND e.last_occurred_at <= ${now}
    GROUP BY e.actor_kind, e.actor_id, u.display_name, u.uid, u.avatar_hash, sa.name
    ORDER BY changes DESC, last_at DESC
    LIMIT ${ADMIN_WRITERS}
  `;
  return rows.map((row) => ({
    kind: row.kind,
    id: row.id,
    name: row.name,
    avatarHash: row.avatar_hash,
    changes: row.changes,
    lastAt: new Date(row.last_at).toISOString(),
  }));
};

/**
 * Get a space by ID
 */
export const get = async (params: { id: string }): Promise<Space | null> => {
  const [row] = await sql<DbSpace[]>`
    SELECT id, name, description, color, ical_token, created_at, updated_at
    FROM spaces.spaces
    WHERE id = ${params.id}
  `;
  return row ? mapToSpace(row) : null;
};

/** What deleting a Space takes away, counted per kind; open as in the sidebar (not finished, not in a done column). */
export type SpaceDeletionScope = { open: number; done: number; tags: number; templates: number };

/** Counts what deleting the Space takes away, in one statement: a count per kind, each on the Space's own rows. */
export const getDeletionScope = async (params: { id: string }): Promise<SpaceDeletionScope> => {
  const [row] = await sql<{ open: number; total: number; tags: number; templates: number }[]>`
    SELECT
      (
        SELECT COUNT(*)::int FROM spaces.items i
        JOIN spaces.columns c ON c.id = i.column_id
        WHERE i.space_id = ${params.id} AND i.completed_at IS NULL AND c.is_done = false
      ) AS open,
      (SELECT COUNT(*)::int FROM spaces.items WHERE space_id = ${params.id}) AS total,
      (SELECT COUNT(*)::int FROM spaces.tags WHERE space_id = ${params.id}) AS tags,
      (SELECT COUNT(*)::int FROM spaces.item_templates WHERE space_id = ${params.id}) AS templates
  `;
  const counts = row ?? { open: 0, total: 0, tags: 0, templates: 0 };
  return { open: counts.open, done: counts.total - counts.open, tags: counts.tags, templates: counts.templates };
};

/**
 * Get a space with its columns and tags
 */
export const getDetail = async (params: { id: string }): Promise<SpaceDetail | null> => {
  const [spaceRow] = await sql<DbSpace[]>`
    SELECT id, name, description, color, ical_token, created_at, updated_at
    FROM spaces.spaces
    WHERE id = ${params.id}
  `;

  if (!spaceRow) return null;

  const columns = await sql<DbColumn[]>`
    SELECT c.id, c.space_id, c.name, c.color, c.rank::text AS rank, c.is_done
    FROM spaces.columns c
    WHERE c.space_id = ${params.id}
    ORDER BY c.rank, c.short_id COLLATE "C"
  `;

  const tags = await sql<DbTag[]>`
    SELECT id, space_id, name, color
    FROM spaces.tags
    WHERE space_id = ${params.id}
    ORDER BY name
  `;
  const [virtualColumns, templates] = await Promise.all([
    listVirtualColumns({ spaceId: params.id }),
    listItemTemplates({ spaceId: params.id }),
  ]);

  return {
    ...mapToSpace(spaceRow),
    virtualColumns,
    columns: columns.map((c) => ({
      id: c.id,
      spaceId: c.space_id,
      name: c.name,
      color: c.color,
      rank: c.rank,
      isDone: c.is_done,
    })),
    tags: tags.map((t) => ({
      id: t.id,
      spaceId: t.space_id,
      name: t.name,
      color: t.color,
    })),
    templates,
  };
};

/**
 * Create a new space with default columns.
 * Automatically grants admin access to the creator.
 */
export const create = async (params: {
  data: CreateSpace;
  creatorId: string;
  actor?: SpaceActivityIdentity;
  locale?: string | null;
}): Promise<MutationResult<Space>> => {
  const { data, creatorId } = params;
  const columns = starterColumns(data.starter ?? "blank", params.locale);

  const row = await withShortIdRetry(["space", "column"], () =>
    sql.begin(async (tx): Promise<DbSpace | null> => {
      const [created] = await tx<DbSpace[]>`
      INSERT INTO spaces.spaces (short_id, name, description, color)
      VALUES (${newShortId()}, ${data.name}, ${data.description ?? null}, ${data.color})
      RETURNING id, name, description, color, ical_token, created_at, updated_at
    `;

      if (!created) return null;

      for (const [index, col] of columns.entries()) {
        await tx`
      INSERT INTO spaces.columns (short_id, space_id, name, color, rank, is_done)
      VALUES (${newShortId()}, ${created.id}, ${col.name}, ${col.color}, ${rank.toDb(rank.atIndex(index))}::bigint, ${col.isDone})
    `;
      }

      return created;
    }),
  );

  if (!row) {
    return { ok: false, error: "Failed to create space", status: 500 };
  }

  const access = await grantSpaceAccess({
    spaceId: row.id,
    principal: { type: "user", userId: creatorId },
    permission: "admin",
  }).catch(async (error: unknown) => {
    await sql`DELETE FROM spaces.spaces WHERE id = ${row.id}::uuid`;
    throw error;
  });
  if (!access.ok) {
    await sql`
      DELETE FROM spaces.spaces
      WHERE id = ${row.id}::uuid
    `;
    return { ok: false, error: access.error.message, status: access.error.status };
  }

  const space = mapToSpace(row);
  try {
    await activity.record({
      spaceId: space.id,
      actor: params.actor ?? { kind: "user", id: creatorId },
      action: "space.created",
    });
  } catch (error) {
    log.warn("Failed to record activity for created space", { spaceId: space.id, error });
  }
  return { ok: true, data: space };
};

/**
 * Update a space
 */
export const update = async (params: { id: string; data: UpdateSpace; actor?: SpaceActivityIdentity }): Promise<MutationResult<Space>> => {
  const { id, data } = params;

  const existing = await get({ id });
  if (!existing) {
    return { ok: false, error: "Space not found", status: 404 };
  }

  const name = data.name ?? existing.name;
  const description = data.description === undefined ? existing.description : data.description;
  const color = data.color ?? existing.color;

  const row = await sql.begin(async (tx) => {
    const [updated] = await tx<DbSpace[]>`
      UPDATE spaces.spaces
      SET name = ${name}, description = ${description}, color = ${color}, updated_at = now()
      WHERE id = ${id}
      RETURNING id, name, description, color, ical_token, created_at, updated_at
    `;
    if (!updated) return null;
    await activity.record(
      {
        spaceId: id,
        actor: params.actor ?? { kind: "system", id: null },
        action: "space.updated",
        bucketStartedAt: new Date(new Date().setUTCMinutes(0, 0, 0)),
      },
      tx,
    );
    await publishSpaceChange(tx, { type: "space.updated", spaceId: id });
    return updated;
  });

  if (!row) {
    return { ok: false, error: "Failed to update space", status: 500 };
  }

  spacesLive.wake();
  return { ok: true, data: mapToSpace(row) };
};

/**
 * Delete a space
 */
export const remove = async (params: { id: string; actorId?: string }): Promise<MutationResult<void>> => {
  const deleted = await sql.begin(async (tx) => {
    const result = await tx`DELETE FROM spaces.spaces WHERE id = ${params.id}`;
    if (result.count > 0) {
      if (params.actorId)
        await audit.record(
          { action: "spaces.delete", outcome: "allowed", actor: { userId: params.actorId }, target: { type: "space", id: params.id } },
          tx,
        );
      await publishSpaceChange(tx, { type: "space.deleted", spaceId: params.id });
    }
    return result.count > 0;
  });
  if (!deleted) {
    return { ok: false, error: "Space not found", status: 404 };
  }
  spacesLive.wake();

  await serviceAccounts.deleteForResource({
    appId: SPACES_APP_ID,
    resourceType: SPACE_RESOURCE_TYPE,
    resourceId: params.id,
  });

  return { ok: true, data: undefined };
};

/**
 * Regenerate the iCal token for a space
 */
export const regenerateICalToken = async (params: { id: string }): Promise<MutationResult<{ icalToken: string }>> => {
  const [row] = await sql<{ ical_token: string }[]>`
    UPDATE spaces.spaces
    SET ical_token = encode(gen_random_bytes(24), 'hex'), updated_at = now()
    WHERE id = ${params.id}
    RETURNING ical_token
  `;

  if (!row) {
    return { ok: false, error: "Space not found", status: 404 };
  }

  return { ok: true, data: { icalToken: row.ical_token } };
};

// ==========================
// GitHub token (link previews)
// ==========================

/** Stores or clears the Space's GitHub token; it is only ever read to fetch link previews. */
export const setGitHubToken = async (params: { id: string; token: string | null }): Promise<MutationResult<{ configured: boolean }>> => {
  const encrypted = params.token === null ? null : await encryptSecret(params.token);
  const [row] = await sql<{ configured: boolean }[]>`
    UPDATE spaces.spaces
    SET github_token_encrypted = ${encrypted}, updated_at = now()
    WHERE id = ${params.id}
    RETURNING github_token_encrypted IS NOT NULL AS configured
  `;
  if (!row) return { ok: false, error: "Space not found", status: 404 };
  return { ok: true, data: { configured: row.configured } };
};

export const hasGitHubToken = async (params: { id: string }): Promise<boolean> => {
  const [row] = await sql<{ configured: boolean }[]>`
    SELECT github_token_encrypted IS NOT NULL AS configured FROM spaces.spaces WHERE id = ${params.id}
  `;
  return row?.configured ?? false;
};

/** The decrypted token for one preview fetch; never leaves the server process. */
export const getGitHubToken = async (params: { id: string }): Promise<string | null> => {
  const [row] = await sql<{ github_token_encrypted: string | null }[]>`
    SELECT github_token_encrypted FROM spaces.spaces WHERE id = ${params.id}
  `;
  if (!row?.github_token_encrypted) return null;
  try {
    const token = await decryptSecret<string>(row.github_token_encrypted);
    return typeof token === "string" && token.length > 0 ? token : null;
  } catch (error) {
    log.warn("Could not decrypt GitHub token", { spaceId: params.id, error });
    return null;
  }
};

/**
 * Get a space by its iCal token (for public iCal feed)
 */
export const getByICalToken = async (params: { token: string }): Promise<Space | null> => {
  const [row] = await sql<DbSpace[]>`
    SELECT id, name, description, color, ical_token, created_at, updated_at
    FROM spaces.spaces
    WHERE ical_token = ${params.token}
  `;
  return row ? mapToSpace(row) : null;
};
