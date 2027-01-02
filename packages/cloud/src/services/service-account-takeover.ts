import type { Result } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import type { CapabilityDefinitions } from "../contracts/capabilities";
import { CloudResourceRefSchema } from "../contracts/capabilities";
import type { ObjectServiceAccountLevel, ObjectServiceAccountsDeclaration } from "../contracts/object-service-accounts";
import { AI_INFERENCE_SCOPE } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { credentialScopeCeiling } from "../server/credential-scope";
import { AccessMutationBusyError, hasPermission, PERMISSION_LEVELS, type PermissionLevel } from "../server/services/access";
import { audit } from "./audit";
import { logger } from "./logging";
import { databaseErrorFacts, errorText, withoutDatabaseValues } from "./logging/database-error";
import { type ManagedServiceAccountObject, objectForTakeover } from "./object-service-account-grants";
import { toPgTextArray, toPgUuidArray } from "./postgres";
import { isLockConflict, LOCK_WAIT_MS, objectLockKeySql, requireReadCommitted } from "./resource-end";

/** What an application says about its accounts from before. Everything else comes from `serviceAccounts` at the type. */
export type ServiceAccountsBefore = {
  /**
   * The `resourceType` with which the application created the accounts, also if it is still the name of the type. If
   * several types had this name, take all of them over in the same start: an account is deleted if none of these lookups
   * knows its object.
   */
  type: string;
  /**
   * The public id of each object today, or `null` for one that is gone or in the trash. One `null` is not the end yet: at
   * the earliest ten minutes after the application is ready, Cloud asks every takeover under this old name again, right before
   * it deletes. If none of them knows the object then, its accounts from before end with their keys, for good. So throw if you
   * cannot know the answer, because a wrong `null` can end the keys of a living object. Cloud can call this several times, so
   * it must have no effect of its own. It also receives ids of today, if a key was created under the old type
   * with one: find these objects too, or throw. If an id can mean two objects, do not choose one: throw, or answer `null` if
   * its keys shall end. An object that `resourceEnded()` reported counts as gone until `resourceRestored()`, whatever this
   * answers. Answer every id that it receives: a missing answer stops the takeover, and so do two different ones for the same
   * id. An id can be any text. Read with `tx` only, and lock the rows with `ORDER BY id FOR SHARE`: the deletion of an object
   * then waits, instead of meeting this transaction in a deadlock.
   */
  objects: (tx: TransactionSQL, ids: readonly string[]) => Promise<readonly { before: string; id: string | null }[]>;
  /**
   * The level that a scope with a name of its own gave, also one with the name of the application in front, such as
   * `<app>:read` or `<app>:*`. With `grants`, only `read`, `write` and `admin` count without being named. Without `grants` no
   * other scope counts: name every scope that opened the object.
   */
  scopes?: Readonly<Record<string, ObjectServiceAccountLevel>>;
};

type Source = {
  appId: string;
  type: string;
  declaration: ObjectServiceAccountsDeclaration;
  before: ServiceAccountsBefore;
};
export type AccountRow = {
  id: string;
  name: string;
  status: "active" | "waiting" | "disabled";
  /** It is from before the conversion, so nobody can sign in with it. An account that was created since then does not wait. */
  awaits_app: boolean;
  object_before: string;
};
/** An account whose object a takeover does not know, exactly as it read the account. */
export type MissingAccount = Pick<AccountRow, "id" | "object_before" | "awaits_app">;
export type Takeover = Pick<Source, "appId" | "type" | "before"> & {
  /** Only a takeover that is done knows them. */
  missing?: readonly MissingAccount[];
};
/** One call of the application, remembered before anything can fail. */
type Call = Pick<Source, "appId" | "type"> & {
  /** Missing if the options could not be read. Nothing reads them again, because that would fail again. */
  takeover?: Takeover;
  failure?: string;
};
type KeyRow = {
  id: string;
  service_account_id: string;
  name: string;
  scopes: (string | null)[] | null;
  created_by: string | null;
  live: boolean;
};
/** One account with what belongs to it. `keys` starts with the one used last. */
export type Taken = AccountRow & { keys: KeyRow[]; hasClient: boolean; hasGrant: boolean };
/** Access that ended with the takeover. */
type Removed = { grants: number; highest: PermissionLevel };

