import type { SQLQuery } from "bun";
import type { GroupRecord } from "../../contracts/group-record";
import { sql } from "../../runtime/clients";
import { type GroupDirectoryScope, groupInScope } from "./group-directory";
import { groupMemberCountsSubquery } from "./group-sql";

type DbRow = Record<string, unknown>;

/** Entries of one list of a record; a longer list says how many more there are. */
export const GROUP_RECORD_LIST = 100;

/** The first of `rows` (with a `sort_name` and an `id`) and how many there are, as JSON. */
const listOf = (rows: SQLQuery): SQLQuery => sql`(
  SELECT json_build_object(
    'count', COALESCE(MAX(d.count), 0),
    'items', COALESCE(json_agg(d ORDER BY d.sort_name, d.id) FILTER (WHERE d.id IS NOT NULL), '[]'::json)
  )
  FROM (SELECT r.*, COUNT(*) OVER ()::int AS count FROM (${rows}) r ORDER BY r.sort_name, r.id LIMIT ${GROUP_RECORD_LIST}) d
)`;

/** What stands shared with a group beside the apps it opens. */
const grantsOf = (group: SQLQuery): SQLQuery => sql`(
  SELECT COUNT(*)::int FROM auth.access a
  WHERE a.group_id = ${group} AND NOT EXISTS (SELECT 1 FROM auth.app_access j WHERE j.access_id = a.id)
)`;

/**
 * One group with what stands in it, who manages it, what contains it and, for an administrator, what it opens, in one
 * statement. Null when it does not exist or is not one of the reader's: personal Linux groups are nobody's here.
 */
export const loadGroupRecord = async (scope: GroupDirectoryScope, id: string): Promise<GroupRecord | null> => {
  const everything = "all" in scope;
  const [row] = await sql<DbRow[]>`
    WITH target AS (
      SELECT g.id, g.name, g.label, g.description, g.source FROM auth.groups g
      WHERE g.id = ${id}::uuid AND ${groupInScope(scope)}
    ), children AS (
      SELECT child.id, child.name, child.label, child.source FROM target t
      JOIN auth.group_groups_v2 gg ON gg.parent_group_id = t.id
      JOIN auth.groups child ON child.id = gg.child_group_id AND child.source = t.source
      WHERE t.source = 'core'
    ), counted AS (
      ${groupMemberCountsSubquery(sql`SELECT id, source FROM children`)}
    )
    SELECT t.*,
      ${listOf(sql`
        SELECT c.id, c.name, c.label, COALESCE(n.members, 0) AS members, LEFT(LOWER(COALESCE(c.label, c.name)), 200) AS sort_name
        FROM children c LEFT JOIN counted n ON n.root = c.id
      `)} AS inside,
      ${listOf(sql`
        SELECT m.id, m.kind, m.name, m.label, m.avatar_hash AS "avatarHash", LEFT(LOWER(COALESCE(m.label, m.name)), 200) AS sort_name FROM (
          SELECT u.id, CASE WHEN u.profile = 'guest' THEN 'guest' ELSE 'person' END AS kind,
            COALESCE(NULLIF(u.display_name, ''), u.mail, u.uid) AS name, NULL::text AS label, u.avatar_hash
          FROM auth.group_manager_users_v2 gm JOIN auth.users u ON u.id = gm.user_id
          WHERE gm.group_id = t.id AND t.source = 'core'
          UNION ALL
          SELECT mg.id, 'group', mg.name, mg.label, NULL
          FROM auth.group_manager_groups_v2 gm JOIN auth.groups mg ON mg.id = gm.manager_group_id
          WHERE gm.group_id = t.id AND t.source = 'core'
          UNION ALL
          SELECT s.id, 'service_account', s.name, NULL, s.avatar_hash
          FROM auth.group_manager_service_accounts gm JOIN auth.service_accounts s ON s.id = gm.service_account_id
          WHERE gm.group_id = t.id AND t.source = 'core'
        ) m
      `)} AS managers,
      ${listOf(sql`
        SELECT p.id, p.name, p.label, ${everything ? grantsOf(sql`p.id`) : sql`NULL::int`} AS grants, LEFT(LOWER(COALESCE(p.label, p.name)), 200) AS sort_name
        FROM auth.group_groups_v2 gg JOIN auth.groups p ON p.id = gg.parent_group_id AND p.source = t.source
        WHERE gg.child_group_id = t.id AND t.source = 'core'
      `)} AS parents,
      ${
        everything
          ? sql`json_build_object(
              'grants', ${grantsOf(sql`t.id`)},
              'apps', COALESCE((
                SELECT json_agg(json_build_object('id', o.app_id, 'manages', o.manages) ORDER BY NOT o.manages, o.app_id) FROM (
                  SELECT j.app_id, BOOL_OR(a.permission = 'admin') AS manages
                  FROM auth.access a JOIN auth.app_access j ON j.access_id = a.id WHERE a.group_id = t.id GROUP BY j.app_id
                ) o
              ), '[]'::json)
            )`
          : sql`NULL::json`
      } AS opens
    FROM target t`;
  if (!row) return null;
  const read = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;
  type Lists = Pick<GroupRecord, "inside" | "managers" | "parents">;
  const listFrom = <K extends keyof Lists>(key: K, pick: (item: Lists[K]["items"][number]) => Lists[K]["items"][number]) => {
    const list = read<{ count: number; items: Lists[K]["items"][number][] }>(row[key]);
    return { count: Number(list.count), items: list.items.map(pick) };
  };
  return {
    id: row.id as string,
    name: row.name as string,
    ...(typeof row.label === "string" ? { label: row.label } : {}),
    description: (row.description as string | null) || null,
    source: row.source as GroupRecord["source"],
    inside: listFrom("inside", ({ id: child, name, label, members }) => ({ id: child, name, ...(label ? { label } : {}), members })),
    managers: listFrom("managers", ({ id: manager, kind, name, label, avatarHash }) => ({
      id: manager,
      kind,
      name,
      ...(label ? { label } : {}),
      avatarHash,
    })),
    parents: listFrom("parents", ({ id: parent, name, label, grants }) => ({ id: parent, name, ...(label ? { label } : {}), grants })),
    opens: read<GroupRecord["opens"]>(row.opens ?? null),
  };
};
