import { sql } from "@k2b/cloud";
import type { MutationResult } from "@k2b/cloud/contracts";
import { createAccess, deleteAccess, hasPermission, type PermissionLevel } from "@k2b/cloud/server";
import { logger, serviceAccounts, get as settingsGet, toPgUuidArray } from "@k2b/cloud/services";
import type { DateContext } from "@k2b/stdlib";
import { publishNotebooksEvent } from "../app-events";
import { isNoteDeletePermission, type NoteDeletePermission } from "../lib/note-delete-permission";
import { buildNoteTitleTemplateContext, renderNoteTitleTemplate, validateNoteTitleTemplate } from "../lib/note-title-template";
import { isPresentationMode, type PresentationMode } from "../lib/presentation-mode";
import { generateUniqueShortId } from "../lib/short-id";
import {
  buildNotebookVisibleAccessCondition,
  getNotebookPermission,
  mayReadAcrossNotebooks,
  NOTEBOOK_RESOURCE_TYPE,
  NOTEBOOKS_APP_ID,
} from "./access";
import * as activity from "./activity";
import * as notes from "./notes";
import { welcomeMarkdown } from "./welcome";
import { invalidated, notebookUpdated, workspaceTransaction } from "./workspace-events";

// ==========================
// Types
// ==========================

