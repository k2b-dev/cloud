import { createHash } from "node:crypto";
import type { SQL } from "bun";
import {
  type SourceAccount,
  type SourceConflict,
  SourceHandleSchema,
  type SourcePreview,
  type SourcePreviewAccount,
  type SourcePreviewChange,
  type SourcePreviewInput,
} from "../../contracts/account-source";
import { listUsableAdmins } from "../accounts/admin-guard";
import { matchRows, SourceWriteRefused } from "./apply";

type AccountRow = {
  id: string;
  uid: string;
  external_id: string | null;
  status: string;
  profile: "user" | "guest";
  is_admin: boolean;
  usable: boolean;
  expires: string | null;
  mail: string | null;
};
type GroupRow = { id: string; cn: string; external_id: string | null; grants: number; managers: number };
type Pair = { user_id: string; group_id: string };

const add = (map: Map<string, Set<string>>, key: string, value: string) => {
  const values = map.get(key);
  if (values) values.add(value);
  else map.set(key, new Set([value]));
};

/** Email sign-in compares addresses trimmed and in lower case. */
const address = (mail: string | null) => mail?.trim().toLowerCase() || null;

const byAccount = (pairs: Pair[]) => {
  const groups = new Map<string, Set<string>>();
  for (const pair of pairs) add(groups, pair.user_id, pair.group_id);
  return groups;
};

/** By code unit, not locale: the fingerprint of a list must not depend on the process. */
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byHandle = (a: { account: string | null; handle: string }, b: { account: string | null; handle: string }) =>
  compare(a.handle, b.handle) || compare(a.account ?? "", b.account ?? "");

/**
 * Compares a complete snapshot with what Core holds for the source, inside the caller's read-only transaction, in a
 * fixed number of statements. Accounts and groups match as `applySourceSnapshot` matches them: by external ID, else by
 * name while the row has none.
 */
