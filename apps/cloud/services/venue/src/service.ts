import { busyOnLockConflict, resourceEnded, sql } from "@k2b/cloud";
import {
  type AccessEntry,
  accessAtRest,
  authorizedId,
  buildAccessPrincipalCondition,
  buildAccessPrincipalPermission,
  deleteAccess,
  ensureManagerRemains,
  err,
  fail,
  hasPermission,
  lockAccessMutationAuthority,
  ok,
  type PermissionContext,
  type PermissionLevel,
  type Principal,
  type Result,
  resolveDisplayNames,
  serviceAccountOwnerWordSql,
  updateAccess,
} from "@k2b/cloud/server";
import { coreSettings, isUniqueViolation, logger, toPgUuidArray } from "@k2b/cloud/services";
import { stripImageDataUrlMetadata } from "@k2b/cloud/services/image-metadata";
import { type PgError, parsePgJsonRecord } from "@k2b/cloud/services/postgres";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import { dates } from "@k2b/stdlib";
import type { SQLQuery, TransactionSQL } from "bun";
import type { z } from "zod";
import type { VenueAccessScope, VenuePermissions } from "./access-control";
import { buildPublicAvailability, OPEN_STATE_DAYS, openStateAt, templateOccursOn } from "./availability";
import type {
  DateOverride,
  DateOverrideInput,
  FeedbackEntry,
  FeedbackInputSchema,
  FeedbackSummary,
  FreeSignupInputSchema,
  OpeningRule,
  OpeningRuleInput,
  PublicSection,
  PublicSectionInput,
  PublicSectionPatch,
  PublicStatus,
  ScheduleOutlook,
  ShiftAssignment,
  ShiftTemplate,
  ShiftTemplateInput,
  TemplateSignupInputSchema,
  UpcomingShifts,
  UpcomingSlot,
  Venue,
  VenueDashboard,
  VenueInput,
  VenueOpenState,
  VenueTemplateCreateInput,
  VenueTemplateSummary,
} from "./contracts";
import {
  ALREADY_SIGNED_UP,
  FEEDBACK_LOW_RATING,
  FEEDBACK_PAGE_SIZE,
  MAX_PUBLIC_MENU_ITEMS,
  MAX_PUBLIC_SECTIONS,
  MENU_IMAGE_INVALID,
  MENU_ITEM_LIMIT,
  PUBLIC_EXCEPTION_DAYS,
  PUBLIC_SECTION_LIMIT,
  PublicSectionInputSchema,
  publicMenuItemCount,
  SCHEDULE_OUTLOOK_DAYS,
  SHIFT_ENDED,
  SHIFT_FULL,
  ShiftTemplateInputSchema,
  VENUE_PAGE_MAX,
} from "./contracts";
import { withShortIdDb } from "./lib/short-id";
import { venueMessages } from "./messages";
import { isInNoticeWindow, type NoticeWindow, noticeWindowDays } from "./notice-window";
import { venueDenied, venueRule } from "./permissions";
import { capPublicSections, filterPublicMenuSections } from "./public-menu";
import { giveAccess, removeAllAccess, venueRef } from "./service/access-entries";
import {
  enqueueMenuImageCleanup,
  foreignMenuImageIndex,
  keepMenuImageUploads,
  type MenuImageLocation,
  menuImageLocation,
  menuImagePrefix,
  notifyMenuImageCleanup,
  releaseMenuImages,
  sectionImageKeys,
  storeMenuImages,
  unreferencedMenuImageKeys,
  withMenuImageAddresses,
} from "./service/menu-images";
import * as publicProjection from "./service/public-projection";
import { resolvePublicId, resolvePublicIds, resolveVenuePublicId } from "./service/public-resources";
import { getVenueTemplate, listVenueTemplates as localizedVenueTemplates } from "./templates";
import { TODAY_SHIFTS_READ } from "./today-view";

const log = logger("venue:service");

