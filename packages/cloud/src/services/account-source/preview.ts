import { createHash } from "node:crypto";
import type { SQL } from "bun";
import {
  type SourceConflict,
  SourceHandleSchema,
  type SourcePreview,
  type SourcePreviewAccount,
  type SourcePreviewChange,
  type SourcePreviewInput,
} from "../../contracts/account-source";
import { listUsableAdmins } from "../accounts/admin-guard";
import { matchRows, SourceWriteRefused } from "./apply";

type AccountRow = { id: string; uid: string; external_id: string | null; status: string; profile: string; is_admin: boolean };
type GroupRow = { id: string; cn: string; external_id: string | null; grants: number };
type Pair = { user_id: string; group_id: string };

const add = (map: Map<string, Set<string>>, key: string, value: string) => {
  const values = map.get(key);
  if (values) values.add(value);
  else map.set(key, new Set([value]));
};

const byAccount = (pairs: Pair[]) => {
  const groups = new Map<string, Set<string>>();
  for (const pair of pairs) add(groups, pair.user_id, pair.group_id);
  return groups;
};

const byHandle = (a: SourcePreviewAccount, b: SourcePreviewAccount) =>
  a.handle.localeCompare(b.handle) || a.account.localeCompare(b.account);

/**
 * Compares a complete snapshot with what Core holds for the source, inside the caller's read-only transaction, in a
 * fixed number of statements. Accounts and groups match as `applySourceSnapshot` matches them: by external ID, else by
 * name while the row has none.
 */
