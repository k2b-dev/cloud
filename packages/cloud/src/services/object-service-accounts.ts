import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import { withTransaction } from "../_internal/sql-transaction";
import { type CloudResourceRef, CloudResourceRefSchema, cloudResourceRefAppId } from "../contracts/capabilities";
import type {
  ObjectServiceAccountLevel,
  ObjectServiceAccountsDeclaration,
  ServiceAccountObject,
} from "../contracts/object-service-accounts";
import type { SaveServiceAccountAvatar } from "../contracts/profile";
import type { ApiKeyState, PaginationParams, User } from "../contracts/shared";
import { wakeIdentityAccessChanged } from "../events/app-access";
import { sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { requestCaller } from "../server/caller";
import { actorCredentialScopeCeiling, hasCredentialScope } from "../server/credential-scope";
import type { RequestAuthority } from "../server/middleware/auth";
import { clearServiceAccountAvatarIn, getServiceAccountAvatarState, updateServiceAccountAvatarIn } from "./accounts/avatar";
import { type AuditTarget, audit } from "./audit";
import { auditActorOf } from "./audit/actor";
import { busyOnLockConflict, isLockConflict, isObjectEndedError } from "./resource-end";
import {
  authorizeKeyOwner,
  createApiKey,
  createServiceAccountWithKey,
  createServiceAccountWithoutKey,
  inAuditedTransaction,
  keyStateSql,
  orRefuse,
  refuse,
  replaceApiKey,
  type ServiceAccountCredential,
} from "./service-account-credentials";
import type { ServiceAccountStatus } from "./service-accounts";

/** One type of an application, from its declaration. Nothing of it comes from a request. */
export type ObjectServiceAccountType = { appId: string; localType: string; declaration: ObjectServiceAccountsDeclaration };
export type ObjectServiceAccountCaller = { authority: RequestAuthority; locale?: string; requestId?: string | null };

/** What a person who manages the object sees of one account. Never a secret or a hash of one. */
export type ObjectServiceAccount = {
  id: string;
  name: string;
  avatarHash: string | null;
  /** The level at this object. Null while the account has no grant here. */
  level: ObjectServiceAccountLevel | null;
  status: ServiceAccountStatus;
  key: { id: string; state: ApiKeyState; createdAt: string; expiresAt: string | null; lastUsedAt: string | null } | null;
  /** Null for an account created by hand. Cloud or the application looks after the others, so here they are read-only. */
  managedBy: {
    appId: string;
    for: CloudResourceRef | null;
    /** When the Code behind the account last ran. Null for every other account, and while Cloud has no run on record. */
    lastRunAt: string | null;
  } | null;
  createdAt: string;
};

/** The same answer for an object that does not exist, has ended, or is hidden from the caller. */
const objectNotFound = () => err.notFound("Object");
const accountNotFound = () => err.notFound("Service account");
const mustManage = () => err.forbidden("Only a person who manages this object can use its service accounts.");
const managedElsewhere = (): ServiceError => ({
  code: "SERVICE_ACCOUNT_MANAGED",
  status: 403,
  message: "Cloud or the application looks after this service account, so it cannot be changed here.",
});
const keyCannotChangeKeys = (): ServiceError => ({
  code: "API_KEY_CANNOT_CHANGE_KEYS",
  status: 403,
  message: "An API key cannot create, replace or delete an API key, and it cannot delete a service account. Sign in as a person.",
});
/** Says only what the sign-in lacks. Everybody with such a sign-in reads it, whatever they may do at the object. */
const signInTooWeak = (): ServiceError => ({
  code: "ADMIN_SCOPE_REQUIRED",
  status: 403,
  message: "This sign-in cannot manage service accounts. Sign in with the OAuth scope admin.",
});
const levelNotOffered = () => err.badInput("This level is not available for service accounts of this object.");

/** What a call does. The answers for a sign-in depend on it. */
type Purpose = "read" | "change" | "change keys";

/**
 * Only a person who signs in directly, with a sign-in that may manage. A service account never gets this far, whatever it
 * may do at the object. This comes before every question about the object, so no answer here says anything about it.
 * The routes leave the scope of a change to this function.
 */
const personWhoAsks = ({ appId }: ObjectServiceAccountType, { authority }: ObjectServiceAccountCaller, purpose: Purpose): Result<User> => {
  const { person, credential, relayedBy } = requestCaller(authority);
  if (!person || !credential || relayedBy || authority.accessSubject.type !== "user" || authority.accessSubject.userId !== person.id)
    return fail(mustManage());
  // As for every route that changes something, a scope of one application is not enough for a change.
  const mayManage =
    actorCredentialScopeCeiling(authority, appId) === "admin" &&
    (purpose === "read" || hasCredentialScope(authority, appId, "write", "admin"));
  if (!mayManage) return fail(credential.kind === "oauth" ? signInTooWeak() : mustManage());
  if (purpose === "change keys" && credential.kind === "api_key") return fail(keyCannotChangeKeys());
  return ok(person);
};

const objectOf = ({ appId, localType }: ObjectServiceAccountType, id: string): ServiceAccountObject => ({
  id,
  ref: { type: `${appId}.${localType}`, id },
});

const authorizeObject = async (
  tx: TransactionSQL,
  type: ObjectServiceAccountType,
  object: ServiceAccountObject,
  caller: ObjectServiceAccountCaller,
): Promise<Result<void>> => {
  const found = await type.declaration.authorize(tx, object, { authority: caller.authority, locale: caller.locale });
  if (!found.ok) return fail(found.error.status === 404 ? objectNotFound() : found.error);
  // A uuid column also finds an id in capitals. An account with that spelling would not end with its object.
  if (!found.data || found.data.id !== object.id || found.data.level === "none") return fail(objectNotFound());
  return found.data.level === "admin" ? ok() : fail(mustManage());
};

const ownerFor = (type: ObjectServiceAccountType, object: ServiceAccountObject, caller: ObjectServiceAccountCaller, actor: User) => ({
  type: "resource" as const,
  appId: type.appId,
  resourceType: type.localType,
  resourceId: object.id,
  actor,
  accessSubject: caller.authority.accessSubject,
  authorize: (tx: TransactionSQL) => authorizeObject(tx, type, object, caller),
});

type AccountRow = {
  id: string;
  name: string;
  avatar_hash: string | null;
  status: ServiceAccountStatus;
  managed_by_app: string | null;
  managed_for_type: string | null;
  managed_for_id: string | null;
  created_at: Date;
  key_id: string | null;
  key_state: ApiKeyState | null;
  key_created_at: Date | null;
  key_expires_at: Date | null;
  key_last_used_at: Date | null;
  last_run_at: Date | null;
};

/**
 * The account of a Code shows its title, which is the title of the object that the reader manages. It has no key, so its
 * last use is the last run of the Code. Old runs are deleted, so without one nobody can say that it never ran.
 */
const readAccounts = async (
  tx: TransactionSQL,
  { declaration }: ObjectServiceAccountType,
  object: ServiceAccountObject,
  only: { id: string } | PaginationParams,
): Promise<ObjectServiceAccount[]> => {
  const rows = await tx<AccountRow[]>`
    SELECT sa.id, COALESCE(sa.title, sa.name) AS name, sa.avatar_hash, sa.status, sa.managed_by_app, sa.managed_for_type,
      sa.managed_for_id, sa.created_at, key.id AS key_id, key.key_state, key.created_at AS key_created_at,
      key.expires_at AS key_expires_at, key.last_used_at AS key_last_used_at, run.started_at AS last_run_at
    FROM auth.service_accounts sa
    LEFT JOIN LATERAL (
      SELECT c.id, c.created_at, c.expires_at, c.last_used_at, ${keyStateSql()} FROM auth.service_account_credentials c
      LEFT JOIN auth.users du ON du.id = sa.owned_by_user_id
      WHERE c.service_account_id = sa.id AND c.kind = 'api_token' AND c.status = 'active'
      ORDER BY (c.expires_at <= now()) IS TRUE, c.created_at DESC, c.id LIMIT 1
    ) key ON true
    LEFT JOIN LATERAL (
      SELECT r.started_at FROM code.runs r
      WHERE sa.managed_by_app = 'core' AND sa.managed_for_type = 'core.code' AND r.code_id = sa.managed_for_id
        AND r.started_at IS NOT NULL
      ORDER BY r.created_at DESC, r.id DESC LIMIT 1
    ) run ON true
    WHERE sa.owned_by_type = ${object.ref.type} AND sa.owned_by_id = ${object.ref.id}
      AND ${"id" in only ? tx`sa.id = ${only.id}::uuid` : tx`TRUE`}
    ORDER BY sa.created_at, sa.id
    ${"id" in only ? tx`` : tx`LIMIT ${only.perPage} OFFSET ${only.offset}`}
  `;
  const ids = rows.map((row) => row.id);
  const grants = declaration.grants && ids.length ? await declaration.grants.read(tx, object, ids) : [];
  const levels = new Map(grants.map((grant) => [grant.serviceAccountId, grant.level]));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    avatarHash: row.avatar_hash,
    level: declaration.grants ? (levels.get(row.id) ?? null) : declaration.levels[0],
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
    managedBy: row.managed_by_app
      ? {
          appId: row.managed_by_app,
          for: row.managed_for_type && row.managed_for_id ? { type: row.managed_for_type, id: row.managed_for_id } : null,
          lastRunAt: row.last_run_at?.toISOString() ?? null,
        }
      : null,
    createdAt: row.created_at.toISOString(),
  }));
};