/**
 * PostgreSQL has room for a limited number of locks, about 6,400 for the whole database with its default settings, and
 * every object needs one until the transaction ends.
 */
const OBJECTS_PER_PACKAGE = 100;
const PROGRESS_EVERY_MS = 30_000;
/** A package that another transaction blocks runs again. One attempt waits only LOCK_WAIT_MS for it. */
const GIVE_UP_AFTER_MS = 5 * 60_000;
const PAUSE_MS = 250;
/**
 * PostgreSQL ends a package whose application says nothing more. Until then an administrator cannot block its accounts, so
 * this is short. A slow statement does not count, only the time between two of them.
 */
const IDLE_LIMIT_MS = 5_000;
/** As in Core, for an account without a key or with several. German texts say "API Key" as well. */
const NEUTRAL_NAME = "API key";
/** The reason that the entries of Core have, too. */
const REASON = "Changeover to one account for each API key";
const log = logger("service-account-takeover");

const higher = (a: PermissionLevel, b: PermissionLevel) => !hasPermission(b, a);
const lower = (a: PermissionLevel, b: PermissionLevel) => (higher(a, b) ? b : a);
const orThrow = async (result: Promise<Result<unknown>>): Promise<void> => {
  const done = await result;
  if (!done.ok) throw new Error(done.error.message);
};

/** Another container of the same application is in the middle of a package. */
class TakenOverElsewhereError extends Error {}
export const isBlocked = (error: unknown) =>
  error instanceof AccessMutationBusyError || error instanceof TakenOverElsewhereError || isLockConflict(error);

/** SQLSTATE `idle_in_transaction_session_timeout` */
const wasIdle = (error: unknown) => databaseErrorFacts(error)?.code === "25P03";
/** Says what failed. The error of the database can quote a whole row, also with the hash of a key, so that is left out. */
export const failed = (what: string, error: unknown) =>
  new Error(
    `${what}: ${errorText(error)}${wasIdle(error) ? `. The application ran no statement for ${IDLE_LIMIT_MS / 1000} seconds. Its functions may only wait for the database` : ""}`,
    { cause: withoutDatabaseValues(error) },
  );
/**
 * What fails if one attempt fails now. If its connection ends, the transaction fails at once, and no function in it can say
 * where it was. So `runPackage()` says it for every error.
 */
export type Attempt = { failing?: string };
const naming = async <T>(attempt: Attempt, what: string, run: () => Promise<T>): Promise<T> => {
  attempt.failing = what;
  const result = await run();
  attempt.failing = undefined;
  return result;
};
const failedPackage = ({ appId, before }: Source) => `The service accounts of ${appId}.${before.type} could not be taken over`;
const failedAt = ({ appId, before }: Source, account: Taken) =>
  `Service account ${account.id} at ${appId}.${before.type}/${account.object_before} could not be taken over`;

/** Every call of this process, also one that Cloud refused at once. */
export const takeovers: Call[] = [];
/**
 * Why nobody knows which accounts of this application have lost their object. The lookup of one type does not know the
 * objects of another, and an application can start although a takeover failed. So a single one that is not done is enough,
 * and then this process ends no account of the application. It says nothing about another process, which knows its own.
 */
export const whyUnknown = (appId: string): string | undefined => {
  const open = takeovers.find((call) => call.appId === appId && !call.takeover?.missing);
  return open && `the takeover of ${appId}.${open.type} ${open.failure === undefined ? "is not done" : `failed: ${open.failure}`}`;
};
/** All takeovers under the same old name. Each lookup knows only the objects of its own type, so no single one can end an account. */
export const takeoversLike = ({ appId, before }: Takeover) =>
  takeovers.flatMap(({ takeover: other }) => (other?.appId === appId && other.before.type === before.type ? other : []));
export const typesOf = (takeover: Takeover) =>
  [...new Set(takeoversLike(takeover).map(({ appId, type }) => `${appId}.${type}`))].join(", ");
/** Accounts under one old name, and one of the takeovers under it. */
export type AccountsWithoutObject = { takeover: Takeover; accounts: MissingAccount[] };
/**
 * The accounts from before that no takeover under their old name knew, once for each old name. Nothing for an application of
 * which nobody knows them.
 */
