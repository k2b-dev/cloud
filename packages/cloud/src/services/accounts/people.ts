import type { SQLQuery } from "bun";
import { z } from "zod";
import type { Administrators } from "../../contracts/group-directory";
import type { PeopleEntry, PeopleKind, PeopleNeed, PeopleOverview, PeoplePage } from "../../contracts/people";
import { sql } from "../../runtime/clients";
import { getFreeIpaConfig } from "../freeipa-config";
import { escapeLikePattern, toPgTextArray, toPgUuidArray } from "../postgres";
import { emergencyIdentitySql } from "./identity";

type DbRow = Record<string, unknown>;

/** Accounts one page of the list holds. */
export const PEOPLE_PAGE = 100;
/** Longest free search of the list. */
export const PEOPLE_SEARCH_MAX = 200;
/** Most groups one filter names. */
export const PEOPLE_GROUPS_MAX = 20;
/** Days the ending accounts of the next weeks are counted for. */
export const PEOPLE_END_DAYS = 30;

export type PeopleStatus = "active" | "invited" | "locked";
export type PeopleSeen = "last-7d" | "last-30d" | "older-90d" | "never";

/** What the list asks for; an absent part does not narrow it. */
export type PeopleQuery = {
  kind?: PeopleKind;
  search?: string;
  /** Direct members of any of these groups. */
  groupIds?: readonly string[];
  admin?: boolean;
  statuses?: readonly PeopleStatus[];
  seen?: PeopleSeen;
  /** People only: an agent has no passkey. */
  passkey?: boolean;
  source?: "core" | "freeipa";
};

/** The one place the list asks who administers this Cloud. */
const accountAdminSql = (groupsAdmin: readonly string[]): SQLQuery => sql`(u.profile = 'user' AND CASE
  WHEN u.source = 'core' THEN u.admin
  ELSE EXISTS (
    SELECT 1 FROM auth.ipa_user_effective_groups eg
    WHERE eg.user_id = u.id AND eg.group_name = ANY(${toPgTextArray([...groupsAdmin])}::text[])
  )
END)`;

/**
 * People and agents as one relation, each with why it needs an administrator. Personal keys, app keys and Code accounts
 * are no people and stay out. The emergency access never needs anyone: it is meant to lie unused.
 */
export const peopleSql = (groupsAdmin: readonly string[], now: Date): SQLQuery => sql`
  SELECT a.*, CASE
      WHEN a.kind <> 'agent' AND a.source = 'core' AND NOT a.emergency AND a.expires <= ${now}::timestamptz + interval '14 days' THEN 'ends'
      WHEN a.kind = 'agent' AND NOT a.locked AND a.key_ends <= ${now}::timestamptz + interval '14 days' THEN 'key'
      WHEN a.admin AND NOT a.locked AND NOT a.emergency AND COALESCE(a.last_seen, a.created_at) < ${now}::timestamptz - interval '90 days' THEN 'admin'
      WHEN a.kind <> 'agent' AND a.source = 'core' AND NOT a.locked AND NOT a.emergency AND a.last_seen IS NULL
        AND a.created_at < ${now}::timestamptz - interval '30 days' THEN 'invited'
    END AS need
  FROM (
    SELECT u.id, CASE WHEN u.profile = 'guest' THEN 'guest' ELSE 'person' END AS kind,
      COALESCE(NULLIF(u.display_name, ''), u.mail, u.uid) AS name, u.uid AS handle, u.mail, u.given_name, u.sn, u.avatar_hash,
      u.source, ${accountAdminSql(groupsAdmin)} AS admin, u.status <> 'active' AS locked, ${emergencyIdentitySql("u")} AS emergency,
      u.account_expires AS expires, u.last_login_local AS last_seen, u.created_at, NULL::timestamptz AS key_ends
    FROM auth.users u
    UNION ALL
    SELECT s.id, 'agent', s.name, NULL, NULL, NULL, NULL, s.avatar_hash,
      'core', false, s.status <> 'active', false,
      NULL, k.last_used, s.created_at, k.ends
    FROM auth.service_accounts s
    LEFT JOIN LATERAL (
      SELECT max(c.last_used_at) AS last_used,
        min(c.expires_at) FILTER (WHERE c.status = 'active' AND c.expires_at > ${now}::timestamptz) AS ends
      FROM auth.service_account_credentials c WHERE c.service_account_id = s.id
    ) k ON TRUE
    WHERE s.kind IN ('agent', 'standalone')
  ) a`;

