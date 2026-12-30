import { createHash, timingSafeEqual } from "node:crypto";
import { crypto, err, fail, ok, type PageParams, type Paginated, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL, SQLQuery, TransactionSQL } from "bun";
import { isOrganizationAccount, isOwnAccountOfPerson } from "../access/service-account-facts";
import type { AdminApiKey, AdminServiceAccountOwner, AdminServiceAccountOwnerKind } from "../contracts/admin-service-accounts";
import {
  AI_INFERENCE_SCOPE,
  type ApiKeyState,
  type PaginationParams,
  type PersonServiceAccount,
  type ServiceAccountAccess,
  type User,
} from "../contracts/shared";
import { wakeIdentityAccessChanged } from "../events/app-access";
import { sql } from "../runtime/clients";
import { AccessMutationBusyError, type AccessSubject, lockAccessMutationAuthority } from "../server/services/access";
import { accounts } from "./accounts";
import { organizationAccountSql, ownAccountOfPersonSql } from "./accounts/group-sql";
import { hasReservedEmergencyUid, reservedEmergencyIdentitySql } from "./accounts/identity";
import { hasInstallationAdminInTransaction } from "./accounts/installation-admin";
import { audit } from "./audit";
import { isUniqueViolation, toPgTextArray } from "./postgres";
import { isLockConflict } from "./resource-end";
import {
  type AdminOwnerPersonRow,
  adminServiceAccountOwner,
  currentOwnerPerson,
  managedWithoutApiKeysSql,
  requireCoreForPerson,
  type ServiceAccount,
  type ServiceAccountFacts,
  type ServiceAccountFactsRow,
  type ServiceAccountKind,
  type ServiceAccountOwnerRow,
  serviceAccountFacts,
  serviceAccountFactsSql,
  serviceAccountMayHoldCredentials,
  serviceAccountOwnerJoin,
  serviceAccountOwnerSql,
  serviceAccounts,
} from "./service-accounts";
import { ConfirmedBrowserSignInError, requireConfirmedBrowserSignIn } from "./session/recent";

export type ServiceAccountCredentialStatus = "active" | "revoked";
export type ServiceAccountCredentialKind = "api_token";

export type ServiceAccountCredential = {
  id: string;
  serviceAccountId: string;
  name: string;
  kind: ServiceAccountCredentialKind;
  /** Only whether the key was revoked. Show `state`, which also knows its end, its account and the person behind it. */
  status: ServiceAccountCredentialStatus;
  state: ApiKeyState;
  tokenPrefix: string;
  /** `null`: the key has no scopes of its own, only the access of its account limits it. */
  scopes: string[] | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
};

export type AuthenticatedServiceAccountCredential = {
  credential: ServiceAccountCredential;
  serviceAccount: ServiceAccount;
  delegatedUser: User | null;
};

export type ServiceAccountCredentialOverview = ServiceAccountCredential & {
  serviceAccount: ServiceAccount;
  /** Its app has not taken the account over yet, also while an administrator has disabled it. */
  waitsForApp: boolean;
  owner: AdminServiceAccountOwner;
};

type DbCredentialRow = {
  id: string;
  service_account_id: string;
  name: string;
  kind: ServiceAccountCredentialKind;
  status: ServiceAccountCredentialStatus;
  token_prefix: string;
  scopes: string[] | null;
  expires_at: Date | null;
  last_used_at: Date | null;
  created_by: string | null;
  created_at: Date;
  revoked_at: Date | null;
  revoked_by: string | null;
};

type DbCredentialWithSecretRow = DbCredentialRow & {
  activity_due: boolean;
  secret_hash: string;
  service_account_title: string | null;
  service_account_avatar_hash: string | null;
} & DbCredentialServiceAccountFields &
  ServiceAccountOwnerRow;

type DbKeyStateRow = { key_state: ApiKeyState };

type DbCredentialServiceAccountFields = {
  service_account_id: string;
  service_account_name: string;
  service_account_kind: ServiceAccount["kind"];
  service_account_status: ServiceAccount["status"];
  delegated_user_id: string | null;
  app_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  service_account_created_by: string | null;
  service_account_created_at: Date;
} & ServiceAccountFactsRow;

type SqlRunner = SQL;
type DbCredentialOverviewRow = DbCredentialRow &
  DbKeyStateRow &
  DbCredentialServiceAccountFields &
  AdminOwnerPersonRow & { awaits_app: boolean };

const TOKEN_PREFIX = "cld";
const TOKEN_PATTERN = /^cld_([0-9a-f]{24})_([0-9a-f]{64})$/i;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * The stored digest of a key without scopes has a prefix that older versions of Cloud do not know. They read its missing
 * scopes as an empty list, which would open everything to the key of a person, so the prefix makes them refuse it.
 */
const UNSCOPED_HASH_PREFIX = "unscoped:";
const SECRET_HASH_PATTERN = /^(?:unscoped:)?sha256:([0-9a-f]{64})$/;
const SUCCESS_ACTIVITY_INTERVAL_MS = 60_000;

const isForeignKeyViolation = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; errno?: string };
  return e.code === "23503" || e.errno === "23503";
};

/**
 * Whether the key `c` works, and what stops it, for a query that joins its account as `sa` and the person who owns the
 * account as `du`. Every place that shows, counts or returns a key reads this. It names the reasons in the order in which
 * they last: a revoked key stays revoked, whatever happens to its account.
 */
export const keyStateSql = () => sql`CASE
    WHEN c.status <> 'active' THEN 'revoked'
    WHEN c.expires_at <= now() THEN 'expired'
    WHEN sa.status = 'disabled' THEN 'account_disabled'
    WHEN sa.status <> 'active' THEN 'account_waiting'
    WHEN du.status <> 'active' THEN 'owner_locked'
    WHEN du.account_expires <= now() THEN 'owner_expired'
    ELSE 'active'
  END AS key_state`;

const mapCredential = (row: DbCredentialRow, state: ApiKeyState): ServiceAccountCredential => ({
  id: row.id,
  serviceAccountId: row.service_account_id,
  name: row.name,
  kind: row.kind,
  status: row.status,
  state,
  tokenPrefix: row.token_prefix,
  scopes: row.scopes,
  expiresAt: row.expires_at?.toISOString() ?? null,
  lastUsedAt: row.last_used_at?.toISOString() ?? null,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  revokedAt: row.revoked_at?.toISOString() ?? null,
  revokedBy: row.revoked_by,
});

/** Every account that may hold credentials, and one of a person with rights of its own, which has no kind. */
const mayHoldApiKey = (account: Pick<ServiceAccount, "kind" | "owner" | "access">): boolean =>
  serviceAccountMayHoldCredentials(account.kind) || isOwnAccountOfPerson(account);

const mapServiceAccount = (row: DbCredentialServiceAccountFields): ServiceAccount & ServiceAccountFacts => ({
  id: row.service_account_id,
  name: row.service_account_name,
  kind: row.service_account_kind,
  status: row.service_account_status,
  delegatedUserId: row.delegated_user_id,
  appId: row.app_id,
  resourceType: row.resource_type,
  resourceId: row.resource_id,
  createdBy: row.service_account_created_by,
  createdAt: row.service_account_created_at.toISOString(),
  ...serviceAccountFacts(row),
});

const mapCredentialOverview = (row: DbCredentialOverviewRow): ServiceAccountCredentialOverview => {
  const serviceAccount = mapServiceAccount(row);
  return {
    ...mapCredential(row, row.key_state),
    serviceAccount,
    waitsForApp: row.awaits_app,
    owner: adminServiceAccountOwner(serviceAccount.owner, row),
  };
};

/** What the administration answers about a key. Its scopes are no part of it: the account decides what a key may do. */
export const adminApiKey = ({ serviceAccount, waitsForApp, scopes: _, ...key }: ServiceAccountCredentialOverview): AdminApiKey => ({
  ...key,
  serviceAccount: { id: serviceAccount.id, name: serviceAccount.name, status: serviceAccount.status, waitsForApp },
});