export const accountsWithoutObject = (): AccountsWithoutObject[] =>
  [
    ...Map.groupBy(
      takeovers.flatMap(({ appId, takeover }) => (takeover && whyUnknown(appId) === undefined ? takeover : [])),
      ({ appId, before }) => `${appId}.${before.type}`,
    ).values(),
  ].flatMap((alike) => {
    // They can also have run at the same time. Then each one misses accounts that another one took over.
    const [first, ...others] = alike.map(({ missing = [] }) => new Map(missing.map((account) => [account.id, account])));
    const accounts = [...first!.values()].filter(({ id, awaits_app }) => awaits_app && others.every((other) => other.has(id)));
    return accounts.length ? [{ takeover: alike[0]!, accounts }] : [];
  });

/** What the scopes of a key gave in an application. */
const levelOfScopes = (scopes: KeyRow["scopes"]): PermissionLevel =>
  credentialScopeCeiling({ credentialKind: "api_key", scopes: scopes?.filter((scope) => scope !== null) ?? null }, null);

/** What a key opened at its object, before the grant of its account lowers it. */
const levelOfKey = ({ declaration, before }: Source, { scopes }: KeyRow): PermissionLevel => {
  if (scopes === null) return "admin";
  const own = scopes.map(
    (scope): PermissionLevel => (scope !== null && Object.hasOwn(before.scopes ?? {}, scope) ? before.scopes![scope]! : "none"),
  );
  // With grants, `read`, `write` and `admin` count. Only the application knows whether any other scope did, and names it.
  // Without grants, belonging to the object is the right, and `admin` did not always open it.
  const all = declaration.grants ? [...own, levelOfScopes(scopes)] : own;
  return PERMISSION_LEVELS.findLast((level) => all.includes(level)) ?? "none";
};

/** Why a key ends although it is valid, or `null` if it goes on. */
const endOfKey = (source: Source, key: KeyRow): string | null =>
  // Cloud refuses it everywhere else, whatever other scopes it has, and could not check its secret without this scope.
  key.scopes?.includes(AI_INFERENCE_SCOPE)
    ? "It only opened AI models"
    : !source.declaration.grants && levelOfKey(source, key) === "none"
      ? "Its scopes did not open the object"
      : null;

export const entryOf = (
  { appId }: Takeover,
  action: string,
  target: { type: string; id: string; label: string },
  metadata: Record<string, unknown>,
) => ({
  action,
  outcome: "allowed" as const,
  target,
  reason: REASON,
  metadata: { provenance: "system", service: appId, changeover: true, ...metadata },
});
export const keyEnded = (source: Takeover, account: Taken, key: KeyRow, why: string) =>
  entryOf(
    source,
    "service_account_credential.revoke",
    { type: "service_account_credential", id: key.id, label: key.name },
    {
      serviceAccountId: account.id,
      why,
    },
  );

/** The accounts from before at this type that nobody has taken over yet, as `a`. Only those at the objects behind `after`. */
export const waitingAccounts = (
  { appId, type, before }: Takeover,
  after: string | null,
) => sql`a.kind = 'resource_bound' AND a.app_id = ${appId}
  AND a.resource_type = ${before.type} AND a.owned_by_type <> 'cloud.app' AND a.managed_by_app IS NULL AND a.taken_over_at IS NULL
  AND (${after}::text IS NULL OR a.resource_id > ${after}::text)
  -- Under the same name also accounts stand here that people created since then. Only a key from before has scopes.
  AND (a.awaits_app OR ${before.type !== type} OR EXISTS (SELECT 1 FROM auth.service_account_credentials old
    WHERE old.service_account_id = a.id AND old.kind = 'api_token' AND old.scopes IS NOT NULL))`;

