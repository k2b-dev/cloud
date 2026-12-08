import type { TransactionSQL } from "bun";
import type { BaseGroup, GroupMember, MutationResult, UserProvider } from "../../contracts/shared";
import { GroupNameInputSchema } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { escapeLikePattern, isUniqueViolation } from "../postgres";
import { buildBaseGroup, personalOwnerJoin } from "./base-group";
import { recursiveServiceAccountGroupIdsSubquery } from "./group-sql";

type DbRow = Record<string, unknown>;

type LocalGroupRow = {
  id: string;
  provider: "local";
  name: string;
  label?: string;
  description: string | null;
  gidNumber: number | null;
};

const toBaseGroup = (row: LocalGroupRow): BaseGroup => ({
  id: row.id,
  provider: row.provider,
  name: row.name,
  ...(row.label ? { label: row.label } : {}),
  description: row.description,
  gidnumber: row.gidNumber,
  personalOwner: null,
});

const getLocalGroupById = async (id: string, db: typeof sql | TransactionSQL = sql): Promise<LocalGroupRow | null> => {
  const [row] = await db<DbRow[]>`
    SELECT id, provider, name, description, gid_number
    FROM auth.groups
    WHERE id = ${id}::uuid AND provider = 'local'
  `;
  if (!row) return null;
  return {
    id: row.id as string,
    provider: row.provider as "local",
    name: row.name as string,
    description: row.description as string | null,
    gidNumber: row.gid_number as number | null,
  };
};

const getUserProvider = async (userId: string, db: typeof sql | TransactionSQL = sql): Promise<UserProvider | null> => {
  const [row] = await db<DbRow[]>`SELECT provider FROM auth.users WHERE id = ${userId}`;
  return (row?.provider as UserProvider | undefined) ?? null;
};

const ensureLocalGroupTreeMember = async (groupId: string, db: typeof sql | TransactionSQL = sql): Promise<boolean> => {
  const [row] = await db<DbRow[]>`SELECT 1 FROM auth.groups WHERE id = ${groupId} AND provider = 'local'`;
  return Boolean(row);
};

const wouldCreateLocalGroupCycle = async (
  params: { parentGroupId: string; childGroupId: string },
  db: typeof sql | TransactionSQL = sql,
): Promise<boolean> => {
  if (params.parentGroupId === params.childGroupId) return true;

  const [row] = await db<DbRow[]>`
    WITH RECURSIVE descendants AS (
      SELECT gg.child_group_id
      FROM auth.group_groups_v2 gg
      JOIN auth.groups g ON g.id = gg.child_group_id
      WHERE gg.parent_group_id = ${params.childGroupId}::uuid
        AND g.provider = 'local'
      UNION
      SELECT gg.child_group_id
      FROM auth.group_groups_v2 gg
      JOIN auth.groups g ON g.id = gg.child_group_id
      JOIN descendants d ON d.child_group_id = gg.parent_group_id
      WHERE g.provider = 'local'
    )
    SELECT 1
    FROM descendants
    WHERE child_group_id = ${params.parentGroupId}::uuid
    LIMIT 1
  `;

  return Boolean(row);
};

/** Composite membership writers acquire this before any authorization row lock. */
export const lockLocalGroupNesting = async (db: TransactionSQL): Promise<string> => {
  const [transaction] = await db<{ isolation: string }[]>`
    SELECT current_setting('transaction_isolation') AS isolation,
      pg_advisory_xact_lock(hashtextextended('cloud.core.local-group-nesting', 0))
  `;
  return transaction!.isolation;
};

export const get = async (params: { id: string }): Promise<BaseGroup | null> => {
  const [row] = await sql<DbRow[]>`
    SELECT g.id, g.provider, g.name, g.label, g.description, g.gid_number, personal_owner.*
    FROM auth.groups g
    ${personalOwnerJoin()}
    WHERE g.id = ${params.id}::uuid AND g.provider = 'local'
  `;
  return row ? buildBaseGroup(row) : null;
};

