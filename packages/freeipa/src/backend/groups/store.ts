import { sql } from "@k2b/cloud";
import { type SourceGroup, SourceGroupSchema, type SourceMembershipsInput } from "@k2b/cloud/contracts";
import type { SQL, TransactionSQL } from "bun";
import { z } from "zod";
import { type DirectoryGroup, posixIdOf, type SnapshotScope } from "../accounts/snapshot";
import { accountClassifier, affectedAccounts, type DirectoryFacts, type GroupChange, membershipReader, type Relation } from "./model";

const edge = z.object({ group: z.string(), member: z.string() });
const factsSchema = z.object({
  generation: z.number().nullable(),
  version: z.string(),
  ready: z.boolean(),
  syncDue: z.boolean(),
  groups: z.array(
    z.object({
      externalId: z.string(),
      handle: z.string(),
      description: z.string().nullable(),
      gidNumber: z.number().nullable(),
      excluded: z.boolean(),
      privateGroup: z.literal(true).optional(),
    }),
  ),
  memberUsers: z.array(edge),
  memberGroups: z.array(edge),
  managerUsers: z.array(edge),
  managerGroups: z.array(edge),
  users: z.array(z.object({ externalId: z.string(), handle: z.string() })),
  accounts: z.array(z.object({ externalId: z.string(), displayName: z.string().nullable() })),
});

/** A single statement reads one consistent graph, its generation and the names of accounts in scope, never whole snapshots. */
export const readFacts = async (db: SQL = sql): Promise<DirectoryFacts> => {
  const [row] = await db<{ facts: unknown }[]>`SELECT jsonb_build_object(
    'generation', (SELECT generation FROM freeipa.directory_state),
    'version', COALESCE((SELECT version::text FROM freeipa.directory_state), '0'),
    'ready', COALESCE((SELECT accounts_ready FROM freeipa.directory_state), false),
    'syncDue', COALESCE((SELECT sync_due FROM freeipa.directory_state), false),
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('externalId', external_id, 'handle', handle,
      'description', description, 'gidNumber', gid_number, 'excluded', excluded) ||
      CASE WHEN private_group THEN '{"privateGroup":true}'::jsonb ELSE '{}'::jsonb END ORDER BY handle, external_id)
      FROM freeipa.directory_groups), '[]'::jsonb),
    'memberUsers', COALESCE((SELECT jsonb_agg(jsonb_build_object('group', group_external_id, 'member', account_external_id)) FROM freeipa.directory_member_users), '[]'::jsonb),
    'memberGroups', COALESCE((SELECT jsonb_agg(jsonb_build_object('group', group_external_id, 'member', member_external_id)) FROM freeipa.directory_member_groups), '[]'::jsonb),
    'managerUsers', COALESCE((SELECT jsonb_agg(jsonb_build_object('group', group_external_id, 'member', account_external_id)) FROM freeipa.directory_manager_users), '[]'::jsonb),
    'managerGroups', COALESCE((SELECT jsonb_agg(jsonb_build_object('group', group_external_id, 'member', manager_external_id)) FROM freeipa.directory_manager_groups), '[]'::jsonb),
    'users', COALESCE((SELECT jsonb_agg(jsonb_build_object('externalId', external_id, 'handle', handle) ORDER BY handle, external_id)
      FROM freeipa.linux_identities WHERE NOT preserved), '[]'::jsonb),
    'accounts', COALESCE((SELECT jsonb_agg(jsonb_build_object('externalId', external_id,
      'displayName', NULLIF(snapshot->>'displayName', '')) ORDER BY external_id) FROM freeipa.directory_accounts), '[]'::jsonb)
  ) AS facts`;
  return factsSchema.parse(row?.facts);
};

export type PendingKind = "account" | "group" | "remove_group" | "release_handle";
export type PendingRow = { kind: PendingKind; external_id: string; revision: string; payload: unknown; observed_at: string };

const enqueue = async (tx: TransactionSQL, kind: PendingKind, externalId: string, group: string, observedAt: string, payload: unknown) => {
  await tx`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
    VALUES (${kind}, ${externalId}, ARRAY[${group}], ${observedAt}, ${JSON.stringify(payload)}::text::jsonb)
    ON CONFLICT (kind, external_id) DO UPDATE SET revision = gen_random_uuid(),
      group_ids = ARRAY(SELECT DISTINCT unnest(freeipa.core_pending.group_ids || EXCLUDED.group_ids)),
      observed_at = EXCLUDED.observed_at, payload = EXCLUDED.payload, failure = NULL, attempted_at = NULL
    WHERE freeipa.core_pending.observed_at::timestamptz <= EXCLUDED.observed_at::timestamptz`;
};