/** Locks all accounts of the next objects and reads what belongs to them. */
const nextAccounts = async (tx: TransactionSQL, source: Source, after: string | null): Promise<Taken[]> => {
  // The lock on the row keeps out every change of the account or of its keys, so no further lock for each one is needed.
  const accounts = await tx<AccountRow[]>`
    SELECT a.id, a.name, a.status, a.awaits_app, a.resource_id AS object_before FROM auth.service_accounts a
    WHERE ${waitingAccounts(source, after)} AND a.resource_id IN (
      SELECT a.resource_id FROM auth.service_accounts a WHERE ${waitingAccounts(source, after)}
      GROUP BY a.resource_id ORDER BY a.resource_id LIMIT ${OBJECTS_PER_PACKAGE})
    ORDER BY a.id FOR UPDATE OF a`;
  return accounts.length ? withBelongings(tx, accounts) : [];
};

/** Reads what belongs to these locked accounts, and locks their keys. */
export const withBelongings = async (tx: TransactionSQL, accounts: readonly AccountRow[]): Promise<Taken[]> => {
  const ids = toPgUuidArray(accounts.map((account) => account.id));
  const keys = await tx<KeyRow[]>`
    SELECT c.id, c.service_account_id, c.name, c.scopes, c.created_by,
      c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at > now()) AS live
    FROM auth.service_account_credentials c WHERE c.service_account_id = ANY(${ids}::uuid[]) AND c.kind = 'api_token'
    ORDER BY c.last_used_at DESC NULLS LAST, c.created_at DESC, c.id FOR UPDATE`;
  const grants = await tx<{ id: string }[]>`
    SELECT DISTINCT service_account_id AS id FROM auth.access WHERE service_account_id = ANY(${ids}::uuid[])`;
  // The table belongs to another application, which may never have run here.
  const [oauth] = await tx<{ exists: boolean }[]>`SELECT to_regclass('oauth.clients') IS NOT NULL AS exists`;
  const clients = oauth?.exists
    ? await tx<{ id: string }[]>`SELECT DISTINCT service_account_id AS id FROM oauth.clients WHERE service_account_id = ANY(${ids}::uuid[])`
    : [];
  const withClient = new Set(clients.map(({ id }) => id));
  const keysOf = Map.groupBy(keys, (key) => key.service_account_id);
  const withGrant = new Set(grants.map(({ id }) => id));
  return accounts.map((account) => ({
    ...account,
    keys: keysOf.get(account.id) ?? [],
    hasClient: withClient.has(account.id),
    hasGrant: withGrant.has(account.id),
  }));
};

/** The public id of each object, or `null` for one that is gone. Locks every object that is there. */
export const objectsToday = async (
  tx: TransactionSQL,
  source: Takeover,
  attempt: Attempt,
  ids: string[],
): Promise<Map<string, string | null>> => {
  const typeBefore = `${source.appId}.${source.before.type}`;
  const answers = await naming(attempt, `The objects of ${typeBefore} could not be looked up`, () => source.before.objects(tx, ids));
  const answersFor = Map.groupBy(answers, ({ before }) => before);
  const objects = new Map<string, string | null>();
  const type = `${source.appId}.${source.type}`;
  for (const id of ids) {
    const different = new Set(answersFor.get(id)?.map((answer) => answer.id));
    // For example a living and a deleted object with the same old id. The last one must not decide about the keys of the other.
    if (different.size > 1) throw new Error(`The application gave different answers for ${typeBefore}/${id}`);
    const [found] = different;
    // Nobody may delete its accounts without a word about it.
    if (found === undefined) throw new Error(`The application did not say what became of ${typeBefore}/${id}`);
    objects.set(id, found);
    if (found !== null && !CloudResourceRefSchema.safeParse({ type, id: found }).success)
      throw new Error(`${type}/${found} is no reference to an object`);
  }
  const present = [...new Set(ids.flatMap((id) => objects.get(id) ?? []))].sort();
  // Only today's reference counts. The old one can belong to another object today, whose end says nothing about this one.
  // The end of an object holds the same lock, so it either is over and stands in the table, or it waits for this package.
  for (const id of present) await tx.unsafe(`SELECT pg_advisory_xact_lock_shared(${objectLockKeySql("$1::text", "$2::text")})`, [type, id]);
  const ended = await tx<{ id: string }[]>`SELECT id FROM auth.ended_resources
    WHERE type = ${type} AND id = ANY(${toPgTextArray(present)}::text[])`;
  const isEnded = new Set(ended.map((object) => object.id));
  return new Map(
    ids.map((id) => {
      const today = objects.get(id) ?? null;
      return [id, today !== null && isEnded.has(today) ? null : today];
    }),
  );
};