/** When the need of a row arose or ends. */
export const needAtSql = (): SQLQuery => sql`CASE p.need WHEN 'ends' THEN p.expires WHEN 'key' THEN p.key_ends
  WHEN 'admin' THEN COALESCE(p.last_seen, p.created_at) WHEN 'invited' THEN p.created_at END`;

/**
 * Where a page ends: the moment the first page judged who needs someone, and the last row's place in the order. The
 * time of the need is Postgres' own text, so no digit is lost on the way through the browser.
 */
const CursorSchema = z.tuple([
  z.iso.datetime(),
  z.number().int().min(1).max(9),
  z
    .string()
    .max(40)
    .regex(/^[-0-9:.+ a-z]+$/i),
  z.string().max(500),
  z.uuid(),
]);
type Cursor = z.infer<typeof CursorSchema>;

const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const decodeCursor = (text: string): Cursor | null => {
  try {
    const cursor = CursorSchema.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    return cursor.success ? cursor.data : null;
  } catch {
    return null;
  }
};

/** A cursor someone made up or from an older version: the list starts over instead. */
export const isPeopleCursor = (text: string): boolean => decodeCursor(text) !== null;

const iso = (value: unknown): string | null => (value ? (value as Date).toISOString() : null);

/** A row of `peopleSql` with the moment of its need and, where the caller reads them, its first group and their number. */
export const toPeopleEntry = (row: DbRow): PeopleEntry => ({
  id: row.id as string,
  kind: row.kind as PeopleKind,
  name: row.name as string,
  handle: (row.handle as string | null) ?? null,
  mail: (row.mail as string | null) ?? null,
  avatarHash: (row.avatar_hash as string | null) ?? null,
  source: row.source as "core" | "freeipa",
  admin: Boolean(row.admin),
  locked: Boolean(row.locked),
  expires: iso(row.expires),
  lastSeen: iso(row.last_seen),
  group: row.group_id ? { id: row.group_id as string, name: row.group_name as string } : null,
  groupCount: Number(row.group_count ?? 0),
  need: row.need ? { reason: row.need as PeopleNeed["reason"], at: iso(row.need_at)! } : null,
});

/** Whether a query narrows the list beyond its kind; such a list is flat, by name. */
export const isFiltered = (query: PeopleQuery): boolean =>
  Boolean(
    query.search ||
      query.groupIds?.length ||
      query.statuses?.length ||
      query.seen ||
      query.source ||
      query.admin !== undefined ||
      query.passkey !== undefined,
  );

/**
 * One page of the people list in one statement: whoever needs an administrator first, then everyone else by name; a
 * narrowed list is by name alone. The first page also counts the list.
 */