export const create = async (params: { name: string; description?: string }, db: typeof sql = sql): Promise<MutationResult<BaseGroup>> => {
  const parsed = GroupNameInputSchema.safeParse(params.name);
  if (!parsed.success) return { ok: false, code: "invalid_name", error: parsed.error.issues[0]!.message, status: 400 };
  const label = parsed.data;
  const name = label
    .toLowerCase()
    .replace(/[_ ]/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  if (!name)
    return { ok: false, code: "invalid_name", error: "Choose a group name containing an ASCII letter, digit or hyphen.", status: 400 };
  const storedCn = `local:${name}`;
  try {
    const rows = await db<DbRow[]>`
      INSERT INTO auth.groups (id, cn, source, name, label, description, synced_at)
      VALUES (gen_random_uuid(), ${storedCn}, 'core', ${name}, ${label}, ${params.description ?? null}, now())
      RETURNING id, provider, name, label, description, gid_number
    `;

    return {
      ok: true,
      data: toBaseGroup({
        id: rows[0]!.id as string,
        provider: "local",
        name: rows[0]!.name as string,
        label,
        description: rows[0]!.description as string | null,
        gidNumber: rows[0]!.gid_number as number | null,
      }),
    };
  } catch (error) {
    if (
      isUniqueViolation(error, "groups_cn_key") ||
      isUniqueViolation(error, "groups_provider_name_unique") ||
      isUniqueViolation(error, "source_handle_reserved")
    ) {
      return { ok: false, code: "group_conflict", error: "A local group with the same normalized name already exists.", status: 409 };
    }
    throw error;
  }
};

export const list = async (params: { page?: number; perPage?: number; search?: string }) => {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 100;
  const offset = (page - 1) * perPage;
  const search = params.search?.trim().toLowerCase();
  const pattern = search ? `%${escapeLikePattern(search)}%` : null;

  const [countRow] = await sql<DbRow[]>`
    SELECT COUNT(*)::int AS count
    FROM auth.groups g
    WHERE g.provider = 'local'
      AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
      AND (${pattern}::text IS NULL OR (LOWER(g.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(g.label) LIKE ${pattern} ESCAPE '\\') OR LOWER(g.description) LIKE ${pattern} ESCAPE '\\')
  `;
  const total = Number(countRow?.count ?? 0);
  const rows = await sql<DbRow[]>`
    SELECT g.id, g.provider, g.name, g.label, g.description, g.gid_number, personal_owner.*
    FROM auth.groups g
    ${personalOwnerJoin()}
    WHERE g.provider = 'local'
      AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
      AND (${pattern}::text IS NULL OR (LOWER(g.name) LIKE ${pattern} ESCAPE '\\' OR LOWER(g.label) LIKE ${pattern} ESCAPE '\\') OR LOWER(g.description) LIKE ${pattern} ESCAPE '\\')
    ORDER BY g.name
    LIMIT ${perPage} OFFSET ${offset}
  `;

  return {
    groups: rows.map(buildBaseGroup),
    total,
    pagination: {
      page,
      perPage,
      totalPages: Math.ceil(total / perPage),
      hasNext: page * perPage < total,
    },
  };
};

export const update = async (params: { id: string; description: string }): Promise<MutationResult<void>> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return { ok: false, error: "Group not found", status: 404 };

  await sql`
    UPDATE auth.groups
    SET description = ${params.description}
    WHERE id = ${params.id}::uuid
      AND provider = 'local'
  `;
  return { ok: true, data: undefined };
};

export const remove = async (params: { id: string }): Promise<MutationResult<void>> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return { ok: false, error: "Group not found", status: 404 };

  const [primary] = await sql`SELECT 1 FROM auth.personal_groups WHERE group_id = ${params.id}::uuid LIMIT 1`;
  if (primary) return { ok: false, error: "This group is a user's primary Linux group and cannot be deleted.", status: 409 };
  try {
    await sql`DELETE FROM auth.groups WHERE id = ${params.id}::uuid AND provider = 'local'`;
  } catch (error) {
    if (error && typeof error === "object" && "errno" in error && error.errno === "23503") {
      return { ok: false, error: "This group is still used by a Linux identity.", status: 409 };
    }
    throw error;
  }
  return { ok: true, data: undefined };
};

