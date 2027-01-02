import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import {
  type AccessSubject,
  actorCredentialScopeCeiling,
  authorizedId,
  buildAccessPrincipalCondition,
  createAccess,
  createPermissionContext,
  deleteAccess,
  grantRule,
  hasPermission,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  type RequestActor,
  type RequestAuthority,
  requestCaller,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import {
  accounts,
  actsForPersonId,
  audit,
  isAccountAllowed,
  isCodeAccount,
  isOrganizationAccount,
  isOwnAccountOfPerson,
  isServiceAccountOAuthAuthorityCurrent,
  mandates,
  secrets,
  serviceAccountCredentials,
  serviceAccounts,
  toPgTextArray,
  toPgUuidArray,
} from "@k2b/cloud/services";
import { invocationAuthorityFromMandate, resolveInvocationAuthority } from "@k2b/cloud/services/identity";
import { z } from "zod";
import type { Binding } from "../data/bases";
import { machineStorage } from "../data/machine-storage";
import type { MachineOwner, MachineStorage } from "../machine-contracts";
import { FilesError } from "./errors";
import { relativePath } from "./paths";

const requestIds = new WeakMap<RequestActor, string>();
/** Each transport call gets its own actor object, so concurrent requests cannot share audit context. */
export function filesRequestActor(actor: RequestActor, requestId: string | null): RequestActor {
  const scoped = { ...actor };
  if (requestId) requestIds.set(scoped, requestId);
  return scoped;
}
/** The person whose rights apply: signed in themselves, or through a program with all their rights. Null for an account with rights of its own. */
export const actingPerson = (actor: RequestActor) => (actor.kind === "user" ? actor.user : actor.delegatedUser);
export const principalMetadata = (actor: RequestActor) => ({
  principalType: actor.kind,
  principalId: actor.kind === "user" ? actor.user.id : actor.serviceAccount.id,
  ...(actor.kind === "service_account"
    ? { serviceAccountId: actor.serviceAccount.id, delegatedUserId: actingPerson(actor)?.id ?? null }
    : {}),
});
export const filesAuditActor = (actor: RequestActor) =>
  actor.kind === "user"
    ? { userId: actor.user.id, uid: actor.user.uid, provider: actor.user.provider, roles: actor.user.roles }
    : { uid: actor.serviceAccount.name, provider: "service_account" };
export const storageBaseId = (binding: Binding) => `${binding.area}:${binding.kind}:${binding.identity_id}`;
type Account = NonNullable<Awaited<ReturnType<typeof serviceAccounts.get>>>;
/** Only an account of the organization and that of a Code use what an administrator shares with them. */
const usesStorageGrants = (account: Account) => isOrganizationAccount(account) || isCodeAccount(account);
/** A program with rights of its own that can use a storage. */
export const machineActor = (actor: RequestActor) => actor.kind === "service_account" && usesStorageGrants(actor.serviceAccount);
/** Refuses an account that nothing in Files can be shared with. */
export async function requireShareable(serviceAccountId: string) {
  const account = await serviceAccounts.get({ id: serviceAccountId });
  // A storage or template is managed by administering Cloud, never through a share, so no person can answer for this one.
  if (account && isOwnAccountOfPerson(account)) throw new FilesError("account_owner_does_not_manage", 403);
  if (!account || account.status !== "active" || !usesStorageGrants(account)) throw new FilesError("account_not_shareable", 403);
}
export function filesScope(actor: RequestActor): PermissionLevel {
  return actorCredentialScopeCeiling(actor, "filesv2");
}
/**
 * Files stores nothing for an object or an app: no storage, favorites, recent files, shares or templates. Its key may
 * sign in, but gets nothing here. Code of an object is no key: it uses what was shared with it. The account of a person
 * with rights of its own gets nothing either, and nor does an account that does not say who owns it.
 */
export const hasNoStorage = (actor: RequestActor): boolean => {
  if (actor.kind !== "service_account") return false;
  const { owner, managedBy } = actor.serviceAccount;
  if (managedBy?.appId === "core" && managedBy.for?.type === "core.code") return false;
  if (isOwnAccountOfPerson(actor.serviceAccount)) return true;
  return owner?.kind !== "person" && owner?.kind !== "organization";
};

/** The key, sign-in or account behind a request or a link has ended. It names neither the account nor the storage. */
export const keyEnded = () => new FilesError("key_ended", 403);
/** Whoever holds a link of a program learns that its key ended, also when the account lost its access since. */
export async function forKeyHolder<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw error instanceof FilesError && error.code === "forbidden" ? keyEnded() : error;
  }
}
/** The visitor of a public link holds no key and learns nothing about the account that made the link. */
export async function forVisitor<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw error instanceof FilesError && error.code === "key_ended" ? new FilesError("forbidden", 403) : error;
  }
}