const readAccount = async (tx: TransactionSQL, type: ObjectServiceAccountType, object: ServiceAccountObject, id: string) =>
  (await readAccounts(tx, type, object, { id }))[0] ?? refuse(accountNotFound());

const READ_ATTEMPTS = 3;
/**
 * A read waits for the lock on the object too, so Postgres can end it when two changes block each other. It has written
 * nothing, so it runs again.
 */
const readAgain = <T>(read: (tx: TransactionSQL) => Promise<T>): Promise<T> =>
  busyOnLockConflict(async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await sql.begin(read);
      } catch (error) {
        if (attempt === READ_ATTEMPTS || !isLockConflict(error)) throw error;
      }
    }
  });

/** Reads in the transaction that locked the object, so the right to read cannot end in between. */
const readWithObject = async <T>(
  type: ObjectServiceAccountType,
  object: ServiceAccountObject,
  caller: ObjectServiceAccountCaller,
  read: (tx: TransactionSQL) => Promise<T>,
): Promise<Result<T>> => {
  const person = personWhoAsks(type, caller, "read");
  if (!person.ok) return person;
  return readAgain(async (tx) => {
    const allowed = await authorizeObject(tx, type, object, caller);
    return allowed.ok ? ok(await read(tx)) : allowed;
  });
};

