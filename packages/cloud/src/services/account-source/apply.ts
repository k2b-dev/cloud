import type { SQL, TransactionSQL } from "bun";
import type {
  AccountSourceErrorCode,
  SourceAccount,
  SourceConflict,
  SourceGroup,
  SourceMembership,
  SourceSyncResult,
} from "../../contracts/account-source";
import { coreUserEventPublisher } from "../../events/core-user-created";
import type { SourceAdminReport } from "../accounts/source-admins";
import { accountObservationSql } from "../ipa/account-observation";
import { assessIpaDestructionGuard, formatIpaDestructionGuardFailure, type IpaDestructionGuardLimits } from "../ipa/sync-planning";
import type { PgError } from "../postgres";
import { session } from "../session";

/** A refused write rolls back its whole transaction and reaches the source as a fixed code. */
export class SourceWriteRefused extends Error {
  constructor(
    readonly code: AccountSourceErrorCode,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 500,
  ) {
    super(message);
  }
}

type AccountRow = { id: string; uid: string; external_id: string | null; status: string; profile: string };
type GroupRow = { id: string; cn: string; external_id: string | null; stale: boolean };

/**
 * Serializes the group writes of one source, so that a group without a row (absent, or removed and kept as a tombstone)
 * has a point of order: a snapshot that creates groups or deletes them, and a single removal. Taken after the accounts
 * and before the group rows.
 */
export const lockSourceGroups = (tx: TransactionSQL, source: string) =>
  tx`SELECT pg_advisory_xact_lock(hashtextextended(${`core.auth.source_groups:${source}`}, 0))`;

export type SourceSnapshot = {
  source: string;
  observedAt: string;
  /** Complete snapshot: omitted accounts become removed, omitted groups are deleted. */
  final: boolean;
  accounts: SourceAccount[];
  groups: SourceGroup[];
  /** Replaces the memberships of the written accounts in source groups; null leaves memberships alone. */
  memberships: SourceMembership[] | null;
  /** Required when final: the destruction limits of this source. */
  limits?: IpaDestructionGuardLimits;
  /** Not final: the one account the snapshot may match and write, which the caller already locked. */
  onlyAccount?: string;
  /**
   * More accounts of the source to lock with the written ones, in the same ID order, when a later step of the same
   * transaction changes them. Not for a final snapshot, which locks every account of the source.
   */
  lockAlso?: string[];
};

export const uniqueConflict = (error: unknown): SourceConflict["code"] | null => {
  if (!error || typeof error !== "object") return null;
  const e = error as PgError;
  if (e.errno !== "23505" && e.code !== "23505") return null;
  const constraint = e.constraint ?? e.constraint_name ?? "";
  if (constraint === "idx_users_provider_mail") return "email_taken";
  if (constraint === "users_source_external_id" || constraint === "uq_user_ipa_data_ipa_entry_id") return "external_id_taken";
  return "handle_taken";
};

/** A unique violation inside the savepoint becomes a conflict; the rest of the snapshot continues. */
const attempt = async <T>(tx: TransactionSQL, write: (savepoint: SQL) => Promise<T>): Promise<T | { conflict: SourceConflict["code"] }> => {
  try {
    return await tx.savepoint(write);
  } catch (error) {
    const conflict = uniqueConflict(error);
    if (!conflict) throw error;
    return { conflict };
  }
};
const isConflict = (value: unknown): value is { conflict: SourceConflict["code"] } =>
  typeof value === "object" && value !== null && "conflict" in value;

/** Older releases read the FreeIPA mirror for locks and entry IDs until the compatibility contract ends. */
const mirrorFreeIpaAccount = async (tx: SQL, userId: string): Promise<void> => {
  await tx`INSERT INTO auth.user_ipa_data(user_id, ipa_entry_id, locked_at)
    SELECT id, external_id, CASE WHEN status <> 'active' THEN status_observed_at END FROM auth.users WHERE id = ${userId}::uuid
    ON CONFLICT (user_id) DO UPDATE SET ipa_entry_id = EXCLUDED.ipa_entry_id, locked_at = EXCLUDED.locked_at`;
};