/**
 * The name of the key that keeps the account, or of its only key. A name from the application can contain the title of the
 * object, so nothing of it stays. An account that a program keeps is not the one of a key.
 */
export const nameOf = (account: Taken, keeper?: KeyRow) =>
  (keeper ?? (account.keys.length === 1 && !account.hasClient ? account.keys[0] : undefined))?.name.trim() || NEUTRAL_NAME;

/** An entry in the application's own list of who may enter it. Any other level lets nobody in. */
const entersApp = (appId: string) => sql`EXISTS (SELECT 1 FROM auth.app_access entry WHERE entry.access_id = a.id
  AND entry.app_id = ${appId}) AND a.permission IN ('read', 'admin')`;

/**
 * Leaves the account its level at its own object and its entry in the list of its own application, and removes every other
 * grant. Which grant stands at the object only the application knows, so it goes first and comes back at the end.
 */
const keepOwnAccess = async (
  tx: TransactionSQL,
  { appId, declaration }: Source,
  object: ManagedServiceAccountObject,
  account: Taken,
  level: { before: PermissionLevel; now: PermissionLevel },
): Promise<Removed> => {
  const { grants } = declaration;
  if (!account.hasGrant && level.now === level.before) return { grants: 0, highest: "none" };
  if (grants && level.before !== "none") await orThrow(grants.remove(tx, object, account.id));
  const rows = await tx<{ permission: PermissionLevel }[]>`DELETE FROM auth.access a
    WHERE a.service_account_id = ${account.id}::uuid AND a.permission > 'none' AND NOT (${entersApp(appId)}) RETURNING a.permission`;
  if (grants && level.now !== "none") await orThrow(grants.write(tx, object, { serviceAccountId: account.id, level: level.now }));
  return { grants: rows.length, highest: PERMISSION_LEVELS.findLast((one) => rows.some(({ permission }) => permission === one)) ?? "none" };
};

/** The accounts that the other keys of an account got. */
type TakenOver = { removed: Removed; added: string[] };

const takeOverAccount = async (tx: TransactionSQL, source: Source, objectId: string, account: Taken): Promise<TakenOver> => {
  const { appId, type, declaration } = source;
  const { grants } = declaration;
  const object = objectForTakeover({ id: objectId, ref: { type: `${appId}.${type}`, id: objectId } });
  const blocked = account.status === "disabled";
  const live = account.keys.filter((key) => key.live);
  const keys = live.filter((key) => endOfKey(source, key) === null);
  const keeper = account.hasClient ? undefined : keys[0];
  const signsIn = account.hasClient || keeper !== undefined;
  const name = nameOf(account, keeper);

  // Always active at first, because a grant can only go to an active account. One that nobody may use is disabled below, and
  // nobody sees the time between.
  // The older columns get the new type and id, too. An older container of the application looks for its account there and
  // would raise the access of the one key that the account belongs to now.
  await tx`UPDATE auth.service_accounts SET name = ${name}, resource_type = ${type}, resource_id = ${object.id},
      owned_by_type = ${object.ref.type}, owned_by_id = ${object.id},
      status = 'active', awaits_app = false, taken_over_at = now()
    WHERE id = ${account.id}::uuid`;

  for (const key of live) {
    const why = endOfKey(source, key);
    if (why === null) continue;
    await tx`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${key.id}::uuid`;
    await audit.record(keyEnded(source, account, key, why), tx);
  }

  const [stored] = grants ? await grants.read(tx, object, [account.id]) : [];
  const before: PermissionLevel = stored?.level ?? "none";
  const levelFor = (key: KeyRow) => (grants ? lower(before, levelOfKey(source, key)) : levelOfKey(source, key));
  // A program that keeps the account, or nobody at all, leaves the level at the object as it is.
  const removed = await keepOwnAccess(tx, source, object, account, { before, now: keeper ? levelFor(keeper) : before });
  if (removed.grants)
    await audit.record(
      entryOf(
        source,
        "service_account.update",
        { type: "service_account", id: account.id, label: name },
        { serviceAccountId: account.id, removedGrants: removed.grants, highestRemovedLevel: removed.highest },
      ),
      tx,
    );
  const added: string[] = [];
  for (const key of keys) {
    if (key === keeper) continue;
    const level = levelFor(key);
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access,
        created_by, taken_over_at)
      VALUES (${key.name.trim() || NEUTRAL_NAME}, 'resource_bound', ${appId}, ${type}, ${object.id}, ${object.ref.type},
        ${object.id}, 'own', ${key.created_by}::uuid, now())
      RETURNING id`;
    const { id } = row!;
    added.push(id);
    await tx`UPDATE auth.service_account_credentials SET service_account_id = ${id}::uuid WHERE id = ${key.id}::uuid`;
    if (grants && level !== "none") await orThrow(grants.write(tx, object, { serviceAccountId: id, level }));
    await audit.record(
      entryOf(
        source,
        "service_account.create",
        { type: "service_account", id, label: key.name },
        {
          serviceAccountId: id,
          previousServiceAccountId: account.id,
          credentialId: key.id,
        },
      ),
      tx,
    );
  }
  const ids = toPgUuidArray([account.id, ...added]);
  // Also of keys that have ended: from now on a list of scopes says that a key is from before.
  await tx`UPDATE auth.service_account_credentials SET scopes = NULL
    WHERE service_account_id = ANY(${ids}::uuid[]) AND kind = 'api_token' AND scopes IS NOT NULL`;
  if (blocked || !signsIn) await tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ANY(${ids}::uuid[])`;
  if (!blocked && !signsIn)
    await audit.record(
      entryOf(
        source,
        "service_account.disable",
        { type: "service_account", id: account.id, label: name },
        {
          serviceAccountId: account.id,
          status: "disabled",
        },
      ),
      tx,
    );
  return { removed, added };
};

