import type { SQLQuery } from "bun";
import { accessMessages } from "../../access/messages";
import { managesAgentSql } from "../../ai/agents/agent-access";
import { AGENT_RESOURCE_TYPE } from "../../ai/agents/contracts";
import {
  CODE_ACCOUNT_HANDLE_PATTERN,
  type EntityKind,
  type EntityListItem,
  type UserProfile,
  type UserProvider,
} from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import type { RequestAuthority } from "../../server/middleware/auth";
import { codeAccountPresenter } from "../../server/services/code-account-display";
import { escapeLikePattern, toPgTextArray, toPgUuidArray } from "../postgres";
import type { ServiceAccountKind, ServiceAccountStatus } from "../service-accounts";
import { buildBaseGroup, personalOwnerJoin } from "./base-group";
import { buildBaseUser } from "./base-user";
import {
  buildManagedGroupScopeCondition,
  organizationAccountSql,
  ownAccountOfPersonSql,
  recursiveGroupIdsSubquery,
  recursiveServiceAccountGroupIdsSubquery,
  signInAccountOfAppSql,
} from "./group-sql";
import { adminSql } from "./identity";

type DbRow = Record<string, unknown>;
type SqlFragment = SQLQuery;

export type EntityListParams = {
  visibility: /**
   * `personalAccounts`: also the accounts that act with all rights of a person, such as that of a personal API key. They
   * carry a name the person chose, so only an administrator who asks for this kind may get them.
   *
   * Nothing can be shared with the account with which an app signs in, so only the administration asks for these, with
   * `signInAccountsOfApps`.
   */
    | { type: "directory"; personalAccounts?: boolean; signInAccountsOfApps?: boolean }
    | { type: "self_and_effective_groups"; userId: string }
    | { type: "directory_shares"; serviceAccountId: string };
  /** The person who asks. Only they find their own accounts with rights of their own; nobody finds those of others. */
  ownAccountsOf: string | null;
  /**
   * The request that asks, so the accounts of the shared agents that its person manages are found too. Without it, and
   * without `everySharedAgent`, nobody finds the account of an agent, also not by its exact ID.
   */
  agentsManagedBy?: RequestAuthority;
  /** Every shared agent is found, whoever manages it. Only for the audit log, which shows their names to administrators. */
  everySharedAgent?: boolean;
  search?: string;
  /** Internal only. Route verified Manage at a target and consumed the Valkey lookup budget. */
  codeAccountHandle?: string;
  locale?: string;
  kinds?: EntityKind[];
  provider?: UserProvider;
  profile?: UserProfile;
  userIds?: string[];
  groupIds?: string[];
  serviceAccountIds?: string[];
  serviceAccountKinds?: ServiceAccountKind[];
  /**
   * Only service accounts that the organization owns, or with `me` only those of `ownAccountsOf` with rights of their own.
   * `agentsManagedBy` adds the agents to those of the organization.
   */
  serviceAccountOwner?: "organization" | "me";
  serviceAccountStatus?: ServiceAccountStatus;
  excludeUserIds?: string[];
  excludeGroupIds?: string[];
  excludeServiceAccountIds?: string[];
  userMemberOfGroupIds?: string[];
  memberOfGroupId?: string;
  managerOfGroupId?: string;
  parentGroupId?: string;
  managedByUserId?: string;
  recursive?: boolean;
  page?: number;
  perPage?: number;
};

type EntityQuerySpec = {
  recursive: boolean;
  prelude: SqlFragment;
  userFrom: SqlFragment;
  userDirectExpr: SqlFragment;
  userWhere: SqlFragment;
  groupFrom: SqlFragment;
  groupDirectExpr: SqlFragment;
  groupWhere: SqlFragment;
};

const buildNoRelationSpec = (): EntityQuerySpec => ({
  recursive: false,
  prelude: sql`scope_seed AS (SELECT 1 AS seed)`,
  userFrom: sql`FROM auth.users u`,
  userDirectExpr: sql`NULL::boolean`,
  userWhere: sql`TRUE`,
  groupFrom: sql`FROM auth.groups g`,
  groupDirectExpr: sql`NULL::boolean`,
  groupWhere: sql`TRUE`,
});