export type Notebook = {
  id: string;
  shortId: string;
  name: string;
  description: string | null;
  icon: string | null;
  homepageNoteId: string | null;
  homepageNoteShortId: string | null;
  defaultPresentationMode: PresentationMode;
  defaultNoteTitleTemplate: string;
  noteDeletePermission: NoteDeletePermission;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreateNotebook = {
  name: string;
  description?: string;
  icon?: string;
};

export type UpdateNotebook = {
  name?: string;
  description?: string | null;
  icon?: string | null;
  homepageNoteId?: string | null;
  defaultPresentationMode?: PresentationMode;
  defaultNoteTitleTemplate?: string;
  noteDeletePermission?: NoteDeletePermission;
};

type DbNotebook = {
  id: string;
  short_id: string;
  name: string;
  description: string | null;
  icon: string | null;
  homepage_note_id: string | null;
  homepage_note_short_id: string | null;
  default_presentation_mode: PresentationMode;
  default_note_title_template: string;
  note_delete_permission: NoteDeletePermission;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbNotebookAdmin = DbNotebook & {
  permission_count: number;
};

const log = logger("notebooks:notebooks");

class NotebookCreateRefusal extends Error {
  constructor(readonly result: Extract<MutationResult<Notebook>, { ok: false }>) {
    super(result.error);
  }
}

export type NotebookAdminListItem = Notebook & {
  permissionCount: number;
};

export type NotebookWithPermission = Notebook & {
  permission: Exclude<PermissionLevel, "none">;
};

type DbNotebookWithPermission = DbNotebook & {
  permission_rank: number;
};

// ==========================
// Helpers
// ==========================

/**
 * Converts one `notebooks.notebooks` row into the API-facing `Notebook` model.
 */
const mapToNotebook = (row: DbNotebook): Notebook => ({
  id: row.id,
  shortId: row.short_id,
  name: row.name,
  description: row.description,
  icon: row.icon,
  homepageNoteId: row.homepage_note_id,
  homepageNoteShortId: row.homepage_note_short_id,
  defaultPresentationMode: row.default_presentation_mode,
  defaultNoteTitleTemplate: row.default_note_title_template,
  noteDeletePermission: row.note_delete_permission,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapToNotebookAdminItem = (row: DbNotebookAdmin): NotebookAdminListItem => ({
  ...mapToNotebook(row),
  permissionCount: row.permission_count,
});

const permissionFromRank = (rank: number): Exclude<PermissionLevel, "none"> => (rank >= 3 ? "admin" : rank >= 2 ? "write" : "read");

const mapToNotebookWithPermission = (row: DbNotebookWithPermission): NotebookWithPermission => ({
  ...mapToNotebook(row),
  permission: permissionFromRank(row.permission_rank),
});

const noteExistsInNotebook = async (noteId: string, notebookId: string): Promise<boolean> => {
  const [row] = await sql<{ exists: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM notebooks.notes
      WHERE id = ${noteId}::uuid
        AND notebook_id = ${notebookId}::uuid
    ) AS exists
  `;
  return row?.exists ?? false;
};

// ==========================
// Service
// ==========================

/**
 * Check if an actor has access to a notebook.
 */
export const canAccess = async (params: {
  notebookId: string;
  userId?: string | null;
  serviceAccountId?: string | null;
  requiredLevel?: PermissionLevel;
}): Promise<boolean> => {
  const { notebookId, requiredLevel = "read" } = params;
  const permission = await getNotebookPermission({
    notebookId,
    userId: params.userId ?? null,
    serviceAccountId: params.serviceAccountId ?? null,
  });
  return hasPermission(permission, requiredLevel);
};

/**
 * Get the effective permission level for an actor on a notebook.
 */
export const getPermission = async (params: {
  notebookId: string;
  userId?: string | null;
  serviceAccountId?: string | null;
}): Promise<PermissionLevel> => {
  return getNotebookPermission(params);
};

/**
 * List all notebooks accessible to a user.
 */
export type ListNotebooksParams = {
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  requiredLevel?: PermissionLevel;
  query?: string;
  pagination?: { limit: number; offset: number };
};

export const listWithPermission = async (params: ListNotebooksParams): Promise<{ items: NotebookWithPermission[]; total: number }> => {
  const { userId } = params;
  if (!(await mayReadAcrossNotebooks(params))) return { items: [], total: 0 };
  const principalMatch = buildNotebookVisibleAccessCondition({ userId, serviceAccountId: params.serviceAccountId });
  const boundNotebookId = params.boundNotebookId ?? null;
  const requiredRank = params.requiredLevel === "admin" ? 3 : params.requiredLevel === "write" ? 2 : 1;
  const query = params.query?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${query}%` : null;

  const rows =
    params.pagination === undefined
      ? await sql<DbNotebookWithPermission[]>`
          SELECT
            n.id,
            n.short_id,
            n.name,
            n.description,
            n.icon,
            n.homepage_note_id,
            h.short_id AS homepage_note_short_id,
            n.default_presentation_mode,
            n.default_note_title_template,
            n.note_delete_permission,
            n.created_by,
            n.created_at,
            n.updated_at,
            visible.permission_rank
          FROM notebooks.notebooks n
          LEFT JOIN notebooks.notes h ON h.id = n.homepage_note_id
          JOIN LATERAL (
            SELECT MAX(CASE a.permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END)::int AS permission_rank
            FROM notebooks.notebook_access na
            JOIN auth.access a ON a.id = na.access_id
            WHERE na.notebook_id = n.id
              AND ${principalMatch}
          ) visible ON visible.permission_rank >= ${requiredRank}
          WHERE (${boundNotebookId}::text IS NULL OR n.id::text = ${boundNotebookId})
            AND (
              ${pattern}::text IS NULL
              OR LOWER(n.name) LIKE ${pattern}
              OR LOWER(COALESCE(n.description, '')) LIKE ${pattern}
            )
          ORDER BY LOWER(n.name) ASC, n.created_at ASC
        `
      : await sql<DbNotebookWithPermission[]>`
          SELECT
            n.id,
            n.short_id,
            n.name,
            n.description,
            n.icon,
            n.homepage_note_id,
            h.short_id AS homepage_note_short_id,
            n.default_presentation_mode,
            n.default_note_title_template,
            n.note_delete_permission,
            n.created_by,
            n.created_at,
            n.updated_at,
            visible.permission_rank
          FROM notebooks.notebooks n
          LEFT JOIN notebooks.notes h ON h.id = n.homepage_note_id
          JOIN LATERAL (
            SELECT MAX(CASE a.permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END)::int AS permission_rank
            FROM notebooks.notebook_access na
            JOIN auth.access a ON a.id = na.access_id
            WHERE na.notebook_id = n.id
              AND ${principalMatch}
          ) visible ON visible.permission_rank >= ${requiredRank}
          WHERE (${boundNotebookId}::text IS NULL OR n.id::text = ${boundNotebookId})
            AND (
              ${pattern}::text IS NULL
              OR LOWER(n.name) LIKE ${pattern}
              OR LOWER(COALESCE(n.description, '')) LIKE ${pattern}
            )
          ORDER BY LOWER(n.name) ASC, n.created_at ASC
          LIMIT ${params.pagination.limit}
          OFFSET ${params.pagination.offset}
        `;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM notebooks.notebooks n
    JOIN LATERAL (
      SELECT MAX(CASE a.permission WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 ELSE 0 END)::int AS permission_rank
      FROM notebooks.notebook_access na
      JOIN auth.access a ON a.id = na.access_id
      WHERE na.notebook_id = n.id
        AND ${principalMatch}
    ) visible ON visible.permission_rank >= ${requiredRank}
    WHERE (${boundNotebookId}::text IS NULL OR n.id::text = ${boundNotebookId})
      AND (
        ${pattern}::text IS NULL
        OR LOWER(n.name) LIKE ${pattern}
        OR LOWER(COALESCE(n.description, '')) LIKE ${pattern}
      )
  `;

  return {
    items: rows.map(mapToNotebookWithPermission),
    total: countRow?.count ?? 0,
  };
};

export type NotebookOverviewStats = {
  notebookId: string;
  noteCount: number;
  lastNoteAt: string | null;
};

/** Per-notebook counts for the overview sidebar; one query for the listed notebooks. */
export const overviewStats = async (params: { notebookIds: string[] }): Promise<NotebookOverviewStats[]> => {
  if (params.notebookIds.length === 0) return [];
  const rows = await sql<{ id: string; note_count: number; last_note_at: Date | null }[]>`
    SELECT
      n.id,
      (SELECT COUNT(*)::int FROM notebooks.notes nt WHERE nt.notebook_id = n.id) AS note_count,
      (SELECT nt.updated_at FROM notebooks.notes nt WHERE nt.notebook_id = n.id ORDER BY nt.updated_at DESC, nt.id LIMIT 1) AS last_note_at
    FROM notebooks.notebooks n
    WHERE n.id = ANY(${toPgUuidArray(params.notebookIds)}::uuid[])
  `;
  return rows.map((row) => ({
    notebookId: row.id,
    noteCount: row.note_count,
    lastNoteAt: row.last_note_at?.toISOString() ?? null,
  }));
};

/** Existing list contract without the capability-only permission projection. */
export const list = async (params: ListNotebooksParams): Promise<{ items: Notebook[]; total: number }> => {
  const result = await listWithPermission(params);
  return {
    items: result.items.map(({ permission: _permission, ...notebook }) => notebook),
    total: result.total,
  };
};

/**
 * List all notebooks for admin pages with a permission-entry count.
 */
export const listAdmin = async (params: {
  search?: string;
  pagination: { limit: number; offset: number };
}): Promise<{ items: NotebookAdminListItem[]; total: number }> => {
  const query = params.search?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${query}%` : null;

  const rows = await sql<DbNotebookAdmin[]>`
    SELECT
      n.id,
      n.short_id,
      n.name,
      n.description,
      n.icon,
      n.homepage_note_id,
      h.short_id AS homepage_note_short_id,
      n.default_presentation_mode,
      n.default_note_title_template,
      n.note_delete_permission,
      n.created_by,
      n.created_at,
      n.updated_at,
      COUNT(na.access_id)::int AS permission_count
    FROM notebooks.notebooks n
    LEFT JOIN notebooks.notebook_access na ON na.notebook_id = n.id
    LEFT JOIN notebooks.notes h ON h.id = n.homepage_note_id
    WHERE (
      ${pattern}::text IS NULL
      OR LOWER(n.name) LIKE ${pattern}
    )
    GROUP BY n.id, n.short_id, n.name, n.description, n.icon, n.homepage_note_id, h.short_id,
             n.default_presentation_mode, n.default_note_title_template, n.note_delete_permission, n.created_by, n.created_at, n.updated_at
    ORDER BY LOWER(n.name) ASC, n.created_at ASC
    LIMIT ${params.pagination.limit}
    OFFSET ${params.pagination.offset}
  `;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM notebooks.notebooks n
    WHERE (
      ${pattern}::text IS NULL
      OR LOWER(n.name) LIKE ${pattern}
    )
  `;

  return {
    items: rows.map(mapToNotebookAdminItem),
    total: countRow?.count ?? 0,
  };
};

/** The days the administration looks back on a notebook's activity: one bar each, the last is today. */
export const ADMIN_ACTIVITY_DAYS = 30;
/** How many notebooks an exception names; the count says how many there are in all. */
const ADMIN_NAMED = 2;

/** The calendar days of the administration's window in `timeZone`, counted back from `now`; the last is today. */
type ActivityWindow = { timeZone: string; now?: Date };

export type NotebookAdminSummary = {
  total: number;
  /** Notebooks nobody can reach: no access entry. */
  orphaned: number;
  totalPermissions: number;
  /** Notebooks with any activity in the window. */
  active: number;
  /** Notebooks with activity on each day of the window, oldest first; the last is today. */
  activePerDay: number[];
  /** The first notebooks nobody can reach, by name. */
  orphanedNames: string[];
  /** The first notebooks without activity in the window, by name. */
  quietNames: string[];
};

/**
 * Aggregated admin stats — single SQL roundtrip. Filtered by `search` so the
 * numbers match what the admin sees in the table. Counted in the DB, NOT in
 * the page-bound items array (which only sees the visible page). The activity
 * part is bounded by the matching notebooks times the days of the window.
 */
export const adminSummary = async (params: { search?: string } & ActivityWindow): Promise<NotebookAdminSummary> => {
  const query = params.search?.trim().toLowerCase();
  const pattern = query && query.length > 0 ? `%${query}%` : null;
  const now = params.now ?? new Date();
  const last = ADMIN_ACTIVITY_DAYS - 1;
  const [row] = await sql<
    {
      total: number;
      orphaned: number;
      total_permissions: number;
      active: number;
      active_per_day: number[];
      orphaned_names: string[];
      quiet_names: string[];
    }[]
  >`
    WITH bounds AS (
      SELECT (${now}::timestamptz AT TIME ZONE ${params.timeZone})::date AS today
    ), filtered AS (
      SELECT n.id, n.name, COUNT(na.access_id)::int AS permission_count
      FROM notebooks.notebooks n
      LEFT JOIN notebooks.notebook_access na ON na.notebook_id = n.id
      WHERE (${pattern}::text IS NULL OR LOWER(n.name) LIKE ${pattern})
      GROUP BY n.id
    ), active_days AS (
      SELECT DISTINCT f.id AS notebook_id, bounds.today - (e.last_occurred_at AT TIME ZONE ${params.timeZone})::date AS ago
      FROM filtered f
      CROSS JOIN bounds
      JOIN notebooks.activity_events e
        ON e.notebook_id = f.id
        AND e.last_occurred_at >= ((bounds.today - ${last}::int)::timestamp AT TIME ZONE ${params.timeZone})
      WHERE bounds.today - (e.last_occurred_at AT TIME ZONE ${params.timeZone})::date BETWEEN 0 AND ${last}::int
    )
    SELECT
      (SELECT COUNT(*)::int FROM filtered) AS total,
      (SELECT COUNT(*)::int FROM filtered WHERE permission_count = 0) AS orphaned,
      (SELECT COALESCE(SUM(permission_count), 0)::int FROM filtered) AS total_permissions,
      (SELECT COUNT(DISTINCT notebook_id)::int FROM active_days) AS active,
      ARRAY(
        SELECT COUNT(a.notebook_id)::int
        FROM generate_series(${last}::int, 0, -1) AS day(ago)
        LEFT JOIN active_days a ON a.ago = day.ago
        GROUP BY day.ago
        ORDER BY day.ago DESC
      ) AS active_per_day,
      ARRAY(
        SELECT f.name FROM filtered f WHERE f.permission_count = 0 ORDER BY LOWER(f.name), f.id LIMIT ${ADMIN_NAMED}
      ) AS orphaned_names,
      ARRAY(
        SELECT f.name FROM filtered f
        WHERE NOT EXISTS (SELECT 1 FROM active_days a WHERE a.notebook_id = f.id)
        ORDER BY LOWER(f.name), f.id
        LIMIT ${ADMIN_NAMED}
      ) AS quiet_names
  `;
  return {
    total: row?.total ?? 0,
    orphaned: row?.orphaned ?? 0,
    totalPermissions: row?.total_permissions ?? 0,
    active: row?.active ?? 0,
    activePerDay: Array.from(row?.active_per_day ?? [], Number),
    orphanedNames: Array.from(row?.orphaned_names ?? [], String),
    quietNames: Array.from(row?.quiet_names ?? [], String),
  };
};

/** Who an access entry names, as the administration shows it in a stack: a person, a group, an account, everyone. */
export type NotebookAdminPrincipal = {
  kind: "user" | "group" | "service_account" | "authenticated";
  id: string | null;
  name: string;
  avatarHash: string | null;
};

/** How many of a notebook's access entries a row shows; its count says how many there are in all. */
const ADMIN_STACK = 3;

export type NotebookAdminActivity = {
  notebookId: string;
  noteCount: number;
  /** When anything last happened in the notebook, at any time. */
  lastActivityAt: string | null;
  /** The changes on each day of the administration's window, oldest first; the last is today. */
  changesPerDay: number[];
  /** The first who have access: people first, then groups and accounts, each by name. */
  access: NotebookAdminPrincipal[];
};

type DbAdminPrincipal = { kind: NotebookAdminPrincipal["kind"]; id: string | null; name: string; avatar_hash: string | null };

/**
 * The size, the recent activity and the first who have access of the notebooks on one page of the administration:
 * one statement for the page, bounded by the page's notebooks times the days of the window (and three entries each).
 */
export const adminActivity = async (params: { notebookIds: string[] } & ActivityWindow): Promise<NotebookAdminActivity[]> => {
  if (params.notebookIds.length === 0) return [];
  const now = params.now ?? new Date();
  const last = ADMIN_ACTIVITY_DAYS - 1;
  const rows = await sql<
    { id: string; note_count: number; last_activity_at: Date | null; changes_per_day: number[]; access: DbAdminPrincipal[] | string }[]
  >`
    WITH bounds AS (
      SELECT (${now}::timestamptz AT TIME ZONE ${params.timeZone})::date AS today
    )
    SELECT
      n.id,
      (SELECT COUNT(*)::int FROM notebooks.notes nt WHERE nt.notebook_id = n.id) AS note_count,
      (
        SELECT e.last_occurred_at FROM notebooks.activity_events e
        WHERE e.notebook_id = n.id
        ORDER BY e.last_occurred_at DESC, e.id DESC
        LIMIT 1
      ) AS last_activity_at,
      ARRAY(
        SELECT COALESCE(SUM(e.occurrence_count), 0)::int
        FROM generate_series(${last}::int, 0, -1) AS day(ago)
        LEFT JOIN notebooks.activity_events e
          ON e.notebook_id = n.id
          AND e.last_occurred_at >= ((bounds.today - ${last}::int)::timestamp AT TIME ZONE ${params.timeZone})
          AND bounds.today - (e.last_occurred_at AT TIME ZONE ${params.timeZone})::date = day.ago
        GROUP BY day.ago
        ORDER BY day.ago DESC
      ) AS changes_per_day,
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
          FROM notebooks.notebook_access na
          JOIN auth.access a ON a.id = na.access_id
          LEFT JOIN auth.users u ON u.id = a.user_id
          LEFT JOIN auth.groups g ON g.id = a.group_id
          LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
          WHERE na.notebook_id = n.id AND (a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)
          ORDER BY rank, LOWER(COALESCE(NULLIF(u.display_name, ''), u.uid, g.name, sa.name, ''))
          LIMIT ${ADMIN_STACK}
        ) p
      ), '[]'::json) AS access
    FROM notebooks.notebooks n
    CROSS JOIN bounds
    WHERE n.id = ANY(${toPgUuidArray(params.notebookIds)}::uuid[])
  `;
  return rows.map((row) => ({
    notebookId: row.id,
    noteCount: row.note_count,
    lastActivityAt: row.last_activity_at ? new Date(row.last_activity_at).toISOString() : null,
    changesPerDay: Array.from(row.changes_per_day, Number),
    access: (typeof row.access === "string" ? (JSON.parse(row.access) as DbAdminPrincipal[]) : row.access).map((principal) => ({
      kind: principal.kind,
      id: principal.id,
      name: principal.name,
      avatarHash: principal.avatar_hash,
    })),
  }));
};

export type NotebookAdminWriter = {
  kind: "user" | "service_account";
  id: string;
  name: string;
  avatarHash: string | null;
  /** Their changes in the administration's window. */
  changes: number;
  lastAt: string;
};

/** How many people the detail of a notebook names as the ones who write in it. */
const ADMIN_WRITERS = 6;

/**
 * Who changed a notebook in the administration's window, most changes first: one statement, at most six people.
 */
export const adminWriters = async (params: { notebookId: string } & ActivityWindow): Promise<NotebookAdminWriter[]> => {
  const now = params.now ?? new Date();
  const rows = await sql<
    { kind: NotebookAdminWriter["kind"]; id: string; name: string; avatar_hash: string | null; changes: number; last_at: Date }[]
  >`
    SELECT
      e.actor_kind AS kind,
      e.actor_id AS id,
      COALESCE(NULLIF(u.display_name, ''), u.uid, sa.name, '') AS name,
      u.avatar_hash,
      SUM(e.occurrence_count)::int AS changes,
      MAX(e.last_occurred_at) AS last_at
    FROM notebooks.activity_events e
    LEFT JOIN auth.users u ON e.actor_kind = 'user' AND u.id = e.actor_id
    LEFT JOIN auth.service_accounts sa ON e.actor_kind = 'service_account' AND sa.id = e.actor_id
    WHERE e.notebook_id = ${params.notebookId}::uuid
      AND e.actor_kind <> 'system'
      AND e.last_occurred_at >= (((${now}::timestamptz AT TIME ZONE ${params.timeZone})::date - ${ADMIN_ACTIVITY_DAYS - 1}::int)::timestamp AT TIME ZONE ${params.timeZone})
      AND e.last_occurred_at <= ${now}::timestamptz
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
 * Get a notebook by ID.
 */
export const get = async (params: { id: string }): Promise<Notebook | null> => {
  const [row] = await sql<DbNotebook[]>`
    SELECT
      n.id,
      n.short_id,
      n.name,
      n.description,
      n.icon,
      n.homepage_note_id,
      h.short_id AS homepage_note_short_id,
      n.default_presentation_mode,
      n.default_note_title_template,
      n.note_delete_permission,
      n.created_by,
      n.created_at,
      n.updated_at
    FROM notebooks.notebooks n
    LEFT JOIN notebooks.notes h ON h.id = n.homepage_note_id
    WHERE n.id = ${params.id}::uuid
  `;
  return row ? mapToNotebook(row) : null;
};

/** Resolve the public notebook identity to its internal UUID-backed model. */
export const getByShortId = async (params: { shortId: string }): Promise<Notebook | null> => {
  const [row] = await sql<DbNotebook[]>`
    SELECT
      n.id,
      n.short_id,
      n.name,
      n.description,
      n.icon,
      n.homepage_note_id,
      h.short_id AS homepage_note_short_id,
      n.default_presentation_mode,
      n.default_note_title_template,
      n.note_delete_permission,
      n.created_by,
      n.created_at,
      n.updated_at
    FROM notebooks.notebooks n
    LEFT JOIN notebooks.notes h ON h.id = n.homepage_note_id
    WHERE n.short_id = ${params.shortId}
  `;
  return row ? mapToNotebook(row) : null;
};

/**
 * Create a new notebook.
 * Automatically grants admin access to the creator.
 */
export const create = async (params: {
  data: CreateNotebook;
  creatorId: string;
  seedWelcome?: boolean;
  /** The language of the welcome page, as the person's request; English where it has none of its own. */
  locale?: string;
}): Promise<MutationResult<Notebook>> => {
  const { data, creatorId } = params;
  const seedWelcome = params.seedWelcome ?? true;

  const shortId = await generateUniqueShortId("notebook");
  try {
    const row = await workspaceTransaction(async (tx) => {
      const [row] = await tx<DbNotebook[]>`
    INSERT INTO notebooks.notebooks (short_id, name, description, icon, created_by)
    VALUES (${shortId}, ${data.name}, ${data.description ?? null}, ${data.icon ?? null}, ${creatorId}::uuid)
    RETURNING
      id,
      short_id,
      name,
      description,
      icon,
      homepage_note_id,
      NULL::text AS homepage_note_short_id,
      default_presentation_mode,
      default_note_title_template,
      note_delete_permission,
      created_by,
      created_at,
      updated_at
  `;
      if (!row) throw new NotebookCreateRefusal({ ok: false, error: "Failed to create notebook", status: 500 });
      const access = await createAccess({ principal: { type: "user", userId: creatorId }, permission: "admin" }, tx);
      if (!access.ok) throw new NotebookCreateRefusal({ ok: false, error: access.error.message, status: access.error.status });
      await tx`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${row.id}::uuid, ${access.data.id}::uuid)`;
      await activity.record({ notebookId: row.id, actor: { kind: "user", id: creatorId }, action: "notebook.created" }, tx);
      await publishNotebooksEvent(tx, "notebook.created", row.short_id, row.short_id);
      if (seedWelcome) {
        const created = await notes.create({
          data: { notebookId: row.id, contentMd: welcomeMarkdown(params.locale) },
          creatorId,
          exactContent: true,
          tx,
        });
        if (!created.ok) throw new NotebookCreateRefusal(created);
      }
      await invalidated({ notebookId: row.id, reason: "permissions", scopes: ["permissions"] }, tx);
      await notebookUpdated({ id: row.id }, tx);
      return row;
    });

    const notebook = mapToNotebook(row);
    return { ok: true, data: notebook };
  } catch (error) {
    if (error instanceof NotebookCreateRefusal) return error.result;
    throw error;
  }
};

/**
 * Update a notebook.
 */
export const update = async (params: { id: string; data: UpdateNotebook; dateConfig?: DateContext }): Promise<MutationResult<Notebook>> => {
  const { id, data } = params;

  const existing = await get({ id });
  if (!existing) {
    return { ok: false, error: "Notebook not found", status: 404 };
  }

  const name = data.name ?? existing.name;
  const description = data.description === undefined ? existing.description : data.description;
  const icon = data.icon === undefined ? existing.icon : data.icon;
  const homepageNoteId = data.homepageNoteId === undefined ? existing.homepageNoteId : data.homepageNoteId;
  const defaultPresentationMode = data.defaultPresentationMode ?? existing.defaultPresentationMode;
  if (!isPresentationMode(defaultPresentationMode)) {
    return { ok: false, error: "Invalid default presentation mode", status: 400 };
  }
  const defaultNoteTitleTemplate = data.defaultNoteTitleTemplate ?? existing.defaultNoteTitleTemplate;
  if (data.noteDeletePermission !== undefined && !isNoteDeletePermission(data.noteDeletePermission)) {
    return { ok: false, error: "Invalid note delete permission", status: 400 };
  }

  const syntax = validateNoteTitleTemplate(defaultNoteTitleTemplate);
  if (!syntax.ok) return { ok: false, error: syntax.error, status: 400 };
  try {
    const dateConfig =
      params.dateConfig ??
      ({
        timeZone: "UTC",
        locale: String((await settingsGet<string>("app.locale")) || "").trim() || "en",
        firstDayOfWeek: 1,
      } satisfies DateContext);
    renderNoteTitleTemplate(
      defaultNoteTitleTemplate,
      buildNoteTitleTemplateContext({
        notebook: { id: existing.shortId, name },
        note: { id: "preview", depth: 0 },
        dateConfig,
      }),
    );
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid default note title template", status: 400 };
  }

  if (homepageNoteId && !(await noteExistsInNotebook(homepageNoteId, id))) {
    return { ok: false, error: "Homepage note not found", status: 404 };
  }

  // Only an explicit change writes the deletion rule, so an update from a stale snapshot cannot undo an admin's choice.
  const row = await workspaceTransaction(async (tx) => {
    const [before] = await tx<DbNotebook[]>`SELECT * FROM notebooks.notebooks WHERE id = ${id}::uuid FOR UPDATE`;
    const [row] = await tx<DbNotebook[]>`
    UPDATE notebooks.notebooks
    SET name = ${name},
        description = ${description},
        icon = ${icon},
        homepage_note_id = ${homepageNoteId}::uuid,
        default_presentation_mode = ${defaultPresentationMode},
        default_note_title_template = ${defaultNoteTitleTemplate},
        note_delete_permission = COALESCE(${data.noteDeletePermission ?? null}::text, note_delete_permission),
        updated_at = now()
    WHERE id = ${id}::uuid
    RETURNING
      id,
      short_id,
      name,
      description,
      icon,
      homepage_note_id,
      NULL::text AS homepage_note_short_id,
      default_presentation_mode,
      default_note_title_template,
      note_delete_permission,
      created_by,
      created_at,
      updated_at
  `;
    if (
      row &&
      before &&
      (before.name !== row.name ||
        before.description !== row.description ||
        before.icon !== row.icon ||
        before.homepage_note_id !== row.homepage_note_id ||
        before.default_presentation_mode !== row.default_presentation_mode ||
        before.default_note_title_template !== row.default_note_title_template ||
        before.note_delete_permission !== row.note_delete_permission)
    ) {
      await publishNotebooksEvent(tx, "notebook.updated", row.short_id, row.short_id);
    }
    if (row) await notebookUpdated({ id: row.id }, tx);
    return row;
  });

  if (!row) {
    return { ok: false, error: "Failed to update notebook", status: 500 };
  }

  const notebook = (await get({ id: row.id })) ?? mapToNotebook(row);
  return { ok: true, data: notebook };
};

/**
 * Delete a notebook.
 */
export const remove = async (params: { id: string }): Promise<MutationResult<void>> => {
  const accessEntries = await sql<
    { id: string }[]
  >`SELECT access_id AS id FROM notebooks.notebook_access WHERE notebook_id=${params.id}::uuid`;
  const result = await workspaceTransaction(async (tx) => {
    const result = await tx`DELETE FROM notebooks.notebooks WHERE id = ${params.id}::uuid`;
    if (result.count > 0)
      await invalidated({ notebookId: params.id, reason: "bulk", scopes: ["notebook", "tree", "tags", "references", "permissions"] }, tx);
    return result;
  });

  if (result.count === 0) {
    return { ok: false, error: "Notebook not found", status: 404 };
  }

  for (const entry of accessEntries) {
    const deleted = await deleteAccess({ id: entry.id });
    if (!deleted.ok && deleted.error.status !== 404) {
      log.error("Failed to remove notebook access entry", {
        notebookId: params.id,
        accessId: entry.id,
        error: deleted.error.message,
      });
    }
  }

  await serviceAccounts.deleteForResource({
    appId: NOTEBOOKS_APP_ID,
    resourceType: NOTEBOOK_RESOURCE_TYPE,
    resourceId: params.id,
  });

  return { ok: true, data: undefined };
};