const enqueueAccounts = async (
  tx: TransactionSQL,
  rows: { id: string; payload: SourceMembershipsInput }[],
  group: string,
  observedAt: string,
) => {
  await tx`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
    SELECT 'account', entry.id, ARRAY[${group}::text], ${observedAt}::text, entry.payload
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS entry(id text, payload jsonb)
    ON CONFLICT (kind, external_id) DO UPDATE SET revision = gen_random_uuid(),
      group_ids = ARRAY(SELECT DISTINCT unnest(freeipa.core_pending.group_ids || EXCLUDED.group_ids)),
      observed_at = EXCLUDED.observed_at, payload = EXCLUDED.payload, failure = NULL, attempted_at = NULL
    WHERE freeipa.core_pending.observed_at::timestamptz <= EXCLUDED.observed_at::timestamptz`;
};

export const keepHandleRelease = (handle: string, reservation: string, observedAt: string) =>
  sql.begin((tx) => enqueue(tx, "release_handle", handle, handle, observedAt, { kind: "group", handle, reservation }));

const relationTable = (change: Extract<GroupChange, { member: Relation }>) => {
  if (change.operation.startsWith("manager"))
    return change.member.kind === "user"
      ? { table: "freeipa.directory_manager_users", column: "account_external_id" }
      : { table: "freeipa.directory_manager_groups", column: "manager_external_id" };
  return change.member.kind === "user"
    ? { table: "freeipa.directory_member_users", column: "account_external_id" }
    : { table: "freeipa.directory_member_groups", column: "member_external_id" };
};

/**
 * RPCs happen before this transaction. The state row serializes commits with full-sync fact replacement only.
 * Another local commit since `before` races this one only when it changed the same group, a group this change relates,
 * or an account this change reaches: then their directory and local orders may differ, or an older clock marker may
 * be dropped for that account. Commits that share none of them commute. A full sync stored since `before` resets the
 * stamps, so it races every commit read before the last foreign commit it covers.
 */