const buildMemberOfGroupSpec = (groupId: string, recursive: boolean): EntityQuerySpec => {
  if (recursive) {
    return {
      recursive: true,
      prelude: sql`
        target_group AS (
          SELECT id, provider
          FROM auth.groups
          WHERE id = ${groupId}::uuid
        ),
        member_group_tree AS (
          SELECT gg.child_group_id AS group_id
          FROM target_group tg
          JOIN auth.group_groups_v2 gg ON gg.parent_group_id = tg.id
          JOIN auth.groups g_child ON g_child.id = gg.child_group_id
          WHERE g_child.provider = tg.provider
          UNION
          SELECT gg.child_group_id AS group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g_child ON g_child.id = gg.child_group_id
          JOIN member_group_tree tree ON gg.parent_group_id = tree.group_id
          JOIN target_group tg ON TRUE
          WHERE g_child.provider = tg.provider
        ),
        member_user_rel AS (
          SELECT ug.user_id AS entity_id, TRUE AS direct
          FROM auth.user_groups_v2 ug
          JOIN target_group tg ON ug.group_id = tg.id
          JOIN auth.users u ON u.id = ug.user_id
          WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
          UNION ALL
          SELECT ug.user_id AS entity_id, FALSE AS direct
          FROM auth.user_groups_v2 ug
          JOIN member_group_tree tree ON ug.group_id = tree.group_id
          JOIN target_group tg ON TRUE
          JOIN auth.users u ON u.id = ug.user_id
          WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
        ),
        member_group_rel AS (
          SELECT gg.child_group_id AS entity_id, TRUE AS direct
          FROM target_group tg
          JOIN auth.group_groups_v2 gg ON gg.parent_group_id = tg.id
          JOIN auth.groups g ON g.id = gg.child_group_id
          WHERE g.provider = tg.provider
          UNION ALL
          SELECT tree.group_id AS entity_id, FALSE AS direct
          FROM member_group_tree tree
        ),
        relation_rows AS (
          SELECT 'user'::text AS kind, entity_id, BOOL_OR(direct) AS direct
          FROM member_user_rel
          GROUP BY entity_id
          UNION ALL
          SELECT 'group'::text AS kind, entity_id, BOOL_OR(direct) AS direct
          FROM member_group_rel
          GROUP BY entity_id
        )
      `,
      userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
      userDirectExpr: sql`rr.direct`,
      userWhere: sql`TRUE`,
      groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
      groupDirectExpr: sql`rr.direct`,
      groupWhere: sql`TRUE`,
    };
  }

  return {
    recursive: false,
    prelude: sql`
      target_group AS (
        SELECT id, provider
        FROM auth.groups
        WHERE id = ${groupId}::uuid
      ),
      relation_rows AS (
        SELECT 'user'::text AS kind, ug.user_id AS entity_id, TRUE AS direct
        FROM auth.user_groups_v2 ug
        JOIN target_group tg ON ug.group_id = tg.id
        JOIN auth.users u ON u.id = ug.user_id
        WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
        UNION ALL
        SELECT 'group'::text AS kind, gg.child_group_id AS entity_id, TRUE AS direct
        FROM target_group tg
        JOIN auth.group_groups_v2 gg ON gg.parent_group_id = tg.id
        JOIN auth.groups g ON g.id = gg.child_group_id
        WHERE g.provider = tg.provider
      )
    `,
    userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
    userDirectExpr: sql`rr.direct`,
    userWhere: sql`TRUE`,
    groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
    groupDirectExpr: sql`rr.direct`,
    groupWhere: sql`TRUE`,
  };
};