const list = (type: ObjectServiceAccountType, objectId: string, caller: ObjectServiceAccountCaller, page: PaginationParams) => {
  const object = objectOf(type, objectId);
  return readWithObject(type, object, caller, async (tx) => {
    const [count] = await tx<{ total: number }[]>`SELECT count(*)::int AS total FROM auth.service_accounts
      WHERE owned_by_type = ${object.ref.type} AND owned_by_id = ${object.ref.id}`;
    return { items: await readAccounts(tx, type, object, page), total: count?.total ?? 0 };
  });
};

type NewKey = { account: ObjectServiceAccount; key: { id: string; expiresAt: string | null; token: string } };
const newKey = (credential: ServiceAccountCredential, token: string) => ({ id: credential.id, expiresAt: credential.expiresAt, token });

type PictureChange = SaveServiceAccountAvatar | "clear";
/** Ends the transaction of the caller when the picture cannot be saved. */
export const savePicture = async (tx: TransactionSQL, id: string, picture: PictureChange) => {
  const saved =
    picture === "clear" ? await clearServiceAccountAvatarIn(tx, { id }) : await updateServiceAccountAvatarIn(tx, { id, change: picture });
  if (!saved.ok) return refuse(saved.status === 409 ? err.conflict(saved.error) : err.badInput(saved.error));
  return saved.data;
};

const create = async (
  type: ObjectServiceAccountType,
  objectId: string,
  caller: ObjectServiceAccountCaller,
  input: {
    name: string;
    level: ObjectServiceAccountLevel;
    key: { expiresAt: string | null } | null;
    /** Without it the account gets a robot of its own. */
    picture?: SaveServiceAccountAvatar;
  },
): Promise<Result<Omit<NewKey, "key"> & { key: NewKey["key"] | null }>> => {
  const person = personWhoAsks(type, caller, input.key ? "change keys" : "change");
  if (!person.ok) return person;
  const { grants, levels } = type.declaration;
  if (!levels.includes(input.level)) return fail(levelNotOffered());
  const object = objectOf(type, objectId);
  const { name, picture } = input;
  let account: ObjectServiceAccount | undefined;
  const owner = {
    ...ownerFor(type, object, caller, person.data),
    // Runs last in the transaction that creates the account. If a step fails, also reading what the answer shows, no
    // account and no key stays behind.
    grant: async (tx: TransactionSQL, { id }: { id: string }) => {
      if (picture) await savePicture(tx, id, picture);
      const granted = grants ? await grants.write(tx, object, { serviceAccountId: id, level: input.level }) : ok();
      if (granted.ok) account = await readAccount(tx, type, object, id);
      return granted;
    },
  };
  const { requestId } = caller;
  const created = input.key
    ? await createServiceAccountWithKey({ owner, name, expiresAt: input.key.expiresAt, requestId })
    : await createServiceAccountWithoutKey({ owner, name, requestId });
  if (!created.ok) return created;
  if (!account) throw new Error("The new account was not read");
  return ok({ account, key: "token" in created.data ? newKey(created.data.credential, created.data.token) : null });
};

