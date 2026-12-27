import { sql } from "@k2b/cloud";
import type { PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { CapabilityExecutionContext, CloudResourceRef, CodeOwnerAccount, User } from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  type AccessSubject,
  type AuthContext,
  auth,
  err,
  fail,
  getEffectivePermissions,
  getLocale,
  grantRule,
  ok,
  type PermissionContext,
  type PermissionLevel,
  type ResourceAccessAdapter,
  type Result,
  readCodeOwnerAccount,
  requestCaller,
  resolveDisplayNames,
} from "@k2b/cloud/server";
import { type ServiceAccountCredential, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import type { SQL } from "bun";
import { type Context, Hono } from "hono";

export function ownerCodeAccount(c: Context, owner: CloudResourceRef) {
  return readCodeOwnerAccount(owner, {
    cookie: c.req.header("cookie"),
    authorization: c.req.header("authorization"),
    locale: getLocale(c),
    requestId: c.req.header("x-request-id"),
    signal: c.req.raw.signal,
  });
}

export const historyEntry = (context: CapabilityExecutionContext) => {
  if (!context.authority) return fail(err.forbidden("Request authority required"));
  const { account, credential } = requestCaller(context.authority);
  return ok({ accountKind: account.kind, accountId: account.id, signedInWith: credential?.kind ?? null });
};

export const nameHistory = async (entries: { accountKind: "person" | "service_account"; accountId: string }[], locale: string) => {
  const principals = entries.map(({ accountKind, accountId }) => ({
    principal:
      accountKind === "person"
        ? { type: "user" as const, userId: accountId }
        : { type: "service_account" as const, serviceAccountId: accountId },
  }));
  const named = await resolveDisplayNames(principals, { locale });
  return entries.map((entry, index) => ({ ...entry, name: named[index]?.displayName ?? null }));
};

export function proposeCodeEdit(account: CodeOwnerAccount | null): PendingAccessEntry[] {
  return account?.status === "active" ? [{ principal: account.principal, permission: "write", display: account.display }] : [];
}

type AccessRepository = {
  list(itemId: string): Promise<AccessEntry[]>;
  link(itemId: string, accessId: string): Promise<Result<void>>;
  unlink(itemId: string, accessId: string): Promise<Result<void>>;
  count(itemId: string): Promise<number>;
};

export const createItemAccessAdapter = (repository: AccessRepository): ResourceAccessAdapter => ({
  list: repository.list,
  add: repository.link,
  remove: repository.unlink,
  count: repository.count,
});

export const readPermissionsInTransaction = async (accessIds: string[], subjects: AccessSubject[]) =>
  sql.begin(async (tx) => {
    const levels = await getEffectivePermissions({ accessIds, subjects }, tx);
    return levels;
  });

const permissionFromScopes = (scopes: readonly string[]): PermissionLevel => {
  if (scopes.includes("admin")) return "admin";
  if (scopes.includes("write")) return "write";
  if (scopes.includes("read")) return "read";
  return "none";
};

// Call this from the application's serialized resource lifecycle.
export const provisionItemServiceAccount = async (input: {
  itemId: string;
  itemName: string;
  actor: User;
  ensureServiceAccountAccess(serviceAccountId: string, permission: PermissionLevel): Promise<Result<void>>;
}) => {
  const existing = await serviceAccounts.getByResource({
    appId: "inventory",
    resourceType: "item",
    resourceId: input.itemId,
  });
  const serviceAccount = existing
    ? ok(existing)
    : await serviceAccounts.createResourceBound({
        name: `${input.itemName} API access`,
        appId: "inventory",
        resourceType: "item",
        resourceId: input.itemId,
        createdBy: input.actor.id,
      });
  if (!serviceAccount.ok) return serviceAccount;

  const access = await input.ensureServiceAccountAccess(serviceAccount.data.id, "admin");
  if (!access.ok) return access;

  return serviceAccount;
};

const item = grantRule({
  name: "inventory.item",
  binding: ({ actor }, id) =>
    actor.kind === "service_account" &&
    actor.serviceAccount.appId === "inventory" &&
    actor.serviceAccount.resourceType === "item" &&
    actor.serviceAccount.resourceId === id,
  accessIds: (id) => sql`SELECT access_id FROM inventory.item_access WHERE item_id = ${id}::uuid`,
});

export const requireItemPermission = (permissions: PermissionContext, id: string, required: Exclude<PermissionLevel, "none">) =>
  permissions.require(item, id, required, err.forbidden("Access denied"));

type ItemKeyRequest = {
  itemId: string;
  actor: User;
  /** Locks the item and checks that the caller may manage it. */
  requireManager: (db: SQL, itemId: string, actor: User) => Promise<Result<void>>;
};

const itemKeyOwner = ({ itemId, actor, requireManager }: ItemKeyRequest) => ({
  type: "resource" as const,
  appId: "inventory",
  resourceType: "item",
  resourceId: itemId,
  actor,
  accessSubject: { type: "user" as const, userId: actor.id },
  authorize: (db: SQL) => requireManager(db, itemId, actor),
});

export const createItemKeyWithAccount = (
  input: ItemKeyRequest & {
    name: string;
    expiresAt?: string | null;
    grantItemAccess: (db: SQL, itemId: string, serviceAccountId: string, permission: PermissionLevel) => Promise<Result<void>>;
  },
) =>
  serviceAccountCredentials.createServiceAccountWithKey({
    owner: { ...itemKeyOwner(input), grant: (db, account) => input.grantItemAccess(db, input.itemId, account.id, "write") },
    name: input.name,
    expiresAt: input.expiresAt,
  });

export const replaceItemKey = (input: ItemKeyRequest & { credentialId: string }) =>
  serviceAccountCredentials.replaceApiKey({ credentialId: input.credentialId, owner: itemKeyOwner(input) });

export const createItemApiKey = async (input: {
  itemId: string;
  serviceAccountId: string;
  actor: User;
  name: string;
  permission: Exclude<PermissionLevel, "none">;
  expiresAt?: string | null;
}) => {
  const serviceAccount = await serviceAccounts.get({
    id: input.serviceAccountId,
  });
  if (
    !serviceAccount ||
    serviceAccount.status !== "active" ||
    serviceAccount.kind !== "resource_bound" ||
    serviceAccount.appId !== "inventory" ||
    serviceAccount.resourceType !== "item" ||
    serviceAccount.resourceId !== input.itemId
  ) {
    return fail(err.notFound("Resource service account"));
  }

  return serviceAccountCredentials.createResourceApiToken({
    serviceAccountId: serviceAccount.id,
    actor: input.actor,
    name: input.name,
    expiresAt: input.expiresAt ?? null,
    scopes: [input.permission],
  });
};

export const listItemApiKeys = async (itemId: string): Promise<Array<ServiceAccountCredential & { permission: PermissionLevel }>> => {
  const page = await serviceAccountCredentials.listOverview({
    pagination: { page: 1, perPage: 500 },
    filter: {
      serviceAccountKind: "resource_bound",
      credentialStatus: "active",
      appId: "inventory",
      resourceType: "item",
      resourceId: itemId,
    },
  });

  return page.items.map(({ serviceAccount: _account, owner: _owner, ...key }) => ({
    ...key,
    // An account that several keys share belongs to keys with scopes.
    permission: permissionFromScopes(key.scopes ?? []),
  }));
};

export const revokeItemApiKey = async (input: { itemId: string; credentialId: string; actor: User }): Promise<Result<void>> => {
  const credential = await serviceAccountCredentials.getOverview({
    id: input.credentialId,
  });

  if (
    !credential ||
    credential.serviceAccount.kind !== "resource_bound" ||
    credential.serviceAccount.appId !== "inventory" ||
    credential.serviceAccount.resourceType !== "item" ||
    credential.serviceAccount.resourceId !== input.itemId
  ) {
    return fail(err.notFound("API key"));
  }

  return serviceAccountCredentials.revoke({
    credentialId: input.credentialId,
    actor: input.actor,
  });
};

export const protectedRoutes = new Hono<AuthContext>().use("*", auth.requireRole("authenticated")).get("/:id", (c) =>
  c.json({
    actor: c.get("actor"),
    accessSubject: c.get("accessSubject"),
  }),
);

export const browserRoutes = new Hono<AuthContext>().get(
  "/:id",
  auth.requireRole("authenticated", auth.redirectToLogin),
  auth.requireUser(),
  (c) => c.text(`Signed in as ${c.get("actor").kind}`),
);

export const optionalRoutes = new Hono<AuthContext>().use("*", auth.requireRole("*")).get("/:id", (c) => {
  const actor = c.get("actor");
  const accessSubject = actor ? c.get("accessSubject") : null;
  return c.json({ authenticated: Boolean(actor), accessSubject });
});
