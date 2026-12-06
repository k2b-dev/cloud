import type { PersonRecord } from "../../contracts/person-record";
import { sql } from "../../runtime/clients";
import { needAtSql, peopleSql, toPeopleEntry } from "./people";

type DbRow = Record<string, unknown>;

const read = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;
const iso = (value: unknown): string | null => (value ? (value as Date).toISOString() : null);

/**
 * One person, guest or agent with the groups they stand in, in one statement. Null when there is no such account in the
 * people list: personal keys, app keys and Code accounts are no people.
 */
export const loadPersonRecord = async (id: string, now: Date = new Date()): Promise<PersonRecord | null> => {
  const [row] = await sql<DbRow[]>`
    WITH RECURSIVE person AS (
      SELECT p.*, ${needAtSql()} AS need_at FROM (${peopleSql(now)}) p WHERE p.id = ${id}::uuid
    ), direct AS (
      SELECT ug.group_id AS id FROM auth.user_groups_v2 ug JOIN person p ON p.id = ug.user_id AND p.kind <> 'agent'
      UNION
      SELECT sg.group_id FROM auth.service_account_groups sg JOIN person p ON p.id = sg.service_account_id AND p.kind = 'agent'
    ), above AS (
      SELECT d.id AS via, d.id AS group_id, g.source FROM direct d JOIN auth.groups g ON g.id = d.id
      UNION
      SELECT a.via, gg.parent_group_id, a.source FROM above a
      JOIN auth.group_groups_v2 gg ON gg.child_group_id = a.group_id
      JOIN auth.groups parent ON parent.id = gg.parent_group_id AND parent.source = a.source
    ), via AS (
      SELECT a.group_id, v.name, COALESCE(NULLIF(v.label, ''), v.name) AS label,
        COUNT(*) OVER (PARTITION BY a.group_id, COALESCE(NULLIF(v.label, ''), v.name)) AS label_count
      FROM above a JOIN auth.groups v ON v.id = a.via
      WHERE a.group_id NOT IN (SELECT id FROM direct)
    )
    SELECT p.*, u.locked_at,
      (SELECT json_build_object('count', COUNT(*)::int, 'lastUsedAt', MAX(w.last_used_at))
        FROM auth.webauthn_credentials w WHERE w.user_id = p.id) AS passkeys,
      (SELECT COALESCE(json_agg(json_build_object(
          'id', g.id, 'name', g.name, 'label', g.label, 'description', NULLIF(g.description, ''), 'source', g.source,
          'manages', EXISTS (SELECT 1 FROM auth.group_manager_users_v2 gm WHERE gm.group_id = g.id AND gm.user_id = p.id)
            OR EXISTS (SELECT 1 FROM auth.group_manager_service_accounts gm WHERE gm.group_id = g.id AND gm.service_account_id = p.id)
        ) ORDER BY COALESCE(NULLIF(g.label, ''), g.name), g.name), '[]'::json)
        FROM direct d JOIN auth.groups g ON g.id = d.id
        WHERE NOT EXISTS (SELECT 1 FROM auth.personal_groups pg WHERE pg.group_id = g.id)) AS groups,
      (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'name', i.name, 'label', i.label, 'via', i.via)
        ORDER BY COALESCE(NULLIF(i.label, ''), i.name), i.name), '[]'::json) FROM (
        SELECT g.id, g.name, g.label,
          json_agg(CASE WHEN v.label_count > 1 THEN v.label || ' (' || v.name || ')' ELSE v.label END
            ORDER BY v.label, v.name) AS via
        FROM via v JOIN auth.groups g ON g.id = v.group_id
        GROUP BY g.id, g.name
      ) i) AS inherited
    FROM person p LEFT JOIN auth.user_ipa_data u ON u.user_id = p.id`;
  if (!row) return null;
  const { group: _group, groupCount: _count, ...entry } = toPeopleEntry(row);
  const passkeys = read<{ count: number; lastUsedAt: string | null }>(row.passkeys);
  return {
    ...entry,
    givenname: (row.given_name as string | null) ?? null,
    sn: (row.sn as string | null) ?? null,
    createdAt: iso(row.created_at)!,
    lockedAt: entry.locked ? iso(row.locked_at) : null,
    groups: read(row.groups),
    inherited: read(row.inherited),
    passkeys: { count: Number(passkeys.count), lastUsedAt: passkeys.lastUsedAt ? new Date(passkeys.lastUsedAt).toISOString() : null },
  };
};