const buildManagerOfGroupSpec = (groupId: string, recursive: boolean): EntityQuerySpec => {
  if (recursive) {
    return {
      recursive: true,
      prelude: sql`
        target_group AS (
          SELECT id, provider
          FROM auth.groups
          WHERE id = ${groupId}::uuid
        ),
        manager_group_tree AS (
          SELECT gmg.manager_group_id AS group_id
          FROM target_group tg
          JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = tg.id
          JOIN auth.groups g_manager ON g_manager.id = gmg.manager_group_id
          WHERE g_manager.provider = tg.provider
          UNION
          SELECT gg.parent_group_id AS group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
          JOIN manager_group_tree tree ON gg.child_group_id = tree.group_id
          JOIN target_group tg ON TRUE
          WHERE g_parent.provider = tg.provider
        ),
        manager_user_rel AS (
          SELECT gmu.user_id AS entity_id, TRUE AS direct
          FROM auth.group_manager_users_v2 gmu
          JOIN target_group tg ON gmu.group_id = tg.id
          JOIN auth.users u ON u.id = gmu.user_id
          WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
          UNION ALL
          SELECT ug.user_id AS entity_id, FALSE AS direct
          FROM auth.user_groups_v2 ug
          JOIN manager_group_tree tree ON ug.group_id = tree.group_id
          JOIN target_group tg ON TRUE
          JOIN auth.users u ON u.id = ug.user_id
          WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
        ),
        manager_group_rel AS (
          SELECT gmg.manager_group_id AS entity_id, TRUE AS direct
          FROM target_group tg
          JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = tg.id
          JOIN auth.groups g ON g.id = gmg.manager_group_id
          WHERE g.provider = tg.provider
          UNION ALL
          SELECT tree.group_id AS entity_id, FALSE AS direct
          FROM manager_group_tree tree
        ),
        relation_rows AS (
          SELECT 'user'::text AS kind, entity_id, BOOL_OR(direct) AS direct
          FROM manager_user_rel
          GROUP BY entity_id
          UNION ALL
          SELECT 'group'::text AS kind, entity_id, BOOL_OR(direct) AS direct
          FROM manager_group_rel
          GROUP BY entity_id
        )
      `,
      userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
      userDirectExpr: sql`rr.direct`,
      userWhere: sql`TRUE`,
      groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
      groupDirectExpr: sql`rr.direct`,
      groupWhere: sql`TRUE`,
    };
  }

  return {
    recursive: false,
    prelude: sql`
      target_group AS (
        SELECT id, provider
        FROM auth.groups
        WHERE id = ${groupId}::uuid
      ),
      relation_rows AS (
        SELECT 'user'::text AS kind, gmu.user_id AS entity_id, TRUE AS direct
        FROM auth.group_manager_users_v2 gmu
        JOIN target_group tg ON gmu.group_id = tg.id
        JOIN auth.users u ON u.id = gmu.user_id
        WHERE tg.provider <> 'ipa' OR u.provider = 'ipa'
        UNION ALL
        SELECT 'group'::text AS kind, gmg.manager_group_id AS entity_id, TRUE AS direct
        FROM target_group tg
        JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = tg.id
        JOIN auth.groups g ON g.id = gmg.manager_group_id
        WHERE g.provider = tg.provider
      )
    `,
    userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
    userDirectExpr: sql`rr.direct`,
    userWhere: sql`TRUE`,
    groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
    groupDirectExpr: sql`rr.direct`,
    groupWhere: sql`TRUE`,
  };
};

const buildParentGroupSpec = (groupId: string, recursive: boolean): EntityQuerySpec => {
  if (recursive) {
    return {
      recursive: true,
      prelude: sql`
        target_group AS (
          SELECT id, provider
          FROM auth.groups
          WHERE id = ${groupId}::uuid
        ),
        parent_group_tree AS (
          SELECT gg.parent_group_id AS group_id
          FROM target_group tg
          JOIN auth.group_groups_v2 gg ON gg.child_group_id = tg.id
          JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
          WHERE g_parent.provider = tg.provider
          UNION
          SELECT gg.parent_group_id AS group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
          JOIN parent_group_tree tree ON gg.child_group_id = tree.group_id
          JOIN target_group tg ON TRUE
          WHERE g_parent.provider = tg.provider
        ),
        parent_group_rel AS (
          SELECT gg.parent_group_id AS entity_id, TRUE AS direct
          FROM target_group tg
          JOIN auth.group_groups_v2 gg ON gg.child_group_id = tg.id
          JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
          WHERE g_parent.provider = tg.provider
          UNION ALL
          SELECT tree.group_id AS entity_id, FALSE AS direct
          FROM parent_group_tree tree
        ),
        relation_rows AS (
          SELECT 'group'::text AS kind, entity_id, BOOL_OR(direct) AS direct
          FROM parent_group_rel
          GROUP BY entity_id
        )
      `,
      userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
      userDirectExpr: sql`rr.direct`,
      userWhere: sql`FALSE`,
      groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
      groupDirectExpr: sql`rr.direct`,
      groupWhere: sql`TRUE`,
    };
  }

  return {
    recursive: false,
    prelude: sql`
      target_group AS (
        SELECT id, provider
        FROM auth.groups
        WHERE id = ${groupId}::uuid
      ),
      relation_rows AS (
        SELECT 'group'::text AS kind, gg.parent_group_id AS entity_id, TRUE AS direct
        FROM target_group tg
        JOIN auth.group_groups_v2 gg ON gg.child_group_id = tg.id
        JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
        WHERE g_parent.provider = tg.provider
      )
    `,
    userFrom: sql`FROM auth.users u JOIN relation_rows rr ON rr.kind = 'user' AND rr.entity_id = u.id`,
    userDirectExpr: sql`rr.direct`,
    userWhere: sql`FALSE`,
    groupFrom: sql`FROM auth.groups g JOIN relation_rows rr ON rr.kind = 'group' AND rr.entity_id = g.id`,
    groupDirectExpr: sql`rr.direct`,
    groupWhere: sql`TRUE`,
  };
};