export const getMembers = async (params: { id: string; type?: GroupMember["type"]; recursive?: boolean }): Promise<GroupMember[]> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return [];
  const members: GroupMember[] = [];

  if (!params.type || params.type === "user") {
    const userRows = params.recursive
      ? await sql<DbRow[]>`
          WITH RECURSIVE local_group_tree AS (
            SELECT ${group.id}::uuid AS group_id
            UNION
            SELECT gg.child_group_id
            FROM auth.group_groups_v2 gg
            JOIN auth.groups g ON g.id = gg.child_group_id
            JOIN local_group_tree tree ON tree.group_id = gg.parent_group_id
            WHERE g.provider = 'local'
          )
          SELECT DISTINCT u.id, u.uid, u.display_name
          FROM local_group_tree tree
          JOIN auth.user_groups_v2 ug ON ug.group_id = tree.group_id
          JOIN auth.users u ON u.id = ug.user_id
          ORDER BY u.uid
        `
      : await sql<DbRow[]>`
          SELECT u.id, u.uid, u.display_name
          FROM auth.user_groups_v2 ug
          JOIN auth.users u ON u.id = ug.user_id
          WHERE ug.group_id = ${group.id}
          ORDER BY u.uid
        `;
    for (const row of userRows) {
      members.push({ type: "user", id: row.id as string, displayName: (row.display_name as string | null) ?? (row.uid as string) });
    }
  }

  if (!params.type || params.type === "group") {
    const groupRows = params.recursive
      ? await sql<DbRow[]>`
          WITH RECURSIVE local_group_tree AS (
            SELECT gg.child_group_id
            FROM auth.group_groups_v2 gg
            JOIN auth.groups g ON g.id = gg.child_group_id
            WHERE gg.parent_group_id = ${group.id}::uuid
              AND g.provider = 'local'
            UNION
            SELECT gg.child_group_id
            FROM auth.group_groups_v2 gg
            JOIN auth.groups g ON g.id = gg.child_group_id
            JOIN local_group_tree tree ON tree.child_group_id = gg.parent_group_id
            WHERE g.provider = 'local'
          )
          SELECT DISTINCT g.id, g.name
          FROM local_group_tree tree
          JOIN auth.groups g ON g.id = tree.child_group_id
          WHERE NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
          ORDER BY g.name
        `
      : await sql<DbRow[]>`
          SELECT g.id, g.name
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g ON g.id = gg.child_group_id
          WHERE gg.parent_group_id = ${group.id} AND g.provider = 'local'
            AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
          ORDER BY g.name
        `;
    for (const row of groupRows) {
      members.push({ type: "group", id: row.id as string, displayName: row.name as string });
    }
  }

  if (!params.type || params.type === "service_account") {
    const rows = await sql<{ id: string; name: string; kind: "standalone" | "agent" }[]>`
      SELECT sa.id, sa.name, sa.kind
      FROM auth.service_accounts sa
      WHERE sa.kind IN ('standalone', 'agent') AND ${
        params.recursive === true
          ? sql`${group.id}::uuid IN (${recursiveServiceAccountGroupIdsSubquery(sql`sa.id`)})`
          : sql`EXISTS (
              SELECT 1 FROM auth.service_account_groups sg
              WHERE sg.service_account_id = sa.id AND sg.group_id = ${group.id}::uuid
            )`
      }
      ORDER BY sa.name, sa.id
    `;
    members.push(
      ...rows.map((row) => ({ type: "service_account" as const, id: row.id, displayName: row.name, serviceAccountKind: row.kind })),
    );
  }

  return members;
};

