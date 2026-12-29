import { z } from "zod";
import type { GroupMemberEntry, GroupMembersPage } from "../../contracts/group-members";
import { sql } from "../../runtime/clients";
import { escapeLikePattern } from "../postgres";
import { type GroupDirectoryScope, groupInScope } from "./group-directory";
import { organizationAccountSql } from "./group-sql";

type DbRow = Record<string, unknown>;

/** Members one page of a group holds. */
export const MEMBERS_PAGE = 100;
/** Longest free search of the members. */
export const MEMBERS_SEARCH_MAX = 200;

const CursorSchema = z.tuple([z.string().max(500), z.uuid()]);
const decodeCursor = (text: string) => {
  try {
    const cursor = CursorSchema.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    return cursor.success ? cursor.data : null;
  } catch {
    return null;
  }
};
export const isMembersCursor = (text: string): boolean => decodeCursor(text) !== null;

/**
 * One page of everyone in a group, by name, in one statement: directly and through the groups it contains, of the same
 * source, each person or service account once and with the contained groups they stand in themselves. A FreeIPA group's members
 * come flat: which group inside FreeIPA brings them is FreeIPA's to say. Null when the group is not the reader's.
 */
export const listGroupMembers = async (
  scope: GroupDirectoryScope,
  groupId: string,
  search?: string,
  after?: string,
): Promise<GroupMembersPage | null> => {
  if (search && search.length > MEMBERS_SEARCH_MAX) throw new RangeError("search too long");
  const cursor = after ? decodeCursor(after) : null;
  const pattern = search ? `%${escapeLikePattern(search.toLowerCase())}%` : null;
  const rows = await sql<DbRow[]>`
    WITH RECURSIVE target AS (
      SELECT g.id, g.source FROM auth.groups g WHERE g.id = ${groupId}::uuid AND ${groupInScope(scope)}
    ), tree AS (
      SELECT id AS group_id, source FROM target
      UNION
      SELECT gg.child_group_id, t.source FROM tree t
      JOIN auth.group_groups_v2 gg ON gg.parent_group_id = t.group_id
      JOIN auth.groups child ON child.id = gg.child_group_id AND child.source = t.source
    ), standing AS (
      SELECT ug.user_id AS id, t.group_id FROM tree t
      JOIN auth.user_groups_v2 ug ON ug.group_id = t.group_id
      JOIN auth.users u ON u.id = ug.user_id AND (t.source <> 'freeipa' OR u.source = 'freeipa')
      UNION ALL
      SELECT sg.service_account_id, t.group_id FROM tree t
      JOIN auth.service_account_groups sg ON sg.group_id = t.group_id
      JOIN auth.service_accounts sa ON sa.id = sg.service_account_id AND ${organizationAccountSql()}
      WHERE t.source = 'core'
    ), members AS (
      SELECT s.id, BOOL_OR(s.group_id = ${groupId}::uuid) AS direct,
        COALESCE(json_agg(g.name ORDER BY g.name) FILTER (WHERE s.group_id <> ${groupId}::uuid AND g.source = 'core'), '[]'::json) AS via
      FROM standing s JOIN auth.groups g ON g.id = s.group_id
      GROUP BY s.id
    ), named AS (
      SELECT m.*, CASE WHEN a.id IS NOT NULL THEN 'service_account' WHEN u.profile = 'guest' THEN 'guest' ELSE 'person' END AS kind,
        COALESCE(a.name, NULLIF(u.display_name, ''), u.mail, u.uid) AS name, COALESCE(a.avatar_hash, u.avatar_hash) AS avatar_hash,
        (EXISTS (SELECT 1 FROM auth.group_manager_users_v2 gm WHERE gm.group_id = ${groupId}::uuid AND gm.user_id = m.id)
          OR EXISTS (SELECT 1 FROM auth.group_manager_service_accounts gm WHERE gm.group_id = ${groupId}::uuid AND gm.service_account_id = m.id)) AS manages,
        CONCAT_WS(' ', u.uid, u.mail, u.given_name, u.sn) AS words
      FROM members m
      LEFT JOIN auth.users u ON u.id = m.id
      LEFT JOIN auth.service_accounts a ON a.id = m.id
    ), found AS (
      SELECT n.*, LEFT(LOWER(n.name), 200) AS sort_name FROM named n
      WHERE ${pattern ? sql`(LOWER(n.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(n.words) LIKE ${pattern} ESCAPE '\\')` : sql`TRUE`}
    )
    SELECT EXISTS (SELECT 1 FROM target) AS known, t.all, t.direct AS direct_total, t.found, p.*
    FROM (
      SELECT ${
        cursor
          ? sql`NULL::int AS "all", NULL::int AS direct, NULL::int AS found`
          : sql`(SELECT COUNT(*)::int FROM members) AS "all", (SELECT COUNT(*)::int FROM members WHERE members.direct) AS direct,
              (SELECT COUNT(*)::int FROM found) AS found`
      }
    ) t
    LEFT JOIN (
      SELECT * FROM found f
      WHERE ${cursor ? sql`(f.sort_name, f.id) > (${cursor[0]}, ${cursor[1]}::uuid)` : sql`TRUE`}
      ORDER BY f.sort_name, f.id LIMIT ${MEMBERS_PAGE + 1}
    ) p ON TRUE
    ORDER BY p.sort_name, p.id`;
  if (!rows[0]?.known) return null;
  const members = rows.filter((row) => row.id);
  const page = members.slice(0, MEMBERS_PAGE);
  const last = page.at(-1);
  return {
    items: page.map(
      (row): GroupMemberEntry => ({
        id: row.id as string,
        kind: row.kind as GroupMemberEntry["kind"],
        name: row.name as string,
        avatarHash: (row.avatar_hash as string | null) ?? null,
        direct: Boolean(row.direct),
        via: (typeof row.via === "string" ? JSON.parse(row.via) : row.via) as string[],
        manages: Boolean(row.manages),
      }),
    ),
    totals: cursor
      ? null
      : { all: Number(rows[0]?.all ?? 0), direct: Number(rows[0]?.direct_total ?? 0), found: Number(rows[0]?.found ?? 0) },
    next:
      members.length > MEMBERS_PAGE && last
        ? Buffer.from(JSON.stringify([String(last.sort_name), last.id as string])).toString("base64url")
        : null,
  };
};