type DbVenue = {
  id: string;
  short_id: string;
  slug: string;
  name: string;
  icon: string;
  description: string | null;
  timezone: string;
  open_mode: Venue["openMode"];
  signup_mode: Venue["signupMode"];
  public_enabled: boolean;
  feedback_enabled: boolean;
  accent_color: string;
  logo_base64: string | null;
  banner_base64: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbOpeningRule = {
  id: string;
  short_id: string;
  venue_id: string;
  weekday: number;
  start_time: string;
  end_time: string;
  note: string | null;
  position: number;
  created_at: Date;
  updated_at: Date;
};

type DbDateOverride = {
  id: string;
  short_id: string;
  venue_id: string;
  date: string | Date;
  kind: "closed" | "open";
  start_time: string | null;
  end_time: string | null;
  note: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbShiftTemplate = {
  id: string;
  short_id: string;
  venue_id: string;
  weekday: number;
  date: string | Date | null;
  title: string;
  start_time: string;
  end_time: string;
  min_people: number;
  max_people: number | null;
  require_target_for_opening: boolean;
  active: boolean;
  created_at: Date;
  updated_at: Date;
};

type DbShiftAssignment = {
  id: string;
  short_id: string;
  venue_id: string;
  template_id: string | null;
  /** Joined from the template, which may be inactive; `null` for free time. */
  template_title: string | null;
  user_id: string;
  user_display_name: string | null;
  starts_at: Date;
  ends_at: Date;
  note: string | null;
  created_at: Date;
  updated_at: Date;
};

type DbShiftAssignmentSummary = {
  template_id: string | null;
  starts_at: Date;
  ends_at: Date;
  assigned_count: number;
  current_user_assignment_id: string | null;
};

export type ShiftAssignmentSummary = {
  templateId: string | null;
  startsAt: string;
  endsAt: string;
  assignedCount: number;
  currentUserAssignmentId: string | null;
};

type InternalUpcomingSlot = UpcomingSlot & { key: string };
export type InternalVenueDashboard = Omit<VenueDashboard, "slots"> & { slots: InternalUpcomingSlot[] };
export type UpcomingSlotSummary = Omit<UpcomingSlot, "assignments"> & {
  key: string;
  currentUserAssignmentId: string | null;
};

type DbPublicSection = {
  id: string;
  short_id: string;
  venue_id: string;
  kind: PublicSection["kind"];
  title: string;
  content: Record<string, unknown> | string | null;
  enabled: boolean;
  position: number;
  created_at: Date;
  updated_at: Date;
};

type DbFeedbackEntry = {
  id: string;
  venue_id: string;
  rating: number;
  comment: string | null;
  created_at: Date;
};

type UserLike = {
  id: string;
};

type VenueAccessSubject = {
  subject: VenueAccessScope["subject"];
  credentialCeiling?: PermissionLevel;
};

type ResultError = Extract<Result<unknown>, { ok: false }>["error"];
type SqlClient = typeof sql;

class TemplateError extends Error {
  constructor(public readonly resultError: ResultError) {
    super(resultError.message);
  }
}

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  none: 0,
  read: 1,
  write: 2,
  admin: 3,
};

const minPermission = (a: PermissionLevel, b: PermissionLevel): PermissionLevel => (PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b);

const toAccessSubject = (subject: UserLike | VenueAccessSubject): VenueAccessSubject =>
  "subject" in subject
    ? subject
    : {
        subject: { type: "user", userId: subject.id },
        credentialCeiling: "admin",
      };

const toDateKey = (value: string | Date): string => {
  if (value instanceof Date) return dates.formatDateKey(value, { timeZone: "UTC" });
  return value.slice(0, 10);
};

const toTime = (value: string | null): string | null => (value ? value.slice(0, 5) : null);

const mapVenue = (row: DbVenue, permission?: PermissionLevel): Venue => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  icon: row.icon || "ti ti-building-carousel",
  description: row.description,
  timezone: row.timezone,
  openMode: row.open_mode,
  signupMode: row.signup_mode,
  publicEnabled: row.public_enabled,
  feedbackEnabled: row.feedback_enabled,
  accentColor: row.accent_color,
  logoBase64: row.logo_base64,
  bannerBase64: row.banner_base64,
  permission,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapOpeningRule = (row: DbOpeningRule): OpeningRule => ({
  id: row.id,
  venueId: row.venue_id,
  weekday: row.weekday,
  startTime: toTime(row.start_time) ?? "00:00",
  endTime: toTime(row.end_time) ?? "00:00",
  note: row.note,
  position: row.position,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapOverride = (row: DbDateOverride): DateOverride => ({
  id: row.id,
  venueId: row.venue_id,
  date: toDateKey(row.date),
  kind: row.kind,
  startTime: toTime(row.start_time),
  endTime: toTime(row.end_time),
  note: row.note,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapTemplate = (row: DbShiftTemplate): ShiftTemplate => ({
  id: row.id,
  venueId: row.venue_id,
  weekday: row.weekday,
  date: row.date === null ? null : toDateKey(row.date),
  title: row.title,
  startTime: toTime(row.start_time) ?? "00:00",
  endTime: toTime(row.end_time) ?? "00:00",
  minPeople: row.min_people,
  maxPeople: row.max_people,
  requireTargetForOpening: row.require_target_for_opening,
  active: row.active,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapAssignment = (row: DbShiftAssignment): ShiftAssignment => ({
  id: row.id,
  venueId: row.venue_id,
  templateId: row.template_id,
  templateTitle: row.template_title,
  userId: row.user_id,
  userDisplayName: row.user_display_name ?? "Unknown user",
  startsAt: row.starts_at.toISOString(),
  endsAt: row.ends_at.toISOString(),
  note: row.note,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapSection = (row: DbPublicSection): PublicSection => ({
  id: row.id,
  venueId: row.venue_id,
  kind: row.kind,
  title: row.title,
  content: parsePgJsonRecord(row.content) ?? {},
  enabled: row.enabled,
  position: row.position,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const mapFeedback = (row: DbFeedbackEntry): FeedbackEntry => ({
  venueId: row.venue_id,
  rating: row.rating,
  comment: row.comment,
  createdAt: row.created_at.toISOString(),
});

const slugify = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "venue";

const resolveAvailableVenueSlug = async (baseSlug: string): Promise<string> => {
  const base = slugify(baseSlug);
  const rows = await sql<{ slug: string }[]>`
    SELECT slug FROM venue.venues
    WHERE slug = ${base} OR slug LIKE ${`${base}-%`}
  `;
  const existing = new Set(rows.map((row) => row.slug));
  if (!existing.has(base)) return base;

  for (let suffix = 2; suffix < 10_000; suffix++) {
    const suffixPart = `-${suffix}`;
    const candidate = `${base.slice(0, 80 - suffixPart.length)}${suffixPart}`;
    if (!existing.has(candidate)) return candidate;
  }

  return `${base.slice(0, 67)}-${crypto.randomUUID().slice(0, 12)}`;
};

const localDateKey = (instant: Date, timezone: string): string => dates.formatDateKey(instant, { timeZone: timezone });

const localWeekday = (dateKey: string): number => {
  const day = new Date(`${dateKey}T12:00:00Z`).getUTCDay();
  return day === 0 ? 0 : day;
};

/** The instant of a venue clock time on `date`; `24:00` ends the day, at the next day's midnight. */
const instantFor = (date: string, time: string, timezone: string): Date =>
  time === "24:00"
    ? instantFor(dateKeyAfterDays(date, 1, timezone), "00:00", timezone)
    : new Date(dates.zonedDateTimeToInstant(`${date}T${time}`, timezone, { disambiguation: "compatible" }));

const endInstantFor = (date: string, startTime: string, endTime: string, timezone: string): Date => {
  const endDate = endTime <= startTime ? dateKeyAfterDays(date, 1, timezone) : date;
  return instantFor(endDate, endTime, timezone);
};

const dateKeyAfterDays = (date: string, days: number, timezone: string): string =>
  dates.formatDateKey(new Date(instantFor(date, "12:00", timezone).getTime() + days * 86_400_000), { timeZone: timezone });

const escapeIcs = (value: string): string => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");

const icsDate = (date: Date): string =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

type AccessListOptions = {
  /** Leaves out the service accounts of the venue itself, which the section "Service accounts" shows. */
  withoutOwnAccounts?: boolean;
};

/** The venue's grants without display names; pass the transaction that locked the venue to read them for a change. */
const readAccessEntries = async (venueId: string, db: SqlClient = sql, options: AccessListOptions = {}): Promise<AccessEntry[]> => {
  const rows = await db<
    {
      access_id: string;
      user_id: string | null;
      group_id: string | null;
      service_account_id: string | null;
      authenticated_only: boolean;
      permission: PermissionLevel;
      created_at: Date;
      service_account_owner: AccessEntry["serviceAccountOwner"] | null;
      at_rest: boolean;
    }[]
  >`
    SELECT a.id AS access_id, a.user_id, a.group_id, a.service_account_id, a.authenticated_only, a.permission, a.created_at,
           ${serviceAccountOwnerWordSql()} AS service_account_owner, ${accessAtRest()} AS at_rest
    FROM venue.venue_access va
    JOIN venue.venues v ON v.id = va.venue_id
    JOIN auth.access a ON a.id = va.access_id
    LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
    WHERE va.venue_id = ${venueId}::uuid
      AND (${!options.withoutOwnAccounts} OR (sa.owned_by_type = ${venueRef("").type} AND sa.owned_by_id = v.short_id) IS NOT TRUE)
    ORDER BY a.created_at
  `;

  return rows.map((row) => ({
    id: row.access_id,
    principal: row.user_id
      ? { type: "user", userId: row.user_id }
      : row.group_id
        ? { type: "group", groupId: row.group_id }
        : row.service_account_id
          ? { type: "service_account", serviceAccountId: row.service_account_id }
          : row.authenticated_only
            ? { type: "authenticated" }
            : { type: "public" },
    permission: row.permission,
    ...(row.at_rest ? { atRest: true as const } : {}),
    createdAt: row.created_at.toISOString(),
    serviceAccountOwner: row.service_account_owner ?? undefined,
  }));
};

const readResolvedAccess = async (venueId: string, permission: PermissionLevel, options?: AccessListOptions): Promise<AccessEntry[]> =>
  resolveDisplayNames(await readAccessEntries(venueId, sql, options), { permission });

const listAccess = async (
  targetId: string,
  permissions: PermissionContext,
  options?: AccessListOptions,
): Promise<Result<AccessEntry[]>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return ok(await readResolvedAccess(venueId, "admin", options));
};

const createOwnerAccessInTx = async (tx: SqlClient, userId: string): Promise<Result<{ id: string }>> => {
  const [user] = await tx<{ id: string }[]>`SELECT id FROM auth.users WHERE id = ${userId}::uuid`;
  if (!user) return fail(err.notFound("User"));

  const [row] = await tx<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission)
    VALUES (${userId}::uuid, 'admin'::auth.permission_level)
    RETURNING id
  `;
  return row ? ok({ id: row.id }) : fail(err.internal("Failed to create access entry"));
};

const venueSearchPattern = (query: string | null | undefined): string | null => {
  const value = query?.trim();
  return value ? `%${value.replace(/([\\%_])/g, "\\$1")}%` : null;
};

/**
 * One page of the venues the subject can read, each with the subject's permission on it, in one statement
 * whatever the page size. The permission is the highest of the subject's grants on the venue, capped by a service
 * account's scopes, using the same credential ceiling as the entry resolver.
 */
const readAccessibleVenues = async (
  subjectInput: UserLike | VenueAccessSubject,
  page: {
    search: (pattern: string) => SQLQuery;
    order: () => SQLQuery;
    summary: boolean;
    query?: string | null;
    limit: number;
    offset: number;
  },
): Promise<Venue[]> => {
  const subject = toAccessSubject(subjectInput);
  const cap = subject.credentialCeiling ?? (subject.subject.type === "service_account" ? "none" : "admin");
  if (cap === "none") return [];

  const columns = {
    userId: sql`a.user_id`,
    groupId: sql`a.group_id`,
    serviceAccountId: sql`a.service_account_id`,
    authenticatedOnly: sql`a.authenticated_only`,
    basisId: sql`a.basis_id`,
    basisInherited: sql`a.basis_inherited`,
    permission: sql`a.permission`,
  };
  const principalMatch = buildAccessPrincipalCondition({ subject: subject.subject, columns });
  const level = buildAccessPrincipalPermission({ subject: subject.subject, columns });
  const pattern = venueSearchPattern(page.query);
  const images = page.summary ? sql`NULL::text AS logo_base64, NULL::text AS banner_base64` : sql`v.logo_base64, v.banner_base64`;
  const rows = await sql<(DbVenue & { permission: PermissionLevel })[]>`
    WITH granted AS (
      SELECT va.venue_id, max(CASE ${level} WHEN 'admin' THEN 3 WHEN 'write' THEN 2 WHEN 'read' THEN 1 END) AS rank
      FROM venue.venue_access va
      JOIN auth.access a ON a.id = va.access_id
      WHERE a.permission <> 'none' AND ${principalMatch}
      GROUP BY va.venue_id
    )
    SELECT
      v.id, v.slug, v.name, v.icon, v.description, v.timezone, v.open_mode, v.signup_mode,
      v.public_enabled, v.feedback_enabled, v.accent_color, ${images}, v.created_at, v.updated_at,
      (ARRAY['read', 'write', 'admin'])[g.rank] AS permission
    FROM granted g
    JOIN venue.venues v ON v.id = g.venue_id
    WHERE ${pattern === null ? sql`true` : page.search(pattern)}
    ORDER BY ${page.order()}
    LIMIT ${page.limit}
    OFFSET ${page.offset}
  `;
  return rows.map((row) => mapVenue(row, minPermission(row.permission, cap)));
};

/**
 * One page of the venues the subject can read, newest first. The order rests on what never changes, so paging
 * with `offset` misses and repeats no venue while venues are renamed or edited. `summary` leaves out the images.
 */
const listVenues = (
  subject: UserLike | VenueAccessSubject,
  page: { limit: number; offset?: number; query?: string | null; summary?: boolean },
): Promise<Venue[]> =>
  readAccessibleVenues(subject, {
    search: (pattern) => sql`(v.name ILIKE ${pattern} ESCAPE '\\' OR v.slug ILIKE ${pattern} ESCAPE '\\')`,
    order: () => sql`v.created_at DESC, v.id`,
    summary: page.summary ?? false,
    query: page.query,
    limit: Math.min(VENUE_PAGE_MAX, Math.max(1, page.limit)),
    offset: Math.max(0, page.offset ?? 0),
  });

type VenueDiscoveryOptions = {
  query?: string | null;
  limit?: number;
  offset?: number;
};

const discoverVenues = (subject: UserLike | VenueAccessSubject, options: VenueDiscoveryOptions = {}): Promise<Venue[]> =>
  readAccessibleVenues(subject, {
    search: (pattern) =>
      sql`(v.name ILIKE ${pattern} ESCAPE '\\' OR v.slug ILIKE ${pattern} ESCAPE '\\' OR COALESCE(v.description, '') ILIKE ${pattern} ESCAPE '\\')`,
    order: () => sql`v.name, v.id`,
    summary: true,
    query: options.query,
    limit: Math.min(101, Math.max(1, options.limit ?? 25)),
    offset: Math.max(0, options.offset ?? 0),
  });

const discoverPublicVenues = async (options: VenueDiscoveryOptions = {}): Promise<Venue[]> => {
  const pattern = venueSearchPattern(options.query);
  const limit = Math.min(101, Math.max(1, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);
  const rows = await sql<DbVenue[]>`
    SELECT
      v.id, v.slug, v.name, v.icon, v.description, v.timezone, v.open_mode, v.signup_mode,
      v.public_enabled, v.feedback_enabled, v.accent_color,
      NULL::text AS logo_base64, NULL::text AS banner_base64,
      v.created_at, v.updated_at
    FROM venue.venues v
    WHERE v.public_enabled = true
      AND (${pattern}::text IS NULL OR v.name ILIKE ${pattern} ESCAPE '\\' OR v.slug ILIKE ${pattern} ESCAPE '\\'
        OR COALESCE(v.description, '') ILIKE ${pattern} ESCAPE '\\')
    ORDER BY v.name, v.id
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  return rows.map((row) => mapVenue(row));
};

const getVenue = async (id: string): Promise<Venue | null> => {
  const [row] = await sql<DbVenue[]>`SELECT * FROM venue.venues WHERE id = ${id}::uuid`;
  if (!row) return null;
  return mapVenue(row);
};

/** Private reads require a venue proof. The public path is constrained by SQL. */
const readVenue = async (
  input: { id: string; permissions: PermissionContext },
  options: { summary?: boolean; allowPublic?: boolean } = {},
): Promise<Result<Venue>> => {
  const { id: targetId, permissions } = input;
  const permission = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!permission.ok && !options.allowPublic) return permission;
  const id = permission.ok ? authorizedId(permission.data, venueRule, "read") : targetId;
  const images = options.summary ? sql`NULL::text AS logo_base64, NULL::text AS banner_base64` : sql`v.logo_base64, v.banner_base64`;
  const [row] = await sql<DbVenue[]>`
    SELECT v.id, v.slug, v.name, v.icon, v.description, v.timezone, v.open_mode, v.signup_mode,
      v.public_enabled, v.feedback_enabled, v.accent_color, ${images}, v.created_at, v.updated_at
    FROM venue.venues v
    WHERE v.id = ${id}::uuid AND (${permission.ok} OR v.public_enabled = true)
  `;
  return row ? ok(mapVenue(row, await permissions.level(venueRule, id))) : fail(err.notFound("Venue"));
};

const getVenueSummary = async (id: string): Promise<Venue | null> => {
  const [row] = await sql<DbVenue[]>`
    SELECT
      v.id, v.slug, v.name, v.icon, v.description, v.timezone, v.open_mode, v.signup_mode,
      v.public_enabled, v.feedback_enabled, v.accent_color,
      NULL::text AS logo_base64, NULL::text AS banner_base64,
      v.created_at, v.updated_at
    FROM venue.venues v
    WHERE v.id = ${id}::uuid
  `;
  if (!row) return null;
  return mapVenue(row);
};

const getVenueByShortId = async (shortId: string): Promise<Venue | null> => {
  const id = await resolvePublicId("venues", shortId);
  return id ? getVenue(id) : null;
};

const createVenueInTx = async (tx: SqlClient, input: VenueInput, user: UserLike): Promise<Result<Venue>> => {
  const rows = await withShortIdDb(
    tx,
    "venue",
    (db, shortId) => db<DbVenue[]>`
      INSERT INTO venue.venues (
        short_id, slug, name, icon, description, timezone, open_mode, signup_mode, public_enabled,
        feedback_enabled, accent_color, logo_base64, banner_base64
      )
      VALUES (
        ${shortId}, ${slugify(input.slug)}, ${input.name.trim()}, ${input.icon || "ti ti-building-carousel"}, ${input.description?.trim() || null},
        ${input.timezone || "Europe/Berlin"}, ${input.openMode}, ${input.signupMode},
        ${input.publicEnabled}, ${input.feedbackEnabled}, ${input.accentColor},
        ${input.logoBase64 ? stripImageDataUrlMetadata(input.logoBase64) : null}, ${input.bannerBase64 ? stripImageDataUrlMetadata(input.bannerBase64) : null}
      )
      RETURNING *
    `,
  );
  const row = rows[0];
  if (!row) return fail(err.internal("Failed to create venue"));

  const access = await createOwnerAccessInTx(tx, user.id);
  if (!access.ok) return access;

  await tx`
      INSERT INTO venue.venue_access (venue_id, access_id)
      VALUES (${row.id}::uuid, ${access.data.id}::uuid)
    `;
  log.info("Venue created", { venueId: row.id, userId: user.id });
  return ok(mapVenue(row, "admin"));
};

/** Every venue needs its own slug; the database enforces it with this constraint. */
const VENUE_SLUG_CONSTRAINT = "venues_slug_key";
const venueSlugTaken = () => fail(err.conflict("Venue slug already exists"));

const createVenue = async (input: VenueInput, user: UserLike): Promise<Result<Venue>> => {
  try {
    return await sql.begin((tx) => createVenueInTx(tx, input, user));
  } catch (error) {
    if (isUniqueViolation(error, VENUE_SLUG_CONSTRAINT)) return venueSlugTaken();
    throw error;
  }
};

const listVenueTemplates = (locale?: string): VenueTemplateSummary[] => localizedVenueTemplates(locale);

const requireTemplateResult = <T>(result: Result<T>): T => {
  if (!result.ok) throw new TemplateError(result.error);
  return result.data;
};

const instantiateVenueTemplate = async (
  templateId: string,
  input: VenueTemplateCreateInput,
  user: UserLike,
  locale?: string,
): Promise<Result<Venue>> => {
  const template = getVenueTemplate(templateId, locale);
  if (!template) return fail(err.notFound("Template"));

  const name = input.name?.trim() || template.venue.name;
  // A slug someone chose is used as is, and a taken one is a conflict as for a blank venue; only a slug derived
  // from the name moves on to a free variant.
  const slug = input.slug ?? (await resolveAvailableVenueSlug(name || template.venue.slug));

  try {
    return await sql.begin(async (tx) => {
      const venue = await createVenueInTx(
        tx,
        {
          ...template.venue,
          name,
          slug,
        },
        user,
      );
      if (!venue.ok) return venue;

      for (const rule of template.openingRules) {
        requireTemplateResult(await createOpeningRuleInTx(tx, venue.data.id, rule));
      }
      for (const shift of template.shifts) {
        requireTemplateResult(await createTemplateInTx(tx, venue.data.id, shift));
      }
      for (const [index, section] of template.sections.entries()) {
        requireTemplateResult(
          await createSectionInTx(tx, venue.data.id, { ...section, position: index + 1 }, await lockSectionTotals(tx, venue.data.id)),
        );
      }
      return venue;
    });
  } catch (error) {
    if (isUniqueViolation(error, VENUE_SLUG_CONSTRAINT)) return venueSlugTaken();
    log.error("Venue template instantiation failed", {
      templateId,
      error,
    });
    if (error instanceof TemplateError) return fail(error.resultError);
    return fail(err.internal("Could not create venue from template."));
  }
};

const createOpeningRuleInTx = async (tx: SqlClient, venueId: string, input: OpeningRuleInput): Promise<Result<OpeningRule>> => {
  const rows = await withShortIdDb(
    tx,
    "openingRule",
    (db, shortId) => db<DbOpeningRule[]>`
    INSERT INTO venue.opening_rules (short_id, venue_id, weekday, start_time, end_time, note)
    VALUES (${shortId}, ${venueId}::uuid, ${input.weekday}, ${input.startTime}::time, ${input.endTime}::time, ${input.note?.trim() || null})
    RETURNING *
  `,
  );
  const row = rows[0];
  return row ? ok(mapOpeningRule(row)) : fail(err.internal("Failed to create opening rule"));
};

/** Dates may be planned from today through 366 days ahead in the venue's time zone. */
const validateTemplateDate = async (tx: SqlClient, venueId: string, date: string): Promise<Result<void>> => {
  const [venue] = await tx<Pick<DbVenue, "timezone">[]>`SELECT timezone FROM venue.venues WHERE id = ${venueId}::uuid`;
  if (!venue) return fail(err.notFound("Venue"));
  const today = localDateKey(new Date(), venue.timezone);
  if (date < today || date > dateKeyAfterDays(today, 366, venue.timezone)) {
    return fail(err.badInput("A one-off shift must be from today through 366 days ahead in the venue's time zone"));
  }
  return ok();
};

const createTemplateInTx = async (tx: SqlClient, venueId: string, input: ShiftTemplateInput): Promise<Result<ShiftTemplate>> => {
  const parsed = ShiftTemplateInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid shift"));
  input = parsed.data;
  const date = input.date ?? null;
  const weekday = date === null ? input.weekday : localWeekday(date);
  if (weekday === undefined) return fail(err.badInput("Weekday is required for a weekly shift"));
  if (date !== null) {
    const valid = await validateTemplateDate(tx, venueId, date);
    if (!valid.ok) return valid;
  }
  const rows = await withShortIdDb(
    tx,
    "template",
    (db, shortId) => db<DbShiftTemplate[]>`
    INSERT INTO venue.shift_templates (
      short_id, venue_id, weekday, date, title, start_time, end_time, min_people, max_people,
      require_target_for_opening, active
    )
    VALUES (
      ${shortId}, ${venueId}::uuid, ${weekday}, ${date}::date, ${input.title.trim()}, ${input.startTime}::time, ${input.endTime}::time,
      ${input.minPeople}, ${input.maxPeople ?? null}, ${input.requireTargetForOpening}, ${input.active}
    )
    RETURNING *
  `,
  );
  const row = rows[0];
  return row ? ok(mapTemplate(row)) : fail(err.internal("Failed to create shift"));
};

const stripSectionImages = (input: PublicSectionInput): PublicSectionInput => {
  if (input.kind !== "menu" || !Array.isArray(input.content.items)) return input;
  return {
    ...input,
    content: {
      ...input.content,
      items: input.content.items.map((item: unknown) =>
        typeof item === "object" && item !== null && "image" in item && typeof item.image === "string"
          ? { ...item, image: stripImageDataUrlMetadata(item.image) }
          : item,
      ),
    },
  };
};

/**
 * The Venue's stored sections and menu items, drafts included, without the section `exceptId`. Locks the Venue
 * row first, so two saves at the same time count one after the other and never pass a limit together.
 */
const lockSectionTotals = async (tx: SqlClient, venueId: string, exceptId: string | null = null) => {
  await tx`SELECT 1 FROM venue.venues WHERE id = ${venueId}::uuid FOR NO KEY UPDATE`;
  const [row] = await tx<{ sections: number; items: number }[]>`
    SELECT count(*)::int AS sections,
           coalesce(sum(CASE WHEN kind = 'menu' AND jsonb_typeof(content->'items') = 'array'
             THEN jsonb_array_length(content->'items') ELSE 0 END), 0)::int AS items
    FROM venue.public_sections
    WHERE venue_id = ${venueId}::uuid AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)
  `;
  return row ?? { sections: 0, items: 0 };
};

const venueShortIdOf = async (venueId: string): Promise<string | null> => {
  const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM venue.venues WHERE id = ${venueId}::uuid`;
  return row?.short_id ?? null;
};

/** The images a save wrote that its saved content shows; the saving transaction keeps them. */
const keptUploads = (location: MenuImageLocation, uploaded: readonly string[], content: Record<string, unknown>): string[] => {
  const shown = new Set(sectionImageKeys(location, content));
  return uploaded.filter((key) => shown.has(key));
};

/**
 * Runs a save that may have written menu images. The save keeps the images it shows in its own transaction
 * ({@link keepMenuImageUploads}); a refused or failed save, and images a concurrent edit dropped, are deleted at once.
 * A process that stops before that still deletes them once their grace time ends.
 */
const withStoredImages = async <T>(
  location: MenuImageLocation,
  uploaded: readonly string[],
  save: () => Promise<Result<T>>,
  kept: (value: T) => Record<string, unknown>,
): Promise<Result<T>> => {
  let result: Result<T>;
  try {
    result = await save();
  } catch (error) {
    await releaseMenuImages(uploaded);
    throw error;
  }
  if (!result.ok) await releaseMenuImages(uploaded);
  else if (uploaded.length > 0) {
    const used = new Set(keptUploads(location, uploaded, kept(result.data)));
    await releaseMenuImages(uploaded.filter((key) => !used.has(key)));
  }
  return result;
};

const sectionLimitReached = (locale?: string) =>
  fail({
    code: PUBLIC_SECTION_LIMIT,
    status: 422 as const,
    message: venueMessages.resolve(locale ? [locale] : []).t.sectionLimitReached({ max: MAX_PUBLIC_SECTIONS }),
  });

const menuItemLimitReached = (count: number, locale?: string) =>
  fail({
    code: MENU_ITEM_LIMIT,
    status: 422 as const,
    message: venueMessages.resolve(locale ? [locale] : []).t.menuItemLimitReached({ max: MAX_PUBLIC_MENU_ITEMS, count }),
  });

const createSectionInTx = async (
  tx: SqlClient,
  venueId: string,
  input: PublicSectionInput,
  totals: Awaited<ReturnType<typeof lockSectionTotals>>,
  locale?: string,
): Promise<Result<PublicSection>> => {
  if (totals.sections >= MAX_PUBLIC_SECTIONS) return sectionLimitReached(locale);
  const items = totals.items + publicMenuItemCount(input);
  if (items > MAX_PUBLIC_MENU_ITEMS && publicMenuItemCount(input) > 0) return menuItemLimitReached(items, locale);
  input = stripSectionImages(input);
  const rows = await withShortIdDb(
    tx,
    "section",
    (db, shortId) => db<DbPublicSection[]>`
    INSERT INTO venue.public_sections (short_id, venue_id, kind, title, content, enabled, position)
    VALUES (${shortId}, ${venueId}::uuid, ${input.kind}, ${input.title.trim()}, ${JSON.stringify(input.content)}::text::jsonb, ${input.enabled}, ${input.position})
    RETURNING *
  `,
  );
  const row = rows[0];
  return row ? ok(mapSection(row)) : fail(err.internal("Failed to create public section"));
};

const updateVenue = async (targetId: string, permissions: PermissionContext, input: VenueInput): Promise<Result<Venue>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "admin");
  return changingVenue(async () => {
    const rows = await sql<DbVenue[]>`
    UPDATE venue.venues
    SET
      slug = ${slugify(input.slug)},
      name = ${input.name.trim()},
      icon = ${input.icon || "ti ti-building-carousel"},
      description = ${input.description?.trim() || null},
      timezone = ${input.timezone || "Europe/Berlin"},
      open_mode = ${input.openMode},
      signup_mode = ${input.signupMode},
      public_enabled = ${input.publicEnabled},
      feedback_enabled = ${input.feedbackEnabled},
      accent_color = ${input.accentColor},
      logo_base64 = ${input.logoBase64 ? stripImageDataUrlMetadata(input.logoBase64) : null},
      banner_base64 = ${input.bannerBase64 ? stripImageDataUrlMetadata(input.bannerBase64) : null},
      updated_at = now()
    WHERE id = ${id}::uuid
    RETURNING *
  `.catch((error: unknown) => {
      if (isUniqueViolation(error, VENUE_SLUG_CONSTRAINT)) return null;
      throw error;
    });
    if (!rows) return venueSlugTaken();
    const row = rows[0];
    return row ? ok(mapVenue(row)) : fail(err.notFound("Venue"));
  });
};

/** An entry, a shift or a section was added while somebody else deleted the venue. */
const isMissingVenue = (error: unknown): boolean => {
  const { code, errno, constraint, constraint_name } = (error ?? {}) as PgError;
  return (code === "23503" || errno === "23503") && (constraint ?? constraint_name ?? "").endsWith("_venue_id_fkey");
};

/**
 * Runs a change of a venue or of what belongs to it. Several of them can block each other, and one can wait while the venue
 * is deleted: it then answers that somebody else is at it or that the venue is gone, and saves nothing.
 */
const changingVenue = async <T>(change: () => Promise<Result<T>>): Promise<Result<T>> => {
  try {
    return await busyOnLockConflict(change);
  } catch (error) {
    if (isMissingVenue(error)) return fail(err.notFound("Venue"));
    throw error;
  }
};
const inVenueTransaction = <T>(change: (tx: TransactionSQL) => Promise<Result<T>>): Promise<Result<T>> =>
  changingVenue(() => sql.begin(change));

/** Holds the venue until the transaction ends, against its deletion and every change of its access. */
const lockVenue = async (tx: SqlClient, id: string): Promise<{ id: string; shortId: string } | null> => {
  const [venue] = await tx<{ id: string; short_id: string }[]>`SELECT id, short_id FROM venue.venues WHERE id = ${id}::uuid FOR UPDATE`;
  return venue ? { id: venue.id, shortId: venue.short_id } : null;
};

const currentVenue = async (tx: SqlClient, permissions: VenuePermissions, id: string, minimum: "admin" | "write" = "admin") => {
  const allowed = await permissions.inTransaction(tx).require(venueRule, id, minimum, venueDenied());
  return allowed.ok ? ok(authorizedId(allowed.data, venueRule, minimum)) : allowed;
};

/**
 * Deletes a Venue with its data and, once that commits, every menu image below its prefix. Its service accounts end in the
 * same transaction, also everywhere else, and so does all access that is stored for it.
 */
const deleteVenue = async (targetId: string, permissions: VenuePermissions): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "admin");
  const deleted = await inVenueTransaction(async (tx) => {
    const venue = await lockVenue(tx, id);
    if (!venue) return fail(err.notFound("Venue"));
    const current = await currentVenue(tx, permissions, id);
    if (!current.ok) return current;
    await resourceEnded(tx, venueRef(venue.shortId));
    await removeAllAccess(tx, current.data);
    await tx`DELETE FROM venue.venues WHERE id = ${current.data}::uuid`;
    await enqueueMenuImageCleanup(tx, { venueShortId: venue.shortId }, [menuImagePrefix(venue.shortId)], true);
    return ok();
  });
  if (!deleted.ok) return deleted;
  notifyMenuImageCleanup();
  return ok();
};

const grantAccess = async (
  targetId: string,
  permissions: VenuePermissions,
  principal: Principal,
  permission: PermissionLevel,
  actor: UserLike | VenueAccessSubject,
): Promise<Result<AccessEntry>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const created = await inVenueTransaction(async (tx) => {
    const subject = toAccessSubject(actor);
    if (!(await lockAccessMutationAuthority({ subject: subject.subject, principal }, tx)))
      return fail(err.forbidden("You do not have access to this venue"));
    const venue = await lockVenue(tx, venueId);
    if (!venue) return fail(err.notFound("Venue"));
    const current = await currentVenue(tx, permissions, venueId);
    if (!current.ok) return current;
    const existing = await readAccessEntries(current.data, tx);
    const known = existing.find((entry) => JSON.stringify(entry.principal) === JSON.stringify(principal));
    if (known && !known.atRest) return fail(err.conflict("Access entry already exists"));
    return giveAccess(tx, venue, principal, permission, subject.subject, known);
  });
  if (!created.ok) return created;
  const entries = await readResolvedAccess(venueId, "admin");
  const entry = entries.find((candidate) => candidate.id === created.data.id);
  return entry ? ok(entry) : fail(err.internal("Failed to retrieve access entry"));
};

/**
 * Change or remove one grant under the venue row lock, so concurrent changes see
 * each other and none leaves it without a manager. Recheck the grant after
 * locking identity, directory and the venue.
 */
const writeAccess = async (
  targetId: string,
  permissions: VenuePermissions,
  accessId: string,
  permission: PermissionLevel | null,
  actor: UserLike | VenueAccessSubject,
  locale?: string,
): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return inVenueTransaction(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: toAccessSubject(actor).subject, accessId }, tx)))
      return fail(err.forbidden("You do not have access to this venue"));
    const venue = await lockVenue(tx, venueId);
    if (!venue) return fail(err.notFound("Venue"));
    const current = await currentVenue(tx, permissions, venueId);
    if (!current.ok) return current;
    const before = await readAccessEntries(current.data, tx);
    if (!before.some((entry) => entry.id === accessId)) return fail(err.notFound("Access entry"));
    const after =
      permission === null
        ? before.filter((entry) => entry.id !== accessId)
        : before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
    // Venue's editor calls the admin level “Admin”; the message uses the same word.
    const guarded = ensureManagerRemains({ before, after, locale, level: venueMessages.resolve(locale ? [locale] : []).t.admin });
    if (!guarded.ok) return fail(guarded.error);
    return permission === null
      ? deleteAccess({ id: accessId }, tx)
      : updateAccess({ id: accessId, permission, object: venueRef(venue.shortId) }, tx);
  });
};

const changeAccess = async (
  venueId: string,
  permissions: VenuePermissions,
  accessId: string,
  permission: PermissionLevel,
  actor: UserLike | VenueAccessSubject,
  locale?: string,
): Promise<Result<AccessEntry>> => {
  const updated = await writeAccess(venueId, permissions, accessId, permission, actor, locale);
  if (!updated.ok) return updated;
  const next = await readResolvedAccess(venueId, "admin");
  const entry = next.find((candidate) => candidate.id === accessId);
  return entry ? ok(entry) : fail(err.internal("Failed to retrieve access entry"));
};

const revokeAccess = (
  venueId: string,
  permissions: VenuePermissions,
  accessId: string,
  actor: UserLike | VenueAccessSubject,
  locale?: string,
): Promise<Result<void>> => writeAccess(venueId, permissions, accessId, null, actor, locale);

const listOpeningRules = async (venueId: string): Promise<OpeningRule[]> => {
  const rows = await sql<DbOpeningRule[]>`
    SELECT * FROM venue.opening_rules
    WHERE venue_id = ${venueId}::uuid
    ORDER BY weekday, start_time
  `;
  return rows.map(mapOpeningRule);
};

const createOpeningRule = async (
  targetId: string,
  permissions: PermissionContext,
  input: OpeningRuleInput,
): Promise<Result<OpeningRule>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return changingVenue(() => createOpeningRuleInTx(sql, venueId, input));
};

const updateOpeningRule = async (
  targetId: string,
  permissions: PermissionContext,
  id: string,
  input: OpeningRuleInput,
): Promise<Result<OpeningRule>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const [row] = await sql<DbOpeningRule[]>`
    UPDATE venue.opening_rules
    SET weekday = ${input.weekday},
        start_time = ${input.startTime}::time,
        end_time = ${input.endTime}::time,
        note = ${input.note?.trim() || null},
        updated_at = now()
    WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid
    RETURNING *
  `;
  return row ? ok(mapOpeningRule(row)) : fail(err.notFound("Opening rule"));
};

const deleteOpeningRule = async (targetId: string, permissions: PermissionContext, id: string): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  await sql`DELETE FROM venue.opening_rules WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid`;
  return ok();
};

/** Exceptions from a week ago through the next year: enough to plan ahead, bounded by one row per date. */
const listOverrides = async (venueId: string, days = 366): Promise<DateOverride[]> => {
  const rows = await sql<DbDateOverride[]>`
    SELECT * FROM venue.date_overrides
    WHERE venue_id = ${venueId}::uuid
      AND date >= CURRENT_DATE - INTERVAL '7 days'
      AND date <= CURRENT_DATE + (${days}::int * INTERVAL '1 day')
    ORDER BY date
  `;
  return rows.map(mapOverride);
};

const listOverridesForDateRange = async (venueId: string, startDate: string, endDate: string): Promise<DateOverride[]> => {
  const rows = await sql<DbDateOverride[]>`
    SELECT * FROM venue.date_overrides
    WHERE venue_id = ${venueId}::uuid
      AND date >= ${startDate}::date
      AND date < ${endDate}::date
    ORDER BY date
  `;
  return rows.map(mapOverride);
};

const upsertOverride = async (
  targetId: string,
  permissions: PermissionContext,
  input: DateOverrideInput,
): Promise<Result<DateOverride>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return changingVenue(async () => {
    const rows = await withShortIdDb(
      sql,
      "override",
      (db, shortId) => db<DbDateOverride[]>`
    INSERT INTO venue.date_overrides (short_id, venue_id, date, kind, start_time, end_time, note)
    VALUES (
      ${shortId}, ${venueId}::uuid, ${input.date}::date, ${input.kind},
      ${input.kind === "open" ? input.startTime : null}::time,
      ${input.kind === "open" ? input.endTime : null}::time,
      ${input.note?.trim() || null}
    )
    ON CONFLICT (venue_id, date)
    DO UPDATE SET kind = EXCLUDED.kind, start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, note = EXCLUDED.note, updated_at = now()
    RETURNING *
  `,
    );
    const row = rows[0];
    return row ? ok(mapOverride(row)) : fail(err.internal("Failed to save override"));
  });
};

const updateOverride = async (
  targetId: string,
  permissions: PermissionContext,
  id: string,
  input: DateOverrideInput,
): Promise<Result<DateOverride>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const rows = await sql<DbDateOverride[]>`
    UPDATE venue.date_overrides
    SET date = ${input.date}::date,
        kind = ${input.kind},
        start_time = ${input.kind === "open" ? input.startTime : null}::time,
        end_time = ${input.kind === "open" ? input.endTime : null}::time,
        note = ${input.note?.trim() || null},
        updated_at = now()
    WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid
    RETURNING *
  `.catch((error: unknown) => {
    // One exception per date: moving an exception onto a date that has one already is a conflict.
    if (isUniqueViolation(error)) return null;
    throw error;
  });
  if (!rows) return fail(err.conflict("Opening-hour exception for this date already exists"));
  const row = rows[0];
  return row ? ok(mapOverride(row)) : fail(err.notFound("Date override"));
};

const deleteOverride = async (targetId: string, permissions: PermissionContext, id: string): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  await sql`DELETE FROM venue.date_overrides WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid`;
  return ok();
};

/**
 * The venue's shift templates, paused ones (`active: false`) included so admins can resume them; deleted ones
 * are gone. One-off shifts are bounded to seven days ago through 366 days ahead in the venue's time zone.
 */
const listTemplates = async (venueId: string, options: { limit?: number } = {}): Promise<ShiftTemplate[]> => {
  const limit = options.limit === undefined ? null : Math.min(101, Math.max(1, options.limit));
  const rows = await sql<DbShiftTemplate[]>`
    SELECT st.* FROM venue.shift_templates st
    JOIN venue.venues v ON v.id = st.venue_id
    WHERE st.venue_id = ${venueId}::uuid
      AND st.deleted_at IS NULL
      AND (st.date IS NULL OR st.date BETWEEN (now() AT TIME ZONE v.timezone)::date - 7 AND (now() AT TIME ZONE v.timezone)::date + 366)
    ORDER BY st.weekday, st.start_time, st.id
    LIMIT ${limit}
  `;
  return rows.map(mapTemplate);
};

/** Active weekly shifts and the one-off shifts in exactly the requested calendar range, including past weeks. */
const listTemplatesForRange = async (
  venue: Venue,
  options: { startDate?: string; days?: number; limit?: number } = {},
): Promise<ShiftTemplate[]> => {
  const startDate = options.startDate ?? localDateKey(new Date(), venue.timezone);
  const endDate = dateKeyAfterDays(startDate, Math.max(0, options.days ?? 14), venue.timezone);
  const limit = options.limit === undefined ? null : Math.min(101, Math.max(1, options.limit));
  const rows = await sql<DbShiftTemplate[]>`
    SELECT * FROM venue.shift_templates
    WHERE venue_id = ${venue.id}::uuid AND deleted_at IS NULL AND active = true
      AND (date IS NULL OR (date >= ${startDate}::date AND date < ${endDate}::date))
    ORDER BY weekday, start_time, id
    LIMIT ${limit}
  `;
  return rows.map(mapTemplate);
};

const getTemplate = async (id: string): Promise<ShiftTemplate | null> => {
  const [row] = await sql<DbShiftTemplate[]>`SELECT * FROM venue.shift_templates WHERE id = ${id}::uuid`;
  return row ? mapTemplate(row) : null;
};

const createTemplate = async (
  targetId: string,
  permissions: PermissionContext,
  input: ShiftTemplateInput,
): Promise<Result<ShiftTemplate>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return changingVenue(() => createTemplateInTx(sql, venueId, input));
};

/** Creates every template in one transaction, so a failure leaves none of them behind. */
const createTemplates = async (
  targetId: string,
  permissions: VenuePermissions,
  inputs: ShiftTemplateInput[],
): Promise<Result<ShiftTemplate[]>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  try {
    return await inVenueTransaction(async (tx) => {
      const currentId = requireTemplateResult(await currentVenue(tx, permissions, venueId));
      const created: ShiftTemplate[] = [];
      for (const input of inputs) created.push(requireTemplateResult(await createTemplateInTx(tx, currentId, input)));
      return ok(created);
    });
  } catch (error) {
    if (error instanceof TemplateError) return fail(error.resultError);
    throw error;
  }
};

const updateTemplate = async (
  targetId: string,
  permissions: VenuePermissions,
  id: string,
  input: ShiftTemplateInput,
): Promise<Result<ShiftTemplate>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const parsed = ShiftTemplateInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid shift"));
  input = parsed.data;
  const date = input.date ?? null;
  const weekday = date === null ? input.weekday : localWeekday(date);
  if (weekday === undefined) return fail(err.badInput("Weekday is required for a weekly shift"));
  return inVenueTransaction(async (tx) => {
    const current = await currentVenue(tx, permissions, venueId);
    if (!current.ok) return current;
    const [existing] = await tx<DbShiftTemplate[]>`
      SELECT * FROM venue.shift_templates
      WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL
      FOR UPDATE
    `;
    if (!existing) return fail(err.notFound("Shift"));
    if ((existing.date === null) !== (date === null)) return fail(err.badInput("Cannot switch a shift between weekly and one-off"));
    if (date !== null && existing.date !== null && date !== toDateKey(existing.date)) {
      const valid = await validateTemplateDate(tx, venueId, date);
      if (!valid.ok) return valid;
    }
    const [row] = await tx<DbShiftTemplate[]>`
      UPDATE venue.shift_templates
      SET weekday = ${weekday},
          date = ${date}::date,
          title = ${input.title.trim()},
          start_time = ${input.startTime}::time,
          end_time = ${input.endTime}::time,
          min_people = ${input.minPeople},
          max_people = ${input.maxPeople ?? null},
          require_target_for_opening = ${input.requireTargetForOpening},
          active = ${input.active},
          updated_at = now()
      WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL
      RETURNING *
    `;
    return row ? ok(mapTemplate(row)) : fail(err.notFound("Shift"));
  });
};

/** Sign-ups keep their shift's name, so a deleted template stays as a row that no list, plan, or edit reaches. */
const deleteTemplate = async (targetId: string, permissions: PermissionContext, id: string): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  await sql`
    UPDATE venue.shift_templates SET active = false, deleted_at = COALESCE(deleted_at, now()), updated_at = now()
    WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid
  `;
  return ok();
};

const assignmentsForRange = async (venueId: string, start: Date, end: Date): Promise<ShiftAssignment[]> => {
  const rows = await sql<DbShiftAssignment[]>`
    SELECT sa.*, st.title AS template_title, u.display_name AS user_display_name
    FROM venue.shift_assignments sa
    JOIN auth.users u ON u.id = sa.user_id
    LEFT JOIN venue.shift_templates st ON st.id = sa.template_id
    WHERE sa.venue_id = ${venueId}::uuid
      AND sa.starts_at < ${end}
      AND sa.ends_at > ${start}
    ORDER BY sa.starts_at, u.display_name
  `;
  return rows.map(mapAssignment);
};

const assignmentSummariesForRange = async (
  venueId: string,
  start: Date,
  end: Date,
  currentUserId: string | null = null,
): Promise<ShiftAssignmentSummary[]> => {
  const rows = await sql<DbShiftAssignmentSummary[]>`
    SELECT
      sa.template_id,
      sa.starts_at,
      sa.ends_at,
      COUNT(*)::int AS assigned_count,
      MIN(sa.id::text) FILTER (
        WHERE ${currentUserId}::uuid IS NOT NULL AND sa.user_id = ${currentUserId}::uuid
      ) AS current_user_assignment_id
    FROM venue.shift_assignments sa
    WHERE sa.venue_id = ${venueId}::uuid
      AND sa.starts_at < ${end}
      AND sa.ends_at > ${start}
    GROUP BY sa.template_id, sa.starts_at, sa.ends_at
    ORDER BY sa.starts_at, sa.ends_at, sa.template_id
  `;
  return rows.map((row) => ({
    templateId: row.template_id,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
    assignedCount: row.assigned_count,
    currentUserAssignmentId: row.current_user_assignment_id,
  }));
};

type PersonalShiftAssignment = ShiftAssignment & {
  venueName: string;
  venueTimezone: string;
};

const listPersonalAssignments = async (
  userId: string,
  options: { venueId?: string; from: Date; to: Date; limit?: number; offset?: number },
): Promise<PersonalShiftAssignment[]> => {
  const limit = Math.min(101, Math.max(1, options.limit ?? 25));
  const offset = Math.max(0, options.offset ?? 0);
  const rows = await sql<(DbShiftAssignment & { venue_name: string; venue_timezone: string })[]>`
    SELECT sa.*, st.title AS template_title, u.display_name AS user_display_name, v.name AS venue_name, v.timezone AS venue_timezone
    FROM venue.shift_assignments sa
    JOIN auth.users u ON u.id = sa.user_id
    JOIN venue.venues v ON v.id = sa.venue_id
    LEFT JOIN venue.shift_templates st ON st.id = sa.template_id
    WHERE sa.user_id = ${userId}::uuid
      AND (${options.venueId ?? null}::uuid IS NULL OR sa.venue_id = ${options.venueId ?? null}::uuid)
      AND sa.starts_at < ${options.to}
      AND sa.ends_at > ${options.from}
    ORDER BY sa.starts_at, sa.id
    LIMIT ${limit}
    OFFSET ${offset}
  `;
  return rows.map((row) => ({ ...mapAssignment(row), venueName: row.venue_name, venueTimezone: row.venue_timezone }));
};

type UpcomingSlotsOptions = {
  startDate?: string;
  days?: number;
  templates?: ShiftTemplate[];
};

const templatesByWeekday = (templates: ShiftTemplate[]): Map<number, ShiftTemplate[]> => {
  const grouped = new Map<number, ShiftTemplate[]>();
  for (const template of templates) {
    const entries = grouped.get(template.weekday);
    if (entries) entries.push(template);
    else grouped.set(template.weekday, [template]);
  }
  return grouped;
};

const assignmentsByTemplateSlot = (assignments: ShiftAssignment[]): Map<string, ShiftAssignment[]> => {
  const grouped = new Map<string, ShiftAssignment[]>();
  for (const assignment of assignments) {
    if (!assignment.templateId) continue;
    const key = `${assignment.templateId}:${assignment.startsAt}`;
    const entries = grouped.get(key);
    if (entries) entries.push(assignment);
    else grouped.set(key, [assignment]);
  }
  return grouped;
};

const slotForTemplate = (venue: Venue, template: ShiftTemplate, date: string, slotAssignments: ShiftAssignment[]): InternalUpcomingSlot => {
  const startsAt = instantFor(date, template.startTime, venue.timezone).toISOString();
  const endsAt = endInstantFor(date, template.startTime, template.endTime, venue.timezone).toISOString();
  const assignedCount = slotAssignments.length;
  return {
    key: `${template.id}:${date}`,
    date,
    template,
    startsAt,
    endsAt,
    assignedCount,
    minPeople: template.minPeople,
    maxPeople: template.maxPeople,
    missingPeople: Math.max(0, template.minPeople - assignedCount),
    full: template.maxPeople !== null && assignedCount >= template.maxPeople,
    assignments: slotAssignments,
  };
};

type SlotWindow = { slots: InternalUpcomingSlot[]; otherAssignments: ShiftAssignment[] };

/**
 * The shifts of `days` local days from `startDate`, each with its sign-ups, and the sign-ups in the same days
 * that belong to none of them: free time, and sign-ups for a paused shift or an old shift time.
 */
const slotWindow = async (venue: Venue, options: UpcomingSlotsOptions = {}): Promise<SlotWindow> => {
  const days = Math.max(0, options.days ?? 14);
  if (days === 0) return { slots: [], otherAssignments: [] };

  const templates = (options.templates ?? (await listTemplatesForRange(venue, options))).filter((template) => template.active);
  const startDate = options.startDate ?? localDateKey(new Date(), venue.timezone);
  const rangeStart = instantFor(startDate, "00:00", venue.timezone);
  // Local midnight after the last day: a day with a clock change is not 24 hours long.
  const rangeEnd = instantFor(dateKeyAfterDays(startDate, days, venue.timezone), "00:00", venue.timezone);
  const assignments = await assignmentsForRange(venue.id, rangeStart, rangeEnd);
  const templatesForWeekday = templatesByWeekday(templates);
  const assignmentsBySlot = assignmentsByTemplateSlot(assignments);
  const slotted = new Set<string>();

  const slots: InternalUpcomingSlot[] = [];
  for (let offset = 0; offset < days; offset++) {
    const date = dateKeyAfterDays(startDate, offset, venue.timezone);
    const weekdayTemplates = templatesForWeekday.get(localWeekday(date));
    if (!weekdayTemplates) continue;

    for (const template of weekdayTemplates) {
      if (!templateOccursOn(template, date)) continue;
      const startsAt = instantFor(date, template.startTime, venue.timezone).toISOString();
      const slotAssignments = assignmentsBySlot.get(`${template.id}:${startsAt}`) ?? [];
      for (const assignment of slotAssignments) slotted.add(assignment.id);
      slots.push(slotForTemplate(venue, template, date, slotAssignments));
    }
  }
  return { slots, otherAssignments: assignments.filter((assignment) => !slotted.has(assignment.id)) };
};

const upcomingSlotSummaries = async (
  venue: Venue,
  options: UpcomingSlotsOptions & { currentUserId?: string | null },
): Promise<UpcomingSlotSummary[]> => {
  const days = Math.max(0, options.days ?? 14);
  if (days === 0) return [];

  const templates = (options.templates ?? (await listTemplatesForRange(venue, options))).filter((template) => template.active);
  if (templates.length === 0) return [];

  const startDate = options.startDate ?? localDateKey(new Date(), venue.timezone);
  const rangeStart = instantFor(startDate, "00:00", venue.timezone);
  // Local midnight after the last day: a day with a clock change is not 24 hours long.
  const rangeEnd = instantFor(dateKeyAfterDays(startDate, days, venue.timezone), "00:00", venue.timezone);
  const summaries = await assignmentSummariesForRange(venue.id, rangeStart, rangeEnd, options.currentUserId ?? null);
  const summariesBySlot = new Map(
    summaries.filter((summary) => summary.templateId).map((summary) => [`${summary.templateId}:${summary.startsAt}`, summary]),
  );
  const templatesForWeekday = templatesByWeekday(templates);
  const slots: UpcomingSlotSummary[] = [];

  for (let offset = 0; offset < days; offset++) {
    const date = dateKeyAfterDays(startDate, offset, venue.timezone);
    const weekdayTemplates = templatesForWeekday.get(localWeekday(date));
    if (!weekdayTemplates) continue;
    for (const template of weekdayTemplates) {
      if (!templateOccursOn(template, date)) continue;
      const startsAt = instantFor(date, template.startTime, venue.timezone).toISOString();
      const endsAt = endInstantFor(date, template.startTime, template.endTime, venue.timezone).toISOString();
      const summary = summariesBySlot.get(`${template.id}:${startsAt}`);
      const assignedCount = summary?.assignedCount ?? 0;
      slots.push({
        key: `${template.id}:${date}`,
        date,
        template,
        startsAt,
        endsAt,
        assignedCount,
        minPeople: template.minPeople,
        maxPeople: template.maxPeople,
        missingPeople: Math.max(0, template.minPeople - assignedCount),
        full: template.maxPeople !== null && assignedCount >= template.maxPeople,
        currentUserAssignmentId: summary?.currentUserAssignmentId ?? null,
      });
    }
  }
  return slots;
};

const signupRefused = (code: string, message: string) => fail({ code, status: 400 as const, message });

const lockSignupTemplate = async (tx: SqlClient, venueId: string, templateId: string) => {
  const [template] = await tx<DbShiftTemplate[]>`
    SELECT * FROM venue.shift_templates
    WHERE id = ${templateId}::uuid AND venue_id = ${venueId}::uuid AND active = true
    FOR SHARE
  `;
  return template ? mapTemplate(template) : null;
};

const signupTemplateInTx = async (
  tx: SqlClient,
  venue: Venue,
  permissions: VenuePermissions,
  template: ShiftTemplate | null,
  date: string,
  user: UserLike,
): Promise<Result<ShiftAssignment>> => {
  const start = template && instantFor(date, template.startTime, venue.timezone);
  if (template && start) await tx`SELECT pg_advisory_xact_lock(hashtext(${template.id}), hashtext(${start.toISOString()}))`;

  // A grant can change while waiting for either the template or this week's slot.
  const current = await currentVenue(tx, permissions, venue.id, "write");
  if (!current.ok) return current;
  if (!template || !start) return fail(err.notFound("Shift"));
  if (!templateOccursOn(template, date)) {
    return fail(
      err.badInput(
        template.date !== null
          ? `This one-off shift takes place only on ${template.date}`
          : "The selected date does not match this shift's weekday",
      ),
    );
  }
  const end = endInstantFor(date, template.startTime, template.endTime, venue.timezone);
  if (end < new Date()) return signupRefused(SHIFT_ENDED, "This shift has already ended");

  const [existing] = await tx<{ id: string }[]>`
      SELECT id FROM venue.shift_assignments
      WHERE venue_id = ${current.data}::uuid
        AND user_id = ${user.id}::uuid
        AND starts_at = ${start}
        AND ends_at = ${end}
      LIMIT 1
    `;
  if (existing) return signupRefused(ALREADY_SIGNED_UP, "You are already signed up for this shift");

  const rows = await withShortIdDb(
    tx,
    "assignment",
    (db, shortId) => db<DbShiftAssignment[]>`
      INSERT INTO venue.shift_assignments (short_id, venue_id, template_id, user_id, starts_at, ends_at)
      SELECT ${shortId}, ${current.data}::uuid, t.id, ${user.id}::uuid, ${start}, ${end}
      FROM venue.shift_templates t
      WHERE t.id = ${template.id}::uuid
        AND t.venue_id = ${current.data}::uuid
        AND t.active = true
        AND (
          t.max_people IS NULL
          OR (
            SELECT COUNT(*)::int
            FROM venue.shift_assignments sa
            WHERE sa.template_id = t.id AND sa.starts_at = ${start}
          ) < t.max_people
        )
      RETURNING *, ${template.title}::text AS template_title,
        (SELECT display_name FROM auth.users WHERE id = ${user.id}::uuid) AS user_display_name
    `,
  );
  const row = rows[0];
  if (!row) return signupRefused(SHIFT_FULL, "This shift is already full");
  return ok(mapAssignment(row));
};

const signupTemplate = async (
  target: Venue,
  permissions: VenuePermissions,
  templateId: string,
  input: z.infer<typeof TemplateSignupInputSchema>,
  user: UserLike,
): Promise<Result<ShiftAssignment>> => {
  const allowed = await permissions.require(venueRule, target.id, "write", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "write") };
  return inVenueTransaction(async (tx) => {
    const template = await lockSignupTemplate(tx, venue.id, templateId);
    return signupTemplateInTx(tx, venue, permissions, template, input.date, user);
  });
};

const signupTemplateWeeks = async (
  target: Venue,
  permissions: VenuePermissions,
  templateId: string,
  date: string,
  weeks: number,
  user: UserLike,
): Promise<Result<ShiftAssignment[]>> => {
  const allowed = await permissions.require(venueRule, target.id, "write", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "write") };
  try {
    return await inVenueTransaction(async (tx) => {
      const template = await lockSignupTemplate(tx, venue.id, templateId);
      const count = template && template.date === null ? weeks : 1;
      const created: ShiftAssignment[] = [];
      for (let week = 0; week < count; week++) {
        const nextDate = dates.formatDateKey(new Date(instantFor(date, "12:00", venue.timezone).getTime() + week * 7 * 86_400_000), {
          timeZone: venue.timezone,
        });
        const result = await signupTemplateInTx(tx, venue, permissions, template, nextDate, user);
        if (result.ok) created.push(result.data);
        else if (result.error.status === 403) throw new TemplateError(result.error);
      }
      return ok(created);
    });
  } catch (error) {
    if (error instanceof TemplateError) return fail(error.resultError);
    throw error;
  }
};

const signupFree = async (
  targetId: string,
  permissions: PermissionContext,
  input: z.infer<typeof FreeSignupInputSchema>,
  user: UserLike,
): Promise<Result<ShiftAssignment>> => {
  const allowed = await permissions.require(venueRule, targetId, "write", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "write");
  const start = new Date(input.startsAt);
  const end = new Date(input.endsAt);
  if (!(start < end)) return fail(err.badInput("Start must be before end"));
  if (end < new Date()) return signupRefused(SHIFT_ENDED, "This shift has already ended");

  return changingVenue(async () => {
    const rows = await withShortIdDb(
      sql,
      "assignment",
      (db, shortId) => db<DbShiftAssignment[]>`
    INSERT INTO venue.shift_assignments (short_id, venue_id, user_id, starts_at, ends_at, note)
    VALUES (${shortId}, ${venueId}::uuid, ${user.id}::uuid, ${start}, ${end}, ${input.note?.trim() || null})
    ON CONFLICT (venue_id, user_id, starts_at, ends_at) DO NOTHING
    RETURNING *, NULL::text AS template_title, (SELECT display_name FROM auth.users WHERE id = ${user.id}::uuid) AS user_display_name
  `,
    );
    const row = rows[0];
    return row ? ok(mapAssignment(row)) : signupRefused(ALREADY_SIGNED_UP, "You are already signed up for this time range");
  });
};

/** A sign-up as it was when it was cancelled, for the notice to the venue's admins. */
export type CancelledAssignment = {
  id: string;
  userId: string;
  /** The display name, or the user name when the display name is empty, as the platform names people. */
  userDisplayName: string;
  /** The shift's public template ID; `null` for free time. */
  templateId: string | null;
  templateTitle: string | null;
  startsAt: string;
  endsAt: string;
};

const cancelAssignment = async (
  targetId: string,
  permissions: PermissionContext,
  assignmentId: string,
  user: UserLike,
  onlyOwn = false,
): Promise<Result<CancelledAssignment>> => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "read");
  const canAdmin = !onlyOwn && (await permissions.require(venueRule, venueId, "admin")).ok;
  const [row] = await sql<
    {
      id: string;
      user_id: string;
      user_display_name: string;
      template_short_id: string | null;
      template_title: string | null;
      starts_at: Date;
      ends_at: Date;
    }[]
  >`
    DELETE FROM venue.shift_assignments sa
    WHERE sa.venue_id = ${venueId}::uuid
      AND sa.id = ${assignmentId}::uuid
      AND (${canAdmin} OR sa.user_id = ${user.id}::uuid)
    RETURNING sa.id, sa.user_id, sa.starts_at, sa.ends_at,
      (SELECT COALESCE(NULLIF(u.display_name, ''), u.uid) FROM auth.users u WHERE u.id = sa.user_id) AS user_display_name,
      (SELECT st.short_id FROM venue.shift_templates st WHERE st.id = sa.template_id) AS template_short_id,
      (SELECT st.title FROM venue.shift_templates st WHERE st.id = sa.template_id) AS template_title
  `;
  if (!row) return fail(err.notFound("Shift assignment"));
  return ok({
    id: row.id,
    userId: row.user_id,
    userDisplayName: row.user_display_name,
    templateId: row.template_short_id,
    templateTitle: row.template_title,
    startsAt: row.starts_at.toISOString(),
    endsAt: row.ends_at.toISOString(),
  });
};

const getPersonalAssignment = async (
  targetId: string,
  permissions: PermissionContext,
  assignmentId: string,
  userId: string,
): Promise<Result<ShiftAssignment>> => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "read");
  const [row] = await sql<DbShiftAssignment[]>`
    SELECT sa.*, st.title AS template_title, u.display_name AS user_display_name
    FROM venue.shift_assignments sa
    JOIN auth.users u ON u.id = sa.user_id
    LEFT JOIN venue.shift_templates st ON st.id = sa.template_id
    WHERE sa.venue_id = ${venueId}::uuid
      AND sa.id = ${assignmentId}::uuid
      AND sa.user_id = ${userId}::uuid
  `;
  return row ? ok(mapAssignment(row)) : fail(err.notFound("Shift assignment"));
};

const getPersonalAssignmentById = async (
  targetId: string,
  permissions: PermissionContext,
  assignmentId: string,
  userId: string,
): Promise<Result<PersonalShiftAssignment>> => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "read");
  const [row] = await sql<(DbShiftAssignment & { venue_name: string; venue_timezone: string })[]>`
    SELECT sa.*, st.title AS template_title, u.display_name AS user_display_name, v.name AS venue_name, v.timezone AS venue_timezone
    FROM venue.shift_assignments sa
    JOIN auth.users u ON u.id = sa.user_id
    JOIN venue.venues v ON v.id = sa.venue_id
    LEFT JOIN venue.shift_templates st ON st.id = sa.template_id
    WHERE sa.venue_id = ${venueId}::uuid AND sa.id = ${assignmentId}::uuid AND sa.user_id = ${userId}::uuid
  `;
  return row
    ? ok({ ...mapAssignment(row), venueName: row.venue_name, venueTimezone: row.venue_timezone })
    : fail(err.notFound("Shift assignment"));
};

/**
 * Every section for the workspace, also past the limits of a page saved before them, so admins can edit it down;
 * the public page reads only its first {@link MAX_PUBLIC_SECTIONS} visible ones.
 */
const listSections = async (venueId: string, onlyEnabled = false): Promise<PublicSection[]> => {
  const rows = await sql<DbPublicSection[]>`
    SELECT * FROM venue.public_sections
    WHERE venue_id = ${venueId}::uuid
      AND (${!onlyEnabled} OR enabled = true)
    ORDER BY position, created_at, id
    LIMIT ${onlyEnabled ? MAX_PUBLIC_SECTIONS : null}
  `;
  return rows.map(mapSection);
};

/**
 * Saves a new section with its menu images moved to the object store, within the Venue's section and menu item
 * caps.
 */
const createSection = async (
  targetId: string,
  permissions: VenuePermissions,
  input: PublicSectionInput,
  locale?: string,
): Promise<Result<PublicSection>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const venueShortId = await venueShortIdOf(venueId);
  if (!venueShortId) return fail(err.notFound("Venue"));
  const images = await storeMenuImages({ id: venueId, shortId: venueShortId }, input, [], locale);
  if (!images.ok) return images;
  const { addresses, uploaded } = images.data;
  const location = await menuImageLocation(venueShortId);
  const prepared = { ...input, content: withMenuImageAddresses(input.content, addresses) };
  return withStoredImages(
    location,
    uploaded,
    () =>
      inVenueTransaction(async (tx) => {
        const totals = await lockSectionTotals(tx, venueId);
        const current = await currentVenue(tx, permissions, venueId);
        if (!current.ok) return current;
        const created = await createSectionInTx(tx, current.data, prepared, totals, locale);
        if (created.ok) await keepMenuImageUploads(tx, keptUploads(location, uploaded, created.data.content));
        return created;
      }),
    (section) => section.content,
  );
};

/**
 * Applies only the fields `patch` names; visibility and position stay as stored unless the patch sets them. A menu
 * may gain items only within {@link MAX_PUBLIC_MENU_ITEMS}; a change that adds none always saves, so a page saved
 * before the limits can still be edited down. Every save moves the section's image data to the object store, and
 * images it no longer uses are deleted once it commits.
 */
const updateSection = async (
  targetId: string,
  permissions: VenuePermissions,
  id: string,
  patch: PublicSectionPatch,
  locale?: string,
): Promise<Result<PublicSection>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const [stored] = await sql<{ kind: PublicSection["kind"]; content: unknown; venue_short_id: string }[]>`
    SELECT s.kind, s.content, v.short_id AS venue_short_id
    FROM venue.public_sections s JOIN venue.venues v ON v.id = s.venue_id
    WHERE s.venue_id = ${venueId}::uuid AND s.id = ${id}::uuid
  `;
  if (!stored) return fail(err.notFound("Public section"));
  const kind = patch.kind ?? stored.kind;
  const storedContent = parsePgJsonRecord(stored.content) ?? {};
  const content = patch.content ?? storedContent;
  const venueShortId = stored.venue_short_id;
  const location = await menuImageLocation(venueShortId);
  const storedItems = Array.isArray(storedContent.items) ? storedContent.items : [];
  const images = await storeMenuImages({ id: venueId, shortId: venueShortId }, { kind, content }, storedItems, locale);
  if (!images.ok) return images;
  const { addresses, uploaded } = images.data;
  const result = await withStoredImages(
    location,
    uploaded,
    () => updateSectionInTx(venueId, permissions, id, patch, { addresses, location, uploaded }, locale),
    (saved) => saved.section.content,
  );
  if (!result.ok) return result;
  if (result.data.removedImages > 0) notifyMenuImageCleanup();
  return ok(result.data.section);
};

const updateSectionInTx = async (
  venueId: string,
  permissions: VenuePermissions,
  id: string,
  patch: PublicSectionPatch,
  images: { addresses: ReadonlyMap<string, string>; location: MenuImageLocation; uploaded: readonly string[] },
  locale?: string,
): Promise<Result<{ section: PublicSection; removedImages: number }>> =>
  inVenueTransaction(async (tx) => {
    const others = await lockSectionTotals(tx, venueId, id);
    const approved = await currentVenue(tx, permissions, venueId);
    if (!approved.ok) return approved;
    const [row] = await tx<DbPublicSection[]>`
      SELECT * FROM venue.public_sections WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid FOR UPDATE
    `;
    if (!row) return fail(err.notFound("Public section"));
    const current = mapSection(row);
    const merged = PublicSectionInputSchema.safeParse({
      kind: patch.kind ?? current.kind,
      title: patch.title ?? current.title,
      content: withMenuImageAddresses(patch.content ?? current.content, images.addresses),
      enabled: patch.enabled ?? current.enabled,
      position: patch.position ?? current.position,
    });
    if (!merged.success) {
      return fail(err.badInput(merged.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(", ")));
    }
    // The external-image check before the uploads read the section without a lock; repeat it on the locked row, so
    // an edit that changed an item meanwhile cannot carry another address through.
    const mergedItems = Array.isArray(merged.data.content.items) ? merged.data.content.items : [];
    const currentItems = Array.isArray(current.content.items) ? current.content.items : [];
    const foreign = foreignMenuImageIndex(images.location, mergedItems, currentItems);
    if (foreign !== null) {
      const { t } = venueMessages.resolve(locale ? [locale] : []);
      return fail({ code: MENU_IMAGE_INVALID, status: 422 as const, message: t.menuImageExternal({ position: foreign + 1 }) });
    }
    const addedItems = publicMenuItemCount(merged.data) - publicMenuItemCount(current);
    const items = others.items + publicMenuItemCount(merged.data);
    if (addedItems > 0 && items > MAX_PUBLIC_MENU_ITEMS) return menuItemLimitReached(items, locale);
    const input = stripSectionImages(merged.data);
    const [updated] = await tx<DbPublicSection[]>`
      UPDATE venue.public_sections
      SET kind = ${input.kind},
          title = ${input.title},
          content = ${JSON.stringify(input.content)}::text::jsonb,
          enabled = ${input.enabled},
          position = ${input.position},
          updated_at = now()
      WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid
      RETURNING *
    `;
    if (!updated) return fail(err.notFound("Public section"));
    const saved = mapSection(updated);
    await keepMenuImageUploads(tx, keptUploads(images.location, images.uploaded, saved.content));
    const before = sectionImageKeys(images.location, current.content);
    const removed = await unreferencedMenuImageKeys(tx, venueId, images.location, before);
    await enqueueMenuImageCleanup(tx, images.location, removed);
    return ok({ section: saved, removedImages: removed.length });
  });

/**
 * Puts every section of the Venue in the order of `ids`, all or nothing. The list must name each section of this
 * Venue exactly once: a section of another Venue is not found, and a list that misses one, for example because
 * someone added a section meanwhile, changes nothing. One statement writes every position, however many sections
 * the Venue has.
 */
const reorderSections = async (targetId: string, permissions: VenuePermissions, ids: string[]): Promise<Result<PublicSection[]>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  return inVenueTransaction(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      SELECT id FROM venue.public_sections WHERE venue_id = ${venueId}::uuid ORDER BY position, created_at FOR UPDATE
    `;
    const approved = await currentVenue(tx, permissions, venueId);
    if (!approved.ok) return approved;
    const current = new Set(rows.map((row) => row.id));
    if (ids.some((id) => !current.has(id))) return fail(err.notFound("Public section"));
    if (new Set(ids).size !== ids.length || ids.length !== current.size) {
      return fail(err.badInput("List every section of the venue exactly once"));
    }
    await tx`
      UPDATE venue.public_sections AS section
      SET position = ordered.position, updated_at = now()
      FROM unnest(${toPgUuidArray(ids)}::uuid[]) WITH ORDINALITY AS ordered(id, position)
      WHERE section.venue_id = ${venueId}::uuid AND section.id = ordered.id
    `;
    const updated = await tx<DbPublicSection[]>`
      SELECT * FROM venue.public_sections WHERE venue_id = ${venueId}::uuid ORDER BY position, created_at
    `;
    return ok(updated.map(mapSection));
  });
};

/** Deletes a section and, once that commits, the menu images no other section of the Venue uses. */
const deleteSection = async (targetId: string, permissions: VenuePermissions, id: string): Promise<Result<void>> => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
  const venueShortId = await venueShortIdOf(venueId);
  if (!venueShortId) return ok();
  const location = await menuImageLocation(venueShortId);
  const removed = await inVenueTransaction<string[]>(async (tx) => {
    await lockSectionTotals(tx, venueId);
    const current = await currentVenue(tx, permissions, venueId);
    if (!current.ok) return current;
    const [deleted] = await tx<{ content: unknown }[]>`
      DELETE FROM venue.public_sections WHERE venue_id = ${venueId}::uuid AND id = ${id}::uuid RETURNING content
    `;
    if (!deleted) return ok([]);
    const before = sectionImageKeys(location, parsePgJsonRecord(deleted.content) ?? {});
    const keys = await unreferencedMenuImageKeys(tx, venueId, location, before);
    await enqueueMenuImageCleanup(tx, location, keys);
    return ok(keys);
  });
  if (!removed.ok) return removed;
  if (removed.data.length > 0) notifyMenuImageCleanup();
  return ok();
};

const createFeedback = async (venueId: string, input: z.infer<typeof FeedbackInputSchema>): Promise<Result<FeedbackEntry>> => {
  const [venue] = await sql<{ public_enabled: boolean; feedback_enabled: boolean }[]>`
    SELECT public_enabled, feedback_enabled FROM venue.venues WHERE id = ${venueId}::uuid
  `;
  if (!venue?.public_enabled) return fail(err.notFound("Venue"));
  if (!venue?.feedback_enabled) return fail(err.badInput("Feedback is disabled for this venue"));
  return changingVenue(async () => {
    const [row] = await sql<DbFeedbackEntry[]>`
    INSERT INTO venue.feedback_entries (venue_id, rating, comment)
    VALUES (${venueId}::uuid, ${input.rating}, ${input.comment?.trim() || null})
    RETURNING *
  `;
    return row ? ok(mapFeedback(row)) : fail(err.internal("Failed to submit feedback"));
  });
};

export type FeedbackQuery = {
  /** Calendar days in the Venue's time zone, today included; 1 to 30, default 30. */
  days?: number;
  includeEntries?: boolean;
  search?: string;
  /** Lists only ratings with a written comment; like `search`, it narrows the entries, not the figures. */
  withComment?: boolean;
  /** 1-based page of matching entries; clamped to the last page. */
  page?: number;
};

const feedbackStart = (venue: Pick<Venue, "timezone">, options: FeedbackQuery) => {
  const days = Math.max(1, Math.min(30, options.days ?? 30));
  const today = localDateKey(new Date(), venue.timezone);
  return instantFor(dateKeyAfterDays(today, -(days - 1), venue.timezone), "00:00", venue.timezone);
};

type FeedbackPageQuery = Omit<FeedbackQuery, "includeEntries"> & { initialTotal?: number };

/** The dashboard and its continuation read the same window and page. Scrolling skips the chart and schedule. */
const readFeedbackEntries = async (venueId: string, windowStart: Date, options: FeedbackPageQuery) => {
  const search = options.search?.trim() || null;
  const pattern = search ? `%${search}%` : null;
  const withComment = options.withComment === true;
  const [matching] = await sql<{ total: number }[]>`
    SELECT COUNT(*)::int AS total
    FROM venue.feedback_entries
    WHERE venue_id = ${venueId}::uuid
      AND created_at >= ${windowStart}
      AND (${pattern}::text IS NULL OR COALESCE(comment, '') ILIKE ${pattern})
      AND (NOT ${withComment}::boolean OR comment IS NOT NULL)
  `;
  // New ratings enter at the head. Skip those that arrived after the first page without exposing any rating IDs.
  const current = matching?.total ?? 0;
  const total = Math.min(options.initialTotal ?? current, current);
  const page = Math.min(Math.max(1, options.page ?? 1), Math.max(1, Math.ceil(total / FEEDBACK_PAGE_SIZE)));
  const offset = current - total + (page - 1) * FEEDBACK_PAGE_SIZE;
  const entries = await sql<DbFeedbackEntry[]>`
    SELECT * FROM venue.feedback_entries
    WHERE venue_id = ${venueId}::uuid
      AND created_at >= ${windowStart}
      AND (${pattern}::text IS NULL OR COALESCE(comment, '') ILIKE ${pattern})
      AND (NOT ${withComment}::boolean OR comment IS NOT NULL)
    ORDER BY created_at DESC, id DESC
    LIMIT ${FEEDBACK_PAGE_SIZE} OFFSET ${offset}
  `;
  return { entries: entries.map(mapFeedback), entriesPage: { page, pageSize: FEEDBACK_PAGE_SIZE, total } };
};

const feedbackEntries = async (target: Pick<Venue, "id" | "timezone">, permissions: PermissionContext, options: FeedbackPageQuery) => {
  const allowed = await permissions.require(venueRule, target.id, "write", venueDenied());
  if (!allowed.ok) return allowed;
  return ok(await readFeedbackEntries(authorizedId(allowed.data, venueRule, "write"), feedbackStart(target, options), options));
};

/**
 * Visitor feedback of the last `days` calendar days in the Venue's time zone.
 * Counts, daily buckets, and the entry list share that one window, so without
 * a search the entry total equals the ratings count.
 */
const readFeedbackSummary = async (
  venue: Pick<Venue, "id" | "timezone">,
  options: FeedbackQuery = {},
): Promise<{ summary: FeedbackSummary; entries: FeedbackEntry[]; entriesPage: VenueDashboard["feedbackEntriesPage"] }> => {
  const windowStart = feedbackStart(venue, options);
  const [summary] = await sql<{ count: number; average_rating: number | null; comment_count: number; low_count: number }[]>`
    SELECT COUNT(*)::int AS count, ROUND(AVG(rating)::numeric, 2)::float AS average_rating, COUNT(comment)::int AS comment_count,
      COUNT(*) FILTER (WHERE rating <= ${FEEDBACK_LOW_RATING})::int AS low_count
    FROM venue.feedback_entries
    WHERE venue_id = ${venue.id}::uuid AND created_at >= ${windowStart}
  `;
  const buckets = await sql<{ date: string | Date; count: number; average_rating: number | null }[]>`
    SELECT (created_at AT TIME ZONE ${venue.timezone})::date AS date, COUNT(*)::int AS count, ROUND(AVG(rating)::numeric, 2)::float AS average_rating
    FROM venue.feedback_entries
    WHERE venue_id = ${venue.id}::uuid AND created_at >= ${windowStart}
    GROUP BY 1
    ORDER BY 1
  `;
  const page = options.includeEntries ? await readFeedbackEntries(venue.id, windowStart, options) : null;
  return {
    summary: {
      count: summary?.count ?? 0,
      averageRating: summary?.average_rating ?? null,
      commentCount: summary?.comment_count ?? 0,
      lowCount: summary?.low_count ?? 0,
      buckets: buckets.map((bucket) => ({ date: toDateKey(bucket.date), count: bucket.count, averageRating: bucket.average_rating })),
    },
    entries: page?.entries ?? [],
    entriesPage: page?.entriesPage ?? null,
  };
};

const feedbackSummary = async (target: Pick<Venue, "id" | "timezone">, permissions: PermissionContext, options: FeedbackQuery = {}) => {
  const allowed = await permissions.require(venueRule, target.id, "write", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "write") };
  return ok(await readFeedbackSummary(venue, options));
};

/**
 * Whether the Venue's `permission` shows internal content: visitor feedback and
 * hidden sections are for write and admin; readers see what the public page shows.
 */
const canSeeInternal = (venue: Venue): boolean => hasPermission(venue.permission ?? "none", "write");

/**
 * The sections the public page shows on the Venue-local date of `now`: enabled ones, with menus cut to available
 * items, within the page's limits.
 */
const publicSections = async (venue: Venue, now: Date): Promise<PublicSection[]> =>
  capPublicSections(filterPublicMenuSections(await listSections(venue.id, true), localDateKey(now, venue.timezone)));

const statusForVenue = async (venue: Venue, now = new Date(), includeSections = true, locale?: string): Promise<PublicStatus> => {
  const { t } = venueMessages.resolve(locale ? [locale] : []);
  const days = 14;
  const startDate = localDateKey(now, venue.timezone);
  const endDate = dateKeyAfterDays(startDate, days, venue.timezone);
  const rangeEnd = instantFor(endDate, "00:00", venue.timezone);
  // Exceptions reach further than openings: visitors learn about a closed holiday weeks before it.
  const [openingRules, overrides, templates, assignments, sections] = await Promise.all([
    listOpeningRules(venue.id),
    listOverridesForDateRange(venue.id, startDate, dateKeyAfterDays(startDate, Math.max(days, PUBLIC_EXCEPTION_DAYS), venue.timezone)),
    listTemplatesForRange(venue, { startDate, days }),
    assignmentSummariesForRange(venue.id, new Date(now.getTime() - 1), rangeEnd),
    includeSections ? publicSections(venue, now) : Promise.resolve([]),
  ]);
  const availability = buildPublicAvailability({ venue, openingRules, overrides, templates, assignments, now, days, locale });

  return {
    venue,
    ...availability,
    statusLabel: availability.open ? t.openNow : t.closedNow,
    openingRules,
    sections,
  };
};

const publicStatus = async (shortId: string, now = new Date(), locale?: string): Promise<PublicStatus | null> => {
  const venue = await getVenueByShortId(shortId);
  return venue?.publicEnabled ? statusForVenue(venue, now, true, locale) : null;
};

/**
 * The schedule's key figures for today and the following days in the Venue's time zone. The window does not
 * follow the calendar, so the figures stay the same while people page through weeks and months.
 */
const scheduleOutlook = async (venue: Venue, templates: ShiftTemplate[], now = new Date()): Promise<ScheduleOutlook> => {
  const startDate = localDateKey(now, venue.timezone);
  const slots = (await upcomingSlotSummaries(venue, { startDate, days: SCHEDULE_OUTLOOK_DAYS, templates })).filter(
    (slot) => new Date(slot.endsAt) >= now,
  );
  const next = slots.filter((slot) => slot.missingPeople > 0).sort((left, right) => left.startsAt.localeCompare(right.startsAt))[0];
  return {
    startDate,
    endDate: dateKeyAfterDays(startDate, SCHEDULE_OUTLOOK_DAYS - 1, venue.timezone),
    missingPeople: slots.reduce((sum, slot) => sum + slot.missingPeople, 0),
    nextGap: next
      ? {
          templateId: next.template.id,
          date: next.date,
          title: next.template.title,
          startsAt: next.startsAt,
          endsAt: next.endsAt,
          missingPeople: next.missingPeople,
        }
      : null,
  };
};

export type VenueDashboardOptions = {
  slotStartDate?: string;
  slotDays?: number;
  includeFeedbackEntries?: boolean;
  feedbackDays?: number;
  feedbackSearch?: string;
  feedbackComments?: boolean;
  feedbackPage?: number;
};

/** How many shifts the caller holds at a venue, for the count beside "Meine Schichten". */
const countMyShifts = async (venue: Venue, user: UserLike | null) =>
  user
    ? sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM venue.shift_assignments
      WHERE venue_id = ${venue.id}::uuid
        AND user_id = ${user.id}::uuid
    `.then((rows) => rows[0]?.count ?? 0)
    : 0;

/**
 * The person's next shifts over every venue they still reach: those that have not ended and start within `days`,
 * soonest first, at most `limit`, each with up to four of the people in it (a shift's others in the same slot; free
 * time's others at the venue while it lasts, from sign-ups that began at most a day before) and how many they are.
 * `total` and `venues` count the whole window, also past the limit. One statement for all venues and faces: the
 * person's sign-ups read by `idx_venue_shift_assignments_user_time`, the faces by the template or the venue index.
 */
const myUpcomingShifts = async (user: UserLike, now: Date, options: { days: number; limit: number }): Promise<UpcomingShifts> => {
  const principalMatch = buildAccessPrincipalCondition({
    subject: toAccessSubject(user).subject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      permission: null,
    },
  });
  const horizon = new Date(now.getTime() + options.days * 86_400_000);
  const rows = await sql<
    {
      short_id: string;
      starts_at: Date;
      ends_at: Date;
      title: string | null;
      venue_short_id: string;
      venue_name: string;
      venue_icon: string;
      venue_accent_color: string;
      venue_timezone: string;
      total: number;
      venues: number;
      coworker_names: string[];
      coworker_count: number;
      next_venue_short_id: string | null;
      next_venue_name: string | null;
    }[]
  >`
    WITH mine AS (
      SELECT sa.id, sa.short_id, sa.venue_id, sa.template_id, sa.starts_at, sa.ends_at
      FROM venue.shift_assignments sa
      WHERE sa.user_id = ${user.id}::uuid
        AND sa.ends_at > ${now}
        AND sa.starts_at < ${horizon}
        AND EXISTS (
          SELECT 1 FROM venue.venue_access va JOIN auth.access a ON a.id = va.access_id
          WHERE va.venue_id = sa.venue_id AND a.permission <> 'none' AND ${principalMatch}
        )
    ), shown AS (
      SELECT * FROM mine ORDER BY starts_at, id LIMIT ${options.limit}
    )
    SELECT s.short_id, s.starts_at, s.ends_at, st.title,
      v.short_id AS venue_short_id, v.name AS venue_name, v.icon AS venue_icon, v.accent_color AS venue_accent_color,
      v.timezone AS venue_timezone,
      (SELECT count(*) FROM mine)::int AS total,
      (SELECT count(DISTINCT venue_id) FROM mine)::int AS venues,
      COALESCE(w.names, '{}') AS coworker_names,
      COALESCE(w.count, 0)::int AS coworker_count,
      nv.short_id AS next_venue_short_id, nv.name AS next_venue_name
    FROM shown s
    JOIN venue.venues v ON v.id = s.venue_id
    LEFT JOIN venue.venues nv ON nv.id = (SELECT venue_id FROM mine ORDER BY starts_at, id OFFSET ${options.limit} LIMIT 1)
    LEFT JOIN venue.shift_templates st ON st.id = s.template_id
    LEFT JOIN LATERAL (
      SELECT (array_agg(p.name ORDER BY p.name))[1:4] AS names, count(*) AS count
      FROM (
        SELECT DISTINCT o.user_id, COALESCE(NULLIF(u.display_name, ''), u.uid) AS name
        FROM (
          SELECT o.user_id FROM venue.shift_assignments o
          WHERE s.template_id IS NOT NULL AND o.template_id = s.template_id AND o.starts_at = s.starts_at
          UNION ALL
          SELECT o.user_id FROM venue.shift_assignments o
          WHERE s.template_id IS NULL AND o.venue_id = s.venue_id
            AND o.starts_at >= s.starts_at - INTERVAL '1 day' AND o.starts_at < s.ends_at AND o.ends_at > s.starts_at
        ) o
        JOIN auth.users u ON u.id = o.user_id
        WHERE o.user_id <> ${user.id}::uuid
      ) p
    ) w ON true
    ORDER BY s.starts_at, s.id
  `;
  return {
    entries: rows.map((row) => ({
      id: row.short_id,
      venue: {
        id: row.venue_short_id,
        name: row.venue_name,
        icon: row.venue_icon,
        accentColor: row.venue_accent_color,
        timezone: row.venue_timezone,
      },
      startsAt: row.starts_at.toISOString(),
      endsAt: row.ends_at.toISOString(),
      title: row.title,
      coworkers: { names: row.coworker_names, count: row.coworker_count },
    })),
    total: rows[0]?.total ?? 0,
    venues: rows[0]?.venues ?? 0,
    next:
      rows[0]?.next_venue_short_id && rows[0].next_venue_name
        ? { venueId: rows[0].next_venue_short_id, venueName: rows[0].next_venue_name }
        : null,
  };
};

/**
 * How each venue stands now by its regular hours and date exceptions (see `openStateAt`): one read of the hours of all
 * given venues and their exceptions in the days that can matter, by `idx_venue_opening_rules_venue_weekday` and
 * `idx_venue_date_overrides_venue_date`. Keyed by venue id.
 */
const openStates = async (venues: readonly Venue[], now: Date): Promise<Map<string, VenueOpenState>> => {
  if (venues.length === 0) return new Map();
  const ids = sql.array(
    venues.map((venue) => venue.id),
    "UUID",
  );
  // every time zone's today lies within a day of UTC's
  const from = dates.formatDateKey(new Date(now.getTime() - 86_400_000), { timeZone: "UTC" });
  const to = dates.formatDateKey(new Date(now.getTime() + (OPEN_STATE_DAYS + 1) * 86_400_000), { timeZone: "UTC" });
  const rows = await sql<
    {
      venue_id: string;
      date: string | null;
      kind: "rule" | "open" | "closed";
      weekday: number | null;
      start_time: string | null;
      end_time: string | null;
    }[]
  >`
    SELECT venue_id, NULL::text AS date, 'rule' AS kind, weekday,
      to_char(start_time, 'HH24:MI') AS start_time, to_char(end_time, 'HH24:MI') AS end_time
    FROM venue.opening_rules
    WHERE venue_id = ANY(${ids})
    UNION ALL
    SELECT venue_id, to_char(date, 'YYYY-MM-DD'), kind, NULL,
      to_char(start_time, 'HH24:MI'), to_char(end_time, 'HH24:MI')
    FROM venue.date_overrides
    WHERE venue_id = ANY(${ids}) AND date >= ${from}::date AND date <= ${to}::date
  `;
  return new Map(
    venues.map((venue) => {
      const own = rows.filter((row) => row.venue_id === venue.id);
      return [
        venue.id,
        openStateAt({
          venue,
          now,
          openingRules: own.flatMap((row) =>
            row.kind === "rule" && row.weekday !== null && row.start_time && row.end_time
              ? [{ weekday: row.weekday, startTime: row.start_time, endTime: row.end_time }]
              : [],
          ),
          overrides: own.flatMap((row) =>
            row.kind !== "rule" && row.date ? [{ date: row.date, kind: row.kind, startTime: row.start_time, endTime: row.end_time }] : [],
          ),
        }),
      ];
    }),
  );
};

/** The figures a venue's sidebar shows on every page (my shifts, feedback), without the schedule a dashboard loads. */
const navFacts = async (resource: Venue, permissions: PermissionContext, user: UserLike | null) => {
  const allowed = await permissions.require(venueRule, resource.id, "read", venueDenied());
  if (!allowed.ok) return allowed;

  const id = authorizedId(allowed.data, venueRule, "read");
  const write = await permissions.require(venueRule, id, "write");
  const venue = { ...resource, id, permission: await permissions.level(venueRule, id) };
  const [myShiftCount, feedback] = await Promise.all([
    countMyShifts(venue, user),
    write.ok ? readFeedbackSummary(venue, { includeEntries: false }) : null,
  ]);
  return ok({ myShiftCount, feedback: feedback?.summary ?? null });
};

/**
 * Loads the workspace view using the entry's snapshot to project internal content.
 */
const dashboard = async (
  resource: Venue,
  permissions: PermissionContext,
  user: UserLike | null,
  options: VenueDashboardOptions = {},
): Promise<Result<InternalVenueDashboard>> => {
  const permission = await permissions.require(venueRule, resource.id, "read", venueDenied());
  if (!permission.ok) return permission;

  const id = authorizedId(permission.data, venueRule, "read");
  const write = await permissions.require(venueRule, id, "write");
  const venue = { ...resource, id, permission: await permissions.level(venueRule, id) };
  const start = new Date();
  const end = new Date(start.getTime() + 30 * 86_400_000);
  const slotDays = Math.max(0, options.slotDays ?? 14);
  const internal = write.ok;
  const [openingRules, overrides, templates, assignments, sections, feedback, myShiftCount] = await Promise.all([
    listOpeningRules(venue.id),
    listOverrides(venue.id),
    listTemplates(venue.id),
    assignmentsForRange(venue.id, start, end),
    internal ? listSections(venue.id) : venue.publicEnabled ? publicSections(venue, start) : Promise.resolve([]),
    internal
      ? readFeedbackSummary(venue, {
          days: options.feedbackDays,
          includeEntries: options.includeFeedbackEntries ?? false,
          search: options.feedbackSearch,
          withComment: options.feedbackComments,
          page: options.feedbackPage,
        })
      : Promise.resolve(null),
    countMyShifts(venue, user),
  ]);
  const [{ slots, otherAssignments }, outlook] = await Promise.all([
    slotWindow(venue, { startDate: options.slotStartDate, days: slotDays }),
    scheduleOutlook(venue, templates),
  ]);

  return ok({
    venue,
    openingRules,
    overrides,
    templates,
    slots,
    otherAssignments,
    outlook,
    assignments,
    myUpcomingShifts: user ? assignments.filter((assignment) => assignment.userId === user.id) : [],
    myShiftCount,
    sections,
    feedback: feedback?.summary ?? null,
    feedbackEntries: feedback?.entries ?? [],
    feedbackEntriesPage: feedback?.entriesPage ?? null,
  });
};

/**
 * The person's calendar token in one statement: read when it exists, written only the first time. Every venue page
 * shows the calendar link, so a page view never writes. Two first views at once: the second reads what the first wrote.
 */
const getOrCreateIcalToken = async (userId: string): Promise<string> => {
  const [row] = await sql<{ token: string }[]>`
    WITH existing AS (
      SELECT token FROM venue.user_ical_tokens WHERE user_id = ${userId}::uuid
    ), created AS (
      INSERT INTO venue.user_ical_tokens (user_id)
      SELECT ${userId}::uuid WHERE NOT EXISTS (SELECT 1 FROM existing)
      ON CONFLICT (user_id) DO NOTHING
      RETURNING token
    )
    SELECT token FROM existing UNION ALL SELECT token FROM created
  `;
  if (row) return row.token;
  const [raced] = await sql<{ token: string }[]>`SELECT token FROM venue.user_ical_tokens WHERE user_id = ${userId}::uuid`;
  if (!raced) throw new Error("Failed to create iCal token");
  return raced.token;
};

/** The subscription URL of a calendar token on the Cloud's public origin, so it works when copied into a calendar app. */
const icalUrl = async (token: string): Promise<string> =>
  `${publicCloudOrigin(await coreSettings.get<string>("app.url"))}/api/venue/calendar/${token}.ics`;

/** Replaces the user's calendar token, so the previous subscription URL stops working. */
const renewIcalToken = async (userId: string): Promise<string> => {
  const [row] = await sql<{ token: string }[]>`
    INSERT INTO venue.user_ical_tokens (user_id)
    VALUES (${userId}::uuid)
    ON CONFLICT (user_id) DO UPDATE SET token = encode(gen_random_bytes(24), 'hex'), created_at = now()
    RETURNING token
  `;
  if (!row) throw new Error("Failed to renew iCal token");
  return row.token;
};

const getUserIdByIcalToken = async (token: string): Promise<string | null> => {
  const [row] = await sql<{ user_id: string }[]>`
    SELECT user_id FROM venue.user_ical_tokens WHERE token = ${token}
  `;
  return row?.user_id ?? null;
};

/**
 * The user's shifts as an iCal feed. A calendar app fetches it without a person's locale, so `locale` is the Cloud's
 * default language (`app.locale`), as for Venue notifications.
 */
const generateUserIcs = async (userId: string, baseUrl: string, locale: string): Promise<string> => {
  const { t } = venueMessages.resolve([locale]);
  const origin = publicCloudOrigin(baseUrl);
  const rows = await sql<(DbShiftAssignment & { venue_name: string; venue_short_id: string })[]>`
    SELECT sa.*, u.display_name AS user_display_name, st.title AS template_title, v.name AS venue_name, v.short_id AS venue_short_id
    FROM venue.shift_assignments sa
    JOIN venue.venues v ON v.id = sa.venue_id
    JOIN auth.users u ON u.id = sa.user_id
    LEFT JOIN venue.shift_templates st ON st.id = sa.template_id
    WHERE sa.user_id = ${userId}::uuid
      AND sa.ends_at >= now() - INTERVAL '30 days'
    ORDER BY sa.starts_at
  `;
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//StuVe Cloud//Venue//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  for (const row of rows) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:venue-${row.short_id}@stuve.cloud`,
      `DTSTAMP:${icsDate(new Date())}`,
      `DTSTART:${icsDate(row.starts_at)}`,
      `DTEND:${icsDate(row.ends_at)}`,
      `SUMMARY:${escapeIcs(t.calendarEventTitle({ venue: row.venue_name }))}`,
      `DESCRIPTION:${escapeIcs([row.template_title ?? t.freeTime, row.note].filter(Boolean).join("\n"))}`,
      `URL:${escapeIcs(`${origin}/app/venue/${row.venue_short_id}`)}`,
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
};

const readOpeningRules = async (targetId: string, permissions: PermissionContext) => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "read");
  return ok(await listOpeningRules(id));
};

const readOverrides = async (targetId: string, permissions: PermissionContext) => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "read");
  return ok(await listOverrides(id));
};