const actorForUser = (user: Pick<User, "id" | "uid" | "provider" | "roles">) => ({
  userId: user.id,
  uid: user.uid,
  provider: user.provider,
  roles: user.roles,
});

const normalizeName = (value: string): string => value.trim();

const parseToken = (token: string): { tokenPrefix: string; secret: string } | null => {
  const match = token.match(TOKEN_PATTERN);
  if (!match) return null;
  return { tokenPrefix: match[1]!.toLowerCase(), secret: match[2]!.toLowerCase() };
};

const generateTokenParts = (): { tokenPrefix: string; secret: string; token: string } => {
  const tokenPrefix = crypto.common.generateKey(12);
  const secret = crypto.common.generateKey(32);
  return { tokenPrefix, secret, token: `${TOKEN_PREFIX}_${tokenPrefix}_${secret}` };
};

// API token secrets carry 256 bits of entropy, so a fast digest is sufficient and avoids password-KDF cost per request.
// Domain-separate models-only keys so older platforms fail verification instead of granting full authority.
const digestApiTokenSecret = (secret: string, scopes: readonly string[] | null): string =>
  createHash("sha256")
    .update(scopes?.includes(AI_INFERENCE_SCOPE) ? `${AI_INFERENCE_SCOPE}:${secret}` : secret)
    .digest("hex");

const hashApiTokenSecret = (secret: string, scopes: readonly string[] | null): string =>
  `${scopes === null ? UNSCOPED_HASH_PREFIX : ""}sha256:${digestApiTokenSecret(secret, scopes)}`;

const verifyApiTokenSecret = async (secret: string, storedHash: string, scopes: readonly string[] | null): Promise<boolean> => {
  const match = storedHash.match(SECRET_HASH_PATTERN);
  if (match) {
    const actual = Buffer.from(digestApiTokenSecret(secret, scopes), "hex");
    const expected = Buffer.from(match[1]!, "hex");
    return timingSafeEqual(actual, expected);
  }

  try {
    return await Bun.password.verify(secret, storedHash);
  } catch {
    return false;
  }
};

const generateUniqueTokenParts = async (db: SqlRunner): Promise<{ tokenPrefix: string; secret: string; token: string }> => {
  for (let i = 0; i < 5; i += 1) {
    const parts = generateTokenParts();
    const [row] = await db<{ exists: boolean }[]>`
      SELECT EXISTS(
        SELECT 1 FROM auth.service_account_credentials WHERE token_prefix = ${parts.tokenPrefix}
      ) AS exists
    `;
    if (!row?.exists) return parts;
  }
  throw new Error("Failed to generate unique API token prefix");
};

export const isApiToken = (token: string | null | undefined): boolean => Boolean(token && TOKEN_PATTERN.test(token));

type NewApiKey = { credential: ServiceAccountCredential; token: string };

const signInMethodUnavailable: ServiceError = {
  code: "SIGN_IN_METHOD_UNAVAILABLE",
  status: 403,
  message: "This sign-in method is unavailable for this account.",
};

/** Runs in the caller's transaction, which must end without a commit when this fails. */
const insertApiToken = async (
  db: SqlRunner,
  params: {
    serviceAccountId: string;
    name: string;
    createdBy?: string | null;
    expiresAt?: string | null;
    scopes: string[] | null;
  },
): Promise<Result<NewApiKey>> => {
  if (!UUID_PATTERN.test(params.serviceAccountId)) return fail(err.notFound("Service account"));
  const [account] = await db<
    (ServiceAccountFactsRow & { kind: ServiceAccount["kind"]; managed: boolean; reserved_account: boolean | null })[]
  >`
    SELECT sa.kind, ${serviceAccountFactsSql()}, ${managedWithoutApiKeysSql()} AS managed,
      ${reservedEmergencyIdentitySql("u")} AS reserved_account
    FROM auth.service_accounts sa LEFT JOIN auth.users u ON u.id = sa.owned_by_user_id
    WHERE sa.id = ${params.serviceAccountId}::uuid FOR SHARE OF sa
  `;
  if (!account || !mayHoldApiKey({ kind: account.kind, ...serviceAccountFacts(account) })) return fail(err.notFound("Service account"));
  // Every function that adds an API key comes here, also for an account that exists already.
  if (account.owned_by_user_id !== null) requireCoreForPerson();
  if (account.managed) return fail(err.forbidden("An app manages this account, so it cannot have an API key"));
  if (account.reserved_account) return fail(signInMethodUnavailable);
  const name = normalizeName(params.name);
  if (!name) return fail(err.badInput("API key name is required"));
  if (name.length > 120) return fail(err.badInput("API key name must be 120 characters or fewer"));

  let expiresAt: Date | null = null;
  if (params.expiresAt) {
    expiresAt = new Date(params.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) return fail(err.badInput("Invalid expiry date"));
    if (expiresAt.getTime() <= Date.now()) return fail(endInPast);
  }

  if (params.scopes !== null && isOwnAccountOfPerson(serviceAccountFacts(account)))
    return fail(err.badInput("The key of a person's account with rights of its own has no scopes"));
  const ofApp = account.owned_by_type === "cloud.app";
  if (ofApp && params.scopes === null) return fail(err.badInput("The key of an app needs scopes"));
  if (!ofApp && (account.owned_by_user_id !== null || account.owned_by_type !== null)) {
    // An older view of the data does not show a key that came after it.
    const [transaction] = await db<{ isolation: string }[]>`SELECT current_setting('transaction_isolation') AS isolation`;
    if (transaction?.isolation !== "read committed")
      throw new Error("Adding an API key to the account of a person or an object needs a READ COMMITTED transaction");
    // The row lock above is shared, so this one decides between two new keys at the same time.
    await lockAccountKeys(db, params.serviceAccountId);
    const [other] = await db`
      SELECT 1 FROM auth.service_account_credentials c
      WHERE c.service_account_id = ${params.serviceAccountId}::uuid AND c.kind = 'api_token' AND c.status = 'active'
        AND (c.expires_at IS NULL OR c.expires_at > now())
        -- Several keys with scopes at one account of an object are from before; its app takes them over.
        AND (c.scopes IS NULL OR ${params.scopes === null}) LIMIT 1
    `;
    if (other) return fail(err.conflict("This account already has a valid API key. Replace that key instead"));
  }

  const parts = await generateUniqueTokenParts(db);
  const secretHash = hashApiTokenSecret(parts.secret, params.scopes);

  try {
    const [row] = await db<DbCredentialRow[]>`
      INSERT INTO auth.service_account_credentials (
        service_account_id,
        name,
        token_prefix,
        secret_hash,
        scopes,
        expires_at,
        created_by
      )
      VALUES (
        ${params.serviceAccountId}::uuid,
        ${name},
        ${parts.tokenPrefix},
        ${secretHash},
        ${params.scopes === null ? null : toPgTextArray(params.scopes)}::text[],
        ${expiresAt},
        ${params.createdBy ?? null}::uuid
      )
      RETURNING id, service_account_id, name, kind, status, token_prefix, scopes, expires_at, last_used_at, created_by, created_at, revoked_at, revoked_by
    `;
    if (!row) return fail(err.internal("Failed to create API key"));
    return ok({ credential: mapCredential(row, "active"), token: parts.token });
  } catch (error) {
    if (isForeignKeyViolation(error)) return fail(err.notFound("Service account"));
    if (isUniqueViolation(error)) return fail(err.conflict("API key already exists"));
    throw error;
  }
};

/** With codes of their own, so that a page and `cld` can say them in the language of the person and name their own field. */
const endInPast: ServiceError = { code: "API_KEY_END_IN_PAST", status: 400, message: "Expiry must be in the future" };
const accountNotActive: ServiceError = { code: "SERVICE_ACCOUNT_NOT_ACTIVE", status: 400, message: "Service account is disabled" };