export async function currentMachine(actor: RequestActor) {
  if (actor.kind !== "service_account" || !machineActor(actor)) throw new FilesError("forbidden", 403);
  return currentCredential(actor);
}
/**
 * The caller of a link that was issued earlier, checked against its live account and key. The link stores a key without
 * scopes as an empty list, so whether the key sets no limit comes from the key itself.
 */
export async function currentLinkActor(
  stored: Omit<Extract<RequestActor, { kind: "service_account" }>, "unscoped">,
): Promise<Extract<RequestActor, { kind: "service_account" }>> {
  await forKeyHolder(() => currentCredential(stored));
  const person = actingPerson(stored);
  if (person && ((person.accountExpires && Date.parse(person.accountExpires) <= Date.now()) || !(await isAccountAllowed(person))))
    throw keyEnded();
  const credential =
    stored.credentialId && stored.scopes.length === 0 ? await serviceAccountCredentials.getOverview({ id: stored.credentialId }) : null;
  return credential?.scopes === null ? { ...stored, unscoped: true } : stored;
}
export async function currentCredential(actor: Extract<RequestActor, { kind: "service_account" }>) {
  const account = await serviceAccounts.get({ id: actor.serviceAccount.id });
  if (
    !account ||
    account.status !== "active" ||
    // Another owner or other rights since: what was issued before ends.
    account.owner?.kind !== actor.serviceAccount.owner?.kind ||
    account.access !== actor.serviceAccount.access ||
    hasNoStorage({ ...actor, serviceAccount: account })
  )
    throw new FilesError("forbidden", 403);
  if (actsForPersonId(account) !== (actor.delegatedUser?.id ?? null)) throw new FilesError("forbidden", 403);
  if (actor.credentialExpiresAt && Date.parse(actor.credentialExpiresAt) <= Date.now()) throw new FilesError("forbidden", 403);
  if (
    actor.oauthClientId &&
    !(await isServiceAccountOAuthAuthorityCurrent({
      serviceAccountId: account.id,
      clientId: actor.oauthClientId,
      expiresAt: actor.credentialExpiresAt,
    }))
  )
    throw new FilesError("forbidden", 403);
  if (actor.credentialId) {
    const credential = await serviceAccountCredentials.getOverview({ id: actor.credentialId });
    if (
      !credential ||
      credential.serviceAccountId !== account.id ||
      credential.status !== "active" ||
      (credential.expiresAt && Date.parse(credential.expiresAt) <= Date.now()) ||
      actor.scopes.some((scope) => !credential.scopes?.includes(scope))
    )
      throw new FilesError("forbidden", 403);
  }
  return account;
}
export const filesSubject = (actor: RequestActor): AccessSubject =>
  actor.kind === "user"
    ? { type: "user", userId: actor.user.id }
    : actor.delegatedUser
      ? { type: "user", userId: actor.delegatedUser.id, delegatedByServiceAccountId: actor.serviceAccount.id }
      : { type: "service_account", serviceAccountId: actor.serviceAccount.id };
const principalCondition = (actor: RequestActor) =>
  buildAccessPrincipalCondition({
    subject: filesSubject(actor),
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      // A storage is shared with people, groups and accounts, never with everyone.
      permission: null,
    },
  });
/** Own Cloud bindings share the storage-grants read; backend selection adds no hot-path statement. */
const ownBases = (identityIds: readonly string[]) =>
  identityIds.length
    ? sql`COALESCE((SELECT jsonb_agg(to_jsonb(o)) FROM filesv2.bases o
      WHERE o.area = 'cloud' AND o.identity_id = ANY(${toPgUuidArray([...identityIds])}::uuid[])), '[]'::jsonb)`
    : sql`'[]'::jsonb`;
