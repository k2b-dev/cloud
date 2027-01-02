import type { SQLQuery } from "bun";
import { sql } from "../../runtime/clients";

type SqlFragment = SQLQuery;
type SqlValue = SQLQuery | string;

export const recursiveUserGroupsSubquery = (params: { userId: SqlValue; select: SqlFragment }) => sql`
  WITH RECURSIVE user_all_groups AS (
    SELECT ug.group_id, g.provider
    FROM auth.user_groups_v2 ug
    JOIN auth.groups g ON g.id = ug.group_id
    WHERE ug.user_id = ${params.userId}::uuid
    UNION
    SELECT gg.parent_group_id, g_parent.provider
    FROM auth.group_groups_v2 gg
    JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
    JOIN user_all_groups ag ON gg.child_group_id = ag.group_id
    WHERE g_parent.provider = ag.provider
  )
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

/**
 * An account created by hand that the organization owns, for a query that calls `auth.service_accounts` `sa`. Only such an
 * account can be in a group, manage something and get a share of the directory. An account of Code from long ago can be
 * without an owner; it is never one of these.
 */
export const organizationAccountSql = () =>
  sql`(sa.owned_by_user_id IS NULL AND sa.owned_by_type IS NULL AND sa.managed_by_app IS NULL AND sa.kind IS DISTINCT FROM 'code')`;

/** An account to which a person gave rights of its own, for a query that calls `auth.service_accounts` `sa`. */
export const ownAccountOfPersonSql = () => sql`(sa.owned_by_user_id IS NOT NULL AND sa.account_access = 'own')`;

/**
 * An account of a person that no search by name offers, for a query that calls `auth.service_accounts` `sa`: one with rights of
 * its own, and one that Core keeps for something of the person, such as a personal agent. A search for the person would otherwise
 * find an account beside them that has the name of their agent. The account of a personal key is not one of them.
 */
export const unlistedAccountOfPersonSql = () =>
  sql`(sa.owned_by_user_id IS NOT NULL AND (sa.account_access = 'own' OR sa.managed_by_app IS NOT NULL))`;

/** `isAccountOfObject()` for a query that calls `auth.service_accounts` `sa`. */
export const accountOfObjectSql = () =>
  sql`(sa.owned_by_type IS NOT NULL AND sa.kind IS DISTINCT FROM 'code' AND sa.managed_for_type IS DISTINCT FROM 'core.code')`;

/** `isSignInAccountOfApp()` for a query that calls `auth.service_accounts` `sa`, or passes the alias it uses instead. */
export const signInAccountOfAppSql = (account: SqlFragment = sql`sa`) =>
  sql`(${account}.resource_type = 'cloud.app' AND ${account}.resource_id = ${account}.app_id) IS TRUE`;

/**
 * `serviceAccountOwnerWord()` for a query that calls `auth.service_accounts` `sa`, or passes the alias it uses instead. NULL
 * where a `LEFT JOIN` found no account.
 */
export const serviceAccountOwnerWordSql = (account: SqlFragment = sql`sa`) =>
  sql`(CASE WHEN ${account}.id IS NULL THEN NULL
    WHEN ${account}.kind = 'code' OR (${account}.managed_by_app = 'core' AND ${account}.managed_for_type = 'core.code') THEN 'code'
    WHEN ${account}.owned_by_user_id IS NOT NULL THEN 'person'
    WHEN ${account}.managed_by_app = 'core' AND ${account}.managed_for_type = 'core.agent' THEN 'organization'
    WHEN ${account}.owned_by_type IS NOT NULL THEN 'object' ELSE 'organization' END)`;

/** Local recipient membership only; never supplies user roles or directory identity. */
export const recursiveServiceAccountGroupIdsSubquery = (serviceAccountId: SqlValue) => sql`
  WITH RECURSIVE account_subject AS (
    -- Resolve a correlated column before introducing aliases used by directory callers (for example sa.id).
    SELECT ${serviceAccountId}::uuid AS id
  ), account_groups AS (
    SELECT sg.group_id
    FROM auth.service_account_groups sg
    JOIN auth.service_accounts sa ON sa.id = sg.service_account_id
    JOIN account_subject subject ON subject.id = sa.id
    JOIN auth.groups g ON g.id = sg.group_id
    WHERE sa.status = 'active' AND ${organizationAccountSql()}
      AND g.provider = 'local'
    UNION
    SELECT gg.parent_group_id
    FROM auth.group_groups_v2 gg
    JOIN auth.groups parent ON parent.id = gg.parent_group_id
    JOIN account_groups ag ON ag.group_id = gg.child_group_id
    WHERE parent.provider = 'local'
  )
  SELECT group_id FROM account_groups
`;

/**
 * Members per group of `roots` (rows of `id`, `source`), as `(root, members)`: everyone directly in it and in the groups
 * of the same source it contains, each person or service account once. The walk starts at the given groups only.
 */
export const groupMemberCountsSubquery = (roots: SqlFragment) => sql`
  WITH RECURSIVE tree AS (
    SELECT r.id AS root, r.id AS group_id, r.source FROM (${roots}) r
    UNION
    SELECT t.root, gg.child_group_id, t.source
    FROM tree t
    JOIN auth.group_groups_v2 gg ON gg.parent_group_id = t.group_id
    JOIN auth.groups child ON child.id = gg.child_group_id AND child.source = t.source
  )
  SELECT m.root, COUNT(*)::int AS members FROM (
    SELECT DISTINCT t.root, ug.user_id AS id FROM tree t
    JOIN auth.user_groups_v2 ug ON ug.group_id = t.group_id
    JOIN auth.users u ON u.id = ug.user_id AND (t.source <> 'freeipa' OR u.source = 'freeipa')
    UNION ALL
    SELECT DISTINCT t.root, sg.service_account_id FROM tree t
    JOIN auth.service_account_groups sg ON sg.group_id = t.group_id
    JOIN auth.service_accounts sa ON sa.id = sg.service_account_id AND ${organizationAccountSql()}
    WHERE t.source = 'core'
  ) m GROUP BY m.root
`;