export const listPeople = async (query: PeopleQuery, after?: string, now: Date = new Date()): Promise<PeoplePage> => {
  if (query.search && query.search.length > PEOPLE_SEARCH_MAX) throw new RangeError("search too long");
  if (query.groupIds && query.groupIds.length > PEOPLE_GROUPS_MAX) throw new RangeError("too many groups");
  const cursor = after ? decodeCursor(after) : null;
  const moment = cursor ? new Date(cursor[0]) : now;
  const groupsAdmin = (await getFreeIpaConfig()).groupsAdmin;
  const conditions: SQLQuery[] = [sql`TRUE`];
  if (query.kind) conditions.push(sql`p.kind = ${query.kind}`);
  if (query.search) {
    const pattern = `%${escapeLikePattern(query.search.toLowerCase())}%`;
    conditions.push(sql`(
      LOWER(p.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(p.handle) LIKE ${pattern} ESCAPE '\\'
      OR LOWER(p.mail) LIKE ${pattern} ESCAPE '\\' OR LOWER(p.given_name) LIKE ${pattern} ESCAPE '\\' OR LOWER(p.sn) LIKE ${pattern} ESCAPE '\\'
    )`);
  }
  if (query.groupIds?.length) {
    const ids = toPgUuidArray([...query.groupIds]);
    conditions.push(sql`(
      EXISTS (SELECT 1 FROM auth.user_groups_v2 ug WHERE ug.user_id = p.id AND ug.group_id = ANY(${ids}::uuid[]))
      OR EXISTS (SELECT 1 FROM auth.service_account_groups sg WHERE sg.service_account_id = p.id AND sg.group_id = ANY(${ids}::uuid[]))
    )`);
  }
  if (query.admin !== undefined) conditions.push(query.admin ? sql`p.admin` : sql`NOT p.admin`);
  if (query.statuses?.length) {
    const parts = {
      locked: sql`p.locked`,
      invited: sql`(NOT p.locked AND p.kind <> 'agent' AND p.last_seen IS NULL)`,
      active: sql`(NOT p.locked AND (p.kind = 'agent' OR p.last_seen IS NOT NULL))`,
    };
    const [first, ...others] = query.statuses.map((status) => parts[status]);
    conditions.push(sql`(${others.reduce((acc, part) => sql`${acc} OR ${part}`, first!)})`);
  }
  if (query.seen === "never") conditions.push(sql`p.last_seen IS NULL`);
  if (query.seen === "last-7d") conditions.push(sql`p.last_seen >= ${moment}::timestamptz - interval '7 days'`);
  if (query.seen === "last-30d") conditions.push(sql`p.last_seen >= ${moment}::timestamptz - interval '30 days'`);
  if (query.seen === "older-90d") conditions.push(sql`p.last_seen < ${moment}::timestamptz - interval '90 days'`);
  if (query.passkey !== undefined) {
    const has = sql`EXISTS (SELECT 1 FROM auth.webauthn_credentials w WHERE w.user_id = p.id)`;
    conditions.push(query.passkey ? has : sql`(p.kind <> 'agent' AND NOT ${has})`);
  }
  if (query.source) conditions.push(sql`p.source = ${query.source}`);
  const where = conditions.reduce((acc, part) => sql`${acc} AND ${part}`);
  // a narrowed list is found by name; only the whole list leads with who needs someone
  const rank = isFiltered(query)
    ? sql`9`
    : sql`CASE p.need WHEN 'ends' THEN 1 WHEN 'key' THEN 2 WHEN 'admin' THEN 3 WHEN 'invited' THEN 4 ELSE 9 END`;
  const start = cursor
    ? sql`WHERE (o.rank, o.need_order, o.sort_name, o.id) > (${cursor[1]}::int, ${cursor[2]}::timestamptz, ${cursor[3]}, ${cursor[4]}::uuid)`
    : sql``;
  const rows = await sql<DbRow[]>`
    WITH ordered AS (
      SELECT p.*, ${needAtSql()} AS need_at, ${rank} AS rank,
        CASE WHEN ${rank} = 9 THEN 'infinity'::timestamptz ELSE ${needAtSql()} END AS need_order,
        LEFT(LOWER(p.name), 200) AS sort_name
      FROM (${peopleSql(groupsAdmin, moment)}) p
      WHERE ${where}
    )
    SELECT o.*, o.need_order::text AS need_order_text,
      ${cursor ? sql`NULL::int` : sql`(SELECT COUNT(*)::int FROM ordered)`} AS total,
      g.id AS group_id, g.name AS group_name, COALESCE(g.count, 0)::int AS group_count
    FROM (SELECT * FROM ordered o ${start} ORDER BY o.rank, o.need_order, o.sort_name, o.id LIMIT ${PEOPLE_PAGE + 1}) o
    LEFT JOIN LATERAL (
      SELECT d.id, d.name, COUNT(*) OVER () AS count FROM (
        SELECT g.id, g.name FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id = ug.group_id
        WHERE o.kind <> 'agent' AND ug.user_id = o.id AND NOT EXISTS (SELECT 1 FROM auth.personal_groups pg WHERE pg.group_id = g.id)
        UNION ALL
        SELECT g.id, g.name FROM auth.service_account_groups sg JOIN auth.groups g ON g.id = sg.group_id
        WHERE o.kind = 'agent' AND sg.service_account_id = o.id
      ) d ORDER BY d.name LIMIT 1
    ) g ON TRUE
    ORDER BY o.rank, o.need_order, o.sort_name, o.id`;
  const page = rows.slice(0, PEOPLE_PAGE);
  const last = page.at(-1);
  return {
    items: page.map(toPeopleEntry),
    // an empty first page has no row to carry the count
    total: cursor ? null : Number(page[0]?.total ?? 0),
    next:
      rows.length > PEOPLE_PAGE && last
        ? encodeCursor([moment.toISOString(), Number(last.rank), String(last.need_order_text), String(last.sort_name), last.id as string])
        : null,
  };
};