/** By external ID, else by handle while the row has none; one row matches at most one entry. */
export const matchRows = <Row extends { external_id: string | null }>(
  rows: Row[],
  entries: { externalId: string; handle: string }[],
  handle: (row: Row) => string,
): Map<string, Row> => {
  const byExternal = new Map(rows.flatMap((row) => (row.external_id ? [[row.external_id, row] as const] : [])));
  const unbound = new Map(rows.flatMap((row) => (row.external_id ? [] : [[handle(row), row] as const])));
  const matches = new Map<string, Row>();
  const taken = new Set<Row>();
  for (const entry of entries) {
    const row = byExternal.get(entry.externalId) ?? unbound.get(entry.handle);
    if (!row || taken.has(row)) continue;
    taken.add(row);
    matches.set(entry.externalId, row);
  }
  return matches;
};

/** Writes the account's fields unless a newer observation already did; status and lock follow their own order. */
const writeAccount = async (
  tx: SQL,
  snapshot: SourceSnapshot,
  account: SourceAccount,
  row: AccountRow | undefined,
  mailFree: boolean,
): Promise<{ id: string; applied: boolean; created: boolean }> => {
  const { source, observedAt } = snapshot;
  const mail = mailFree ? account.email : null;
  let id: string;
  let applied = true;
  let created = false;
  if (row) {
    id = row.id;
    // The username only when it changes: naming it in an UPDATE takes the key lock, which waits for foreign key checks.
    await tx`UPDATE auth.users SET uid = ${account.handle}
      WHERE id = ${id}::uuid AND source = ${source} AND source_observed_at <= ${observedAt}::timestamptz AND uid <> ${account.handle}`;
    const [updated] = await tx`UPDATE auth.users SET profile = ${account.profile}, emergency_admin = false,
        given_name = ${account.givenName}, sn = ${account.familyName}, display_name = ${account.displayName},
        mail = CASE WHEN ${mailFree} THEN ${account.email} ELSE mail END,
        account_expires = CASE WHEN account_expires_observed_at < ${observedAt}::timestamptz
          THEN ${account.expiresAt}::timestamptz ELSE account_expires END,
        account_expires_observed_at = GREATEST(account_expires_observed_at, ${observedAt}::timestamptz),
        external_id = ${account.externalId}, source_observed_at = ${observedAt}::timestamptz,
        memberships_observed_at = COALESCE(memberships_observed_at, source_observed_at)
      WHERE id = ${id}::uuid AND source = ${source} AND source_observed_at <= ${observedAt}::timestamptz RETURNING id`;
    applied = !!updated;
  } else {
    const [inserted] = await tx<{ id: string; provider: string }[]>`INSERT INTO auth.users
        (uid, source, profile, given_name, sn, display_name, mail, account_expires, account_expires_observed_at, external_id, source_observed_at)
      VALUES (${account.handle}, ${source}, ${account.profile}, ${account.givenName}, ${account.familyName}, ${account.displayName},
        ${mail}, ${account.expiresAt}::timestamptz, ${observedAt}::timestamptz, ${account.externalId}, ${observedAt}::timestamptz)
      RETURNING id, provider`;
    id = inserted!.id;
    created = true;
    await tx`DELETE FROM auth.handle_reservations
      WHERE kind = 'account' AND handle = ${account.handle} AND source = ${source} AND account_id IS NULL`;
    const provider = inserted!.provider;
    if (provider === "ipa" || provider === "local")
      await coreUserEventPublisher().publish(tx, "user.created", { subject: id, data: { userId: id, provider } });
  }
  // A newer snapshot brings a removed account back; a lock always applies and signs the account out.
  await tx`UPDATE auth.users SET status = ${account.locked ? "locked" : "active"}, status_observed_at = ${observedAt}::timestamptz
    WHERE id = ${id}::uuid AND status = 'removed' AND status_observed_at < ${observedAt}::timestamptz`;
  const [state] = await tx<
    { newly_locked: boolean }[]
  >`WITH ${accountObservationSql({ userId: id, locked: account.locked, observedAt, source })}
    SELECT previous_status = 'active' AND status = 'locked' AS newly_locked FROM account_state`;
  if (state?.newly_locked) await session.revokeAllForUserInTransaction(tx, id);
  if (source === "freeipa") await mirrorFreeIpaAccount(tx, id);
  return { id, applied, created };
};