export const getManagers = async (params: {
  id: string;
  type?: "user" | "group" | "service_account";
  recursive?: boolean;
}): Promise<GroupMember[]> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return [];

  const managers: GroupMember[] = [];

  if (!params.type || params.type === "user") {
    // Match IPA semantics (see ipa/groups.ts getManagers): start from the
    // target's *direct manager groups*, then walk UPWARDS via parent
    // relations, then collect members of every group in that set plus direct
    // user managers of the target. The previous implementation walked DOWN
    // the target's *child* tree and treated their managers as managers of the
    // parent, which over-broadens authorization (a manager of a sub-team
    // would inherit rights on the parent team).
    const userRows = params.recursive
      ? await sql<DbRow[]>`
          WITH RECURSIVE manager_groups AS (
            SELECT gmg.manager_group_id AS group_id
            FROM auth.group_manager_groups_v2 gmg
            JOIN auth.groups g_manager ON g_manager.id = gmg.manager_group_id
            WHERE gmg.group_id = ${group.id} AND g_manager.provider = 'local'
            UNION
            SELECT gg.parent_group_id AS group_id
            FROM auth.group_groups_v2 gg
            JOIN auth.groups g_parent ON g_parent.id = gg.parent_group_id
            JOIN manager_groups mg ON gg.child_group_id = mg.group_id
            WHERE g_parent.provider = 'local'
          )
          SELECT DISTINCT u.id, u.uid, u.display_name
          FROM (
            SELECT gmu.user_id
            FROM auth.group_manager_users_v2 gmu
            WHERE gmu.group_id = ${group.id}
            UNION
            SELECT ug.user_id
            FROM auth.user_groups_v2 ug
            JOIN manager_groups mg ON ug.group_id = mg.group_id
          ) all_managers
          JOIN auth.users u ON u.id = all_managers.user_id
          ORDER BY u.uid
        `
      : await sql<DbRow[]>`
          SELECT u.id, u.uid, u.display_name
          FROM auth.group_manager_users_v2 gmu
          JOIN auth.users u ON u.id = gmu.user_id
          WHERE gmu.group_id = ${group.id}
          ORDER BY u.uid
        `;
    for (const row of userRows) {
      managers.push({ type: "user", id: row.id as string, displayName: (row.display_name as string | null) ?? (row.uid as string) });
    }
  }

  if (!params.type || params.type === "group") {
    // Direct manager groups only. Parents of manager groups are managers-by-transitivity
    // at the user level (handled above), but we don't conflate them into "group managers"
    // of the target — that would misrepresent the configured relations.
    const groupRows = await sql<DbRow[]>`
      SELECT g.id, g.name
      FROM auth.group_manager_groups_v2 gmg
      JOIN auth.groups g ON g.id = gmg.manager_group_id
      WHERE gmg.group_id = ${group.id} AND g.provider = 'local'
        AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
      ORDER BY g.name
    `;
    for (const row of groupRows) {
      managers.push({ type: "group", id: row.id as string, displayName: row.name as string });
    }
  }

  if (!params.type || params.type === "service_account") {
    const rows = await sql<{ id: string; name: string; kind: "standalone" | "agent" }[]>`
      SELECT sa.id, sa.name, sa.kind FROM auth.group_manager_service_accounts gm
      JOIN auth.service_accounts sa ON sa.id = gm.service_account_id
      WHERE gm.group_id = ${group.id}::uuid AND sa.kind IN ('standalone', 'agent')
      ORDER BY sa.name, sa.id`;
    managers.push(
      ...rows.map((row) => ({ type: "service_account" as const, id: row.id, displayName: row.name, serviceAccountKind: row.kind })),
    );
  }
  return managers;
};

export const getParents = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return [];

  const rows = params.recursive
    ? await sql<DbRow[]>`
        WITH RECURSIVE local_parent_tree AS (
          SELECT gg.parent_group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g ON g.id = gg.parent_group_id
          WHERE gg.child_group_id = ${group.id}::uuid
            AND g.provider = 'local'
          UNION
          SELECT gg.parent_group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g ON g.id = gg.parent_group_id
          JOIN local_parent_tree tree ON tree.parent_group_id = gg.child_group_id
          WHERE g.provider = 'local'
        )
        SELECT DISTINCT parent_group_id
        FROM local_parent_tree tree
        WHERE NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = tree.parent_group_id)
      `
    : await sql<DbRow[]>`
        SELECT gg.parent_group_id
        FROM auth.group_groups_v2 gg
        JOIN auth.groups g ON g.id = gg.parent_group_id
        WHERE gg.child_group_id = ${group.id}
          AND g.provider = 'local'
          AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
        ORDER BY g.name
      `;

  return rows.map((row) => row.parent_group_id as string);
};

export const getManagedGroups = async (params: { id: string; recursive?: boolean }): Promise<string[]> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return [];

  const rows = params.recursive
    ? await sql<DbRow[]>`
        WITH RECURSIVE local_manager_tree AS (
          SELECT ${group.id}::uuid AS manager_group_id
          UNION
          SELECT gg.child_group_id
          FROM auth.group_groups_v2 gg
          JOIN auth.groups g ON g.id = gg.child_group_id
          JOIN local_manager_tree tree ON tree.manager_group_id = gg.parent_group_id
          WHERE g.provider = 'local'
        )
        SELECT DISTINCT gmg.group_id
        FROM local_manager_tree tree
        JOIN auth.group_manager_groups_v2 gmg ON gmg.manager_group_id = tree.manager_group_id
        JOIN auth.groups g ON g.id = gmg.group_id
        WHERE g.provider = 'local'
          AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
      `
    : await sql<DbRow[]>`
        SELECT gmg.group_id
        FROM auth.group_manager_groups_v2 gmg
        JOIN auth.groups g ON g.id = gmg.group_id
        WHERE gmg.manager_group_id = ${group.id}
          AND g.provider = 'local'
          AND NOT EXISTS (SELECT 1 FROM auth.personal_groups p WHERE p.group_id = g.id)
        ORDER BY g.name
      `;

  return rows.map((row) => row.group_id as string);
};