/** The figures over the list in one statement; `today` is the reader's calendar day (`YYYY-MM-DD`). */
export const peopleOverview = async (today: string, now: Date = new Date()): Promise<PeopleOverview> => {
  const groupsAdmin = (await getFreeIpaConfig()).groupsAdmin;
  const rows = await sql<{ kind: PeopleKind; total: number; needs: number; ends: unknown }[]>`
    WITH people AS MATERIALIZED (${peopleSql(groupsAdmin, now)})
    SELECT k.kind, COUNT(p.id)::int AS total, COUNT(p.need)::int AS needs,
      COALESCE((
        SELECT json_object_agg(d.day, d.count) FROM (
          SELECT (e.expires AT TIME ZONE 'UTC')::date - ${today}::date AS day, COUNT(*)::int AS count
          FROM people e
          WHERE e.kind = k.kind AND e.source = 'core' AND NOT e.emergency
            AND (e.expires AT TIME ZONE 'UTC')::date - ${today}::date BETWEEN 0 AND ${PEOPLE_END_DAYS - 1}
          GROUP BY 1
        ) d
      ), '{}'::json) AS ends
    FROM (VALUES ('person'), ('guest'), ('agent')) AS k(kind)
    LEFT JOIN people p ON p.kind = k.kind
    GROUP BY k.kind`;
  const countsOf = (kind: PeopleKind) => {
    const row = rows.find((entry) => entry.kind === kind);
    const days = (typeof row?.ends === "string" ? JSON.parse(row.ends) : (row?.ends ?? {})) as Record<string, number>;
    return {
      total: row?.total ?? 0,
      needs: row?.needs ?? 0,
      ends: Array.from({ length: PEOPLE_END_DAYS }, (_, day) => Number(days[String(day)] ?? 0)),
    };
  };
  return { person: countsOf("person"), guest: countsOf("guest"), agent: countsOf("agent") };
};

/** Who administers this Cloud, in one statement: how many, and the first four by name. */
export const listAdministrators = async (now: Date = new Date()): Promise<Administrators> => {
  const groupsAdmin = (await getFreeIpaConfig()).groupsAdmin;
  const rows = await sql<DbRow[]>`
    SELECT p.id, p.name, p.avatar_hash, COUNT(*) OVER ()::int AS total
    FROM (${peopleSql(groupsAdmin, now)}) p WHERE p.admin
    ORDER BY LOWER(p.name), p.id LIMIT 4`;
  return {
    total: Number(rows[0]?.total ?? 0),
    first: rows.map((row) => ({
      id: row.id as string,
      name: row.name as string,
      avatarHash: (row.avatar_hash as string | null) ?? null,
    })),
  };
};