/** New and replaced keys of one account follow each other. Taken after the row lock of the account. */
const lockAccountKeys = (db: SqlRunner, serviceAccountId: string) =>
  db`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_account_credentials.account:' || ${serviceAccountId}, 0))`;

export const createApiToken = async (
  params: {
    serviceAccountId: string;
    name: string;
    createdBy?: string | null;
    expiresAt?: string | null;
    /** `null`: no scopes, only the access of the account limits the key. An empty list opens nothing. */
    scopes: string[] | null;
  },
  options: { db?: SQL } = {},
): Promise<Result<NewApiKey>> => {
  if (params.scopes?.includes(AI_INFERENCE_SCOPE)) return fail(err.badInput("ai:inference is reserved for models-only personal API keys"));
  const insert = (db: SQL) => insertApiToken(db, params);
  return options.db ? insert(options.db) : sql.begin(insert);
};

/** The browser session of the person, confirmed within the last ten minutes. */
type BrowserSignIn = { userId: string; sid: string };

/** The app proves inside the transaction that the caller may manage the object. It calls no other app and no network. */
type ObjectOwner = {
  type: "resource";
  appId: string;
  resourceType: string;
  resourceId: string;
  /** The person who asks, for the audit log, and the subject whose access to the object counts. */
  actor: User;
  accessSubject: AccessSubject;
  authorize: (db: TransactionSQL) => Promise<Result<unknown>>;
};

/** Whom an account belongs to, with what proves that the caller may give it a key. */
export type ServiceAccountKeyOwner =
  | { type: "person"; user: User; browserSignIn: BrowserSignIn }
  | ObjectOwner
  | { type: "organization"; actor: User };

export type NewServiceAccountOwner =
  | (Extract<ServiceAccountKeyOwner, { type: "person" }> & { access: ServiceAccountAccess })
  | (ObjectOwner & {
      /** Writes the first access of the account into the app's own table. Without it, belonging to the object is the right. */
      grant?: (db: TransactionSQL, account: ServiceAccount) => Promise<Result<unknown>>;
    })
  | Extract<ServiceAccountKeyOwner, { type: "organization" }>;

/** Ends the transaction without a trace; the caller turns it back into the result. */
class KeyRefusedError extends Error {
  constructor(readonly reason: ServiceError) {
    super(reason.message);
  }
}

export const orRefuse = <T>(result: Result<T>): T => {
  if (!result.ok) throw new KeyRefusedError(result.error);
  return result.data;
};

export const refuse = (reason: ServiceError): never => {
  throw new KeyRefusedError(reason);
};

const confirmBrowserSignIn = async (db: SQL, user: User, signIn: BrowserSignIn): Promise<void> => {
  if (signIn.userId !== user.id) return refuse(err.forbidden("The browser sign-in belongs to another account."));
  try {
    const account = await requireConfirmedBrowserSignIn(db, signIn, (code) => {
      throw new ConfirmedBrowserSignInError(code);
    });
    if (hasReservedEmergencyUid(account)) refuse(signInMethodUnavailable);
  } catch (error) {
    if (error instanceof ConfirmedBrowserSignInError) refuse({ code: error.code, status: 403, message: error.message });
    throw error;
  }
};

/**
 * Locks accounts and people in the order that every change of access uses, then checks that the caller may give keys to
 * accounts of this owner. An object is locked last, by the app. Two changes of the same account follow each other.
 */
export const authorizeKeyOwner = async (db: TransactionSQL, owner: ServiceAccountKeyOwner, serviceAccountId?: string): Promise<void> => {
  if (serviceAccountId) await db`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_accounts.change:' || ${serviceAccountId}, 0))`;
  const subject: AccessSubject =
    owner.type === "resource" ? owner.accessSubject : { type: "user", userId: owner.type === "person" ? owner.user.id : owner.actor.id };
  const active = await lockAccessMutationAuthority(
    { subject, ...(serviceAccountId ? { principal: { type: "service_account" as const, serviceAccountId } } : {}) },
    db,
  );
  if (owner.type === "person") await confirmBrowserSignIn(db, owner.user, owner.browserSignIn);
  if (!active) refuse(err.forbidden("This account cannot create new access."));
  if (owner.type === "resource") orRefuse(await owner.authorize(db));
  if (owner.type === "organization" && !(await hasInstallationAdminInTransaction({ kind: "user", user: owner.actor }, db)))
    refuse(err.forbidden("Administrator access required"));
};

const keyActor = (owner: ServiceAccountKeyOwner): User => (owner.type === "person" ? owner.user : owner.actor);

type AuditedChange = {
  action: string;
  actor: User;
  target: { type: "service_account" | "service_account_credential"; id: string | null; label: string | null };
  metadata: Record<string, unknown>;
  requestId?: string | null;
};

/**
 * Commits everything or nothing, also no entry in the audit log that claims success. `run` adds to the entry what only the
 * change knows. End it with `refuse()` or `orRefuse()`: the refusal gets an entry of its own. With `unchanged` it says that
 * nothing had to change, and nothing is written.
 */
export const inAuditedTransaction = async <T>(
  entry: AuditedChange,
  run: (db: TransactionSQL) => Promise<{
    data: T;
    target?: { id: string; label: string | null };
    metadata?: Record<string, unknown>;
    unchanged?: boolean;
  }>,
): Promise<Result<T>> => {
  const { action, requestId } = entry;
  const actor = actorForUser(entry.actor);
  try {
    return await sql.begin(async (db) => {
      const done = await run(db);
      if (done.unchanged) return ok(done.data);
      return audit.recordResult({
        action,
        actor,
        target: { ...entry.target, ...done.target },
        metadata: { ...entry.metadata, ...done.metadata },
        requestId,
        result: ok(done.data),
        db,
      });
    });
  } catch (error) {
    if (isLockConflict(error)) throw new AccessMutationBusyError();
    if (!(error instanceof KeyRefusedError)) throw error;
    return audit.recordResult({ action, actor, target: entry.target, metadata: entry.metadata, requestId, result: fail(error.reason) });
  }
};

const createdKey = ({ credential }: NewApiKey) => ({
  target: { id: credential.id, label: credential.name },
  metadata: { serviceAccountId: credential.serviceAccountId, expiresAt: credential.expiresAt },
});

const createAccount = async (db: SQL, owner: NewServiceAccountOwner, name: string): Promise<Result<ServiceAccount>> => {
  const createdBy = keyActor(owner).id;
  if (owner.type === "person")
    return owner.access === "own"
      ? serviceAccounts.createOwnOfPerson({ name, userId: owner.user.id, createdBy }, { db })
      : serviceAccounts.createUserDelegated({ name, delegatedUserId: owner.user.id, createdBy }, db);
  if (owner.type === "organization") return serviceAccounts.createStandalone({ name, createdBy }, db);
  const { appId, resourceType, resourceId } = owner;
  return serviceAccounts.createResourceBound({ name, appId, resourceType, resourceId, createdBy }, db);
};

type NewServiceAccountWithKey = { owner: NewServiceAccountOwner; name: string; expiresAt?: string | null; requestId?: string | null };

const refusedNewOwner = (owner: NewServiceAccountOwner) =>
  owner.type === "resource" && isAppAccountBinding(owner) ? err.badInput("An app signs in with keys of its own") : null;