/**
 * Lets the new accounts into their application if the account before them may enter, and leaves every entry at `read`.
 * It comes last in a package: whoever changes this list waits for it from the first statement on.
 */
const enterOwnApp = async (
  tx: TransactionSQL,
  { appId }: Source,
  before: string[],
  added: { id: string; from: string }[],
): Promise<void> => {
  const [ids, from] = [toPgUuidArray(added.map(({ id }) => id)), toPgUuidArray(added.map((account) => account.from))];
  if (added.length) {
    const entered = await tx`WITH granted AS (
        INSERT INTO auth.access (service_account_id, permission)
        SELECT DISTINCT added.id, 'read'::auth.permission_level FROM unnest(${ids}::uuid[], ${from}::uuid[]) added(id, before)
        JOIN auth.access a ON a.service_account_id = added.before AND ${entersApp(appId)} RETURNING id)
      INSERT INTO auth.app_access (app_id, access_id) SELECT ${appId}, id FROM granted`;
    // The statement can have waited for a manager who took the old account out of the list. Now nobody can change it.
    if (entered.count)
      await tx`DELETE FROM auth.access a USING unnest(${ids}::uuid[], ${from}::uuid[]) added(id, before)
        WHERE a.service_account_id = added.id AND ${entersApp(appId)} AND NOT EXISTS (
          SELECT 1 FROM auth.access old JOIN auth.app_access entry ON entry.access_id = old.id AND entry.app_id = ${appId}
          WHERE old.service_account_id = added.before AND old.permission IN ('read', 'admin'))`;
  }
  await tx`UPDATE auth.access a SET permission = 'read' WHERE a.service_account_id = ANY(${toPgUuidArray(before)}::uuid[])
    AND a.permission = 'admin' AND ${entersApp(appId)}`;
};

/** One package: how many accounts it took over, those whose object is missing, and its last object. */
type Done = { accounts: number; removedGrants: number; objectMissing: MissingAccount[]; last: string };

/**
 * Takes over the accounts of the next objects, everything in one transaction. An account whose object is missing stays as it
 * is, because its deletion needs a lock that every open change of access holds. That happens after the start.
 *
 * It does not take the directory lock of `lockAccessMutationAuthority()`, because it decides nothing from groups or
 * settings.
 */