const readTemplates = async (targetId: string, permissions: PermissionContext) => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "read");
  return ok(await listTemplates(id));
};

const readTemplatesForRange = async (
  target: Venue,
  permissions: PermissionContext,
  options: { startDate?: string; days?: number; limit?: number },
) => {
  const allowed = await permissions.require(venueRule, target.id, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "read") };
  return ok(await listTemplatesForRange(venue, options));
};

const readTemplate = async (targetId: string, permissions: PermissionContext, id: string) => {
  const allowed = await permissions.require(venueRule, targetId, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "read");
  const template = await getTemplate(id);
  return template?.venueId === venueId ? ok(template) : fail(err.notFound("Shift"));
};

const readShiftSummaries = async (
  target: Venue,
  permissions: PermissionContext,
  options: UpcomingSlotsOptions & { currentUserId?: string | null },
) => {
  const allowed = await permissions.require(venueRule, target.id, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "read") };
  return ok(await upcomingSlotSummaries(venue, options));
};

const readStatus = async (venue: Venue, permissions: PermissionContext, now = new Date(), includeSections = true, locale?: string) => {
  if (!venue.publicEnabled) {
    const allowed = await permissions.require(venueRule, venue.id, "read", venueDenied());
    if (!allowed.ok) return allowed;
    return ok(await statusForVenue({ ...venue, id: authorizedId(allowed.data, venueRule, "read") }, now, includeSections, locale));
  }
  return ok(await statusForVenue(venue, now, includeSections, locale));
};