const createAccountAndKey = async (
  { owner, name, expiresAt = null, requestId }: NewServiceAccountWithKey,
  modelsOnly = false,
): Promise<Result<NewApiKey>> => {
  const refused = refusedNewOwner(owner);
  if (refused) return fail(refused);
  return inAuditedTransaction(
    {
      action: "service_account_credential.create",
      actor: keyActor(owner),
      target: { type: "service_account_credential", id: null, label: name },
      metadata: {
        kind: "api_token",
        // The key of a person's account with rights of its own opens nothing yet; every other one opens all its owner gave it.
        access: modelsOnly ? "models" : owner.type === "person" && owner.access === "own" ? "own" : "full",
        ...(owner.type === "resource" ? { appId: owner.appId, resourceType: owner.resourceType, resourceId: owner.resourceId } : {}),
      },
      requestId,
    },
    async (db) => {
      await authorizeKeyOwner(db, owner);
      const account = orRefuse(await createAccount(db, owner, name));
      const created = orRefuse(
        await insertApiToken(db, {
          serviceAccountId: account.id,
          name,
          expiresAt,
          createdBy: keyActor(owner).id,
          scopes: modelsOnly ? [AI_INFERENCE_SCOPE] : null,
        }),
      );
      if (owner.type === "resource" && owner.grant) orRefuse(await owner.grant(db, account));
      return { data: created, ...createdKey(created) };
    },
  );
};

/** Creates the account of an object and its first access without a key. `createApiKey()` can give it one later. */
export const createServiceAccountWithoutKey = async (params: {
  owner: Extract<NewServiceAccountOwner, { type: "resource" }>;
  name: string;
  requestId?: string | null;
}): Promise<Result<ServiceAccount>> => {
  const { owner, name, requestId } = params;
  const refused = refusedNewOwner(owner);
  if (refused) return fail(refused);
  const { appId, resourceType, resourceId } = owner;
  return inAuditedTransaction(
    {
      action: "service_account.create",
      actor: owner.actor,
      target: { type: "service_account", id: null, label: name },
      metadata: { appId, resourceType, resourceId },
      requestId,
    },
    async (db) => {
      await authorizeKeyOwner(db, owner);
      const account = orRefuse(await createAccount(db, owner, name));
      if (owner.grant) orRefuse(await owner.grant(db, account));
      return { data: account, target: { id: account.id, label: account.name } };
    },
  );
};

/** Gives an account of an object that has no valid key a new one, without scopes. A key that has expired ends for good. */
export const createApiKey = async (params: {
  serviceAccountId: string;
  owner: Extract<ServiceAccountKeyOwner, { type: "resource" }>;
  expiresAt?: string | null;
  requestId?: string | null;
}): Promise<Result<NewApiKey>> => {
  const { serviceAccountId, owner } = params;
  const { appId, resourceType, resourceId } = owner;
  return inAuditedTransaction(
    {
      action: "service_account_credential.create",
      actor: owner.actor,
      target: { type: "service_account_credential", id: null, label: null },
      metadata: { kind: "api_token", access: "full", serviceAccountId, appId, resourceType, resourceId },
      requestId: params.requestId,
    },
    async (db) => {
      await authorizeKeyOwner(db, owner, serviceAccountId);
      const account = await serviceAccounts.get({ id: serviceAccountId }, db);
      if (!account || !isAccountOfOwner(account, owner)) return refuse(err.notFound("Service account"));
      if (account.status !== "active") return refuse(err.conflict("This service account is not active, so it cannot get an API key"));
      await db`
        UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now(), revoked_by = ${owner.actor.id}::uuid
        WHERE service_account_id = ${serviceAccountId}::uuid AND kind = 'api_token' AND status = 'active' AND expires_at <= now()
      `;
      const created = orRefuse(
        await insertApiToken(db, {
          serviceAccountId,
          name: account.name,
          expiresAt: params.expiresAt,
          createdBy: owner.actor.id,
          scopes: null,
        }),
      );
      return { data: created, ...createdKey(created) };
    },
  );
};

/**
 * Creates an account, its API key and its first access in one transaction. The account carries the name of the key, and
 * the key has no scopes: what it may do stands only in the access of the account. The raw key is returned once.
 */
export const createServiceAccountWithKey = (params: NewServiceAccountWithKey): Promise<Result<NewApiKey>> => createAccountAndKey(params);

/**
 * Replaces the API key of an account created by hand. The old key is refused from the next request on and its live
 * connections end; the account keeps its access everywhere, and the new key keeps the name and the limit of the old one.
 * Without `expiresAt` it also ends when the old one would have. Of two replacements at the same time one is refused.
 */
export const replaceApiKey = async (params: {
  credentialId: string;
  owner: ServiceAccountKeyOwner;
  expiresAt?: string | null;
  requestId?: string | null;
}): Promise<Result<NewApiKey>> => {
  const { credentialId, owner } = params;
  const known = await getOverview({ id: credentialId });
  if (!known || !isAccountOfOwner(known.serviceAccount, owner)) return fail(err.notFound("API key"));
  const replaced = await inAuditedTransaction(
    {
      action: "service_account_credential.replace",
      actor: keyActor(owner),
      target: { type: "service_account_credential", id: null, label: known.name },
      metadata: { kind: "api_token", replacedCredentialId: credentialId },
      requestId: params.requestId,
    },
    async (db) => {
      await authorizeKeyOwner(db, owner, known.serviceAccountId);
      await lockAccountKeys(db, known.serviceAccountId);
      const [account] = await db<{ status: string }[]>`
        SELECT status FROM auth.service_accounts WHERE id = ${known.serviceAccountId}::uuid
      `;
      if (!account) return refuse(err.notFound("API key"));
      if (account.status !== "active") return refuse(accountNotActive);
      const [old] = await db<DbCredentialRow[]>`
        UPDATE auth.service_account_credentials
        SET status = 'revoked', revoked_at = now(), revoked_by = ${keyActor(owner).id}::uuid
        WHERE id = ${credentialId}::uuid AND service_account_id = ${known.serviceAccountId}::uuid
          AND status = 'active' AND kind = 'api_token'
        RETURNING id, service_account_id, name, kind, status, token_prefix, scopes, expires_at,
          last_used_at, created_by, created_at, revoked_at, revoked_by
      `;
      if (!old) return refuse(err.conflict("This API key was already replaced or revoked"));
      const created = orRefuse(
        await insertApiToken(db, {
          serviceAccountId: known.serviceAccountId,
          name: old.name,
          expiresAt: params.expiresAt === undefined ? (old.expires_at?.toISOString() ?? null) : params.expiresAt,
          createdBy: keyActor(owner).id,
          scopes: old.scopes,
        }),
      );
      return { data: created, ...createdKey(created) };
    },
  );
  if (replaced.ok) wakeIdentityAccessChanged();
  return replaced;
};

const isAppAccountBinding = (binding: { appId: string; resourceType: string }): boolean =>
  binding.resourceType === "cloud.app" || `${binding.appId}.${binding.resourceType}` === "cloud.app";

const isAccountOfOwner = (account: ServiceAccount, owner: ServiceAccountKeyOwner): boolean => {
  if (owner.type === "person") return account.owner?.kind === "person" && account.owner.userId === owner.user.id;
  if (owner.type === "organization") return account.owner?.kind === "organization";
  return (
    !isAppAccountBinding(owner) &&
    account.appId === owner.appId &&
    account.resourceType === owner.resourceType &&
    account.resourceId === owner.resourceId
  );
};

/** A new key of a person: with full access or only for AI models, each with an account of its own. */
export const createUserApiToken = async (params: {
  user: User;
  browserSignIn: BrowserSignIn;
  access?: "full" | "models";
  name: string;
  expiresAt?: string | null;
}): Promise<Result<NewApiKey>> =>
  createAccountAndKey(
    {
      owner: { type: "person", user: params.user, browserSignIn: params.browserSignIn, access: "owner" },
      name: params.name,
      expiresAt: params.expiresAt,
    },
    params.access === "models",
  );