type LookedUpStorage = Binding & { server_url: string; owner: MachineOwner };
/** Search resolves only its requested storage bases, with presentation facts in the same statement. */
export async function lookupStorageCandidates(
  actor: RequestActor,
  baseIds: string[],
  ownIdentityIds: readonly string[] = [],
): Promise<{ rows: LookedUpStorage[]; own: Binding[] }> {
  const principal = principalCondition(actor);
  // One row at least, which carries the own bindings even when no storage matches.
  const rows = await sql<((LookedUpStorage | { [key in keyof LookedUpStorage]: null }) & { own: Binding[] })[]>`
    SELECT own.bindings AS own, granted.* FROM (SELECT ${ownBases(ownIdentityIds)} AS bindings) own
    LEFT JOIN LATERAL (
      SELECT b.*, m.server_url,
        jsonb_build_object('id', m.owner_id, 'name', COALESCE(sa.name, m.owner_name)) AS owner
      FROM filesv2.bases b JOIN filesv2.machine_storage m ON m.base_id = b.id
        LEFT JOIN auth.service_accounts sa ON sa.id = m.owner_id
      WHERE b.lifecycle = 'active'
        AND b.area || ':' || b.kind || ':' || b.identity_id = ANY(${toPgTextArray(baseIds)}::text[])
        AND EXISTS(SELECT 1 FROM filesv2.storage_access s JOIN auth.access a ON a.id = s.access_id
          WHERE s.base_id = b.id AND ${principal} AND a.permission IN ('read', 'write', 'admin'))
    ) granted ON true
  `;
  return {
    rows: rows.flatMap(({ own: _own, ...row }) => (row.id === null ? [] : [row])),
    own: rows[0]?.own ?? [],
  };
}
export async function storageCandidates(
  actor: RequestActor,
  ownIdentityIds: readonly string[] = [],
): Promise<{ rows: Binding[]; own: Binding[] }> {
  const [facts] = await sql<{ exists: boolean; own: Binding[] }[]>`
    SELECT EXISTS(SELECT 1 FROM filesv2.machine_storage) AS exists, ${ownBases(ownIdentityIds)} AS own`;
  const own = facts?.own ?? [];
  if (!facts?.exists) return { rows: [], own };
  const principal = principalCondition(actor);
  const result: Binding[] = [];
  let after: string | null = null;
  const deadline = Date.now() + 10_000;
  do {
    if (Date.now() >= deadline) throw new FilesError("unavailable", 503);
    const rows: Binding[] = await sql<Binding[]>`SELECT b.* FROM filesv2.bases b JOIN filesv2.machine_storage m ON m.base_id=b.id
      WHERE b.lifecycle='active' AND (${after}::uuid IS NULL OR b.id>${after}::uuid)
      AND EXISTS(SELECT 1 FROM filesv2.storage_access s JOIN auth.access a ON a.id=s.access_id WHERE s.base_id=b.id AND ${principal} AND a.permission IN ('read','write','admin'))
      ORDER BY b.id LIMIT 50`;
    result.push(...rows);
    after = rows.length === 50 ? rows.at(-1)!.id : null;
  } while (after);
  return { rows: result, own };
}
/** Trash retains the authority of its original path, rather than acquiring an unrelated grant. */
export async function storageTrashPath(bindingId: string, path: string): Promise<string> {
  if (!path.startsWith("trash/")) return path;
  const [entry] = await sql<
    { original: string | null; trashed: string }[]
  >`SELECT original,trashed FROM filesv2.trash WHERE base_id=${bindingId}::uuid AND (trashed=${path} OR left(${path},length(trashed)+1)=trashed || '/') ORDER BY length(trashed) DESC LIMIT 1`;
  return entry?.original ? [entry.original, path.slice(entry.trashed.length).replace(/^\//, "")].filter(Boolean).join("/") : path;
}
// A grant on a folder covers its descendants, never a sibling with a common prefix.
const storagePath = grantRule({
  name: "filesv2.storage.path",
  canonicalize: (id) => {
    const baseId = z.uuid().safeParse(id.slice(0, 36));
    if (!baseId.success || id[36] !== "/") return null;
    return baseId.data.toLowerCase() + "/" + relativePath(id.slice(37));
  },
  accessIds: (id) => {
    const path = id.slice(37);
    return sql`SELECT access_id FROM filesv2.storage_access
      WHERE base_id=${id.slice(0, 36)}::uuid AND (path='' OR path=${path} OR left(${path},length(path)+1)=path || '/')`;
  },
});

const authorityOf = (actor: RequestActor): RequestAuthority => ({
  actor,
  accessSubject: filesSubject(actor),
  credentialKind: actor.delegation
    ? "invocation"
    : actor.kind === "user"
      ? actor.oauthScopes
        ? "oauth"
        : "session"
      : actor.credentialId
        ? "api_key"
        : "oauth",
  scopes: actor.kind === "user" ? [...(actor.oauthScopes ?? [])] : actor.scopes,
});

// A stream, transfer or resumed operation must check the credential and path again.
async function storageEntry(actor: RequestActor, binding: Binding, path: string) {
  const id = binding.id + "/" + relativePath(path);
  if (actor.kind === "service_account") {
    if (machineActor(actor)) await currentMachine(actor);
    else if (actor.delegatedUser) await currentCredential(actor);
    else return null;
  }
  return { id, permissions: createPermissionContext(authorityOf(actor), { app: "filesv2" }) };
}

export async function storagePermission(actor: RequestActor, binding: Binding, path: string): Promise<PermissionLevel> {
  const entry = await storageEntry(actor, binding, path);
  return entry ? entry.permissions.level(storagePath, entry.id) : "none";
}

/** Current read grants for a search lookup, evaluated together rather than once per file. No transfer authority. */
export async function readableStoragePaths(
  actor: RequestActor,
  paths: { id: string; bindingId: string; path: string }[],
  machineCredentialCurrent = false,
) {
  if (!paths.length) return new Set<string>();
  if (actor.kind === "service_account") {
    if (machineActor(actor)) {
      if (!machineCredentialCurrent) await currentMachine(actor);
    } else if (actor.delegatedUser) await currentCredential(actor);
    else return new Set<string>();
  }
  if (!hasPermission(filesScope(actor), "read")) return new Set<string>();
  for (const entry of paths) relativePath(entry.path);
  const principal = principalCondition(actor);
  const rows = await sql<{ id: string }[]>`
    SELECT requested.id FROM jsonb_to_recordset(${JSON.stringify(paths)}::text::jsonb) AS requested(id text, "bindingId" uuid, path text)
    JOIN filesv2.bases b ON b.id = requested."bindingId" AND b.lifecycle = 'active'
    WHERE EXISTS (
      SELECT 1 FROM filesv2.storage_access s JOIN auth.access a ON a.id = s.access_id
      WHERE s.base_id = b.id AND ${principal} AND a.permission IN ('read', 'write', 'admin')
        AND (s.path = '' OR s.path = requested.path OR left(requested.path, length(s.path) + 1) = s.path || '/')
    )
  `;
  const allowed = new Set(rows.map((row) => row.id));
  await audit.recordMany(
    [...Map.groupBy(paths, (entry) => entry.bindingId)].map(([bindingId, entries]) => ({
      action: "files.storage.read",
      actor: filesAuditActor(actor),
      target: { type: "filesv2.storage", id: bindingId },
      outcome: entries.every((entry) => allowed.has(entry.id)) ? "allowed" : "denied",
      requestId: requestIds.get(actor) ?? actor.delegation?.requestId,
      metadata: {
        ...principalMetadata(actor),
        lookup: true,
        checked: entries.length,
        readable: entries.filter((entry) => allowed.has(entry.id)).length,
        paths: entries.map((entry) => ({
          pathHash: createHash("sha256").update(entry.path).digest("hex"),
          depth: entry.path ? entry.path.split("/").length : 0,
          outcome: allowed.has(entry.id) ? "allowed" : "denied",
        })),
      },
    })),
  );
  return allowed;
}
export async function checkStorage(
  actor: RequestActor,
  binding: Binding,
  path: string,
  permission: "read" | "write" | "admin",
  requestId?: string | null,
) {
  const entry = binding.lifecycle === "active" ? await storageEntry(actor, binding, path) : null;
  const decision = entry && (await entry.permissions.require(storagePath, entry.id, permission));
  const target = decision?.ok ? authorizedId(decision.data, storagePath, permission) : null;
  await audit.record({
    action: `files.storage.${permission}`,
    actor: filesAuditActor(actor),
    outcome: target ? "allowed" : "denied",
    target: { type: "filesv2.storage", id: binding.id },
    requestId: requestId ?? requestIds.get(actor) ?? actor.delegation?.requestId,
    metadata: {
      ...principalMetadata(actor),
      pathHash: createHash("sha256").update(path).digest("hex"),
      depth: path ? path.split("/").length : 0,
    },
  });
  if (!target) throw new FilesError("forbidden", 403);
  return { baseId: target.slice(0, 36), path: target.slice(37) };
}
export async function machineOwner(baseId: string): Promise<MachineOwner | null> {
  const [owner] = await sql<{ owner_id: string; owner_name: string }[]>`
    SELECT owner_id,owner_name FROM filesv2.machine_storage WHERE base_id=${baseId}::uuid`;
  if (!owner) return null;
  const account = await serviceAccounts.get({ id: owner.owner_id });
  return { id: owner.owner_id, name: account?.name ?? owner.owner_name };
}
export async function listMachineStorage(after?: string): Promise<{ items: MachineStorage[]; next: string | null }> {
  const rows = await sql<
    (Binding & { provisioned: boolean })[]
  >`SELECT b.*,EXISTS(SELECT 1 FROM filesv2.operations o WHERE o.base_id=b.id AND o.action='create' AND o.state='complete') AS provisioned FROM filesv2.bases b JOIN filesv2.machine_storage m ON m.base_id=b.id
    WHERE (${after ?? null}::uuid IS NULL OR b.id>${after ?? null}::uuid) ORDER BY b.id LIMIT 51`;
  return {
    items: await Promise.all(
      rows.slice(0, 50).map(async (row) => ({
        id: row.id,
        baseId: storageBaseId(row),
        owner: (await machineOwner(row.id))!,
        area: row.area,
        state: row.lifecycle === "active" && !row.provisioned ? "provisioning" : row.lifecycle,
      })),
    ),
    next: rows.length > 50 ? rows[49]!.id : null,
  };
}
/** Which grants to list: Code accounts alone, as the Service accounts section shows them, or everyone else. */
export type StorageGrantAccounts = "code" | "other";
export async function storageGrants(
  baseId: string,
  after?: string,
  accessId?: string,
  permission: PermissionLevel = "none",
  accounts?: StorageGrantAccounts,
) {
  const rows = await sql<
    {
      id: string;
      user_id: string | null;
      group_id: string | null;
      service_account_id: string | null;
      permission: PermissionLevel;
      path: string;
      created_at: Date;
    }[]
  >`
    SELECT a.*,s.path FROM filesv2.storage_access s JOIN auth.access a ON a.id=s.access_id WHERE s.base_id=${baseId}::uuid AND (${after ?? null}::uuid IS NULL OR a.id>${after ?? null}::uuid) AND (${accessId ?? null}::uuid IS NULL OR a.id=${accessId ?? null}::uuid)
      AND (${accounts ?? null}::text IS NULL OR (${accounts ?? null}::text='code')=EXISTS(SELECT 1 FROM auth.service_accounts sa WHERE sa.id=a.service_account_id AND sa.kind='code'))
    ORDER BY a.id LIMIT 51`;
  const items = await resolveDisplayNames(
    rows.slice(0, 50).map((row) => ({
      id: row.id,
      principal: row.user_id
        ? { type: "user" as const, userId: row.user_id }
        : row.group_id
          ? { type: "group" as const, groupId: row.group_id }
          : { type: "service_account" as const, serviceAccountId: row.service_account_id! },
      permission: row.permission,
      path: row.path,
      createdAt: row.created_at.toISOString(),
    })),
    { permission },
  );
  return { items, next: rows.length > 50 ? rows[49]!.id : null };
}
export async function grantStorage(
  actor: RequestActor,
  baseId: string,
  path: string,
  principal: Principal,
  permission: "read" | "write" | "admin",
) {
  relativePath(path);
  if (!(await machineStorage.owner(baseId))) throw new FilesError("not_found", 404);
  if (principal.type === "service_account") await requireShareable(principal.serviceAccountId);
  else if (principal.type !== "user" && principal.type !== "group") throw new FilesError("forbidden", 403);
  const id = await sql.begin(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: filesSubject(actor), principal }, tx))) throw new FilesError("forbidden", 403);
    const user = actingPerson(actor);
    if (!user?.roles.includes("admin") || !(await accounts.users.getRoles(user.id, { db: tx })).includes("admin"))
      throw new FilesError("forbidden", 403);
    const [storage] = await tx`SELECT base_id FROM filesv2.machine_storage WHERE base_id=${baseId}::uuid FOR UPDATE`;
    if (!storage) throw new FilesError("not_found", 404);
    const match =
      principal.type === "user"
        ? sql`a.user_id=${principal.userId}::uuid`
        : principal.type === "group"
          ? sql`a.group_id=${principal.groupId}::uuid`
          : principal.type === "service_account"
            ? sql`a.service_account_id=${principal.serviceAccountId}::uuid`
            : sql`false`;
    const [existing] = await tx<
      { id: string }[]
    >`SELECT a.id FROM filesv2.storage_access s JOIN auth.access a ON a.id=s.access_id WHERE s.base_id=${baseId}::uuid AND s.path=${path} AND ${match} FOR UPDATE OF s,a`;
    if (existing) {
      const changed = await updateAccess({ id: existing.id, permission }, tx);
      if (!changed.ok) throw new FilesError("grant_refused", 400);
      return existing.id;
    }
    const result = await createAccess({ principal, permission }, tx);
    if (!result.ok) throw new FilesError("grant_refused", 400);
    await tx`INSERT INTO filesv2.storage_access(base_id,path,access_id) VALUES(${baseId}::uuid,${path},${result.data.id}::uuid)`;
    return result.data.id;
  });
  const grant = (await storageGrants(baseId, undefined, id, "admin")).items[0];
  if (!grant) throw new FilesError("not_found", 404);
  return grant;
}
export async function revokeStorage(actor: RequestActor, baseId: string, accessId: string) {
  await sql.begin(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: filesSubject(actor), accessId }, tx))) throw new FilesError("forbidden", 403);
    const user = actingPerson(actor);
    if (!user?.roles.includes("admin") || !(await accounts.users.getRoles(user.id, { db: tx })).includes("admin"))
      throw new FilesError("forbidden", 403);
    const [storage] = await tx`SELECT base_id FROM filesv2.machine_storage WHERE base_id=${baseId}::uuid FOR UPDATE`;
    if (!storage) throw new FilesError("not_found", 404);
    const [grant] = await tx`SELECT access_id FROM filesv2.storage_access WHERE base_id=${baseId}::uuid AND access_id=${accessId}::uuid`;
    if (!grant) throw new FilesError("not_found", 404);
    await deleteAccess({ id: accessId }, tx);
  });
}

