import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";

type SqlFragment = SQLQuery;
type SqlValue = SQLQuery | string;

export const recursiveUserGroupsSubquery = (params: { userId: SqlValue; select: SqlFragment }) => sql`
  WITH user_all_groups AS (SELECT * FROM auth.user_group_ids(${params.userId}::uuid))
  ${params.select}
`;

export const managedGroupsNamesSubquery = (userId: SqlValue) =>
  recursiveUserGroupsSubquery({
    userId,
    select: sql`
      SELECT DISTINCT g.name
      FROM auth.groups g
      LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g.id AND gmu.user_id = ${userId}::uuid
      LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g.id
      LEFT JOIN user_all_groups ug ON ug.group_id = gmg.manager_group_id AND ug.provider = g.provider
      WHERE gmu.user_id IS NOT NULL OR ug.group_id IS NOT NULL
      ORDER BY g.name
    `,
  });

export const managedGroupIdsSubquery = (userId: SqlValue) =>
  recursiveUserGroupsSubquery({
    userId,
    select: sql`
      SELECT managed.id
      FROM (
        SELECT DISTINCT g.id, g.name
        FROM auth.groups g
        LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g.id AND gmu.user_id = ${userId}::uuid
        LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g.id
        LEFT JOIN user_all_groups ug ON ug.group_id = gmg.manager_group_id AND ug.provider = g.provider
        WHERE gmu.user_id IS NOT NULL OR ug.group_id IS NOT NULL
      ) managed
      ORDER BY managed.name
    `,
  });

export const recursiveGroupNamesSubquery = (userId: SqlValue) =>
  recursiveUserGroupsSubquery({
    userId,
    select: sql`
      SELECT DISTINCT g.name
      FROM user_all_groups ag
      JOIN auth.groups g ON g.id = ag.group_id
      ORDER BY g.name
    `,
  });

export const recursiveGroupIdsSubquery = (userId: SqlValue) =>
  recursiveUserGroupsSubquery({
    userId,
    select: sql`
      SELECT group_ids.group_id
      FROM (
        SELECT DISTINCT g.id AS group_id, g.name
        FROM user_all_groups ag
        JOIN auth.groups g ON g.id = ag.group_id
      ) group_ids
      ORDER BY group_ids.name
    `,
  });

export const buildMemberGroupScopeCondition = (params: { userId: SqlValue; groupProvider: SqlFragment }) => sql`
  g.id IN (
    ${recursiveUserGroupsSubquery({
      userId: params.userId,
      select: sql`
        SELECT DISTINCT ug.group_id
        FROM user_all_groups ug
        WHERE ug.provider = ${params.groupProvider}
      `,
    })}
  )
`;

export const buildManagedGroupScopeCondition = (params: { userId: SqlValue; groupProvider: SqlFragment }) => sql`
  g.id IN (
    ${recursiveUserGroupsSubquery({
      userId: params.userId,
      select: sql`
        SELECT DISTINCT g_manage.id
        FROM auth.groups g_manage
        LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g_manage.id AND gmu.user_id = ${params.userId}::uuid
        LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g_manage.id
        LEFT JOIN user_all_groups ug ON ug.group_id = gmg.manager_group_id AND ug.provider = g_manage.provider
        WHERE g_manage.provider = ${params.groupProvider}
          AND (gmu.user_id IS NOT NULL OR ug.group_id IS NOT NULL)
      `,
    })}
  )
`;

/** Local recipient membership only; never supplies user roles or directory identity. */
export const recursiveServiceAccountGroupIdsSubquery = (serviceAccountId: SqlValue) => sql`
  WITH account_subject AS (
    SELECT ${serviceAccountId}::uuid AS id
  )
  SELECT DISTINCT c.ancestor_id AS group_id
  FROM auth.service_account_groups sg
  JOIN auth.service_accounts sa ON sa.id = sg.service_account_id
  JOIN account_subject subject ON subject.id = sa.id
  JOIN auth.core_group_closure c ON c.descendant_id = sg.group_id
  WHERE sa.status = 'active' AND sa.kind IN ('standalone', 'agent')
`;