/** What the audit log says about a refused change. It names the account only by the ID from the request. */
type ChangeEntry = { action: string; target: AuditTarget; metadata: Record<string, unknown> };
const objectFacts = ({ appId, localType }: ObjectServiceAccountType, { id }: ServiceAccountObject) => ({
  appId,
  resourceType: localType,
  resourceId: id,
});
const refuseChange = ({ authority, requestId }: ObjectServiceAccountCaller, entry: ChangeEntry, reason: ServiceError) =>
  audit.recordResult({ ...entry, actor: auditActorOf(authority.actor), requestId, result: fail(reason) });

/**
 * Comes before every change of an account: who asks, then the object, then whether the account belongs to this object and
 * was made by hand. A refusal gets an entry in the audit log.
 */
const beforeChange = async (
  type: ObjectServiceAccountType,
  object: ServiceAccountObject,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  purpose: Purpose,
  entry: ChangeEntry,
): Promise<Result<{ person: User; account: ObjectServiceAccount }>> => {
  const person = personWhoAsks(type, caller, purpose);
  if (!person.ok) return refuseChange(caller, entry, person.error);
  const found = await readWithObject(type, object, caller, async (tx) => (await readAccounts(tx, type, object, { id: accountId }))[0]);
  if (!found.ok) return refuseChange(caller, entry, found.error);
  const account = found.data;
  if (!account) return refuseChange(caller, entry, accountNotFound());
  if (account.managedBy) return refuseChange(caller, entry, managedElsewhere());
  return ok({ person: person.data, account });
};

/** One change of an account made by hand, with one entry in the audit log. */
const change = async <T>(
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  options: { action: string; changesKeys?: boolean; deletes?: boolean },
  run: (
    tx: TransactionSQL,
    account: ObjectServiceAccount,
    object: ServiceAccountObject,
    person: User,
  ) => Promise<{ data: T; metadata?: Record<string, unknown> }>,
): Promise<Result<T>> => {
  const object = objectOf(type, objectId);
  const entry = {
    action: options.action,
    target: { type: "service_account" as const, id: accountId, label: null },
    metadata: objectFacts(type, object),
  };
  const known = await beforeChange(type, object, accountId, caller, options.changesKeys ? "change keys" : "change", entry);
  if (!known.ok) return known;
  const { person } = known.data;
  const changed = await inAuditedTransaction({ ...entry, actor: person, requestId: caller.requestId }, async (tx) => {
    await authorizeKeyOwner(tx, ownerFor(type, object, caller, person), accountId, options);
    // Asked again in the transaction of the change. This answer counts.
    const account = await readAccount(tx, type, object, accountId);
    if (account.managedBy) return refuse(managedElsewhere());
    return { target: { id: accountId, label: account.name }, ...(await run(tx, account, object, person)) };
  });
  if (changed.ok) wakeIdentityAccessChanged();
  return changed;
};

const update = (
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  input: { name?: string; level?: ObjectServiceAccountLevel },
) =>
  change(type, objectId, accountId, caller, { action: "service_account.update" }, async (tx, _account, object) => {
    const { name, level } = input;
    if (level !== undefined) {
      if (!type.declaration.levels.includes(level)) return refuse(levelNotOffered());
      if (type.declaration.grants) orRefuse(await type.declaration.grants.write(tx, object, { serviceAccountId: accountId, level }));
    }
    if (name !== undefined) {
      // The key carries the name of its account.
      await tx`UPDATE auth.service_accounts SET name = ${name} WHERE id = ${accountId}::uuid`;
      await tx`UPDATE auth.service_account_credentials SET name = ${name}
        WHERE service_account_id = ${accountId}::uuid AND kind = 'api_token' AND status = 'active'`;
    }
    return { data: await readAccount(tx, type, object, accountId), metadata: { ...input } };
  });