export const createResourceApiToken = async (params: {
  serviceAccountId: string;
  actor: User;
  name: string;
  expiresAt?: string | null;
  scopes?: string[];
}): Promise<Result<{ credential: ServiceAccountCredential & { scopes: string[] }; token: string }>> => {
  if (params.scopes?.includes(AI_INFERENCE_SCOPE)) return fail(err.badInput("ai:inference is reserved for models-only personal API keys"));
  const serviceAccount = await serviceAccounts.get({ id: params.serviceAccountId });
  if (!serviceAccount || serviceAccount.kind !== "resource_bound") return fail(err.notFound("Resource service account"));
  if (serviceAccount.status !== "active") return fail(err.badInput("Resource service account is disabled"));

  const scopes = params.scopes ?? [];
  return sql.begin(async (tx) => {
    const issued = await insertApiToken(tx, {
      serviceAccountId: serviceAccount.id,
      name: params.name,
      expiresAt: params.expiresAt,
      createdBy: params.actor.id,
      scopes,
    });
    const result = issued.ok ? ok({ ...issued.data, credential: { ...issued.data.credential, scopes } }) : issued;

    return audit.recordResult({
      action: "service_account_credential.create",
      actor: actorForUser(params.actor),
      target: { type: "service_account_credential", id: result.ok ? result.data.credential.id : null, label: params.name },
      metadata: {
        serviceAccountId: serviceAccount.id,
        kind: "api_token",
        serviceAccountKind: serviceAccount.kind,
        appId: serviceAccount.appId,
        resourceType: serviceAccount.resourceType,
        resourceId: serviceAccount.resourceId,
        expiresAt: params.expiresAt ?? null,
      },
      result,
      db: tx,
    });
  });
};

/** An API key for an account of the organization; the raw token is returned once. */
export const createStandaloneApiToken = async (params: {
  serviceAccountId: string;
  actor: User;
  name: string;
  expiresAt?: string | null;
  /** Only for tests of keys from before, as `access`: a new key has no scopes, and its account alone decides. */
  scopes?: string[];
  access?: "full" | "models";
}): Promise<Result<{ credential: ServiceAccountCredential; token: string }>> => {
  if (params.scopes?.includes(AI_INFERENCE_SCOPE) || (params.access === "models" && params.scopes?.length))
    return fail(err.badInput("Models-only access cannot be combined with general credential scopes"));
  const serviceAccount = await serviceAccounts.get({ id: params.serviceAccountId });
  if (!serviceAccount || !isOrganizationAccount(serviceAccount)) return fail(err.notFound("Service account"));
  if (serviceAccount.status !== "active") return fail(err.badInput("Service account is disabled"));

  return sql.begin(async (tx) => {
    const result = await insertApiToken(tx, {
      serviceAccountId: serviceAccount.id,
      name: params.name,
      expiresAt: params.expiresAt,
      createdBy: params.actor.id,
      scopes: params.access === "models" ? [AI_INFERENCE_SCOPE] : (params.scopes ?? null),
    });

    return audit.recordResult({
      action: "service_account_credential.create",
      actor: actorForUser(params.actor),
      target: { type: "service_account_credential", id: result.ok ? result.data.credential.id : null, label: params.name },
      metadata: {
        serviceAccountId: serviceAccount.id,
        kind: "api_token",
        access: params.access ?? "full",
        expiresAt: params.expiresAt ?? null,
      },
      result,
      db: tx,
    });
  });
};

export const listForDelegatedUser = async (params: { userId: string }): Promise<ServiceAccountCredential[]> => {
  const rows = await sql<(DbCredentialRow & DbKeyStateRow)[]>`
    SELECT c.id, c.service_account_id, c.name, c.kind, c.status, c.token_prefix, c.scopes, c.expires_at,
      c.last_used_at, c.created_by, c.created_at, c.revoked_at, c.revoked_by, ${keyStateSql()}
    FROM auth.service_account_credentials c
    JOIN auth.service_accounts sa ON sa.id = c.service_account_id
    JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE c.kind = 'api_token' AND sa.kind = 'user_delegated'
      AND sa.delegated_user_id = ${params.userId}::uuid
      AND c.status = 'active'
    ORDER BY c.created_at DESC
  `;
  return rows.map((row) => mapCredential(row, row.key_state));
};

type OwnAccountRow = {
  id: string;
  name: string;
  status: ServiceAccount["status"];
  created_at: Date;
  key_id: string | null;
  key_state: ApiKeyState | null;
  key_created_at: Date | null;
  key_expires_at: Date | null;
  key_last_used_at: Date | null;
};