export const previewSnapshot = async (tx: SQL, source: string, snapshot: SourcePreviewInput): Promise<SourcePreview> => {
  const [state] = await tx<{ may_set_admin: boolean }[]>`SELECT may_set_admin FROM auth.sources WHERE id = ${source}`;
  if (!state) throw new SourceWriteRefused("account_source_not_owner", "Core has no account source for this application.", 403);
  const accountRows = await tx<AccountRow[]>`SELECT id, uid, external_id, status, profile, is_admin FROM auth.users
    WHERE source = ${source} ORDER BY id`;
  const groupRows = await tx<GroupRow[]>`SELECT g.id, g.cn, g.external_id,
      (SELECT count(*)::int FROM auth.access a WHERE a.group_id = g.id) AS grants
    FROM auth.groups g WHERE g.source = ${source} ORDER BY g.id`;
  // As access checks resolve groups: an account's groups and every group above them through Core's nesting.
  const access = byAccount(
    await tx<Pair[]>`WITH RECURSIVE reach(user_id, group_id) AS (
        SELECT ug.user_id, ug.group_id FROM auth.user_groups_v2 ug JOIN auth.users u ON u.id = ug.user_id WHERE u.source = ${source}
        UNION SELECT r.user_id, e.parent_group_id FROM reach r JOIN auth.group_groups_v2 e ON e.child_group_id = r.group_id
      ) SELECT r.user_id, r.group_id FROM reach r JOIN auth.groups g ON g.id = r.group_id WHERE g.source = ${source}`,
  );
  // As Core's code policy resolves FreeIPA groups: an account's groups and the stored effective groups by name, without
  // following FreeIPA nesting. A test in packages/core binds this to the code policy's own query.
  const code =
    source === "freeipa"
      ? byAccount(
          await tx<Pair[]>`SELECT ug.user_id, ug.group_id FROM auth.user_groups_v2 ug
              JOIN auth.users u ON u.id = ug.user_id JOIN auth.groups g ON g.id = ug.group_id
              WHERE u.source = ${source} AND g.source = ${source}
            UNION SELECT e.user_id, g.id FROM auth.ipa_user_effective_groups e
              JOIN auth.users u ON u.id = e.user_id AND u.provider = 'ipa'
              JOIN auth.groups g ON g.provider = 'ipa' AND g.name = e.group_name
              WHERE u.source = ${source} AND g.source = ${source}`,
        )
      : null;
  const usableCoreAdmins = (await listUsableAdmins(tx)).filter((admin) => admin.source === "core").length;

  const accountMatch = matchRows(accountRows, snapshot.accounts, (row) => row.uid);
  const groupMatch = matchRows(groupRows, snapshot.groups, (row) => row.cn);
  const entryOf = new Map(
    snapshot.accounts.flatMap((account) => {
      const row = accountMatch.get(account.externalId);
      return row ? [[row.id, account] as const] : [];
    }),
  );
  // A group by Core's ID, or by the external ID of a group the snapshot creates; named as it would be afterwards.
  const groupKey = new Map(
    snapshot.groups.map((group) => [group.externalId, groupMatch.get(group.externalId)?.id ?? `new:${group.externalId}`]),
  );
  const nameOf = new Map(groupRows.map((row) => [row.id, row.cn]));
  for (const group of snapshot.groups) nameOf.set(groupKey.get(group.externalId) ?? "", group.handle);

  const conflicts: SourceConflict[] = [];
  const snapshotAccounts = new Set(snapshot.accounts.map((account) => account.externalId));
  const after = new Map<string, Set<string>>();
  for (const membership of snapshot.memberships) {
    const group = groupKey.get(membership.group);
    if (!snapshotAccounts.has(membership.account))
      conflicts.push({ kind: "membership", externalId: membership.account, code: "unknown_account" });
    else if (!group) conflicts.push({ kind: "membership", externalId: membership.group, code: "unknown_group" });
    else {
      const row = accountMatch.get(membership.account);
      // A new account has no groups yet: it gains nothing it had not.
      if (row) add(after, row.id, group);
    }
  }

  const compared = accountRows.filter((row) => entryOf.has(row.id) || row.status !== "removed");
  const changes = (before: Map<string, Set<string>>): SourcePreviewChange[] =>
    compared
      .flatMap((row) => {
        const was = before.get(row.id) ?? new Set<string>();
        const will = after.get(row.id) ?? new Set<string>();
        const named = (keys: string[]) => keys.map((key) => nameOf.get(key) ?? key).sort();
        const added = named([...will].filter((key) => !was.has(key)));
        const removed = named([...was].filter((key) => !will.has(key)));
        return added.length || removed.length ? [{ account: row.id, handle: row.uid, added, removed }] : [];
      })
      .sort(byHandle);
  const codePolicy = code ? changes(code) : [];

  const granted: SourcePreviewAccount[] = [];
  const revoked: SourcePreviewAccount[] = [];
  for (const row of compared) {
    const entry = entryOf.get(row.id);
    const was = row.is_admin && row.profile === "user";
    // The source's claim decides only while it may set administrators; a removed account is no usable one.
    const will = entry !== undefined && entry.profile === "user" && (state.may_set_admin ? entry.admin : row.is_admin);
    if (will && !was) granted.push({ account: row.id, handle: row.uid });
    if (was && !will) revoked.push({ account: row.id, handle: row.uid });
  }

  const matchedGroups = new Set(groupMatch.values());
  return {
    accounts: {
      compared: compared.length,
      created: snapshot.accounts
        .filter((account) => !accountMatch.has(account.externalId))
        .map((account) => account.handle)
        .sort(),
      removed: compared
        .filter((row) => !entryOf.has(row.id))
        .map((row) => ({ account: row.id, handle: row.uid }))
        .sort(byHandle),
    },
    groups: {
      created: snapshot.groups
        .filter((group) => !groupMatch.has(group.externalId))
        .map((group) => group.handle)
        .sort(),
      deleted: groupRows
        .filter((row) => !matchedGroups.has(row))
        .map((row) => ({ handle: row.cn, grants: row.grants, portable: SourceHandleSchema.safeParse(row.cn).success }))
        .sort((a, b) => a.handle.localeCompare(b.handle)),
    },
    access: changes(access),
    codePolicy,
    codePolicyFingerprint: createHash("sha256").update(JSON.stringify(codePolicy)).digest("hex"),
    admins: { granted: granted.sort(byHandle), revoked: revoked.sort(byHandle), usableCoreAdmins },
    conflicts,
  };
};
