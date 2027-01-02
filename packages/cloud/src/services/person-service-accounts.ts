import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL, SQLQuery, TransactionSQL } from "bun";
import type { PersonServiceAccount } from "../contracts/person-service-accounts";
import type { SaveServiceAccountAvatar } from "../contracts/profile";
import type { ApiKeyState, PaginationParams, ServiceAccountAccess, User } from "../contracts/shared";
import { wakeIdentityAccessChanged } from "../events/app-access";
import { sql } from "../runtime/clients";
import type { RequestActor } from "../server/middleware/auth";
import { getServiceAccountAvatarState } from "./accounts/avatar";
import { savePicture } from "./object-service-accounts";
import {
  accountNotActive,
  createApiKey,
  createServiceAccountWithKey,
  createServiceAccountWithoutKey,
  inAuditedTransaction,
  keyStateSql,
  lockAccountChange,
  refuse,
  replaceApiKey,
  type ServiceAccountCredential,
  type ServiceAccountKeyOwner,
} from "./service-account-credentials";
import { disabledByChangeoverSql, type ServiceAccountStatus } from "./service-accounts";

/**
 * The routes and the pages about service accounts answer only the person who signed in: in the browser, in the Cloud app
 * or in a program with OAuth. Ask this before anything is read.
 */
const answers = (actor: RequestActor | undefined): boolean => actor?.kind === "user";

/** The person who asks. `answers()` makes sure that this is a person who signed in, and not one of their accounts. */
type Caller = { user: User; requestId?: string | null };
/** Creating anything also needs the browser session, confirmed a short time ago. The transaction checks it again. */
type ConfirmedCaller = Caller & { browserSignIn: Extract<ServiceAccountKeyOwner, { type: "person" }>["browserSignIn"] };
type NewKey = { id: string; expiresAt: string | null; token: string };

/** The same answer for an account that does not exist and for everything that is not an account this person created. */
const accountNotFound = () => err.notFound("Service account");

/**
 * The accounts `sa` that this person created by hand. Accounts that Cloud or an app looks after are not among them, and
 * neither are those that had no valid key at the changeover: somebody who made many keys over the years would find a list
 * full of accounts that nobody uses. Once an administrator has enabled such an account, it is like any other.
 */
const createdByPerson = (userId: string) => sql`(sa.owned_by_user_id = ${userId}::uuid AND sa.managed_by_app IS NULL
  AND NOT (sa.status = 'disabled' AND ${disabledByChangeoverSql()}))`;

/** The key `c` that an account shows: the newest one that is not revoked, and one that works before one that has ended. */
const newestKeyOf = (accountId: SQLQuery) => sql`FROM auth.service_account_credentials c
      WHERE c.service_account_id = ${accountId} AND c.kind = 'api_token' AND c.status = 'active'
      ORDER BY (c.expires_at <= now()) IS TRUE, c.created_at DESC, c.id LIMIT 1`;
/** That key of an account `sa` of the user `du`. */
const shownKey = () => sql`LEFT JOIN LATERAL (
      SELECT c.id, c.created_at, c.expires_at, c.last_used_at, ${keyStateSql()} ${newestKeyOf(sql`sa.id`)}
    ) key ON true`;
/** When that key was last used, for another list of the same accounts. Only for a caller that `answers()` lets in. */
export const keyLastUsedSql = (accountId: SQLQuery) => sql`(SELECT c.last_used_at ${newestKeyOf(accountId)})`;

type AccountRow = {
  id: string;
  name: string;
  avatar_hash: string | null;
  account_access: ServiceAccountAccess;
  status: ServiceAccountStatus;
  created_at: Date;
  key_id: string | null;
  key_state: ApiKeyState | null;
  key_created_at: Date | null;
  key_expires_at: Date | null;
  key_last_used_at: Date | null;
};

/**
 * First the accounts with rights of their own, then those that may do everything the person may, both oldest first. The
 * page shows these two groups, and a page of the list never tears them apart. Each comes with its newest key that is not
 * revoked.
 */