const takeOverPackage = async (tx: TransactionSQL, source: Source, attempt: Attempt, after: string | null): Promise<Done | null> => {
  await requireReadCommitted(tx, "The takeover of service accounts");
  const [converted] = await tx`SELECT 1 FROM auth.service_account_changeover`;
  if (!converted) throw new Error("Core has not converted the service accounts yet. Start the new Core before the applications.");
  // Almost every start finds nothing, and then takes no lock.
  const [waiting] = await tx`SELECT 1 FROM auth.service_accounts a WHERE ${waitingAccounts(source, after)} LIMIT 1`;
  if (!waiting) return null;
  await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true),
    set_config('idle_in_transaction_session_timeout', ${`${IDLE_LIMIT_MS}ms`}, true)`;
  // Only for the containers of this application, so that they do not work on the same accounts. Another application never
  // waits here.
  const own = `auth.service_accounts.takeover:${source.appId}.${source.before.type}`;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${own}, 0))`.catch((error: unknown) => {
    // Without the error of the database as its cause, because the message would show that one instead.
    throw isLockConflict(error)
      ? new TakenOverElsewhereError(`another container of ${source.appId} is taking them over and has not finished`)
      : error;
  });
  const accounts = await nextAccounts(tx, source, after);
  const ids = [...new Set(accounts.map((account) => account.object_before))];
  if (!ids.length) return null;
  const objects = await objectsToday(tx, source, attempt, ids);
  const done: Done = { accounts: 0, removedGrants: 0, objectMissing: [], last: "" };
  const before: string[] = [];
  const added: { id: string; from: string }[] = [];
  for (const account of accounts) {
    const today = objects.get(account.object_before);
    if (!today) {
      done.objectMissing.push({ id: account.id, object_before: account.object_before, awaits_app: account.awaits_app });
      continue;
    }
    const taken = await naming(attempt, failedAt(source, account), () => takeOverAccount(tx, source, today, account));
    done.accounts++;
    done.removedGrants += taken.removed.grants;
    if (!account.hasGrant) continue;
    before.push(account.id);
    added.push(...taken.added.map((id) => ({ id, from: account.id })));
  }
  if (before.length) await enterOwnApp(tx, source, before, added);
  const [{ last }] = await tx<[{ last: string }]>`SELECT max(id) AS last FROM unnest(${toPgTextArray(ids)}::text[]) id`;
  return { ...done, last };
};

const runPackage = async (db: SQL, source: Source, after: string | null): Promise<Done | null> => {
  const started = performance.now();
  for (;;) {
    const attempt: Attempt = {};
    try {
      return await db.begin((tx) => takeOverPackage(tx, source, attempt, after));
    } catch (error) {
      if (!isBlocked(error)) {
        const what = attempt.failing ?? (databaseErrorFacts(error) ? failedPackage(source) : undefined);
        throw what ? failed(what, error) : error;
      }
      if (performance.now() - started >= GIVE_UP_AFTER_MS)
        throw new Error(
          `${failedPackage(source)}, because other transactions blocked them for ${GIVE_UP_AFTER_MS / 60_000} minutes: ${errorText(error)}. The next start goes on here`,
          { cause: withoutDatabaseValues(error) },
        );
      await Bun.sleep(PAUSE_MS);
    }
  }
};

/** What the type declares today. Throws if that does not fit what the application says about the time before. */
const declarationOf = (
  appId: string,
  { types = {} }: Pick<CapabilityDefinitions, "types">,
  type: string,
  before: ServiceAccountsBefore,
): ObjectServiceAccountsDeclaration => {
  const declaration = types[type]?.serviceAccounts;
  if (!declaration) throw new Error(`The type ${appId}.${type} declares no serviceAccounts`);
  // The accounts from before at this name could belong to either type, and people have created others there since.
  if (before.type !== type && Object.hasOwn(types, before.type))
    throw new Error(
      `The accounts of ${appId}.${type} cannot come from "${before.type}", because that is another type of ${appId} today. Check \`type\`: it is the resourceType with which ${appId} created the accounts of ${appId}.${type}`,
    );
  if (!declaration.grants && Object.values(before.scopes ?? {}).some((level) => level !== declaration.levels[0]))
    throw new Error(
      `Without grants every scope of ${appId}.${type} has to give ${declaration.levels[0]}, the level that the type declares`,
    );
  if (!declaration.grants && !before.scopes)
    throw new Error(`Without grants name the scopes that opened ${appId}.${type}. All other keys end.`);
  return declaration;
};

