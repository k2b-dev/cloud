import type { SQL } from "bun";
import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { AdminScopeChangeError, listUsableAdmins } from "../accounts/admin-guard";
import { type AuditActor, audit } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";

export const readIpaAdminScope = async (tx: SQL) => {
  const config = await getFreeIpaConfig(tx);
  return { admins: await listUsableAdmins(tx), sync: config.groupsBaseSync, realm: config.groupsBaseIpaRealm };
};

/** A settings change must be checked against the next sync's scope, not the old stored profile. */
export const guardIpaAdminScopeSettings = async (tx: SQL, before: Awaited<ReturnType<typeof readIpaAdminScope>>): Promise<void> => {
  const config = await getFreeIpaConfig(tx);
  const removed = [
    ...before.sync.filter((name) => !config.groupsBaseSync.includes(name)),
    ...before.realm.filter((name) => !config.groupsBaseIpaRealm.includes(name)),
  ];
  const admins = before.admins.filter((account) => account.source === "freeipa").map((account) => account.id);
  const affected = await tx<AdminScopeChangeError["affectedAccounts"]>`SELECT u.id,u.uid,u.display_name AS "displayName"
    FROM auth.users u WHERE u.source='freeipa' AND u.id=ANY(${sql.array(admins, "uuid")}) AND (
      EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id AND eg.group_name<>'cloud:admin' AND eg.group_name=ANY(${removed}::text[]))
      OR NOT EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id AND eg.group_name<>'cloud:admin' AND eg.group_name=ANY(${config.groupsBaseSync}::text[]))
      OR NOT EXISTS (SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id AND eg.group_name<>'cloud:admin' AND eg.group_name=ANY(${config.groupsBaseIpaRealm}::text[]))) ORDER BY u.uid,u.id`;
  if (affected.length) throw new AdminScopeChangeError(affected);
};

/** Caller owns the short administrator transaction. Never call the directory here. */
export const guardIpaAdminGroupChange = async (
  tx: SQL,
  change: {
    groupId: string;
    userId?: string;
    childGroupId?: string;
    deleting?: boolean;
    actor?: AuditActor;
  },
): Promise<MutationResult<void>> => {
  const admins = (await listUsableAdmins(tx)).filter((user) => user.source === "freeipa").map((user) => user.id);
  if (!admins.length) return { ok: true, data: undefined };
  const config = await getFreeIpaConfig(tx);
  const affected = await tx<AdminScopeChangeError["affectedAccounts"]>`WITH RECURSIVE descendants(id) AS (
    SELECT ${change.deleting ? change.groupId : (change.childGroupId ?? null)}::uuid
    UNION SELECT gg.child_group_id FROM auth.group_groups_v2 gg JOIN descendants d ON d.id=gg.parent_group_id
      JOIN auth.groups g ON g.id=gg.child_group_id AND g.source='freeipa'
  ), affected(user_id) AS (
    SELECT ${change.userId ?? null}::uuid
    UNION SELECT ug.user_id FROM auth.user_groups_v2 ug JOIN descendants d ON d.id=ug.group_id
  ), ancestors(id) AS (
    SELECT ${change.groupId}::uuid
    UNION SELECT gg.parent_group_id FROM auth.group_groups_v2 gg JOIN ancestors a ON a.id=gg.child_group_id
      JOIN auth.groups g ON g.id=gg.parent_group_id AND g.source='freeipa'
  ) SELECT u.id,u.uid,u.display_name AS "displayName" FROM affected a JOIN auth.users u ON u.id=a.user_id
    WHERE a.user_id=ANY(${sql.array(admins, "uuid")}) AND EXISTS (
    SELECT 1 FROM ancestors p JOIN auth.groups g ON g.id=p.id WHERE
      g.name=ANY(${[...config.groupsBaseIpaRealm, ...config.groupsBaseSync]}::text[])) ORDER BY u.uid,u.id`;
  // Refuse the administrative removal itself, even with an alternative path: RPCs run without this lock.
  if (affected.length) throw new AdminScopeChangeError(affected);
  const [fresh] = await tx<{ known: boolean }[]>`WITH RECURSIVE mirrored(user_id,group_id) AS (
      SELECT ug.user_id,ug.group_id FROM auth.user_groups_v2 ug JOIN auth.groups g ON g.id=ug.group_id
        WHERE ug.user_id=ANY(${sql.array(admins, "uuid")}) AND g.source='freeipa'
      UNION SELECT m.user_id,gg.parent_group_id FROM mirrored m JOIN auth.group_groups_v2 gg ON gg.child_group_id=m.group_id
        JOIN auth.groups g ON g.id=gg.parent_group_id AND g.source='freeipa'
    ), latest AS (
      SELECT metadata->>'groupSnapshotAt' AS at FROM logging.entries WHERE source='auth:ipa:sync' AND message='Sync complete'
        ORDER BY created_at DESC LIMIT 1
    ) SELECT EXISTS (SELECT 1 FROM latest WHERE at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM auth.groups WHERE source='freeipa' AND (synced_at IS NULL OR synced_at<latest.at::timestamptz)))
      AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id=ANY(${sql.array(admins, "uuid")}) AND (
        NOT EXISTS (SELECT 1 FROM mirrored m JOIN auth.groups g ON g.id=m.group_id WHERE m.user_id=u.id AND g.name=ANY(${config.groupsBaseSync}::text[]))
        OR NOT EXISTS (SELECT 1 FROM mirrored m JOIN auth.groups g ON g.id=m.group_id WHERE m.user_id=u.id AND g.name=ANY(${config.groupsBaseIpaRealm}::text[])))) AS known`;
  const code = fresh?.known ? null : "ADMIN_SCOPE_UNCERTAIN";
  if (!code) return { ok: true, data: undefined };
  const error = "Refresh the complete directory group mirror before changing membership or deleting this group.";
  await audit.record(
    {
      action: change.deleting ? "accounts.group.remove" : "accounts.group.member.remove",
      outcome: "denied",
      actor: change.actor,
      target: { type: "group", id: change.groupId },
      error: { code, message: error },
    },
    tx,
  );
  return { ok: false, status: 409, code, error };
};