const buildManagedByUserSpec = (userId: string, recursive: boolean): EntityQuerySpec => {
  const directCondition = sql`
    (
      g.id IN (
        SELECT DISTINCT g_manage.id
        FROM auth.groups g_manage
        LEFT JOIN auth.group_manager_users_v2 gmu ON gmu.group_id = g_manage.id AND gmu.user_id = ${userId}::uuid
        LEFT JOIN auth.group_manager_groups_v2 gmg ON gmg.group_id = g_manage.id
        LEFT JOIN auth.user_groups_v2 ug ON ug.group_id = gmg.manager_group_id AND ug.user_id = ${userId}::uuid
        LEFT JOIN auth.groups g_manager ON g_manager.id = gmg.manager_group_id
        WHERE g_manage.provider = g.provider
          AND (gmu.user_id IS NOT NULL OR (ug.user_id IS NOT NULL AND g_manager.provider = g_manage.provider))
      )
    )
  `;

  return {
    recursive: false,
    prelude: sql`scope_seed AS (SELECT 1 AS seed)`,
    userFrom: sql`FROM auth.users u`,
    userDirectExpr: sql`NULL::boolean`,
    userWhere: sql`FALSE`,
    groupFrom: sql`FROM auth.groups g`,
    groupDirectExpr: sql`NULL::boolean`,
    groupWhere: recursive ? buildManagedGroupScopeCondition({ userId, groupProvider: sql`g.provider` }) : directCondition,
  };
};

const buildQuerySpec = (params: EntityListParams): EntityQuerySpec => {
  const relationFilters = [params.memberOfGroupId, params.managerOfGroupId, params.parentGroupId, params.managedByUserId].filter(Boolean);

  if (relationFilters.length > 1) {
    throw new Error("Only one relation filter can be used at a time.");
  }

  if (params.memberOfGroupId) return buildMemberOfGroupSpec(params.memberOfGroupId, Boolean(params.recursive));
  if (params.managerOfGroupId) return buildManagerOfGroupSpec(params.managerOfGroupId, Boolean(params.recursive));
  if (params.parentGroupId) return buildParentGroupSpec(params.parentGroupId, Boolean(params.recursive));
  if (params.managedByUserId) return buildManagedByUserSpec(params.managedByUserId, params.recursive !== false);
  return buildNoRelationSpec();
};

/** An account of a person with rights of its own has no kind, and neither has the account of a personal agent. */
const serviceAccountKind = (value: unknown): ServiceAccountKind | null => {
  if (value === null || value === undefined) return null;
  return value === "code" || value === "resource_bound" || value === "standalone" || value === "agent" ? value : "user_delegated";
};

