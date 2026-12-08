import { sql } from "@k2b/cloud";

/**
 * Members and managers of FreeIPA groups, read from the facts the last stored sync left, with that sync's generation,
 * so a caller can check that Core stood at the same generation. Nesting follows the rule of Core's FreeIPA data: a
 * group's members include the members of the groups it contains, and an excluded group bridges nothing, so it neither
 * passes its members on nor counts as a manager group. A member or manager user is a directory account; whether it may
 * act is Core's answer. Each read is one statement, so the facts and the generation come from the same sync; facts no
 * sync stored yet have no generation.
 *
 * Every list is bounded by the directory's size, which one snapshot bounds.
 */
export type GroupFactsRead<T> = { generation: number | null; data: T };

type Read<T> = { generation: string | null; data: T };
const answer = <T>(row: Read<T> | undefined, empty: T): GroupFactsRead<T> => ({
  generation: row?.generation === null || row?.generation === undefined ? null : Number(row.generation),
  data: row?.data ?? empty,
});

/** The accounts in `group`, directly or through the groups it contains, by external ID. */
export const groupMembers = async (group: string): Promise<GroupFactsRead<string[]>> => {
  const [row] = await sql<Read<string[]>[]>`
    WITH RECURSIVE contained AS (
      SELECT external_id AS id, excluded FROM freeipa.directory_groups WHERE external_id = ${group}
      UNION
      SELECT child.external_id, child.excluded
      FROM contained parent
      JOIN freeipa.directory_member_groups edge ON edge.group_external_id = parent.id
      JOIN freeipa.directory_groups child ON child.external_id = edge.member_external_id
      WHERE NOT parent.excluded AND NOT child.excluded
    )
    SELECT (SELECT CASE WHEN NOT sync_due THEN generation::text END FROM freeipa.directory_state) AS generation,
      ARRAY(
        SELECT DISTINCT member.account_external_id FROM freeipa.directory_member_users member
        JOIN contained ON contained.id = member.group_external_id
        ORDER BY member.account_external_id
      ) AS data`;
  return answer(row, []);
};

/**
 * The accounts that manage `group`, by external ID: its manager users, and the members of its manager groups,
 * directly or through the groups they contain. Nobody manages an excluded group: Core never receives it, so no manager
 * reaches it in Cloud today either.
 */
export const groupManagers = async (group: string): Promise<GroupFactsRead<string[]>> => {
  const [row] = await sql<Read<string[]>[]>`
    WITH RECURSIVE target AS (
      SELECT external_id FROM freeipa.directory_groups WHERE external_id = ${group} AND NOT excluded
    ),
    contained AS (
      SELECT manager.manager_external_id AS id FROM freeipa.directory_manager_groups manager
      JOIN target ON target.external_id = manager.group_external_id
      JOIN freeipa.directory_groups g ON g.external_id = manager.manager_external_id
      WHERE NOT g.excluded
      UNION
      SELECT child.external_id
      FROM contained parent
      JOIN freeipa.directory_member_groups edge ON edge.group_external_id = parent.id
      JOIN freeipa.directory_groups child ON child.external_id = edge.member_external_id
      WHERE NOT child.excluded
    )
    SELECT (SELECT CASE WHEN NOT sync_due THEN generation::text END FROM freeipa.directory_state) AS generation,
      ARRAY(
        SELECT account FROM (
          SELECT manager.account_external_id AS account FROM freeipa.directory_manager_users manager
          JOIN target ON target.external_id = manager.group_external_id
          UNION
          SELECT member.account_external_id FROM freeipa.directory_member_users member
          JOIN contained ON contained.id = member.group_external_id
        ) managers ORDER BY account
      ) AS data`;
  return answer(row, []);
};

/**
 * The groups `account` manages, by external ID, by the same rule as `groupManagers`: those that name it as a manager
 * user, and those whose manager group contains it, directly or through nesting; never an excluded group.
 */
export const managedGroups = async (account: string): Promise<GroupFactsRead<string[]>> => {
  const [row] = await sql<Read<string[]>[]>`
    WITH RECURSIVE member_of AS (
      SELECT g.external_id AS id FROM freeipa.directory_member_users member
      JOIN freeipa.directory_groups g ON g.external_id = member.group_external_id
      WHERE member.account_external_id = ${account} AND NOT g.excluded
      UNION
      SELECT parent.external_id
      FROM member_of child
      JOIN freeipa.directory_member_groups edge ON edge.member_external_id = child.id
      JOIN freeipa.directory_groups parent ON parent.external_id = edge.group_external_id
      WHERE NOT parent.excluded
    )
    SELECT (SELECT CASE WHEN NOT sync_due THEN generation::text END FROM freeipa.directory_state) AS generation,
      ARRAY(
        SELECT g.external_id FROM freeipa.directory_groups g
        WHERE NOT g.excluded AND (EXISTS (
            SELECT 1 FROM freeipa.directory_manager_users manager
            WHERE manager.group_external_id = g.external_id AND manager.account_external_id = ${account}
          )
          OR EXISTS (
            SELECT 1 FROM freeipa.directory_manager_groups manager JOIN member_of ON member_of.id = manager.manager_external_id
            WHERE manager.group_external_id = g.external_id
          ))
        ORDER BY g.handle, g.external_id
      ) AS data`;
  return answer(row, []);
};

/** Whether `account` manages `group`, by the same rule as `groupManagers`. */
export const isGroupManager = async (account: string, group: string): Promise<GroupFactsRead<boolean>> => {
  const managers = await groupManagers(group);
  return { generation: managers.generation, data: managers.data.includes(account) };
};