export type MembershipPair = { userId: string; groupId: string; name: string };

/** Replaces source memberships by their difference; account and group rows are already locked by the caller. */
export const applyMembershipDiff = async (
  tx: TransactionSQL,
  source: string,
  accountIds: string[],
  rows: MembershipPair[],
): Promise<number> => {
  // Only the difference is written: unchanged memberships keep their rows, so access triggers fire for real changes.
  const scope = tx.array(accountIds, "uuid");
  const users = tx.array(
    rows.map((row) => row.userId),
    "uuid",
  );
  const groups = tx.array(
    rows.map((row) => row.groupId),
    "uuid",
  );
  await tx`DELETE FROM auth.user_groups_v2 ug USING auth.groups g
      WHERE g.id = ug.group_id AND g.source = ${source} AND ug.user_id = ANY(${scope})
        AND NOT EXISTS (SELECT 1 FROM unnest(${users}::uuid[], ${groups}::uuid[]) AS n(user_id, group_id)
          WHERE n.user_id = ug.user_id AND n.group_id = ug.group_id)`;
  if (rows.length)
    await tx`INSERT INTO auth.user_groups_v2 (user_id, group_id)
        SELECT n.user_id, n.group_id FROM unnest(${users}::uuid[], ${groups}::uuid[]) AS n(user_id, group_id)
        WHERE NOT EXISTS (SELECT 1 FROM auth.user_groups_v2 ug WHERE ug.user_id = n.user_id AND ug.group_id = n.group_id)
        ON CONFLICT DO NOTHING`;
  if (source === "freeipa") {
    // Older readers resolve FreeIPA groups by name; the administrator compatibility row has its own trigger.
    const names = tx.array(
      rows.map((row) => row.name),
      "text",
    );
    await tx`DELETE FROM auth.ipa_user_effective_groups e WHERE e.user_id = ANY(${scope}) AND e.group_name <> 'cloud:admin'
        AND NOT EXISTS (SELECT 1 FROM unnest(${users}::uuid[], ${names}::text[]) AS n(user_id, group_name)
          WHERE n.user_id = e.user_id AND n.group_name = e.group_name)`;
    if (rows.length)
      await tx`INSERT INTO auth.ipa_user_effective_groups (user_id, group_name)
          SELECT n.user_id, n.group_name FROM unnest(${users}::uuid[], ${names}::text[]) AS n(user_id, group_name)
          WHERE NOT EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups e
            WHERE e.user_id = n.user_id AND e.group_name = n.group_name)
          ON CONFLICT DO NOTHING`;
  }
  return rows.length;
};

/**
 * Applies one snapshot of a source inside the caller's transaction. The caller holds the source row lock.
 * Only rows of `snapshot.source` change. Email never selects an account; an account is found by its external ID,
 * or by its username while it has no external ID yet.
 */
