import { sql } from "@k2b/cloud";
import type { AccessSubject } from "@k2b/cloud/server";
import { buildSpacePrincipalCondition } from "./access";

declare const reached: unique symbol;

/**
 * The ids of the Spaces one subject reaches, read with that subject's own grants. Cross-Space reads filter by these
 * ids instead of checking the grants per row, so they accept only this type: ids that nobody checked cannot pass.
 * Only `listReachableSpaceIds` makes one; it is not part of `spacesService`.
 */
export type ReachableSpaceIds = readonly string[] & { readonly [reached]: true };

/**
 * The statement behind `listReachableSpaceIds`, with the subject's own grants; its plain ids pass no cross-Space read
 * until `listReachableSpaceIds` marks them. A test without a database stands in for this read, never for the mark.
 */
export const readReachableSpaceIds = async (subject: AccessSubject): Promise<string[]> => {
  const rows = await sql<{ space_id: string }[]>`
    SELECT DISTINCT sa.space_id
    FROM spaces.space_access sa
    JOIN auth.access a ON a.id = sa.access_id
    WHERE a.permission <> 'none' AND ${buildSpacePrincipalCondition(subject)}
  `;
  return rows.map((row) => row.space_id);
};

/**
 * The ids of every Space the subject reaches through a grant above `none`, in one statement. Cross-Space reads filter
 * by these ids rather than checking the grants per row: the planner cannot estimate the group-recursive principal
 * predicate per row and scans every item, while `space_id = ANY(ids)` keeps it on the space_id indexes.
 */
export const listReachableSpaceIds = async (subject: AccessSubject): Promise<ReachableSpaceIds> => {
  const ids: readonly string[] = await readReachableSpaceIds(subject);
  return ids as ReachableSpaceIds;
};

/** The ids as the array a SQL `ANY(…)` binds. */
export const reachableIdsForSql = (ids: ReachableSpaceIds): string[] => [...ids];
