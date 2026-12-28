import type { SQLQuery } from "bun";
import { z } from "zod";
import type { GroupDirectoryEntry, GroupDirectoryPage } from "../../contracts/group-directory";
import { sql } from "../../runtime/clients";
import { escapeLikePattern } from "../postgres";
import { groupMemberCountsSubquery, managedGroupIdsSubquery } from "./group-sql";

type DbRow = Record<string, unknown>;

/** Groups one page of the list holds. */
export const GROUPS_PAGE = 100;
/** Longest free search of the list. */
export const GROUPS_SEARCH_MAX = 200;

/** Whose list it is: an administrator's whole list, or the Core groups one person manages. */
export type GroupDirectoryScope = { all: true } | { managedBy: string };

/** Whether the group `g` is one of the reader's; personal Linux groups are nobody's here. */
export const groupInScope = (scope: GroupDirectoryScope): SQLQuery => sql`
  NOT EXISTS (SELECT 1 FROM auth.personal_groups pg WHERE pg.group_id = g.id)
  AND ${"all" in scope ? sql`TRUE` : sql`g.source = 'core' AND g.id IN (${managedGroupIdsSubquery(scope.managedBy)})`}`;

const CursorSchema = z.tuple([z.number().int().min(0).max(1), z.string().max(500), z.uuid()]);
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
export const isGroupsCursor = (text: string): boolean => decodeCursor(text) !== null;

/** One name and a count from `rows`, a subquery of a `name` column. */
const firstOf = (rows: SQLQuery): SQLQuery =>
  sql`(SELECT jsonb_build_object('count', COUNT(*)::int, 'first', MIN(d.name))
    || jsonb_strip_nulls(jsonb_build_object('label', CASE WHEN COUNT(*) = 1 THEN MAX(d.label) END)) FROM (${rows}) d)`;

/**
 * One page of groups in one statement: Core's first, then FreeIPA's, each by name, personal Linux groups left out.
 * Members are counted through the groups a group contains, of the same source, each person or service account once; the count
 * walks only from the page's own groups.
 */
export const listGroupDirectory = async (scope: GroupDirectoryScope, search?: string, after?: string): Promise<GroupDirectoryPage> => {
  if (search && search.length > GROUPS_SEARCH_MAX) throw new RangeError("search too long");
  const cursor = after ? decodeCursor(after) : null;
  const everything = "all" in scope;
  const pattern = search ? `%${escapeLikePattern(search.toLowerCase())}%` : null;
  const where = sql`
    ${groupInScope(scope)}
    AND ${pattern ? sql`((LOWER(g.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(g.label) LIKE ${pattern} ESCAPE '\\') OR LOWER(g.description) LIKE ${pattern} ESCAPE '\\')` : sql`TRUE`}`;
  const rank = sql`CASE g.source WHEN 'core' THEN 0 ELSE 1 END`;
  const rows = await sql<DbRow[]>`
    WITH listed AS (
      SELECT g.id, g.name, g.label, g.description, g.source, ${rank} AS rank, LEFT(LOWER(COALESCE(g.label, g.name)), 200) AS sort_name
      FROM auth.groups g WHERE ${where}
    ), page AS (
      SELECT * FROM listed l
      WHERE ${cursor ? sql`(l.rank, l.sort_name, l.id) > (${cursor[0]}::int, ${cursor[1]}, ${cursor[2]}::uuid)` : sql`TRUE`}
      ORDER BY l.rank, l.sort_name, l.id LIMIT ${GROUPS_PAGE + 1}
    ), counted AS (
      ${groupMemberCountsSubquery(sql`SELECT id, source FROM page`)}
    )
    SELECT p.*, COALESCE(c.members, 0) AS members,
      ${cursor ? sql`NULL::json` : sql`(SELECT json_build_object('core', COUNT(*) FILTER (WHERE rank = 0), 'freeipa', COUNT(*) FILTER (WHERE rank = 1)) FROM listed)`} AS totals,
      ${firstOf(sql`SELECT child.name, child.label FROM auth.group_groups_v2 gg JOIN auth.groups child ON child.id = gg.child_group_id AND child.source = p.source WHERE gg.parent_group_id = p.id`)} AS inside,
      ${firstOf(sql`
        SELECT COALESCE(NULLIF(u.display_name, ''), u.mail, u.uid) AS name, NULL::text AS label
        FROM auth.group_manager_users_v2 gmu JOIN auth.users u ON u.id = gmu.user_id WHERE gmu.group_id = p.id
        UNION ALL
        SELECT mg.name, mg.label FROM auth.group_manager_groups_v2 gmg JOIN auth.groups mg ON mg.id = gmg.manager_group_id WHERE gmg.group_id = p.id
        UNION ALL
        SELECT s.name, NULL::text FROM auth.group_manager_service_accounts gms JOIN auth.service_accounts s ON s.id = gms.service_account_id WHERE gms.group_id = p.id
      `)} AS managers,
      ${
        everything
          ? sql`COALESCE((
              SELECT json_agg(DISTINCT j.app_id) FROM auth.access a JOIN auth.app_access j ON j.access_id = a.id WHERE a.group_id = p.id
            ), '[]'::json)`
          : sql`'[]'::json`
      } AS apps
    FROM page p LEFT JOIN counted c ON c.root = p.id
    ORDER BY p.rank, p.sort_name, p.id`;
  const read = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;
  const page = rows.slice(0, GROUPS_PAGE);
  const last = page.at(-1);
  const totals = read<{ core: number; freeipa: number } | null>(page[0]?.totals ?? null);
  return {
    items: page.map(
      (row): GroupDirectoryEntry => ({
        id: row.id as string,
        name: row.name as string,
        ...(typeof row.label === "string" ? { label: row.label } : {}),
        description: (row.description as string | null) || null,
        source: row.source as "core" | "freeipa",
        members: Number(row.members),
        inside: read(row.inside),
        managers: read(row.managers),
        apps: read(row.apps),
      }),
    ),
    // an empty first page has no row to carry the counts
    totals: cursor ? null : { core: Number(totals?.core ?? 0), freeipa: Number(totals?.freeipa ?? 0) },
    next: rows.length > GROUPS_PAGE && last ? encodeCursor([Number(last.rank), String(last.sort_name), last.id as string]) : null,
  };
};
