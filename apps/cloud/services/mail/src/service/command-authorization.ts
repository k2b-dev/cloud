import { sql } from "@k2b/cloud";
import { type AccessSubject, credentialScopeCeiling, hasPermission } from "@k2b/cloud/server";
import { serviceAccounts, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { draftVisibleTo, type MailboxAccess, mailboxAccessPrincipalCondition, messageVisibleTo } from "./access";

type SqlClient = typeof sql;

export type StoredCommandAuthorization = {
  id: string;
  kind: string;
  target: Record<string, unknown> | string;
  mailbox_id: string;
  actor_kind: "user" | "service_account" | "workflow" | "system";
  actor_id: string | null;
  initiator_actor_kind: "user" | "service_account" | null;
  initiator_actor_id: string | null;
  access_subject_kind: "user" | "service_account" | "system";
  access_subject_id: string | null;
  credential_scopes: string[] | null;
  credential_id: string | null;
  credential_expires_at: Date | string | null;
};

/** Only these command kinds have a conversation target; all others remain mailbox-wide. */
export const conversationCommandKinds: ReadonlySet<string> = new Set([
  "set_flags",
  "change_message_state",
  "move",
  "copy",
  "delete",
  "send",
]);

/**
 * Whether a command's target is visible with `access`. A send also needs its draft visible like
 * `requireDraftAccess()` and, once queued as command `commandId`, the outgoing message it placed in a
 * conversation, as cancelling requires; requests and the worker share this check.
 */
export const commandTargetVisibleTo = (
  access: MailboxAccess,
  kind: Bun.SQL.Query<unknown>,
  target: Bun.SQL.Query<unknown>,
  mailboxId: string,
  commandId: Bun.SQL.Query<unknown> = sql`NULL::uuid`,
) =>
  access.scope === "mailbox"
    ? sql`true`
    : sql`(
  (${kind} IN ('set_flags', 'change_message_state', 'move', 'copy', 'delete') AND EXISTS (
    SELECT 1 FROM mail.remote_message_refs command_ref
    JOIN mail.folders command_folder ON command_folder.id = command_ref.folder_id
    JOIN mail.remote_resources command_resource ON command_resource.id = command_folder.remote_resource_id
    WHERE command_ref.id::text = (${target})->>'remoteMessageRefId'
      AND command_resource.mailbox_id = ${mailboxId}::uuid
      AND ${messageVisibleTo(access, sql`command_ref.message_id`)}
  )) OR (${kind} = 'send' AND EXISTS (
    SELECT 1 FROM mail.drafts command_draft
    WHERE command_draft.id::text = (${target})->>'draftId'
      AND command_draft.mailbox_id = ${mailboxId}::uuid
      AND command_draft.origin = 'user'
      AND ${draftVisibleTo(access, sql`command_draft`)}
      AND NOT EXISTS (
        SELECT 1 FROM mail.outbox_submissions command_outbox
        WHERE command_outbox.command_id = (${commandId})
          AND command_outbox.message_id IS NOT NULL
          AND NOT (${messageVisibleTo(access, sql`command_outbox.message_id`)})
      )
  ))
)`;

/** An assigned person sees only their own commands, while the current target remains visible. */
export const commandVisibleTo = (access: MailboxAccess, mailboxId: string) =>
  access.scope === "mailbox"
    ? sql`true`
    : sql`(
  c.access_subject_kind = ${access.serviceAccountId ? "service_account" : "user"} AND c.access_subject_id = ${access.userId ?? access.serviceAccountId}::uuid
  AND c.actor_kind IN ('user', 'service_account')
  AND ${commandTargetVisibleTo(access, sql`c.kind`, sql`c.target`, mailboxId, sql`c.id`)}
)`;

const permissionRank = (permission: string | null | undefined): number => {
  if (permission === "admin") return 3;
  if (permission === "write") return 2;
  if (permission === "read") return 1;
  return 0;
};

const requiredRank = (permission: "write" | "admin"): number => (permission === "admin" ? 3 : 2);

/**
 * Why a stored command may not run any more. It is also the error code of the command, so the mailbox can say what to do:
 * - `SIGN_IN_ENDED`: the key or the other sign-in of the program ended, or is no longer the one that ordered the command.
 * - `ACCOUNT_BLOCKED`: the service account may not sign in now.
 * - `ACCESS_REVOKED`: the account may no longer do this in the mailbox.
 */
export type CommandRefusal = "SIGN_IN_ENDED" | "ACCOUNT_BLOCKED" | "ACCESS_REVOKED";

/** The stored failure of a refused command, in words for whoever reads it over the API or the command line. */
export const commandRefusedError = (code: CommandRefusal, permission: "write" | "admin" = "write"): Error => {
  const message = {
    SIGN_IN_ENDED: "The sign-in that ordered this has ended or was changed. Sign in again and repeat the action",
    ACCOUNT_BLOCKED:
      "The service account that ordered this may not sign in now. Ask an administrator, or repeat the action with another account",
    ACCESS_REVOKED: `The account that ordered this may no longer ${permission === "admin" ? "manage" : "edit"} this mailbox. Ask somebody who manages the mailbox for access, then repeat the action`,
  }[code];
  return Object.assign(new Error(message), { code });
};

const serviceAccountActorRefusal = async (
  command: StoredCommandAuthorization,
  permission: "write" | "admin",
  db: SqlClient,
): Promise<CommandRefusal | null> => {
  const actorKind = command.initiator_actor_kind ?? command.actor_kind;
  const actorId = command.initiator_actor_id ?? command.actor_id;
  if (actorKind !== "service_account") return null;
  if (!actorId) return "SIGN_IN_ENDED";
  // Service work without a stored credential fails closed before any database lookup.
  if (!command.credential_id) {
    const expiresAt = command.credential_expires_at ? new Date(command.credential_expires_at).getTime() : Number.NaN;
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return "SIGN_IN_ENDED";
  }
  const [serviceAccount] = await db<{ status: string }[]>`SELECT status FROM auth.service_accounts WHERE id = ${actorId}::uuid`;
  // A deleted account took its key with it.
  if (!serviceAccount) return "SIGN_IN_ENDED";
  if (serviceAccount.status !== "active") return "ACCOUNT_BLOCKED";
  let scopes: string[] | null = command.credential_scopes ?? [];
  if (command.credential_id) {
    const [credential] = await db<{ unscoped: boolean }[]>`
      SELECT credential.scopes IS NULL AS unscoped
      FROM auth.service_account_credentials credential
      WHERE credential.id = ${command.credential_id}::uuid
        AND credential.service_account_id = ${actorId}::uuid
        AND credential.status = 'active'
        AND credential.revoked_at IS NULL
        AND (credential.expires_at IS NULL OR credential.expires_at > now())
        AND COALESCE(credential.scopes, '{}') @> ${toPgTextArray(scopes)}::text[]
        AND COALESCE(credential.scopes, '{}') <@ ${toPgTextArray(scopes)}::text[]
    `;
    if (!credential) return "SIGN_IN_ENDED";
    // A command stores a key without scopes as an empty list. Only the key itself says that it sets no limit.
    if (credential.unscoped) scopes = null;
  }
  const ceiling = credentialScopeCeiling({ credentialKind: command.credential_id ? "api_key" : "oauth", scopes }, "mail");
  return hasPermission(ceiling, permission) ? null : "ACCESS_REVOKED";
};

const accessSubjectIsActive = async (command: StoredCommandAuthorization, db: SqlClient): Promise<boolean> => {
  if (!command.access_subject_id) return false;
  if (command.access_subject_kind === "user") {
    const [user] = await db<{ active: boolean }[]>`
      SELECT (account_expires IS NULL OR account_expires > now()) AS active
      FROM auth.users
      WHERE id = ${command.access_subject_id}::uuid
    `;
    return user?.active === true;
  }
  return serviceAccounts.isActive({ id: command.access_subject_id }, db);
};

const loadMailboxGrant = async (command: StoredCommandAuthorization, db: SqlClient): Promise<string | null> => {
  // A stored command without a subject id matches nothing but a public grant,
  // which is what a null subject already means to the shared predicate.
  const subject: AccessSubject | null = !command.access_subject_id
    ? null
    : command.access_subject_kind === "user"
      ? { type: "user", userId: command.access_subject_id }
      : { type: "service_account", serviceAccountId: command.access_subject_id };
  const [grant] = await db<{ permission: string }[]>`
    SELECT a.permission
    FROM mail.mailbox_access ma
    JOIN auth.access a ON a.id = ma.access_id
    WHERE ma.mailbox_id = ${command.mailbox_id}::uuid
      AND ${mailboxAccessPrincipalCondition(subject)}
    ORDER BY CASE a.permission
      WHEN 'admin' THEN 3
      WHEN 'write' THEN 2
      WHEN 'read' THEN 1
      ELSE 0
    END DESC
    LIMIT 1
  `;
  return grant?.permission ?? null;
};

const commandPrincipalAuthorization = async (
  command: StoredCommandAuthorization,
  permission: "write" | "admin",
  db: SqlClient = sql,
): Promise<CommandRefusal | null | MailboxAccess> => {
  if (command.access_subject_kind === "system") {
    return command.actor_kind === "system" ? null : "ACCESS_REVOKED";
  }
  const refusal = await serviceAccountActorRefusal(command, permission, db);
  if (refusal) return refusal;
  if (!(await accessSubjectIsActive(command, db)))
    return command.access_subject_kind === "service_account" ? "ACCOUNT_BLOCKED" : "ACCESS_REVOKED";
  // Like a request, any mailbox-wide grant decides alone; an assigned-only grant counts only without one.
  const mailboxRank = permissionRank(await loadMailboxGrant(command, db));
  if (mailboxRank > 0) return mailboxRank >= requiredRank(permission) ? null : "ACCESS_REVOKED";
  if (
    permission !== "write" ||
    !command.access_subject_id ||
    !command.kind ||
    !conversationCommandKinds.has(command.kind) ||
    (command.actor_kind !== "user" && command.actor_kind !== "service_account")
  )
    return "ACCESS_REVOKED";
  const subject: AccessSubject =
    command.access_subject_kind === "service_account"
      ? { type: "service_account", serviceAccountId: command.access_subject_id }
      : { type: "user", userId: command.access_subject_id };
  const [grant] = await db<{ authorized: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM mail.mailbox_assigned_access assigned
      JOIN auth.access a ON a.id = assigned.access_id
      JOIN mail.mailboxes mailbox ON mailbox.id = assigned.mailbox_id AND mailbox.deleted_at IS NULL
      WHERE assigned.mailbox_id = ${command.mailbox_id}::uuid
        AND a.permission IN ('write', 'admin')
        AND ${mailboxAccessPrincipalCondition(subject)}
    ) AS authorized
  `;
  if (grant?.authorized !== true) return "ACCESS_REVOKED";
  return subject.type === "service_account"
    ? { scope: "assigned", permission: "write", serviceAccountId: subject.serviceAccountId }
    : { scope: "assigned", permission: "write", userId: command.access_subject_id };
};

/**
 * The commands that may not run now, each with the reason: the sign-in that ordered them and the access to the mailbox
 * count at this moment. Principal checks run once per principal; assigned target checks run once per principal group.
 */
export const commandRefusals = async (
  commands: StoredCommandAuthorization[],
  permission: "write" | "admin",
  db: SqlClient = sql,
): Promise<Map<string, CommandRefusal>> => {
  const principals = new Map<string, CommandRefusal | null | MailboxAccess>();
  const targetGroups = new Map<string, { access: MailboxAccess; kind: string; mailboxId: string; ids: string[]; targets: string[] }>();
  const refused = new Map<string, CommandRefusal>();
  for (const command of commands) {
    const key = JSON.stringify([
      command.mailbox_id,
      command.kind,
      command.actor_kind,
      command.actor_id,
      command.initiator_actor_kind,
      command.initiator_actor_id,
      command.access_subject_kind,
      command.access_subject_id,
      command.credential_id,
      command.credential_scopes,
      command.credential_expires_at,
    ]);
    let access = principals.get(key);
    if (access === undefined) {
      access = await commandPrincipalAuthorization(command, permission, db);
      principals.set(key, access);
    }
    if (typeof access === "string") refused.set(command.id, access);
    else if (access && !command.target) refused.set(command.id, "ACCESS_REVOKED");
    else if (access) {
      let group = targetGroups.get(key);
      if (!group) {
        group = { access, kind: command.kind, mailboxId: command.mailbox_id, ids: [], targets: [] };
        targetGroups.set(key, group);
      }
      group.ids.push(command.id);
      group.targets.push(typeof command.target === "string" ? command.target : JSON.stringify(command.target));
    }
  }
  for (const { access, kind, mailboxId, ids, targets } of targetGroups.values()) {
    const visible = await db<{ id: string }[]>`
      SELECT entry.id
      FROM unnest(${toPgUuidArray(ids)}::uuid[], ${toPgTextArray(targets)}::jsonb[]) AS entry(id, target)
      WHERE ${commandTargetVisibleTo(access, sql`${kind}`, sql`entry.target`, mailboxId, sql`entry.id`)}
    `;
    const visibleIds = new Set(visible.map((command) => command.id));
    for (const id of ids) if (!visibleIds.has(id)) refused.set(id, "ACCESS_REVOKED");
  }
  return refused;
};

export const commandRefusal = async (
  command: StoredCommandAuthorization,
  permission: "write" | "admin",
  db: SqlClient = sql,
): Promise<CommandRefusal | null> => (await commandRefusals([command], permission, db)).get(command.id) ?? null;

export const commandStillAuthorized = async (
  command: StoredCommandAuthorization,
  permission: "write" | "admin",
  db: SqlClient = sql,
): Promise<boolean> => (await commandRefusal(command, permission, db)) === null;