const mapEntityRow = (row: DbRow): EntityListItem => {
  const direct = typeof row.direct === "boolean" ? row.direct : undefined;

  if (row.kind === "user") {
    return {
      kind: "user",
      user: buildBaseUser(row),
      relation: direct === undefined ? undefined : { direct },
    };
  }

  if (row.kind === "service_account") {
    return {
      kind: "service_account",
      serviceAccount: {
        id: String(row.id),
        name: String(row.name ?? ""),
        kind: serviceAccountKind(row.service_account_kind),
        status: row.status as ServiceAccountStatus,
        delegatedUserId: typeof row.delegated_user_id === "string" ? row.delegated_user_id : null,
        appId: typeof row.app_id === "string" ? row.app_id : null,
        resourceType: typeof row.resource_type === "string" ? row.resource_type : null,
        resourceId: typeof row.resource_id === "string" ? row.resource_id : null,
        createdBy: typeof row.created_by === "string" ? row.created_by : null,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      },
      relation: direct === undefined ? undefined : { direct },
    };
  }

  return {
    kind: "group",
    group: buildBaseGroup(row),
    relation: direct === undefined ? undefined : { direct },
  };
};

export const list = async (
  params: EntityListParams,
): Promise<{
  items: EntityListItem[];
  total: number;
  pagination: { page: number; perPage: number; totalPages: number; hasNext: boolean };
}> => {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 100;
  const offset = (page - 1) * perPage;
  const codeHandle =
    params.visibility.type !== "directory_shares" &&
    params.codeAccountHandle === params.search?.trim() &&
    CODE_ACCOUNT_HANDLE_PATTERN.test(params.codeAccountHandle ?? "")
      ? params.codeAccountHandle!
      : null;
  const pattern = params.search ? `%${escapeLikePattern(params.search.trim().toLowerCase())}%` : null;
  const spec = buildQuerySpec(params);
  // An administrator shares each entry of a directory share on purpose, so a machine finds such an account there too.
  const personalAccounts =
    params.visibility.type === "directory_shares" ||
    (params.visibility.type === "directory" && params.visibility.personalAccounts === true);
  const personalCondition = sql`(kind <> 'group' OR NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = entity_rows.id))`;
  const visibilityCondition =
    params.visibility.type === "directory"
      ? sql`TRUE`
      : params.visibility.type === "directory_shares"
        ? sql`EXISTS (
            SELECT 1 FROM auth.directory_shares share
            JOIN auth.service_accounts sa ON sa.id = share.recipient_id
            WHERE sa.id = ${params.visibility.serviceAccountId}::uuid
              AND ${organizationAccountSql()} AND sa.status = 'active'
              AND ((entity_rows.kind = 'user' AND share.user_id = entity_rows.id)
                OR (entity_rows.kind = 'group' AND share.group_id = entity_rows.id)
                OR (entity_rows.kind = 'service_account' AND share.service_account_id = entity_rows.id))
          )`
        : sql`(
          (kind = 'user' AND id = ${params.visibility.userId}::uuid)
          OR (kind = 'service_account' AND service_account_kind = 'code' AND code_handle = ${codeHandle})
          OR (kind = 'service_account' AND (service_account_kind IS NULL OR of_agent))
          OR (
            kind = 'group'
            AND id IN (${recursiveGroupIdsSubquery(params.visibility.userId)})
          )
        )`;
  const kindsCondition = (params.kinds?.length ?? 0) === 0 ? sql`TRUE` : sql`kind = ANY(${toPgTextArray(params.kinds ?? [])}::text[])`;
  const hasIdFilter = params.userIds !== undefined || params.groupIds !== undefined || params.serviceAccountIds !== undefined;
  const includeIdCondition = !hasIdFilter
    ? sql`TRUE`
    : sql`(
        (kind = 'user' AND id = ANY(${toPgUuidArray(params.userIds ?? [])}::uuid[]))
        OR (kind = 'group' AND id = ANY(${toPgUuidArray(params.groupIds ?? [])}::uuid[]))
        OR (kind = 'service_account' AND id = ANY(${toPgUuidArray(params.serviceAccountIds ?? [])}::uuid[]))
      )`;
  const excludeUserCondition =
    (params.excludeUserIds?.length ?? 0) === 0
      ? sql`TRUE`
      : sql`(kind <> 'user' OR id <> ALL(${toPgUuidArray(params.excludeUserIds ?? [])}::uuid[]))`;
  const excludeGroupCondition =
    (params.excludeGroupIds?.length ?? 0) === 0
      ? sql`TRUE`
      : sql`(kind <> 'group' OR id <> ALL(${toPgUuidArray(params.excludeGroupIds ?? [])}::uuid[]))`;
  const excludeServiceAccountCondition =
    (params.excludeServiceAccountIds?.length ?? 0) === 0
      ? sql`TRUE`
      : sql`(kind <> 'service_account' OR id <> ALL(${toPgUuidArray(params.excludeServiceAccountIds ?? [])}::uuid[]))`;
  const serviceAccountKindsCondition =
    (params.serviceAccountKinds?.length ?? 0) === 0
      ? sql`TRUE`
      : sql`(kind <> 'service_account' OR service_account_kind = ANY(${toPgTextArray(params.serviceAccountKinds ?? [])}::text[]))`;
  const serviceAccountStatusCondition = params.serviceAccountStatus
    ? sql`(kind <> 'service_account' OR status = ${params.serviceAccountStatus})`
    : sql`TRUE`;
  const userMemberOfGroupCondition =
    (params.userMemberOfGroupIds?.length ?? 0) === 0
      ? sql`TRUE`
      : sql`(kind <> 'user' OR EXISTS (
          SELECT 1
          FROM auth.user_groups_v2 ug
          WHERE ug.user_id = id
            AND ug.group_id = ANY(${toPgUuidArray(params.userMemberOfGroupIds ?? [])}::uuid[])
        ))`;

  // Machine management is direct only; membership never implies management.
  const otherRelation = Boolean(params.parentGroupId || params.managedByUserId);
  const machineRelation = params.memberOfGroupId
    ? sql`${organizationAccountSql()} AND EXISTS (
        SELECT 1 FROM auth.groups target
        WHERE target.id = ${params.memberOfGroupId}::uuid AND target.provider = 'local'
          AND ${
            params.recursive === true
              ? sql`target.id IN (${recursiveServiceAccountGroupIdsSubquery(sql`sa.id`)})`
              : sql`EXISTS (SELECT 1 FROM auth.service_account_groups sg
                  WHERE sg.service_account_id = sa.id AND sg.group_id = target.id)`
          }
      )`
    : params.managerOfGroupId
      ? sql`${organizationAccountSql()} AND EXISTS (
        SELECT 1 FROM auth.group_manager_service_accounts gm JOIN auth.groups g ON g.id = gm.group_id
        WHERE gm.service_account_id = sa.id AND gm.group_id = ${params.managerOfGroupId}::uuid AND g.provider = 'local'
      )`
      : sql`TRUE`;
  const machineDirect = params.memberOfGroupId
    ? sql`EXISTS (SELECT 1 FROM auth.service_account_groups sg
        WHERE sg.service_account_id = sa.id AND sg.group_id = ${params.memberOfGroupId}::uuid)`
    : params.managerOfGroupId
      ? sql`TRUE`
      : sql`NULL::boolean`;
  const where = sql`
    ${visibilityCondition}
    AND ${kindsCondition}
    AND ${includeIdCondition}
    AND (${params.provider ?? null}::text IS NULL OR provider = ${params.provider ?? null}
      OR (kind = 'service_account' AND ${params.provider ?? null}::text = 'local'))
    AND (${params.profile ?? null}::text IS NULL OR kind = 'group' OR profile = ${params.profile ?? null})
    AND ${excludeUserCondition}
    AND ${excludeGroupCondition}
    AND ${excludeServiceAccountCondition}
    AND ${serviceAccountKindsCondition}
    AND ${serviceAccountStatusCondition}
    AND ${userMemberOfGroupCondition}
    AND ${personalCondition}
    AND (
      ${pattern}::text IS NULL
      OR (kind = 'service_account' AND service_account_kind = 'code' AND code_handle = ${codeHandle})
      OR (
        kind = 'user' AND (
          LOWER(uid) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(display_name, '')) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(given_name, '')) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(sn, '')) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(mail, '')) LIKE ${pattern} ESCAPE '\\'
        )
      )
      OR (
        kind = 'group' AND (
          LOWER(name) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(label, name)) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(description, '')) LIKE ${pattern} ESCAPE '\\'
        )
      )
      OR (
        kind = 'service_account' AND (
          LOWER(name) LIKE ${pattern} ESCAPE '\\'
          OR (${params.visibility.type !== "directory_shares"} AND (LOWER(COALESCE(app_id, '')) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(resource_type, '')) LIKE ${pattern} ESCAPE '\\'
          OR LOWER(COALESCE(resource_id, '')) LIKE ${pattern} ESCAPE '\\'
          ))
        )
      )
    )
  `;

  const ofAgent = sql`(sa.managed_for_type IS NOT DISTINCT FROM ${AGENT_RESOURCE_TYPE})`;
  // The agents are looked up once for the whole search. The account of a personal agent acts with all rights of its person,
  // so nobody finds it.
  const ofFoundAgent = params.everySharedAgent
    ? sql`sa.account_access = 'own'`
    : params.agentsManagedBy
      ? sql`(sa.account_access = 'own' AND sa.id = ANY(ARRAY(
        SELECT agent.account_id FROM ai.agents agent WHERE ${managesAgentSql(params.agentsManagedBy)})))`
      : sql`FALSE`;
  // The account of another person is left out in every case, so `me` leaves only the caller's own. Which agents a search finds
  // is decided above, for `organization` too.
  const ownerCondition =
    params.serviceAccountOwner === undefined
      ? sql`TRUE`
      : params.serviceAccountOwner === "me"
        ? ownAccountOfPersonSql()
        : sql`(${organizationAccountSql()} OR ${ofAgent})`;

  const rows = await sql<DbRow[]>`
    WITH ${spec.recursive ? sql`RECURSIVE` : sql``}
      ${spec.prelude},
      user_rows AS (
        SELECT
          'user'::text AS kind,
          ${spec.userDirectExpr} AS direct,
          u.id,
          u.provider,
          u.profile,
          u.uid,
          u.given_name,
          u.sn,
          u.display_name,
          u.mail,
          u.avatar_hash,
          NULL::text AS name,
          NULL::text AS label,
          NULL::text AS description,
          NULL::int AS gid_number,
          ${adminSql("u")} AS effective_admin,
          NULL::text AS code_title,
          NULL::text AS code_handle,
          NULL::text AS service_account_kind,
          NULL::text AS status,
          NULL::uuid AS delegated_user_id,
          NULL::text AS app_id,
          NULL::text AS resource_type,
          NULL::text AS resource_id,
          NULL::uuid AS created_by,
          NULL::timestamptz AS created_at,
          FALSE AS of_agent,
          NULL::uuid AS personal_owner_id,
          NULL::text AS personal_owner_uid,
          NULL::text AS personal_owner_display_name,
          LOWER(COALESCE(NULLIF(u.display_name, ''), NULLIF(u.mail, ''), u.uid)) AS sort_label
        ${spec.userFrom}
        WHERE ${spec.userWhere}
      ),
      group_rows AS (
        SELECT
          'group'::text AS kind,
          ${spec.groupDirectExpr} AS direct,
          g.id,
          g.provider,
          NULL::text AS profile,
          NULL::text AS uid,
          NULL::text AS given_name,
          NULL::text AS sn,
          NULL::text AS display_name,
          NULL::text AS mail,
          NULL::text AS avatar_hash,
          g.name,
          g.label,
          g.description,
          g.gid_number,
          NULL::boolean AS effective_admin,
          NULL::text AS code_title,
          NULL::text AS code_handle,
          NULL::text AS service_account_kind,
          NULL::text AS status,
          NULL::uuid AS delegated_user_id,
          NULL::text AS app_id,
          NULL::text AS resource_type,
          NULL::text AS resource_id,
          NULL::uuid AS created_by,
          NULL::timestamptz AS created_at,
          FALSE AS of_agent,
          personal_owner.personal_owner_id,
          personal_owner.personal_owner_uid,
          personal_owner.personal_owner_display_name,
          LOWER(COALESCE(g.label, g.name)) AS sort_label
        ${spec.groupFrom}
        ${personalOwnerJoin()}
        WHERE ${spec.groupWhere}
      ),
      service_account_rows AS (
        SELECT
          'service_account'::text AS kind,
          ${machineDirect} AS direct,
          sa.id,
          NULL::text AS provider,
          NULL::text AS profile,
          NULL::text AS uid,
          NULL::text AS given_name,
          NULL::text AS sn,
          NULL::text AS display_name,
          NULL::text AS mail,
          NULL::text AS avatar_hash,
          sa.name,
          NULL::text AS label,
          CASE
            WHEN sa.kind = 'user_delegated' THEN 'Personal automation keys'
            WHEN ${organizationAccountSql()} THEN 'Service account'
            ELSE CONCAT_WS(' · ', sa.app_id, sa.resource_type, sa.resource_id)
          END AS description,
          NULL::int AS gid_number,
          NULL::boolean AS effective_admin,
          sa.title AS code_title,
          sa.handle AS code_handle,
          CASE WHEN ${ofAgent} THEN 'agent' ELSE sa.kind END AS service_account_kind,
          sa.status,
          sa.delegated_user_id,
          CASE WHEN NOT ${ofAgent} THEN sa.app_id END AS app_id,
          CASE WHEN NOT ${ofAgent} THEN sa.resource_type END AS resource_type,
          CASE WHEN NOT ${ofAgent} THEN sa.resource_id END AS resource_id,
          CASE WHEN NOT ${ofAgent} THEN sa.created_by END AS created_by,
          sa.created_at,
          ${ofAgent} AS of_agent,
          NULL::uuid AS personal_owner_id,
          NULL::text AS personal_owner_uid,
          NULL::text AS personal_owner_display_name,
          LOWER(sa.name) AS sort_label
        FROM auth.service_accounts sa
        WHERE CASE
            WHEN ${ofAgent} THEN ${ofFoundAgent}
            WHEN ${ownAccountOfPersonSql()} THEN sa.owned_by_user_id = ${params.ownAccountsOf}::uuid
            WHEN sa.kind = 'code' THEN ${codeHandle}::text IS NOT NULL AND sa.handle = ${codeHandle}
            ELSE TRUE
          END AND (${personalAccounts} OR sa.account_access <> 'owner') AND NOT ${otherRelation} AND ${machineRelation}
            AND ${ownerCondition}
            AND ${params.visibility.type === "directory" && params.visibility.signInAccountsOfApps ? sql`TRUE` : sql`NOT ${signInAccountOfAppSql()}`}
      ),
      entity_rows AS (
        SELECT * FROM user_rows
        UNION ALL
        SELECT * FROM group_rows
        UNION ALL
        SELECT * FROM service_account_rows
      )
    SELECT *, COUNT(*) OVER() AS total
    FROM entity_rows
    WHERE ${where}
    ORDER BY sort_label, kind, id
    LIMIT ${perPage}
    OFFSET ${offset}
  `;

  // A page past the end has no rows to carry the window count; the total still counts every match.
  let total = rows.length > 0 ? Number(rows[0]!.total) : 0;
  if (!rows.length && page > 1) total = (await list({ ...params, page: 1, perPage: 1 })).total;
  const presentCode = codeAccountPresenter({ canManageTarget: codeHandle !== null, locale: params.locale });
  const { t } = accessMessages.resolve(params.locale ? [params.locale] : []);
  return {
    items: await Promise.all(
      rows.map(async (row): Promise<EntityListItem> => {
        const entity = mapEntityRow(row);
        if (entity.kind === "service_account" && entity.serviceAccount.kind === "code") {
          const presentation = await presentCode({
            name: String(row.name),
            title: typeof row.code_title === "string" ? row.code_title : null,
            status: String(row.status),
          });
          return {
            ...entity,
            serviceAccount: {
              ...entity.serviceAccount,
              name: presentation.displayName,
              handle: String(row.code_handle),
              description: presentation.serviceAccountDescription,
            },
          };
        }
        if (entity.kind === "service_account" && row.of_agent === true)
          return { ...entity, serviceAccount: { ...entity.serviceAccount, description: t.agent, managedByApp: true } };
        if (params.visibility.type !== "directory_shares") return entity;
        if (entity.kind === "group") return { ...entity, group: { ...entity.group, personalOwner: null } };
        if (entity.kind === "service_account")
          return {
            ...entity,
            serviceAccount: {
              ...entity.serviceAccount,
              delegatedUserId: null,
              createdBy: null,
              appId: null,
              resourceType: null,
              resourceId: null,
            },
          };
        return entity;
      }),
    ),
    total,
    pagination: {
      page,
      perPage,
      totalPages: Math.ceil(total / perPage),
      hasNext: page * perPage < total,
    },
  };
};