export const applySourceSnapshot = async (
  tx: TransactionSQL,
  snapshot: SourceSnapshot,
): Promise<{ result: Omit<SourceSyncResult, "protectedAdmins">; adminReports: SourceAdminReport[] }> => {
  const { source, observedAt, final } = snapshot;
  const conflicts: SourceConflict[] = [];
  const result = {
    accounts: { created: 0, updated: 0, removed: 0, skipped: 0 },
    groups: { created: 0, updated: 0, deleted: 0 },
    memberships: 0,
    conflicts,
  };
  const externalIds = snapshot.accounts.map((account) => account.externalId);
  const handles = snapshot.accounts.map((account) => account.handle);
  // FOR NO KEY UPDATE, as everywhere an account is locked before rows that reference it (`lockAccounts`): a transaction
  // that holds such a row, a device for example, still completes its foreign key check on the account.
  const accountRows = final
    ? await tx<AccountRow[]>`SELECT id, uid, external_id, status, profile FROM auth.users
        WHERE source = ${source} ORDER BY id FOR NO KEY UPDATE`
    : await tx<AccountRow[]>`SELECT id, uid, external_id, status, profile FROM auth.users
        WHERE source = ${source} AND ((
            (external_id = ANY(${tx.array(externalIds, "text")}) OR (external_id IS NULL AND uid = ANY(${tx.array(handles, "text")})))
            AND (${snapshot.onlyAccount ?? null}::uuid IS NULL OR id = ${snapshot.onlyAccount ?? null}::uuid)
          ) OR id = ANY(${tx.array(snapshot.lockAlso ?? [], "uuid")}))
        ORDER BY id FOR NO KEY UPDATE`;
  const accountMatch = matchRows(accountRows, snapshot.accounts, (row) => row.uid);
  if (snapshot.groups.length || final) await lockSourceGroups(tx, source);
  const groupRows = await tx<GroupRow[]>`SELECT id, cn, external_id, source_observed_at < ${observedAt}::timestamptz AS stale
    FROM auth.groups WHERE source = ${source} ORDER BY id FOR UPDATE`;
  const groupMatch = matchRows(groupRows, snapshot.groups, (row) => row.cn);

  const matchedAccounts = new Set(accountMatch.values());
  const missing = final ? accountRows.filter((row) => row.status !== "removed" && !matchedAccounts.has(row)) : [];
  const matchedGroups = new Set(groupMatch.values());
  // A group a single write created or changed after this snapshot's observation stays.
  const deletedGroups = final ? groupRows.filter((row) => row.stale && !matchedGroups.has(row)) : [];
  if (final) {
    if (!snapshot.limits) throw new Error("A final snapshot needs destruction limits");
    const demoted = snapshot.accounts.flatMap((account) => {
      const row = accountMatch.get(account.externalId);
      return row && row.profile === "user" && account.profile === "guest" ? [row.id] : [];
    });
    const guard = assessIpaDestructionGuard({
      affectedUserIds: [...missing.map((row) => row.id), ...demoted],
      localUsers: accountRows.filter((row) => row.status !== "removed").length,
      deletedGroupNames: deletedGroups.map((row) => row.cn),
      localGroups: groupRows.length,
      limits: snapshot.limits,
    });
    if (guard.violations.length) throw new SourceWriteRefused("destruction_limit", formatIpaDestructionGuardFailure(guard), 409);
  }

  // Account fields and memberships each follow their own observation clock.
  const accountIds = new Map<string, string>();
  const posixWrites: {
    user_id: string;
    uid_number: number | null;
    primary_gid_number: number | null;
    home_directory: string | null;
    login_shell: string | null;
  }[] = [];
  const membershipScope = new Set<string>();
  const adminReports: SourceAdminReport[] = [];
  for (const account of [...snapshot.accounts].sort((a, b) => a.externalId.localeCompare(b.externalId))) {
    const row = accountMatch.get(account.externalId);
    const mailFree =
      account.email === null ||
      (
        await tx`SELECT 1 FROM auth.users WHERE source = ${source} AND mail = ${account.email}
          AND id IS DISTINCT FROM ${row?.id ?? null}::uuid LIMIT 1`
      ).length === 0;
    if (!mailFree) conflicts.push({ kind: "account", externalId: account.externalId, code: "email_taken" });
    const written = await attempt(tx, (savepoint) => writeAccount(savepoint, snapshot, account, row, mailFree));
    if (isConflict(written)) {
      conflicts.push({ kind: "account", externalId: account.externalId, code: written.conflict });
      // A conflicting rename keeps the account; its lock must still reach it.
      if (row && account.locked) {
        const [state] = await tx<
          { newly_locked: boolean }[]
        >`WITH ${accountObservationSql({ userId: row.id, locked: true, observedAt, source })}
          SELECT previous_status = 'active' AND status = 'locked' AS newly_locked FROM account_state`;
        if (state?.newly_locked) await session.revokeAllForUserInTransaction(tx, row.id);
        if (source === "freeipa") await mirrorFreeIpaAccount(tx, row.id);
      }
      continue;
    }
    accountIds.set(account.externalId, written.id);
    adminReports.push({ id: written.id, admin: account.admin, observedAt });
    if (!written.applied) {
      result.accounts.skipped += 1;
      continue;
    }
    if (written.created) result.accounts.created += 1;
    else result.accounts.updated += 1;
    if (account.posix)
      posixWrites.push({
        user_id: written.id,
        uid_number: account.posix.uidNumber,
        primary_gid_number: account.posix.primaryGidNumber,
        home_directory: account.posix.homeDirectory,
        login_shell: account.posix.loginShell,
      });
  }
  // The Unix identities of the accounts this snapshot wrote, in one statement, as Core's own FreeIPA sync mirrors them:
  // missing values too, never over an identity Core manages itself, and an unchanged one is not written again.
  if (posixWrites.length)
    await tx`INSERT INTO auth.user_posix (user_id, managed_by, uid_number, primary_gid_number, home_directory, login_shell)
      SELECT u.id, u.provider, p.uid_number, p.primary_gid_number, p.home_directory, p.login_shell
      FROM jsonb_to_recordset(${JSON.stringify(posixWrites)}::text::jsonb) AS p(
        user_id uuid, uid_number integer, primary_gid_number integer, home_directory text, login_shell text)
      JOIN auth.users u ON u.id = p.user_id
      ON CONFLICT (user_id) DO UPDATE SET uid_number = EXCLUDED.uid_number, primary_gid_number = EXCLUDED.primary_gid_number,
        home_directory = EXCLUDED.home_directory, login_shell = EXCLUDED.login_shell
      WHERE auth.user_posix.managed_by = EXCLUDED.managed_by
        AND (auth.user_posix.uid_number, auth.user_posix.primary_gid_number, auth.user_posix.home_directory,
          auth.user_posix.login_shell) IS DISTINCT FROM
          (EXCLUDED.uid_number, EXCLUDED.primary_gid_number, EXCLUDED.home_directory, EXCLUDED.login_shell)`;

  if (snapshot.memberships !== null) {
    const members = await tx<{ id: string }[]>`UPDATE auth.users SET memberships_observed_at = ${observedAt}::timestamptz
      WHERE id = ANY(${tx.array([...accountIds.values()], "uuid")})
        AND COALESCE(memberships_observed_at, source_observed_at) <= ${observedAt}::timestamptz RETURNING id`;
    for (const { id } of members) membershipScope.add(id);
  }

  // Omitted accounts lose sign-in at once; the source decides afterwards whether they leave or return.
  if (missing.length) {
    const removed = await tx<{ id: string }[]>`UPDATE auth.users SET status = 'removed',
        status_observed_at = GREATEST(status_observed_at, ${observedAt}::timestamptz)
      WHERE id = ANY(${tx.array(
        missing.map((row) => row.id),
        "uuid",
      )}) AND source = ${source} AND status <> 'removed' AND source_observed_at < ${observedAt}::timestamptz
      RETURNING id`;
    for (const { id } of removed) {
      await session.revokeAllForUserInTransaction(tx, id);
      if (source === "freeipa") await mirrorFreeIpaAccount(tx, id);
      membershipScope.add(id);
    }
    result.accounts.removed = removed.length;
  }

  // Groups: the external ID recognizes a renamed group, so its grants stay. A group written from a later observation
  // keeps its fields. A group removed at this observation or later, or left out of a final snapshot observed then or
  // later, is not created again.
  for (const group of snapshot.groups) {
    const row = groupMatch.get(group.externalId);
    const written = await attempt(tx, async (savepoint) => {
      if (row) {
        const [updated] = await savepoint`UPDATE auth.groups SET cn = ${group.handle}, name = ${group.handle}, label = ${group.label},
            description = ${group.description}, external_id = ${group.externalId}, synced_at = now(),
            gid_number = CASE WHEN ${group.gidNumber !== undefined} THEN ${group.gidNumber ?? null}::integer ELSE gid_number END,
            source_observed_at = ${observedAt}::timestamptz
          WHERE id = ${row.id}::uuid AND source_observed_at <= ${observedAt}::timestamptz RETURNING id`;
        if (updated && source === "freeipa" && row.cn !== group.handle)
          // Older readers resolve FreeIPA groups by name.
          await savepoint`UPDATE auth.ipa_user_effective_groups SET group_name = ${group.handle} WHERE group_name = ${row.cn}
            AND user_id IN (SELECT id FROM auth.users WHERE source = ${source})`;
        return updated ? ("updated" as const) : null;
      }
      const [inserted] = await savepoint`INSERT INTO auth.groups (cn, name, source, external_id, label, description, gid_number,
          synced_at, source_observed_at)
        SELECT ${group.handle}, ${group.handle}, ${source}, ${group.externalId}, ${group.label}, ${group.description},
          ${group.gidNumber ?? null}::integer, now(), ${observedAt}::timestamptz
        WHERE NOT EXISTS (SELECT 1 FROM auth.source_group_tombstones WHERE source = ${source}
            AND external_id = ${group.externalId} AND observed_at >= ${observedAt}::timestamptz)
          AND ${observedAt}::timestamptz > (SELECT final_observed_at FROM auth.sources WHERE id = ${source})
        RETURNING id`;
      if (!inserted) return null;
      await savepoint`DELETE FROM auth.handle_reservations WHERE kind = 'group' AND handle = ${group.handle}
        AND source = ${source}`;
      return "created" as const;
    });
    if (isConflict(written)) {
      conflicts.push({ kind: "group", externalId: group.externalId, code: written.conflict });
      continue;
    }
    if (written) result.groups[written] += 1;
  }
  if (deletedGroups.length) {
    const deleted = await tx`DELETE FROM auth.groups WHERE source = ${source} AND id = ANY(${tx.array(
      deletedGroups.map((row) => row.id),
      "uuid",
    )}) AND source_observed_at < ${observedAt}::timestamptz RETURNING id`;
    result.groups.deleted = deleted.length;
  }
  // A final snapshot settles every removal observed before it: creating a group needs a later observation anyway.
  if (final) await tx`DELETE FROM auth.source_group_tombstones WHERE source = ${source} AND observed_at < ${observedAt}::timestamptz`;
  if (snapshot.groups.length || final) {
    // Source groups are flat: nesting and managers live in the source.
    await tx`DELETE FROM auth.group_groups_v2 WHERE parent_group_id IN (SELECT id FROM auth.groups WHERE source = ${source})
      OR child_group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
    await tx`DELETE FROM auth.group_manager_users_v2 WHERE group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
    await tx`DELETE FROM auth.group_manager_groups_v2 WHERE group_id IN (SELECT id FROM auth.groups WHERE source = ${source})
      OR manager_group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
  }

  if (snapshot.memberships !== null && membershipScope.size) {
    const sourceGroups = await tx<{ id: string; name: string; external_id: string }[]>`SELECT id, name, external_id
      FROM auth.groups WHERE source = ${source} AND external_id IS NOT NULL`;
    const groupByExternal = new Map(sourceGroups.map((row) => [row.external_id, row]));
    const pairs = new Map<string, { userId: string; groupId: string; name: string }>();
    for (const membership of snapshot.memberships) {
      const userId = accountIds.get(membership.account);
      const group = groupByExternal.get(membership.group);
      if (!userId) {
        conflicts.push({ kind: "membership", externalId: membership.account, code: "unknown_account" });
        continue;
      }
      if (!group) {
        conflicts.push({ kind: "membership", externalId: membership.group, code: "unknown_group" });
        continue;
      }
      if (!membershipScope.has(userId)) continue;
      pairs.set(`${userId}:${group.id}`, { userId, groupId: group.id, name: group.name });
    }
    result.memberships = await applyMembershipDiff(tx, source, [...membershipScope], [...pairs.values()]);
  }
  return { result, adminReports };
};