const readAccounts = async (db: SQL, userId: string, only: { id: string } | PaginationParams): Promise<PersonServiceAccount[]> => {
  const rows = await db<AccountRow[]>`
    SELECT sa.id, sa.name, sa.avatar_hash, sa.account_access, sa.status, sa.created_at, key.id AS key_id, key.key_state,
      key.created_at AS key_created_at, key.expires_at AS key_expires_at, key.last_used_at AS key_last_used_at
    FROM auth.service_accounts sa
    JOIN auth.users du ON du.id = sa.owned_by_user_id
    ${shownKey()}
    WHERE ${createdByPerson(userId)} AND ${"id" in only ? db`sa.id = ${only.id}::uuid` : db`TRUE`}
    ORDER BY sa.account_access = 'owner', sa.created_at, sa.id
    ${"id" in only ? db`` : db`LIMIT ${only.perPage} OFFSET ${only.offset}`}
  `;
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    avatarHash: row.avatar_hash,
    access: row.account_access,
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

const readAccount = async (db: SQL, userId: string, id: string) => (await readAccounts(db, userId, { id }))[0] ?? refuse(accountNotFound());

const list = async ({
  userId,
  page,
}: {
  userId: string;
  page: PaginationParams;
}): Promise<{ items: PersonServiceAccount[]; total: number }> => {
  const [count] = await sql<
    { total: number }[]
  >`SELECT count(*)::int AS total FROM auth.service_accounts sa WHERE ${createdByPerson(userId)}`;
  return { items: await readAccounts(sql, userId, page), total: count?.total ?? 0 };
};

/** How many accounts there are, and whether a key that works ends before `soon`. It asks all accounts, not one page of the list. */
const overview = async ({ userId, soon }: { userId: string; soon: Date }): Promise<{ total: number; keyEndsSoon: boolean }> => {
  const [row] = await sql<{ total: number; key_ends_soon: boolean }[]>`
    SELECT count(*)::int AS total, COALESCE(bool_or(key.key_state = 'active' AND key.expires_at < ${soon.toISOString()}::timestamptz), false) AS key_ends_soon
    FROM auth.service_accounts sa
    JOIN auth.users du ON du.id = sa.owned_by_user_id
    ${shownKey()}
    WHERE ${createdByPerson(userId)}
  `;
  return { total: row?.total ?? 0, keyEndsSoon: row?.key_ends_soon ?? false };
};

const newKey = ({ id, expiresAt }: ServiceAccountCredential, token: string): NewKey => ({ id, expiresAt, token });

const create = async (
  { user, browserSignIn, requestId }: ConfirmedCaller,
  input: { access: ServiceAccountAccess; name: string; key: { expiresAt: string | null } | null; picture?: SaveServiceAccountAvatar },
): Promise<Result<{ account: PersonServiceAccount; key: NewKey | null }>> => {
  const { access, name, key, picture } = input;
  let account: PersonServiceAccount | undefined;
  const owner = {
    type: "person" as const,
    user,
    browserSignIn,
    access,
    finish: async (tx: TransactionSQL, { id }: { id: string }) => {
      if (picture) await savePicture(tx, id, picture);
      // Read here and not after the commit, where a failure would lose the key.
      account = await readAccount(tx, user.id, id);
      return ok();
    },
  };
  const created = key
    ? await createServiceAccountWithKey({ owner, name, expiresAt: key.expiresAt, requestId })
    : await createServiceAccountWithoutKey({ owner, name, requestId });
  if (!created.ok) return created;
  if (!account) throw new Error("The new account was not read");
  return ok({ account, key: "token" in created.data ? newKey(created.data.credential, created.data.token) : null });
};

/** One change of an account, with one entry in the audit log. */
const change = async <T>(
  { user, requestId }: Caller,
  accountId: string,
  { action, deletes }: { action: string; deletes?: boolean },
  run: (tx: TransactionSQL, account: PersonServiceAccount) => Promise<{ data: T; metadata?: Record<string, unknown> }>,
): Promise<Result<T>> => {
  const changed = await inAuditedTransaction(
    { action, actor: user, target: { type: "service_account", id: accountId, label: null }, metadata: {}, requestId },
    async (tx) => {
      // Before any lock: whoever has no such account does not wait for the one who has it.
      await readAccount(tx, user.id, accountId);
      if (!(await lockAccountChange(tx, { type: "user", userId: user.id }, accountId, { deletes })))
        return refuse(err.forbidden("This account cannot change service accounts."));
      const account = await readAccount(tx, user.id, accountId);
      return { target: { id: accountId, label: account.name }, ...(await run(tx, account)) };
    },
  );
  if (changed.ok) wakeIdentityAccessChanged();
  return changed;
};

const rename = (caller: Caller, accountId: string, name: string) =>
  change(caller, accountId, { action: "service_account.update" }, async (tx) => {
    await tx`UPDATE auth.service_accounts SET name = ${name} WHERE id = ${accountId}::uuid`;
    // The key carries the name of its account.
    await tx`UPDATE auth.service_account_credentials SET name = ${name}
      WHERE service_account_id = ${accountId}::uuid AND kind = 'api_token' AND status = 'active'`;
    return { data: await readAccount(tx, caller.user.id, accountId), metadata: { name } };
  });

/**
 * The key and everything the account has access to go with it, and work that runs with the account ends. The database keeps
 * its name for histories and whose account it was, so a request that was repeated does not act a second time.
 */
const remove = (caller: Caller, accountId: string) =>
  change<void>(caller, accountId, { action: "service_account.delete", deletes: true }, async (tx, account) => {
    await tx`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    return { data: undefined, metadata: { access: account.access, hadKey: account.key !== null } };
  });

const pictureOf = async (userId: string, accountId: string) => {
  const [account] = await readAccounts(sql, userId, { id: accountId });
  const state = account ? await getServiceAccountAvatarState({ id: accountId }) : null;
  return state ? ok(state) : fail(accountNotFound());
};

const changePicture = (caller: Caller, accountId: string, picture: SaveServiceAccountAvatar | "clear") =>
  change(
    caller,
    accountId,
    { action: picture === "clear" ? "service_account.avatar.clear" : "service_account.avatar.update" },
    async (tx) => {
      const data = await savePicture(tx, accountId, picture);
      return { data, metadata: { kind: data.kind } };
    },
  );

/** Creates the key of an account that has none, or replaces the one that `replaces` names. */
const addKey = async (
  { user, browserSignIn, requestId }: ConfirmedCaller,
  accountId: string,
  input: { expiresAt: string | null } | { expiresAt?: string | null; replaces: string },
): Promise<Result<{ account: PersonServiceAccount; key: NewKey }>> => {
  const [known] = await readAccounts(sql, user.id, { id: accountId });
  if (!known) return fail(accountNotFound());
  if (known.status !== "active") return fail(accountNotActive);
  if ("replaces" in input && known.key?.id !== input.replaces) return fail(err.conflict("This API key was already replaced or revoked"));
  const owner = { type: "person" as const, user, browserSignIn };
  const added =
    "replaces" in input
      ? await replaceApiKey({ credentialId: input.replaces, owner, expiresAt: input.expiresAt, requestId })
      : await createApiKey({ serviceAccountId: accountId, owner, expiresAt: input.expiresAt, requestId });
  if (!added.ok) return added;
  const { credential, token } = added.data;
  const { id, state, createdAt, expiresAt, lastUsedAt } = credential;
  // Without another read, which could fail and lose the key.
  return ok({
    account: { ...known, name: credential.name, key: { id, state, createdAt, expiresAt, lastUsedAt } },
    key: newKey(credential, token),
  });
};

/** The account keeps its name, its access and a block by an administrator. Nobody signs in with it until it has a new key. */
const removeKey = (caller: Caller, accountId: string, keyId: string) =>
  change(caller, accountId, { action: "service_account_credential.revoke" }, async (tx) => {
    // A key that has expired ends with it. Otherwise the account would show that one next.
    const ended = await tx<{ id: string }[]>`
      UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now(), revoked_by = ${caller.user.id}::uuid
      WHERE service_account_id = ${accountId}::uuid AND kind = 'api_token' AND status = 'active'
        AND (id = ${keyId}::uuid OR expires_at <= now())
      RETURNING id
    `;
    if (!ended.some(({ id }) => id === keyId)) return refuse(err.notFound("API key"));
    return {
      data: await readAccount(tx, caller.user.id, accountId),
      metadata: { credentialId: keyId, serviceAccountId: accountId },
    };
  });

/** Behind `/api/me/service-accounts` and the pages about service accounts. Each function finds only the accounts that this person created. */
export const personServiceAccounts = { answers, list, overview, create, rename, remove, pictureOf, changePicture, addKey, removeKey };