export const addMember = async (
  params: {
    id: string;
    user?: string;
    group?: string;
    serviceAccount?: string;
  },
  db: typeof sql | TransactionSQL = sql,
): Promise<MutationResult<void>> => {
  if (params.group) {
    if (!("savepoint" in db)) return db.begin((tx) => addMember(params, tx));
    // All Core nesting edits serialize the check and insert until commit or
    // rollback. Keep the graph read in a separate statement after the wait:
    // read committed then sees the preceding writer's committed edge.
    if ((await lockLocalGroupNesting(db)) !== "read committed") {
      return { ok: false, error: "Local group nesting requires a read committed transaction", status: 400 };
    }
  }
  const group = await getLocalGroupById(params.id, db);
  if (!group) return { ok: false, error: "Group not found", status: 404 };
  const [personal] = await db`SELECT 1 FROM auth.personal_groups
    WHERE group_id = ${group.id}::uuid OR group_id = ${params.group ?? null}::uuid`;
  if (personal) return { ok: false, error: "Personal Linux groups cannot be used in group relationships", status: 409 };

  if (params.serviceAccount) {
    const [account] = await db<{ id: string }[]>`
      SELECT id FROM auth.service_accounts
      WHERE id = ${params.serviceAccount}::uuid AND status = 'active' AND kind IN ('standalone', 'agent')
    `;
    if (!account) return { ok: false, error: "An active standalone or agent account is required", status: 400 };
    const inserted = await db`
      INSERT INTO auth.service_account_groups (service_account_id, group_id)
      VALUES (${account.id}::uuid, ${group.id}::uuid) ON CONFLICT DO NOTHING
    `;
    if (inserted.count === 0) return { ok: false, error: "Service account is already a direct member of this group", status: 409 };
    return { ok: true, data: undefined };
  }

  if (params.user) {
    const provider = await getUserProvider(params.user, db);
    if (!provider) return { ok: false, error: "User not found", status: 404 };
    const [existing] = await db<DbRow[]>`
      SELECT 1
      FROM auth.user_groups_v2
      WHERE user_id = ${params.user}::uuid
        AND group_id = ${group.id}::uuid
      LIMIT 1
    `;
    if (existing) return { ok: false, error: "User is already a direct member of this group", status: 409 };
    await db`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${params.user}, ${group.id}) ON CONFLICT DO NOTHING`;
    return { ok: true, data: undefined };
  }

  if (params.group) {
    const isLocal = await ensureLocalGroupTreeMember(params.group, db);
    if (!isLocal) return { ok: false, error: "Only local groups can be nested into local groups", status: 400 };
    const [existing] = await db<DbRow[]>`
      SELECT 1
      FROM auth.group_groups_v2
      WHERE parent_group_id = ${group.id}::uuid
        AND child_group_id = ${params.group}::uuid
      LIMIT 1
    `;
    if (existing) return { ok: false, error: "Group is already a direct member of this group", status: 409 };
    if (await wouldCreateLocalGroupCycle({ parentGroupId: group.id, childGroupId: params.group }, db)) {
      return { ok: false, error: "Local group nesting cannot create cycles", status: 400 };
    }
    await db`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${group.id}, ${params.group}) ON CONFLICT DO NOTHING`;
    return { ok: true, data: undefined };
  }

  return { ok: false, error: "Missing member", status: 400 };
};