export const previewSnapshot = async (tx: SQL, source: string, snapshot: SourcePreviewInput): Promise<SourcePreview> => {
  // One clock for both sides: the database's, as Core's sign-in checks use it.
  const [state] = await tx<{ may_set_admin: boolean; now: number }[]>`SELECT may_set_admin,
      (extract(epoch FROM now()) * 1000)::float8 AS now FROM auth.sources WHERE id = ${source}`;
  if (!state) throw new SourceWriteRefused("account_source_not_owner", "Core has no account source for this application.", 403);
  const accountRows = await tx<AccountRow[]>`SELECT id, uid, external_id, status, profile, is_admin,
      status = 'active' AND (account_expires IS NULL OR account_expires > now()) AS usable,
      to_char(account_expires AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires, mail
    FROM auth.users WHERE source = ${source} ORDER BY id`;
  const groupRows = await tx<GroupRow[]>`SELECT g.id, g.cn, g.external_id,
      (SELECT count(*)::int FROM auth.access a WHERE a.group_id = g.id) AS grants,
      (SELECT count(*)::int FROM auth.group_manager_users_v2 m WHERE m.group_id = g.id)
        + (SELECT count(*)::int FROM auth.group_manager_groups_v2 m WHERE m.group_id = g.id) AS managers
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
  // Core accounts sign in by email only while no FreeIPA account has the same address: those the source has now, or
  // would have.
  const emails = [...new Set(snapshot.accounts.flatMap((account) => address(account.email) ?? []))];
  const coreMail =
    source === "freeipa"
      ? await tx<{ id: string; uid: string; mail: string }[]>`SELECT c.id, c.uid, lower(trim(c.mail)) AS mail FROM auth.users c
          WHERE c.source = 'core' AND NULLIF(trim(c.mail), '') IS NOT NULL
            AND (lower(trim(c.mail)) = ANY(${tx.array(emails, "text")}) OR EXISTS (SELECT 1 FROM auth.users d
              WHERE d.source = ${source} AND lower(trim(d.mail)) = lower(trim(c.mail))))
          ORDER BY c.id`
      : [];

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
  const named = (row: AccountRow): SourcePreviewAccount => ({ account: row.id, handle: row.uid });
  const changes = (before: Map<string, Set<string>>): SourcePreviewChange[] =>
    compared
      .flatMap((row) => {
        const was = before.get(row.id) ?? new Set<string>();
        const will = after.get(row.id) ?? new Set<string>();
        const handles = (keys: string[]) => keys.map((key) => nameOf.get(key) ?? key).sort(compare);
        const added = handles([...will].filter((key) => !was.has(key)));
        const removed = handles([...was].filter((key) => !will.has(key)));
        return added.length || removed.length ? [{ ...named(row), added, removed }] : [];
      })
      .sort(byHandle);
  const codePolicy = code ? changes(code) : [];

  // An account can use administrator rights while it is an active, unexpired user; the source's claim decides the right
  // only while it may set administrators.
  const now = state.now;
  const usableAfter = (entry: SourceAccount, right: boolean) =>
    right && entry.profile === "user" && !entry.locked && (entry.expiresAt === null || Date.parse(entry.expiresAt) > now);
  const granted: { account: string | null; handle: string }[] = [];
  const revoked: SourcePreviewAccount[] = [];
  for (const row of compared) {
    const entry = entryOf.get(row.id);
    const was = row.is_admin && row.profile === "user" && row.usable;
    const will = entry !== undefined && usableAfter(entry, state.may_set_admin ? entry.admin : row.is_admin);
    if (will && !was) granted.push(named(row));
    if (was && !will) revoked.push(named(row));
  }
  const created = snapshot.accounts.filter((account) => !accountMatch.has(account.externalId));
  if (state.may_set_admin)
    for (const entry of created) if (usableAfter(entry, entry.admin)) granted.push({ account: null, handle: entry.handle });

  const matched = compared.flatMap((row) => {
    const entry = entryOf.get(row.id);
    return entry ? [{ row, entry }] : [];
  });
  // A row the snapshot leaves out keeps its address.
  const sourceMails = (after: boolean) =>
    new Set(
      after
        ? [
            ...accountRows.map((row) => {
              const entry = entryOf.get(row.id);
              return address(entry ? entry.email : row.mail);
            }),
            ...created.map((entry) => address(entry.email)),
          ]
        : accountRows.map((row) => address(row.mail)),
    );
  const [mailsBefore, mailsAfter] = [sourceMails(false), sourceMails(true)];
  const sameInstant = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));
  const matchedGroups = new Set(groupMatch.values());
  return {
    accounts: {
      compared: compared.length,
      created: created.map((account) => account.handle).sort(compare),
      removed: compared
        .filter((row) => !entryOf.has(row.id))
        .map(named)
        .sort(byHandle),
      profile: matched
        .filter(({ row, entry }) => row.profile !== entry.profile)
        .map(({ row, entry }) => ({ ...named(row), from: row.profile, to: entry.profile }))
        .sort(byHandle),
      status: matched
        .flatMap(({ row, entry }) => {
          const to = entry.locked ? "locked" : "active";
          return row.status === to ? [] : [{ ...named(row), from: row.status, to }];
        })
        .sort(byHandle),
      expiry: matched
        .filter(({ row, entry }) => !sameInstant(row.expires, entry.expiresAt))
        .map(({ row, entry }) => ({ ...named(row), from: row.expires, to: entry.expiresAt }))
        .sort(byHandle),
    },
    coreEmailSignIn: {
      ends: coreMail
        .filter((row) => !mailsBefore.has(row.mail) && mailsAfter.has(row.mail))
        .map((row) => ({ account: row.id, handle: row.uid })),
      returns: coreMail
        .filter((row) => mailsBefore.has(row.mail) && !mailsAfter.has(row.mail))
        .map((row) => ({ account: row.id, handle: row.uid })),
    },
    groups: {
      created: snapshot.groups
        .filter((group) => !groupMatch.has(group.externalId))
        .map((group) => group.handle)
        .sort(compare),
      deleted: groupRows
        .filter((row) => !matchedGroups.has(row))
        .map((row) => ({ handle: row.cn, grants: row.grants, portable: SourceHandleSchema.safeParse(row.cn).success }))
        .sort((a, b) => compare(a.handle, b.handle)),
      managed: groupRows
        .filter((row) => row.managers > 0)
        .map((row) => ({ handle: nameOf.get(row.id) ?? row.cn, managers: row.managers }))
        .sort((a, b) => compare(a.handle, b.handle)),
    },
    access: changes(access),
    codePolicy,
    codePolicyFingerprint: createHash("sha256").update(JSON.stringify(codePolicy)).digest("hex"),
    admins: { granted: granted.sort(byHandle), revoked: revoked.sort(byHandle), usableCoreAdmins },
    conflicts,
  };
};