const previewStatus = async (target: Venue, permissions: PermissionContext, now: Date, locale?: string) => {
  const allowed = await permissions.require(venueRule, target.id, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venue = { ...target, id: authorizedId(allowed.data, venueRule, "admin") };
  return ok(await statusForVenue(venue, now, true, locale));
};

/** A SQL-filtered discovery result, including only the data the selected widget size needs. */
const discoverToday = async (
  subject: VenueAccessSubject,
  userId: string,
  options: { size: "small" | "medium" | "large"; now: Date; locale?: string },
) => {
  const [venue] = await discoverVenues(subject, { limit: 1 });
  if (!venue) return null;
  const { size, now, locale } = options;
  const [status, slots, mine] = await Promise.all([
    venue.publicEnabled ? statusForVenue(venue, now, false, locale) : null,
    size === "small"
      ? []
      : listTemplatesForRange(venue, { days: 14, limit: TODAY_SHIFTS_READ + 1 }).then((templates) =>
          templates.length > TODAY_SHIFTS_READ ? null : upcomingSlotSummaries(venue, { days: 14, templates }),
        ),
    size === "large"
      ? listPersonalAssignments(userId, { venueId: venue.id, from: now, to: new Date(now.getTime() + 30 * 86_400_000), limit: 1 })
      : [],
  ]);
  return { venue, status, slots, mine };
};

/** Trusted system scan data. Recipient grants are filtered separately in one batched query. */
const notificationSchedule = async (id: string, window: NoticeWindow) => {
  const venue = await getVenueSummary(id);
  if (!venue) return null;
  const { startDate, days } = noticeWindowDays(window, venue.timezone);
  const overrides = await listOverridesForDateRange(id, startDate, dateKeyAfterDays(startDate, days, venue.timezone));
  const closed = new Set(overrides.filter((override) => override.kind === "closed").map((override) => override.date));
  const slots = venue.signupMode === "free" ? [] : await upcomingSlotSummaries(venue, { startDate, days });
  const gaps = slots.filter((slot) => slot.missingPeople > 0 && !closed.has(slot.date) && isInNoticeWindow(slot.startsAt, window));
  const openingRules = gaps.length > 0 ? await listOpeningRules(id) : [];
  return { venue, overrides, gaps, openingRules };
};

export const venueService = {
  access: { list: listAccess, grant: grantAccess, update: changeAccess, revoke: revokeAccess },
  venues: {
    list: listVenues,
    discover: discoverVenues,
    discoverPublic: discoverPublicVenues,
    read: readVenue,
    create: createVenue,
    update: updateVenue,
    delete: deleteVenue,
  },
  venueTemplates: { list: listVenueTemplates, instantiate: instantiateVenueTemplate },
  openingRules: { list: readOpeningRules, create: createOpeningRule, update: updateOpeningRule, delete: deleteOpeningRule },
  overrides: {
    list: readOverrides,
    upsert: upsertOverride,
    update: updateOverride,
    delete: deleteOverride,
  },
  templates: {
    list: readTemplates,
    listRange: readTemplatesForRange,
    get: readTemplate,
    create: createTemplate,
    createMany: createTemplates,
    update: updateTemplate,
    delete: deleteTemplate,
  },
  shifts: { listSummary: readShiftSummaries },
  assignments: {
    mine: listPersonalAssignments,
    getPersonal: getPersonalAssignment,
    getPersonalById: getPersonalAssignmentById,
    signupTemplate,
    signupTemplateWeeks,
    signupFree,
    cancel: cancelAssignment,
  },
  sections: { create: createSection, update: updateSection, reorder: reorderSections, delete: deleteSection },
  feedback: { create: createFeedback, summary: feedbackSummary, entries: feedbackEntries },
  canSeeInternal,
  status: readStatus,
  preview: previewStatus,
  discoverToday,
  notificationSchedule,
  publicStatus,
  dashboard,
  navFacts,
  myUpcomingShifts,
  openStates,
  publicResources: { resolve: resolvePublicId, resolveMany: resolvePublicIds, resolveOwned: resolveVenuePublicId, ...publicProjection },
  ical: {
    getOrCreateToken: getOrCreateIcalToken,
    renewToken: renewIcalToken,
    url: icalUrl,
    getUserIdByToken: getUserIdByIcalToken,
    generateUser: generateUserIcs,
  },
} as const;