export const removeMember = async (
  params: {
    id: string;
    user?: string;
    group?: string;
    serviceAccount?: string;
  },
  db: typeof sql | TransactionSQL = sql,
): Promise<MutationResult<void>> => {
  const group = await getLocalGroupById(params.id, db);
  if (!group) return { ok: false, error: "Group not found", status: 404 };

  if (params.serviceAccount) {
    await db`DELETE FROM auth.service_account_groups
      WHERE service_account_id = ${params.serviceAccount}::uuid AND group_id = ${group.id}::uuid`;
    return { ok: true, data: undefined };
  }

  if (params.user) {
    await db`DELETE FROM auth.user_groups_v2 WHERE user_id = ${params.user}::uuid AND group_id = ${group.id}::uuid`;
    return { ok: true, data: undefined };
  }

  if (params.group) {
    await db`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${group.id}::uuid AND child_group_id = ${params.group}::uuid`;
    return { ok: true, data: undefined };
  }

  return { ok: false, error: "Missing member", status: 400 };
};

export const addManager = async (params: {
  id: string;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return { ok: false, error: "Group not found", status: 404 };
  const [personal] = await sql`SELECT 1 FROM auth.personal_groups
    WHERE group_id = ${group.id}::uuid OR group_id = ${params.group ?? null}::uuid`;
  if (personal) return { ok: false, error: "Personal Linux groups cannot be used in group relationships", status: 409 };

  if (params.serviceAccount) {
    const [account] = await sql`SELECT id FROM auth.service_accounts
      WHERE id = ${params.serviceAccount}::uuid AND status = 'active' AND kind IN ('standalone', 'agent')`;
    if (!account) return { ok: false, error: "An active standalone or agent account is required", status: 400 };
    const inserted = await sql`INSERT INTO auth.group_manager_service_accounts(group_id, service_account_id)
      VALUES (${group.id}::uuid, ${params.serviceAccount}::uuid) ON CONFLICT DO NOTHING`;
    if (inserted.count === 0) return { ok: false, error: "Service account already manages this group", status: 409 };
    return { ok: true, data: undefined };
  }

  if (params.user) {
    const provider = await getUserProvider(params.user);
    if (!provider) return { ok: false, error: "User not found", status: 404 };
    const [existing] = await sql<DbRow[]>`
      SELECT 1
      FROM auth.group_manager_users_v2
      WHERE group_id = ${group.id}::uuid
        AND user_id = ${params.user}::uuid
      LIMIT 1
    `;
    if (existing) return { ok: false, error: "User is already a direct manager of this group", status: 409 };
    await sql`INSERT INTO auth.group_manager_users_v2 (group_id, user_id) VALUES (${group.id}, ${params.user}) ON CONFLICT DO NOTHING`;
    return { ok: true, data: undefined };
  }

  if (params.group) {
    const isLocal = await ensureLocalGroupTreeMember(params.group);
    if (!isLocal) return { ok: false, error: "Only local groups can manage local groups", status: 400 };
    const [existing] = await sql<DbRow[]>`
      SELECT 1
      FROM auth.group_manager_groups_v2
      WHERE group_id = ${group.id}::uuid
        AND manager_group_id = ${params.group}::uuid
      LIMIT 1
    `;
    if (existing) return { ok: false, error: "Group is already a direct manager of this group", status: 409 };
    await sql`INSERT INTO auth.group_manager_groups_v2 (group_id, manager_group_id) VALUES (${group.id}, ${params.group}) ON CONFLICT DO NOTHING`;
    return { ok: true, data: undefined };
  }

  return { ok: false, error: "Missing manager", status: 400 };
};

export const removeManager = async (params: {
  id: string;
  user?: string;
  group?: string;
  serviceAccount?: string;
}): Promise<MutationResult<void>> => {
  const group = await getLocalGroupById(params.id);
  if (!group) return { ok: false, error: "Group not found", status: 404 };

  if (params.serviceAccount) {
    await sql`DELETE FROM auth.group_manager_service_accounts
      WHERE group_id = ${group.id}::uuid AND service_account_id = ${params.serviceAccount}::uuid`;
    return { ok: true, data: undefined };
  }

  if (params.user) {
    await sql`DELETE FROM auth.group_manager_users_v2 WHERE group_id = ${group.id}::uuid AND user_id = ${params.user}::uuid`;
    return { ok: true, data: undefined };
  }

  if (params.group) {
    await sql`DELETE FROM auth.group_manager_groups_v2 WHERE group_id = ${group.id}::uuid AND manager_group_id = ${params.group}::uuid`;
    return { ok: true, data: undefined };
  }

  return { ok: false, error: "Missing manager", status: 400 };
};