/** Also ends its key, so a key cannot do it. */
const remove = (type: ObjectServiceAccountType, objectId: string, accountId: string, caller: ObjectServiceAccountCaller) =>
  change<void>(
    type,
    objectId,
    accountId,
    caller,
    { action: "service_account.delete", changesKeys: true, deletes: true },
    async (tx, account, object) => {
      if (type.declaration.grants) orRefuse(await type.declaration.grants.remove(tx, object, accountId));
      await tx`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
      return { data: undefined, metadata: { hadKey: account.key !== null } };
    },
  );

const pictureOf = async (type: ObjectServiceAccountType, objectId: string, accountId: string, caller: ObjectServiceAccountCaller) => {
  const object = objectOf(type, objectId);
  const known = await readWithObject(
    type,
    object,
    caller,
    async (tx) => (await readAccounts(tx, type, object, { id: accountId })).length > 0,
  );
  if (!known.ok) return known;
  const state = known.data ? await getServiceAccountAvatarState({ id: accountId }) : null;
  return state ? ok(state) : fail(accountNotFound());
};

const changePicture = (
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  picture: PictureChange,
) =>
  change(
    type,
    objectId,
    accountId,
    caller,
    { action: picture === "clear" ? "service_account.avatar.clear" : "service_account.avatar.update" },
    async (tx) => {
      const data = await savePicture(tx, accountId, picture);
      return { data, metadata: { kind: data.kind } };
    },
  );

const addKey = async (
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  input: { expiresAt: string | null; replaces?: string; keepExpiry?: boolean },
): Promise<Result<NewKey>> => {
  const object = objectOf(type, objectId);
  const entry = {
    action: input.replaces ? "service_account_credential.replace" : "service_account_credential.create",
    target: { type: "service_account_credential", id: null, label: null },
    metadata: {
      kind: "api_token",
      ...(input.replaces ? { replacedCredentialId: input.replaces } : { access: "full" }),
      serviceAccountId: accountId,
      ...objectFacts(type, object),
    },
  };
  const known = await beforeChange(type, object, accountId, caller, "change keys", entry);
  if (!known.ok) return known;
  const { person } = known.data;
  if (input.replaces && known.data.account.key?.id !== input.replaces)
    return refuseChange(caller, entry, err.conflict("This API key was already replaced or revoked"));
  let account: ObjectServiceAccount | undefined;
  const owner = {
    ...ownerFor(type, object, caller, person),
    // In the transaction that makes the key. A read after it could fail and lose the key.
    authorize: async (tx: TransactionSQL) => {
      const allowed = await authorizeObject(tx, type, object, caller);
      if (allowed.ok) account = await readAccount(tx, type, object, accountId);
      return allowed;
    },
  };
  const { requestId } = caller;
  const added = input.replaces
    ? await replaceApiKey({
        serviceAccountId: accountId,
        credentialId: input.replaces,
        owner,
        expiresAt: input.keepExpiry ? undefined : input.expiresAt,
        requestId,
      })
    : await createApiKey({ serviceAccountId: accountId, owner, expiresAt: input.expiresAt, requestId });
  if (!added.ok) return added;
  if (!account) throw new Error("The account of the new key was not read");
  const { credential, token } = added.data;
  const { id, state, createdAt, expiresAt, lastUsedAt } = credential;
  return ok({ account: { ...account, key: { id, state, createdAt, expiresAt, lastUsedAt } }, key: newKey(credential, token) });
};

/** The account keeps its name and its grants everywhere. It only cannot sign in until it gets a new key. */
const removeKey = (
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  keyId: string,
  caller: ObjectServiceAccountCaller,
) =>
  change(
    type,
    objectId,
    accountId,
    caller,
    { action: "service_account_credential.revoke", changesKeys: true },
    async (tx, _account, object, person) => {
      const ended = await tx`
        UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now(), revoked_by = ${person.id}::uuid
        WHERE id = ${keyId}::uuid AND service_account_id = ${accountId}::uuid AND kind = 'api_token' AND status = 'active'
      `;
      if (ended.count === 0) return refuse(err.notFound("API key"));
      return { data: await readAccount(tx, type, object, accountId), metadata: { credentialId: keyId, serviceAccountId: accountId } };
    },
  );

/** Behind the routes that Cloud adds to an application. Everything is checked again for each call. */
export const objectServiceAccounts = { list, create, update, remove, pictureOf, changePicture, addKey, removeKey };

type ManagedServiceAccount = {
  /** The object of this application that the account belongs to, and with which it ends. */
  owner: CloudResourceRef;
  /** The thing of this application that the account exists for, such as an automation. */
  for: CloudResourceRef;
};
const ownRefs = (params: ManagedServiceAccount) => {
  const appId = connections().appId;
  const refs = { owner: CloudResourceRefSchema.parse(params.owner), for: CloudResourceRefSchema.parse(params.for) };
  if (cloudResourceRefAppId(refs.owner) !== appId || cloudResourceRefAppId(refs.for) !== appId || refs.owner.type === "cloud.app")
    throw new Error("An application can only keep service accounts for its own objects");
  return { appId, ...refs };
};

/**
 * The service account that this application keeps for something of its own, such as an automation. The first call creates
 * it, every later one returns the same account, also a disabled one. It has rights of its own, so give it what it needs
 * with `createAccess()`, at most `write`. It never gets an API key, and it ends with its object.
 * Pass your transaction as `db` to create it together with something else; a refusal leaves that transaction usable.
 * Throws `AccessMutationBusyError` when another transaction got in the way: run the whole transaction again.
 */
export const ensureManagedServiceAccount = async (
  params: ManagedServiceAccount & {
    /** Where the account works, in words that everyone may read. Not the title of an object. */ name: string;
  },
  options: { db?: SQL } = {},
): Promise<Result<{ id: string; name: string; status: ServiceAccountStatus }>> => {
  const { appId, owner, for: purpose } = ownRefs(params);
  const name = params.name.trim();
  if (!name || name.length > 120) return fail(err.badInput("Service account name must have 1 to 120 characters"));
  const run = async (db: SQL): Promise<Result<{ id: string; name: string; status: ServiceAccountStatus }>> => {
    type Row = { id: string; name: string; status: ServiceAccountStatus };
    const [created] = await db<Row[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access,
        managed_by_app, managed_for_type, managed_for_id)
      VALUES (${name}, 'resource_bound', ${appId}, ${owner.type.slice(appId.length + 1)}, ${owner.id}, ${owner.type}, ${owner.id}, 'own',
        ${appId}, ${purpose.type}, ${purpose.id})
      ON CONFLICT DO NOTHING RETURNING id, name, status`;
    if (created) {
      await audit.record(
        {
          action: "service_account.create",
          outcome: "allowed",
          actor: null,
          target: { type: "service_account", id: created.id, label: created.name },
          metadata: { owner, managedBy: { appId, for: purpose } },
        },
        db,
      );
      return ok(created);
    }
    const [known] = await db<Row[]>`
      SELECT id, name, status FROM auth.service_accounts WHERE owned_by_type = ${owner.type} AND owned_by_id = ${owner.id}
        AND managed_by_app = ${appId} AND managed_for_type = ${purpose.type} AND managed_for_id = ${purpose.id}`;
    return known ? ok(known) : fail(err.conflict("The service account was removed at the same time. Try again."));
  };
  try {
    return await busyOnLockConflict(() => withTransaction(options.db, run));
  } catch (error) {
    if (isObjectEndedError(error)) return fail(err.notFound("Object"));
    throw error;
  }
};

/**
 * Removes the account that `ensureManagedServiceAccount()` created, with its grants. Returns whether there was one. Throws
 * `AccessMutationBusyError` like that function.
 */
export const removeManagedServiceAccount = async (params: ManagedServiceAccount, options: { db?: SQL } = {}): Promise<boolean> => {
  const { appId, owner, for: purpose } = ownRefs(params);
  const run = async (db: SQL): Promise<boolean> => {
    const [removed] = await db<{ id: string; name: string }[]>`
      DELETE FROM auth.service_accounts WHERE owned_by_type = ${owner.type} AND owned_by_id = ${owner.id}
        AND managed_by_app = ${appId} AND managed_for_type = ${purpose.type} AND managed_for_id = ${purpose.id}
      RETURNING id, name`;
    if (!removed) return false;
    await audit.record(
      {
        action: "service_account.delete",
        outcome: "allowed",
        actor: null,
        target: { type: "service_account", id: removed.id, label: removed.name },
        metadata: { owner, managedBy: { appId, for: purpose } },
      },
      db,
    );
    return true;
  };
  const removed = await busyOnLockConflict(() => withTransaction(options.db, run));
  if (removed && !options.db) wakeIdentityAccessChanged();
  return removed;
};