/** The accounts of this person with rights of their own, oldest first, each with its newest key that is not revoked. */
const readOwnAccounts = async (db: SQL, userId: string, only: { id: string } | PaginationParams): Promise<PersonServiceAccount[]> => {
  const rows = await db<OwnAccountRow[]>`
    SELECT sa.id, sa.name, sa.status, sa.created_at, key.id AS key_id, key.key_state, key.created_at AS key_created_at,
      key.expires_at AS key_expires_at, key.last_used_at AS key_last_used_at
    FROM auth.service_accounts sa
    JOIN auth.users du ON du.id = sa.owned_by_user_id
    LEFT JOIN LATERAL (
      SELECT c.id, c.created_at, c.expires_at, c.last_used_at, ${keyStateSql()} FROM auth.service_account_credentials c
      WHERE c.service_account_id = sa.id AND c.kind = 'api_token' AND c.status = 'active'
      ORDER BY (c.expires_at <= now()) IS TRUE, c.created_at DESC, c.id LIMIT 1
    ) key ON true
    WHERE sa.owned_by_user_id = ${userId}::uuid AND ${ownAccountOfPersonSql()}
      AND ${"id" in only ? db`sa.id = ${only.id}::uuid` : db`TRUE`}
    ORDER BY sa.created_at, sa.id
    ${"id" in only ? db`` : db`LIMIT ${only.perPage} OFFSET ${only.offset}`}
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    access: "own",
    status: row.status,
    key: row.key_id
      ? {
          id: row.key_id,
          state: row.key_state!,
          createdAt: row.key_created_at!.toISOString(),
          expiresAt: row.key_expires_at?.toISOString() ?? null,
          lastUsedAt: row.key_last_used_at?.toISOString() ?? null,
        }
      : null,
    createdAt: row.created_at.toISOString(),
  }));
};

export const listOwnAccounts = async (params: {
  userId: string;
  page: PaginationParams;
}): Promise<{ items: PersonServiceAccount[]; total: number }> => {
  const [count] = await sql<{ total: number }[]>`SELECT count(*)::int AS total FROM auth.service_accounts sa
    WHERE sa.owned_by_user_id = ${params.userId}::uuid AND ${ownAccountOfPersonSql()}`;
  return { items: await readOwnAccounts(sql, params.userId, params.page), total: count?.total ?? 0 };
};

export const listOverview = async (config?: {
  pagination?: PageParams;
  filter?: {
    search?: string;
    automatic?: "hide" | "include";
    /** Whose keys an administrator lists. */
    owner?: AdminServiceAccountOwnerKind;
    /**
     * Also the accounts of people with rights of their own. Only for the administration: everybody else, an application
     * included, leaves them out. No other filter brings them in, also not the ID of such an account.
     */
    ownAccountsOfPeople?: "include";
    /** One stored kind, or several, for an app that lists the keys of its own objects. */
    serviceAccountKind?: ServiceAccountKind | readonly ServiceAccountKind[];
    credentialStatus?: ServiceAccountCredentialStatus;
    userId?: string;
    appId?: string;
    resourceType?: string;
    resourceId?: string;
    serviceAccountId?: string;
  };
}): Promise<Paginated<ServiceAccountCredentialOverview> & { hiddenAutomaticCount?: number }> => {
  const page = Math.max(1, config?.pagination?.page ?? 1);
  const perPage = Math.max(1, Math.min(config?.pagination?.perPage ?? 100, 500));
  const offset = (page - 1) * perPage;
  const search = config?.filter?.search?.trim() || null;
  const kindFilter = config?.filter?.serviceAccountKind;
  const serviceAccountId = config?.filter?.serviceAccountId ?? null;
  const ownerFilter = config?.filter?.owner;
  const ownerMatches =
    ownerFilter === undefined
      ? sql`TRUE`
      : { person: sql`sa.owned_by_user_id IS NOT NULL`, object: sql`sa.owned_by_type IS NOT NULL`, organization: organizationAccountSql() }[
          ownerFilter
        ];
  // The accounts of people with rights of their own stay out of a list that does not ask for them, also when it names one.
  const kindMatches =
    kindFilter === undefined
      ? config?.filter?.ownAccountsOfPeople === "include"
        ? sql`TRUE`
        : sql`NOT ${ownAccountOfPersonSql()}`
      : sql`sa.kind = ANY(${toPgTextArray(typeof kindFilter === "string" ? [kindFilter] : [...kindFilter])}::text[])`;
  const credentialStatus = config?.filter?.credentialStatus ?? null;
  const userId = config?.filter?.userId ?? null;
  const appId = config?.filter?.appId ?? null;
  const resourceType = config?.filter?.resourceType ?? null;
  const resourceId = config?.filter?.resourceId ?? null;

  const hideAutomatic = config?.filter?.automatic === "hide";
  // Remove this predicate when runtime keys are no longer issued (step 8).
  const automatic = sql`EXISTS (
    SELECT 1 FROM auth.app_workload_instances i
    WHERE i.credential_id = c.id OR i.previous_credential_id = c.id
  )`;

  const [countRow] = await sql<{ count: string; automatic_count: string }[]>`
    SELECT COUNT(*)::text AS count,
      ${hideAutomatic ? sql`COUNT(*) FILTER (WHERE ${automatic})` : sql`0`}::text AS automatic_count
    FROM auth.service_account_credentials c
    JOIN auth.service_accounts sa ON sa.id = c.service_account_id
    LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE c.kind = 'api_token' AND ${kindMatches} AND ${ownerMatches}
      AND (${credentialStatus}::text IS NULL OR c.status = ${credentialStatus})
      AND (${userId}::uuid IS NULL OR sa.owned_by_user_id = ${userId}::uuid)
      AND (${serviceAccountId}::uuid IS NULL OR sa.id = ${serviceAccountId}::uuid)
      AND (${appId}::text IS NULL OR sa.app_id = ${appId})
      AND (${resourceType}::text IS NULL OR sa.resource_type = ${resourceType})
      AND (${resourceId}::text IS NULL OR sa.resource_id = ${resourceId})
      AND (
        ${search}::text IS NULL
        OR c.name ILIKE '%' || ${search} || '%'
        OR c.token_prefix ILIKE '%' || ${search} || '%'
        OR sa.name ILIKE '%' || ${search} || '%'
        OR du.uid ILIKE '%' || ${search} || '%'
        OR du.display_name ILIKE '%' || ${search} || '%'
        OR du.mail ILIKE '%' || ${search} || '%'
        OR sa.app_id ILIKE '%' || ${search} || '%'
        OR sa.resource_type ILIKE '%' || ${search} || '%'
        OR sa.resource_id ILIKE '%' || ${search} || '%'
      )
  `;

  const rows = await sql<DbCredentialOverviewRow[]>`
    SELECT
      c.id,
      c.service_account_id,
      c.name,
      c.kind,
      c.status,
      c.token_prefix,
      c.scopes,
      c.expires_at,
      c.last_used_at,
      c.created_by,
      c.created_at,
      c.revoked_at,
      c.revoked_by,
      sa.name AS service_account_name,
      sa.kind AS service_account_kind,
      sa.status AS service_account_status,
      sa.delegated_user_id,
      sa.app_id,
      sa.resource_type,
      sa.resource_id,
      sa.created_by AS service_account_created_by,
      sa.created_at AS service_account_created_at,
      sa.awaits_app,
      ${keyStateSql()},
      ${serviceAccountFactsSql()},
      du.uid AS delegated_uid,
      du.display_name AS delegated_display_name,
      du.mail AS delegated_mail
    FROM auth.service_account_credentials c
    JOIN auth.service_accounts sa ON sa.id = c.service_account_id
    LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE c.kind = 'api_token' AND ${kindMatches} AND ${ownerMatches}
      AND (${credentialStatus}::text IS NULL OR c.status = ${credentialStatus})
      AND (${userId}::uuid IS NULL OR sa.owned_by_user_id = ${userId}::uuid)
      AND (${serviceAccountId}::uuid IS NULL OR sa.id = ${serviceAccountId}::uuid)
      AND (${appId}::text IS NULL OR sa.app_id = ${appId})
      AND (${resourceType}::text IS NULL OR sa.resource_type = ${resourceType})
      AND (${resourceId}::text IS NULL OR sa.resource_id = ${resourceId})
      AND (
        ${search}::text IS NULL
        OR c.name ILIKE '%' || ${search} || '%'
        OR c.token_prefix ILIKE '%' || ${search} || '%'
        OR sa.name ILIKE '%' || ${search} || '%'
        OR du.uid ILIKE '%' || ${search} || '%'
        OR du.display_name ILIKE '%' || ${search} || '%'
        OR du.mail ILIKE '%' || ${search} || '%'
        OR sa.app_id ILIKE '%' || ${search} || '%'
        OR sa.resource_type ILIKE '%' || ${search} || '%'
        OR sa.resource_id ILIKE '%' || ${search} || '%'
      )
      AND ${hideAutomatic ? sql`NOT ${automatic}` : sql`TRUE`}
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${perPage}
    OFFSET ${offset}
  `;

  const hiddenAutomaticCount = Number.parseInt(countRow?.automatic_count ?? "0", 10);
  const total = Number.parseInt(countRow?.count ?? "0", 10) - hiddenAutomaticCount;
  return {
    ...(hideAutomatic ? { hiddenAutomaticCount } : {}),
    items: rows.map(mapCredentialOverview),
    page,
    perPage,
    total,
    hasNext: page * perPage < total,
  };
};

export const getOverview = async (params: { id: string }): Promise<ServiceAccountCredentialOverview | null> => {
  if (!UUID_PATTERN.test(params.id)) return null;
  const [row] = await sql<DbCredentialOverviewRow[]>`
    SELECT
      c.id,
      c.service_account_id,
      c.name,
      c.kind,
      c.status,
      c.token_prefix,
      c.scopes,
      c.expires_at,
      c.last_used_at,
      c.created_by,
      c.created_at,
      c.revoked_at,
      c.revoked_by,
      sa.name AS service_account_name,
      sa.kind AS service_account_kind,
      sa.status AS service_account_status,
      sa.delegated_user_id,
      sa.app_id,
      sa.resource_type,
      sa.resource_id,
      sa.created_by AS service_account_created_by,
      sa.created_at AS service_account_created_at,
      sa.awaits_app,
      ${keyStateSql()},
      ${serviceAccountFactsSql()},
      du.uid AS delegated_uid,
      du.display_name AS delegated_display_name,
      du.mail AS delegated_mail
    FROM auth.service_account_credentials c
    JOIN auth.service_accounts sa ON sa.id = c.service_account_id
    LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
    WHERE c.kind = 'api_token' AND c.id = ${params.id}::uuid
    LIMIT 1
  `;
  return row ? mapCredentialOverview(row) : null;
};

/** First the account, then its keys, as everywhere else: ending two keys of one account at the same time cannot block. */
const lockPersonAccount = (db: SQL, credentialId: string) => db`
  SELECT sa.id FROM auth.service_accounts sa
  WHERE sa.id = (SELECT service_account_id FROM auth.service_account_credentials WHERE id = ${credentialId}::uuid)
    AND sa.account_access = 'owner' FOR UPDATE
`;

/**
 * The account of a personal key exists only for that key, so it ends with it. It stays in the database, disabled, so that
 * a history can still show its name. The one account of a person from before ends with the last of its keys.
 */
const disableAccountWithoutKey = async (db: SQL, serviceAccountId: string, actor: User | null): Promise<void> => {
  const [account] = await db<{ name: string }[]>`
    UPDATE auth.service_accounts sa SET status = 'disabled'
    WHERE sa.id = ${serviceAccountId}::uuid AND sa.status = 'active' AND sa.account_access = 'owner' AND sa.managed_by_app IS NULL
      AND NOT EXISTS (SELECT 1 FROM auth.service_account_credentials c WHERE c.service_account_id = sa.id AND c.status = 'active')
    RETURNING sa.name
  `;
  if (!account) return;
  await audit.record(
    {
      action: "service_account.disable",
      outcome: "allowed",
      actor: actor ? actorForUser(actor) : null,
      target: { type: "service_account", id: serviceAccountId, label: account.name },
      metadata: { serviceAccountId, status: "disabled" },
    },
    db,
  );
};

/**
 * `accounts` selects the accounts `sa` of this person whose keys the caller means. Any other key is not found, whether it
 * exists or not. `answer` reads in the same transaction what the caller gets back.
 */
const endKeyOfPerson = async <T>(
  { credentialId, user }: { credentialId: string; user: User },
  accounts: SQLQuery,
  answer: (tx: SQL, serviceAccountId: string) => Promise<T>,
): Promise<Result<T>> => {
  if (!UUID_PATTERN.test(credentialId)) return fail(err.notFound("API key"));

  const revoked = await sql.begin(async (tx) => {
    await lockPersonAccount(tx, credentialId);
    const [row] = await tx<DbCredentialRow[]>`
      UPDATE auth.service_account_credentials c
      SET status = 'revoked',
        revoked_at = now(),
        revoked_by = ${user.id}::uuid
      FROM auth.service_accounts sa
      WHERE c.id = ${credentialId}::uuid
        AND c.service_account_id = sa.id
        AND ${accounts}
        AND c.status = 'active'
      RETURNING c.id, c.service_account_id, c.name, c.kind, c.status, c.token_prefix, c.scopes, c.expires_at,
        c.last_used_at, c.created_by, c.created_at, c.revoked_at, c.revoked_by
    `;

    if (row) await disableAccountWithoutKey(tx, row.service_account_id, user);
    const result: Result<T> = row ? ok(await answer(tx, row.service_account_id)) : fail(err.notFound("API key"));
    return audit.recordResult({
      action: "service_account_credential.revoke",
      actor: actorForUser(user),
      target: { type: "service_account_credential", id: credentialId, label: row?.name ?? null },
      metadata: { serviceAccountId: row?.service_account_id ?? null },
      result,
      db: tx,
    });
  });
  if (revoked.ok) wakeIdentityAccessChanged();
  return revoked;
};

export const revokeForDelegatedUser = (params: { credentialId: string; user: User }): Promise<Result<void>> =>
  endKeyOfPerson(params, sql`sa.kind = 'user_delegated' AND sa.delegated_user_id = ${params.user.id}::uuid`, async () => undefined);

/**
 * Ends the key of an account of this person with rights of its own. The account stays, with its name, its access and a block
 * by an administrator. Without a key nobody signs in with it.
 */
export const revokeKeyOfOwnAccount = async (params: {
  serviceAccountId: string;
  credentialId: string;
  user: User;
}): Promise<Result<PersonServiceAccount>> => {
  const { serviceAccountId, user } = params;
  if (!UUID_PATTERN.test(serviceAccountId)) return fail(err.notFound("API key"));
  return endKeyOfPerson(
    params,
    sql`sa.id = ${serviceAccountId}::uuid AND sa.owned_by_user_id = ${user.id}::uuid AND ${ownAccountOfPersonSql()}`,
    async (tx, id) => {
      const [account] = await readOwnAccounts(tx, user.id, { id });
      if (!account) throw new Error("The account of the ended key is missing");
      return account;
    },
  );
};

type RevokeCredentialInput =
  | { credentialId: string; actor: User; system?: never }
  | { credentialId: string; actor?: never; system: { service: string; reason: string } };

export const revoke = async (params: RevokeCredentialInput, options: { db?: SQL } = {}): Promise<Result<void>> => {
  if (!UUID_PATTERN.test(params.credentialId)) return fail(err.notFound("API key"));

  const run = async (db: SQL, credentialId = params.credentialId): Promise<Result<void>> => {
    const [row] = await db<DbCredentialRow[]>`
      UPDATE auth.service_account_credentials
      SET status = 'revoked',
        revoked_at = now(),
        revoked_by = ${params.actor?.id ?? null}::uuid
      WHERE id = ${credentialId}::uuid
        AND status = 'active' AND kind = 'api_token'
      RETURNING id, service_account_id, name, kind, status, token_prefix, scopes, expires_at,
        last_used_at, created_by, created_at, revoked_at, revoked_by
    `;

    const [existing] = row
      ? [row]
      : await db<DbCredentialRow[]>`
          SELECT id, service_account_id, name, kind, status, token_prefix, scopes, expires_at,
            last_used_at, created_by, created_at, revoked_at, revoked_by
          FROM auth.service_account_credentials
          WHERE id = ${credentialId}::uuid AND kind = 'api_token'
          LIMIT 1
        `;
    if (row) await disableAccountWithoutKey(db, row.service_account_id, params.actor ?? null);
    const result = row || existing?.status === "revoked" ? ok() : fail(err.notFound("API key"));
    return audit.recordResult({
      action: "service_account_credential.revoke",
      actor: params.actor ? actorForUser(params.actor) : null,
      target: { type: "service_account_credential", id: credentialId, label: row?.name ?? existing?.name ?? null },
      metadata: {
        serviceAccountId: row?.service_account_id ?? existing?.service_account_id ?? null,
        ...(params.actor ? { adminAction: true } : { provenance: "system", service: params.system.service, reason: params.system.reason }),
      },
      result,
      db,
    });
  };
  const revokeWithWorkload = async (db: SQL): Promise<Result<void>> => {
    if (params.actor) {
      const [instance] = await db<{ app_id: string; instance_id: string; service_account_id: string }[]>`
        SELECT i.app_id, i.instance_id, c.service_account_id FROM auth.app_workload_instances i
        JOIN auth.service_account_credentials c ON c.id = i.credential_id
        WHERE i.credential_id = ${params.credentialId}::uuid OR i.previous_credential_id = ${params.credentialId}::uuid
      `;
      if (instance) {
        // Same lock order as Core rotation. Resolve the latest generation *after* waiting,
        // so an admin revoking the displayed token also revokes an overlapping rotation.
        await db`SELECT id FROM auth.service_accounts WHERE id = ${instance.service_account_id}::uuid FOR UPDATE`;
        // The account is the durable app-wide off switch, including future process instances.
        await db`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${instance.service_account_id}::uuid`;
        await audit.record(
          {
            action: "service_account.disable",
            outcome: "allowed",
            actor: actorForUser(params.actor),
            target: { type: "service_account", id: instance.service_account_id },
            metadata: { appId: instance.app_id, serviceAccountId: instance.service_account_id, status: "disabled" },
          },
          db,
        );
        const [current] = await db<{ credential_id: string; previous_credential_id: string | null }[]>`
          SELECT credential_id, previous_credential_id FROM auth.app_workload_instances
          WHERE app_id = ${instance.app_id} AND instance_id = ${instance.instance_id}
        `;
        if (current) {
          for (const credentialId of [current.credential_id, current.previous_credential_id]) {
            if (!credentialId) continue;
            const result = await run(db, credentialId);
            if (!result.ok) return result;
          }
          return ok();
        }
      }
    }
    await lockPersonAccount(db, params.credentialId);
    return run(db);
  };
  // Only app workload keys end inside a caller's transaction (their rotation and release, and a pulse source's unused
  // key). Request authentication accepts workload keys only at Core's own authority routes, which hold no live
  // channel, so these do not wake.
  if (options.db) return revokeWithWorkload(options.db);
  const revoked = await sql.begin(revokeWithWorkload);
  if (revoked.ok) wakeIdentityAccessChanged();
  return revoked;
};

const findActiveByTokenPrefix = async (tokenPrefix: string): Promise<DbCredentialWithSecretRow | null> => {
  const [row] = await sql<DbCredentialWithSecretRow[]>`
    SELECT
      c.id,
      c.service_account_id,
      c.name,
      c.kind,
      c.status,
      c.token_prefix,
      c.secret_hash,
      c.scopes,
      c.expires_at,
      c.last_used_at,
      (
        c.last_used_at IS NULL
        OR c.last_used_at < now() - (${SUCCESS_ACTIVITY_INTERVAL_MS} * interval '1 millisecond')
      ) AS activity_due,
      c.created_by,
      c.created_at,
      c.revoked_at,
      c.revoked_by,
      sa.name AS service_account_name,
      sa.title AS service_account_title,
      sa.avatar_hash AS service_account_avatar_hash,
      sa.kind AS service_account_kind,
      sa.status AS service_account_status,
      sa.delegated_user_id,
      sa.app_id,
      sa.resource_type,
      sa.resource_id,
      sa.created_by AS service_account_created_by,
      sa.created_at AS service_account_created_at,
      ${serviceAccountFactsSql()},
      ${serviceAccountOwnerSql()}
    FROM auth.service_account_credentials c
    JOIN auth.service_accounts sa ON sa.id = c.service_account_id
    ${serviceAccountOwnerJoin()}
    WHERE c.token_prefix = ${tokenPrefix}
      AND c.status = 'active'
      AND sa.status = 'active'
      AND (c.expires_at IS NULL OR c.expires_at > now())
    LIMIT 1
  `;
  return row ?? null;
};

const recordSuccessfulAuthentication = async (params: {
  row: DbCredentialWithSecretRow;
  secret: string;
  serviceAccount: ServiceAccount;
  delegatedUser: User | null;
}): Promise<void> => {
  const upgradedSecretHash = SECRET_HASH_PATTERN.test(params.row.secret_hash) ? null : hashApiTokenSecret(params.secret, params.row.scopes);
  if (!upgradedSecretHash && !params.row.activity_due) return;

  if (upgradedSecretHash) {
    await sql`
      UPDATE auth.service_account_credentials
      SET secret_hash = ${upgradedSecretHash}
      WHERE id = ${params.row.id}::uuid
        AND status = 'active'
        AND secret_hash = ${params.row.secret_hash}
    `;
  }
  if (!params.row.activity_due) return;

  await sql.begin(async (tx) => {
    // Authentication telemetry is best-effort under contention. SKIP LOCKED
    // keeps one replica from queuing live requests behind another replica.
    const [activity] = await tx<{ last_used_at: Date }[]>`
      WITH claimed AS (
        SELECT id
        FROM auth.service_account_credentials
        WHERE id = ${params.row.id}::uuid
          AND status = 'active'
          AND (
            last_used_at IS NULL
            OR last_used_at < now() - (${SUCCESS_ACTIVITY_INTERVAL_MS} * interval '1 millisecond')
          )
        FOR UPDATE SKIP LOCKED
      )
      UPDATE auth.service_account_credentials
      SET last_used_at = now()
      FROM claimed
      WHERE auth.service_account_credentials.id = claimed.id
      RETURNING auth.service_account_credentials.last_used_at
    `;
    if (!activity) return;

    await audit.record(
      {
        action: "service_account_credential.authenticate",
        outcome: "allowed",
        actor: params.delegatedUser ? actorForUser(params.delegatedUser) : null,
        target: { type: "service_account_credential", id: params.row.id, label: params.row.name },
        metadata: {
          serviceAccountId: params.row.service_account_id,
          serviceAccountKind: params.serviceAccount.kind,
        },
      },
      tx,
    );
  });
};

const pendingSecretVerifications = new Map<string, Promise<boolean>>();

const verifyApiTokenSecretOnce = async (secret: string, row: DbCredentialWithSecretRow): Promise<boolean> => {
  const key = `${row.id}:${row.secret_hash}:${hashApiTokenSecret(secret, row.scopes)}`;
  let pending = pendingSecretVerifications.get(key);
  if (!pending) {
    pending = verifyApiTokenSecret(secret, row.secret_hash, row.scopes);
    pendingSecretVerifications.set(key, pending);
  }
  try {
    return await pending;
  } finally {
    if (pendingSecretVerifications.get(key) === pending) pendingSecretVerifications.delete(key);
  }
};

const recordDeniedAuthentication = async (params: {
  reason: string;
  tokenPrefix: string;
  row?: DbCredentialWithSecretRow;
}): Promise<null> => {
  await audit.record({
    action: "service_account_credential.authenticate",
    outcome: "denied",
    ...(params.row ? { target: { type: "service_account_credential" as const, id: params.row.id, label: params.row.name } } : {}),
    reason: params.reason,
    metadata: {
      tokenPrefix: params.tokenPrefix,
      ...(params.row ? { serviceAccountId: params.row.service_account_id } : {}),
    },
  });
  return null;
};

export const authenticateApiToken = async (token: string): Promise<AuthenticatedServiceAccountCredential | null> => {
  const parsed = parseToken(token);
  if (!parsed) return null;

  let row = await findActiveByTokenPrefix(parsed.tokenPrefix);
  if (!row) {
    return recordDeniedAuthentication({
      reason: "API key not found, inactive, or expired",
      tokenPrefix: parsed.tokenPrefix,
    });
  }
  if (!(await verifyApiTokenSecretOnce(parsed.secret, row))) {
    return recordDeniedAuthentication({
      reason: "Invalid API key secret",
      tokenPrefix: parsed.tokenPrefix,
      row,
    });
  }

  // Verification may be expensive. Refresh authorization afterwards so a
  // request cannot join work that began before a credential was revoked.
  const current = await findActiveByTokenPrefix(parsed.tokenPrefix);
  if (!current || current.id !== row.id) {
    return recordDeniedAuthentication({
      reason: "API key not found, inactive, or expired",
      tokenPrefix: parsed.tokenPrefix,
      row,
    });
  }
  if (current.secret_hash !== row.secret_hash && !(await verifyApiTokenSecretOnce(parsed.secret, current))) {
    return recordDeniedAuthentication({
      reason: "Invalid API key secret",
      tokenPrefix: parsed.tokenPrefix,
      row: current,
    });
  }
  row = current;

  const stored = mapServiceAccount(row);
  if (!mayHoldApiKey(stored)) return null;
  const ownerPerson = isOwnAccountOfPerson(stored) ? await currentOwnerPerson(row) : undefined;
  if (ownerPerson === null) {
    return recordDeniedAuthentication({
      reason: "The person who owns the account may not sign in",
      tokenPrefix: parsed.tokenPrefix,
      row,
    });
  }
  const serviceAccount = {
    ...stored,
    title: row.service_account_title,
    avatarHash: row.service_account_avatar_hash,
    ...(ownerPerson ? { ownerPerson } : {}),
  };
  // Only an account with access `owner` acts with the rights of a person; everything else has its own.
  const { owner, access } = serviceAccount;
  const delegatedUser = access === "owner" && owner.kind === "person" ? await accounts.users.get({ id: owner.userId }) : null;
  if (delegatedUser && hasReservedEmergencyUid(delegatedUser)) return null;
  if (delegatedUser && !(await isAccountAllowed(delegatedUser))) return null;
  if (access === "owner" && !delegatedUser) {
    return recordDeniedAuthentication({
      reason: "Delegated user is missing",
      tokenPrefix: parsed.tokenPrefix,
      row,
    });
  }

  await recordSuccessfulAuthentication({ row, secret: parsed.secret, serviceAccount, delegatedUser });

  return {
    credential: mapCredential({ ...row, last_used_at: new Date() }, "active"),
    serviceAccount,
    delegatedUser,
  };
};

export const serviceAccountCredentials = {
  isApiToken,
  createServiceAccountWithKey,
  replaceApiKey,
  createApiToken,
  createUserApiToken,
  createResourceApiToken,
  createStandaloneApiToken,
  listForDelegatedUser,
  listOverview,
  getOverview,
  adminApiKey,
  revokeForDelegatedUser,
  revoke,
  authenticateApiToken,
};

import { isAccountAllowed } from "./account-category-policy";