/** Takes over all accounts at this type. Returns those whose object is missing. */
const takeOver = async (source: Source): Promise<MissingAccount[]> => {
  const started = performance.now();
  const [found] = await sql<
    { waiting: number }[]
  >`SELECT count(*)::int AS waiting FROM auth.service_accounts a WHERE ${waitingAccounts(source, null)}`.catch((error: unknown) => {
    throw failed(failedPackage(source), error);
  });
  const waiting = found?.waiting ?? 0;
  const about = { type: `${source.appId}.${source.type}` };
  if (waiting)
    log.info(
      "Taking over service accounts from before. This can take minutes. A restart does no harm: it goes on where this start stopped",
      {
        ...about,
        accounts: waiting,
      },
    );
  let accounts = 0;
  let removedGrants = 0;
  const missing: MissingAccount[] = [];
  let reported = started;
  for (let done = await runPackage(sql, source, null); done; done = await runPackage(sql, source, done.last)) {
    accounts += done.accounts;
    removedGrants += done.removedGrants;
    missing.push(...done.objectMissing);
    if (performance.now() - reported < PROGRESS_EVERY_MS) continue;
    reported = performance.now();
    log.info("Still taking over service accounts from before", {
      ...about,
      done: accounts + missing.length,
      accounts: waiting,
    });
  }
  // A second container may have taken over some of them meanwhile.
  if (waiting || accounts)
    log.info("Took over service accounts from before", {
      ...about,
      accounts,
      removedGrants,
      objectMissing: missing.length,
      seconds: Math.round((performance.now() - started) / 1000),
    });
  return missing;
};

/**
 * Takes over the service accounts and API keys that this application gave its objects before Cloud kept one account for
 * each key. Until then they wait and nobody can sign in with them. Call it in the setup of the application for each type,
 * after its own migrations, with the capabilities that declare `serviceAccounts` at the type.
 *
 * A converted key never allows more than its application allowed before. One thing is new: an old key that still works can
 * also read what is public. If your application accepted scopes with its own name in front, name them in `scopes`.
 *
 * Every old key that still works gets an account of its own at the object as Cloud knows it today. The access of this
 * account is the lower of the old grant and the old scopes, and never more. After the takeover, an account has access only
 * at its own object, and it can still enter its own application. Every other grant is removed. Like every account of an
 * object it also reads what is public, and only reads it. What was taken over once stays as it is, so call it at every
 * start: it then finds only what the application created the old way since. It takes over a limited number of objects in
 * each transaction. If one fails, it throws, and the next start goes on there.
 *
 * Accounts from before the conversion whose object is gone or in the trash end with their keys, as when an object is
 * deleted. That happens after the start, so it never holds up the application, see `startEndingServiceAccounts()`. An
 * account that was created since the conversion stays, because its key works. If this function throws and the application
 * starts all the same, this process ends no account of the application before its next start. Another one still can.
 */
export const takeOverServiceAccounts = async <const Definitions extends Pick<CapabilityDefinitions, "types">>(
  capabilities: Definitions,
  type: Extract<keyof NonNullable<Definitions["types"]>, string>,
  options: ServiceAccountsBefore,
): Promise<void> => {
  const { appId } = connections();
  const call: Call = { appId, type };
  takeovers.push(call);
  try {
    // Read once, by name: the deletion asks again minutes later, and the application may use its object for another type by
    // then. The object can also be of a class, whose method needs it as `this`.
    const { type: typeBefore, objects, scopes } = options;
    const before: ServiceAccountsBefore = {
      type: typeBefore,
      objects: (tx, ids) => objects.call(options, tx, ids),
      scopes: scopes && { ...scopes },
    };
    const takeover: Takeover = { appId, type, before };
    call.takeover = takeover;
    takeover.missing = await takeOver({ appId, type, before, declaration: declarationOf(appId, capabilities, type, before) });
  } catch (error) {
    call.failure = errorText(error);
    throw error;
  }
};