export const commitChange = async (
  before: DirectoryFacts,
  change: GroupChange,
  group: DirectoryGroup,
  observedAt: string,
  scope: SnapshotScope,
  forceResync = false,
) =>
  sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('freeipa.linux_identities'))`;
    const [synced] = await tx<{ raced: boolean }[]>`SELECT synced_version > ${before.version}::bigint AS raced
      FROM freeipa.directory_state FOR UPDATE`;
    if (!synced) throw new Error("The directory state is missing; a full sync stores it first.");
    const current = await readFacts(tx);
    const related = "member" in change && change.member.kind === "group" ? [change.member.externalId] : [];
    const groups = [group.externalId, ...related];
    const affected = [...new Set([...affectedAccounts(before, change), ...affectedAccounts(current, change)])];
    const [overlap] = await tx<{ raced: boolean }[]>`SELECT
      EXISTS (SELECT 1 FROM freeipa.directory_groups WHERE external_id = ANY(${tx.array(groups, "text")}) AND changed_version > ${before.version}::bigint)
      OR EXISTS (SELECT 1 FROM freeipa.directory_accounts WHERE external_id = ANY(${tx.array(affected, "text")}) AND changed_version > ${before.version}::bigint)
      AS raced`;
    // The full sync or another commit may have removed a named entry while the directory was answering. Never recreate
    // its old edges.
    const known = (id: string) => current.groups.some((g) => g.externalId === id);
    const exists = (change.operation === "create" || known(group.externalId)) && related.every(known);
    const raced = synced.raced || overlap?.raced === true;
    if (exists && "member" in change) {
      const { table, column } = relationTable(change);
      // Both identifiers are code constants; values remain parameters.
      if (change.operation.endsWith("add"))
        await tx.unsafe(`INSERT INTO ${table} (group_external_id, ${column}) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [
          change.id,
          change.member.externalId,
        ]);
      else await tx.unsafe(`DELETE FROM ${table} WHERE group_external_id = $1 AND ${column} = $2`, [change.id, change.member.externalId]);
    } else if (change.operation === "delete") {
      await tx`DELETE FROM freeipa.directory_groups WHERE external_id = ${change.id}`;
    } else if (exists && !("member" in change)) {
      await tx`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
        VALUES (${group.externalId}, ${group.handle}, ${group.description}, ${group.gidNumber}, ${group.excluded})
        ON CONFLICT (external_id) DO UPDATE SET description = EXCLUDED.description, gid_number = EXCLUDED.gid_number`;
    }
    const [state] = await tx<{ version: string }[]>`UPDATE freeipa.directory_state SET version = version + 1,
      sync_due = sync_due OR ${raced || !exists || forceResync} RETURNING version::text`;
    if (!state) throw new Error("The directory state is missing; a full sync stores it first.");
    await tx`UPDATE freeipa.directory_groups SET changed_version = ${state.version}::bigint
      WHERE external_id = ANY(${tx.array(groups, "text")})`;
    await tx`UPDATE freeipa.directory_accounts SET changed_version = ${state.version}::bigint
      WHERE external_id = ANY(${tx.array(affected, "text")})`;
    const after = await readFacts(tx);
    const previousClass = accountClassifier(current, scope);
    const nextClass = accountClassifier(after, scope);
    const classificationChanged = affected.some((id) => {
      const previous = previousClass(id);
      const next = nextClass(id);
      return previous.inScope !== next.inScope || previous.profile !== next.profile || previous.admin !== next.admin;
    });
    if (classificationChanged) await tx`UPDATE freeipa.directory_state SET sync_due = true`;
    // Out-of-scope directory entries have no Cloud snapshot. A group write never creates or returns them.
    const inScope = new Set(after.accounts.map((account) => account.externalId));
    const memberships = membershipReader(after);
    const rows = affected
      .filter((id) => inScope.has(id))
      .map((id) => ({ id, payload: { observedAt, externalId: id, groups: memberships(id) } satisfies SourceMembershipsInput }));
    // One statement for every affected account. Rows are stored in-scope accounts, which every snapshot keeps within
    // ACCOUNT_SOURCE_LIMITS.accounts; `affected` itself stays within the directory relation budget.
    if (rows.length) await enqueueAccounts(tx, rows, group.externalId, observedAt);
    if (change.operation === "delete")
      await enqueue(tx, "remove_group", group.externalId, group.externalId, observedAt, { observedAt, externalId: group.externalId });
    else if (!("member" in change) && !group.excluded) {
      const sourceGroup: SourceGroup = {
        externalId: group.externalId,
        handle: group.handle,
        label: null,
        description: group.description,
        gidNumber: posixIdOf(group.gidNumber),
      };
      // Core carries only groups its contract accepts; the snapshot skips the others, so a change to them stays local.
      if (SourceGroupSchema.safeParse(sourceGroup).success)
        await enqueue(tx, "group", group.externalId, group.externalId, observedAt, { observedAt, group: sourceGroup });
    }
    // One rebuild in the same commit, so POSIX conversion and membership changes reach drives together.
    await tx`DELETE FROM freeipa.unix_memberships`;
    await tx`DELETE FROM freeipa.unix_groups`;
    await tx`INSERT INTO freeipa.unix_groups (external_id, gid_number)
      SELECT external_id, gid_number FROM freeipa.directory_groups WHERE NOT excluded AND gid_number IS NOT NULL`;
    await tx`WITH RECURSIVE membership AS (
      SELECT edge.account_external_id AS account, g.external_id AS grp FROM freeipa.directory_member_users edge
      JOIN freeipa.directory_groups g ON g.external_id = edge.group_external_id AND NOT g.excluded
      JOIN freeipa.directory_accounts a ON a.external_id = edge.account_external_id
      UNION
      SELECT m.account, parent.external_id FROM membership m
      JOIN freeipa.directory_member_groups edge ON edge.member_external_id = m.grp
      JOIN freeipa.directory_groups parent ON parent.external_id = edge.group_external_id AND NOT parent.excluded
    ) INSERT INTO freeipa.unix_memberships (account_external_id, group_external_id)
      SELECT m.account, m.grp FROM membership m JOIN freeipa.unix_groups g ON g.external_id = m.grp`;
    return { raced: raced || !exists, version: after.version, syncDue: after.syncDue || classificationChanged };
  });

/** A group's open changes: `@>` reaches the group index, which `= ANY(group_ids)` never does. */
export const pendingOfGroup = (db: SQL, id: string) => db<{ people: number; changes: number; failures: string[] }[]>`SELECT
    count(*) FILTER (WHERE kind = 'account')::int AS people, count(*)::int AS changes,
    COALESCE(array_agg(DISTINCT failure) FILTER (WHERE failure IS NOT NULL), '{}') AS failures
    FROM freeipa.core_pending WHERE group_ids @> ARRAY[${id}]::text[]`;

export const pendingForGroup = async (id: string) => {
  const [row] = await pendingOfGroup(sql, id);
  const pending = row ?? { people: 0, changes: 0, failures: [] };
  return { ...pending, message: pending.changes ? `Cloud is still applying this change (${pending.people} people).` : null };
};

/** Close group and drive gates before requesting replacement facts after an uncertain directory write. */
export const markSyncDue = () => sql`UPDATE freeipa.directory_state SET sync_due = true`;