export type TransferPayload = { url: string; kind: "download" | "upload" | "archive"; manifest?: string; paths?: string[] };
type Ticket = {
  base_id: string;
  principal_id: string;
  principal_kind: "user" | "service_account";
  delegated_user_id: string | null;
  credential_id: string | null;
  oauth_client_id: string | null;
  credential_expires_at: Date | null;
  scopes: string[];
  path: string;
  permission: "read" | "write";
  share_id: string | null;
  payload: string;
  expires_at: Date;
};
/** `workloadRun` names the run of a Code. Cloud admits its account only together with one. */
export const LinkMandate = z.object({
  mandateId: z.uuid(),
  mandateRevision: z.number().int().positive(),
  workloadRun: z.string().min(1).optional(),
});
/** Nobody signed in for a call under a mandate, so nothing else could say later whether the caller may go on. */
export const linkMandate = (actor: RequestActor) =>
  actor.delegation?.credentialKind === "mandate" ? LinkMandate.parse(actor.delegation) : undefined;
/**
 * The end of the sign-in behind a link. The actor of a call that Cloud passed on ends with this call, after 30 seconds.
 * Only an API key can be without an end. For every other sign-in a missing one was not passed on, and the end of the call
 * counts.
 */
export const signInEnd = (actor: Extract<RequestActor, { kind: "service_account" }>): string | null => {
  const { credential } = requestCaller(authorityOf(actor));
  return credential?.expiresAt ?? (credential?.kind === "api_key" ? null : (actor.credentialExpiresAt ?? null));
};
/** The caller of such a link as of now: the account, its person and this revision of the mandate all have to be current. */
export async function currentMandateActor({ mandateId, mandateRevision, workloadRun }: z.infer<typeof LinkMandate>): Promise<RequestActor> {
  const mandate = await mandates.get(mandateId);
  const holds =
    mandate?.state === "active" &&
    mandate.confirmedAt !== null &&
    mandate.revision === mandateRevision &&
    (mandate.expiresAt === null || Date.parse(mandate.expiresAt) > Date.now());
  const authority =
    holds &&
    (await resolveInvocationAuthority({
      ...invocationAuthorityFromMandate({ ...mandate, mandateId, mandateRevision }),
      ...(workloadRun ? { workload_run: workloadRun } : {}),
      act: { sub: "app:filesv2" },
      jti: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1_000) + 60,
    }));
  if (!authority) throw keyEnded();
  return authority.actor;
}
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export async function transferTicket(
  actor: RequestActor,
  binding: Binding,
  path: string,
  payload: TransferPayload,
  expires: string,
  shareId?: string,
) {
  const target = await checkStorage(actor, binding, path, payload.kind === "upload" ? "write" : "read");
  const token = randomBytes(32).toString("base64url");
  await sql`DELETE FROM filesv2.transfer_tickets WHERE digest IN (SELECT digest FROM filesv2.transfer_tickets WHERE expires_at<=now() LIMIT 100)`;
  const encrypted = await secrets.encrypt({ ...payload, mandate: linkMandate(actor) });
  await sql`INSERT INTO filesv2.transfer_tickets(digest,base_id,principal_id,principal_kind,delegated_user_id,credential_id,oauth_client_id,credential_expires_at,scopes,path,permission,share_id,payload,expires_at)
    VALUES(${digest(token)},${target.baseId}::uuid,${actor.kind === "user" ? actor.user.id : actor.serviceAccount.id}::uuid,${actor.kind},${actor.kind === "service_account" ? (actingPerson(actor)?.id ?? null) : null}::uuid,${actor.kind === "service_account" ? (actor.credentialId ?? null) : null}::uuid,${actor.kind === "service_account" ? (actor.oauthClientId ?? null) : null},${actor.kind === "service_account" ? signInEnd(actor) : null}::timestamptz,${toPgTextArray(actor.kind === "service_account" ? actor.scopes : [])}::text[],${target.path},${payload.kind === "upload" ? "write" : "read"},${shareId ?? null}::uuid,${encrypted},${expires}::timestamptz)`;
  return `/share/filesv2/transfer/${token}`;
}
export async function readTransferTicket(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new FilesError("not_found", 404);
  const [ticket] = await sql<Ticket[]>`SELECT * FROM filesv2.transfer_tickets WHERE digest=${digest(token)} AND expires_at>now()`;
  if (!ticket) throw new FilesError("transfer_expired", 410);
  const read = () => ticketCaller(ticket);
  return { ticket, ...(await (ticket.share_id ? forVisitor(read) : read())) };
}
async function ticketCaller(ticket: Ticket) {
  const stored: unknown = await secrets.decrypt(ticket.payload);
  // Encrypted, application-generated values only; never accept a caller-selected upstream URL.
  const { mandate, ...payload } = z
    .object({
      url: z.string().url(),
      kind: z.enum(["download", "upload", "archive"]),
      manifest: z.string().optional(),
      paths: z.array(z.string()).max(100).optional(),
      mandate: LinkMandate.optional(),
    })
    .parse(stored);
  let actor: RequestActor;
  if (mandate) {
    actor = await currentMandateActor(mandate);
  } else if (ticket.principal_kind === "user") {
    const user = await accounts.users.get({ id: ticket.principal_id });
    if (!user || (user.accountExpires && Date.parse(user.accountExpires) <= Date.now())) throw new FilesError("forbidden", 403);
    actor = { kind: "user", user };
  } else {
    const account = await serviceAccounts.get({ id: ticket.principal_id });
    const personId = ticket.delegated_user_id;
    const delegatedUser = personId ? await accounts.users.get({ id: personId }) : null;
    if (!account || (personId && !delegatedUser)) throw keyEnded();
    actor = await currentLinkActor({
      kind: "service_account",
      serviceAccount: account,
      delegatedUser,
      scopes: ticket.scopes,
      credentialId: ticket.credential_id,
      oauthClientId: ticket.oauth_client_id,
      credentialExpiresAt: ticket.credential_expires_at?.toISOString() ?? null,
    });
  }
  return { actor, payload };
}
